use super::*;
use crate::AppServer;
use crate::model_catalog::ModelCatalog;
use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
use ash_app_server_protocol::protocol::registry::SerializationAccess;
use ash_async_utils::CancellationSource;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_external_ext::packages::DynamicExtensionSourceProvider;
use ash_external_ext::packages::DynamicExtensionSourceSnapshot;
use ash_protocol::ModelAccess;
use ash_protocol::ModelRef;
use ash_uds::IpcStream;
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Write;
use std::net::Shutdown;
use std::sync::Condvar;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_request_futures_keep_cold_handlers_out_of_the_read_path() {
    let server = server().await;
    let mut connection = server.connection();
    let now = Instant::now();
    let admission = server.prepare_envelope(
        &connection,
        json!({"jsonrpc":"2.0", "id":1, "method":"config/read", "params":{}}),
        now,
        SystemTime::now(),
    );
    let bytes = std::mem::size_of_val(&admission);
    assert!(bytes < 4096, "admission future grew to {bytes} bytes");

    let mut prepared = admission.await.unwrap();
    let dispatch = server.dispatch_request(
        &mut connection,
        &mut prepared.request,
        &prepared.cancellation,
        None,
        crate::server::RequestTiming {
            received: now,
            admitted: now,
            executing: now,
        },
        None,
    );
    let bytes = std::mem::size_of_val(&dispatch);
    assert!(bytes < 1024, "dispatch future grew to {bytes} bytes");
}

#[test]
fn decode_borrows_params_value_for_valid_and_invalid_payloads() {
    #[derive(Debug, PartialEq, Eq, serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct SampleParams {
        id: String,
        #[serde(default)]
        count: u32,
    }

    assert_eq!(
        crate::server::decode::<SampleParams>(&json!({"id": "abc", "count": 3})).unwrap(),
        SampleParams {
            id: "abc".to_string(),
            count: 3,
        }
    );
    assert_eq!(
        crate::server::decode::<SampleParams>(&json!({"id": "abc"})).unwrap(),
        SampleParams {
            id: "abc".to_string(),
            count: 0,
        }
    );
    let error = crate::server::decode::<SampleParams>(&json!({"count": "bad"})).unwrap_err();
    assert_eq!(error.code, -32602);
}

#[test]
fn activity_titles_leave_the_session_and_control_workers_available() {
    let method = "session/activityTitle";
    let params = json!({"sessionId":"s","threadId":"t","turnId":"turn","toolItemIds":["item"],"locale":"en"});
    assert_eq!(
        RequestLane::for_message(method, &params),
        RequestLane::Background
    );
    assert!(
        ash_app_server_protocol::protocol::registry::client_method_definition(method)
            .unwrap()
            .serialization_scope(&params)
            .unwrap()
            .is_none()
    );
}

#[test]
fn runtime_provisioning_uses_bounded_io_and_cancellation_keeps_control_priority() {
    assert_eq!(
        RequestLane::for_message(
            "session/runtime/invoke",
            &json!({"operationId":"build", "providerId":"ash.dev-containers", "request":{"operation":"prepare","workspace":"/workspace"}})
        ),
        RequestLane::Network
    );
    assert_eq!(
        RequestLane::for_message("session/runtime/cancel", &json!({"operationId":"build"})),
        RequestLane::Control
    );
    assert!(
        ash_app_server_protocol::protocol::registry::client_method_definition(
            "session/runtime/invoke"
        )
        .unwrap()
        .serialization_scope(&json!({"operationId":"build"}))
        .unwrap()
        .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stalled_extension_packages_queries_leave_state_changes_available() {
    let server = Arc::new(server().await);
    let mut connection = server.connection();
    let initialized = server.handle_json(
        &mut connection,
        &json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
            "clientInfo":{"name":"extension_packages-dispatch-test", "version":"1"}, "capabilities":{},
        }})
        .to_string(),
    ).await;
    assert!(serde_json::from_str::<Value>(&initialized).unwrap()["result"].is_object());
    {
        let requests = RequestDispatcher::start(server.executor()).unwrap();
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let unblock = ReleaseCatalog(Arc::clone(&release));
        let (started, entered) = mpsc::channel();
        let cancellation = CancellationSource::new();
        for (index, (method, params)) in [
            ("extensions/search", json!({"query":"held"})),
            ("extensions/get", json!({"packageId":"example/tools"})),
        ]
        .into_iter()
        .enumerate()
        {
            let lane = RequestLane::for_message(method, &params);
            let prepared = server
                .prepare_request(
                    &connection,
                    &json!({"jsonrpc":"2.0", "id":index + 2, "method":method, "params":params})
                        .to_string(),
                )
                .await
                .unwrap();
            let handle = requests.handle();
            let ticket = handle.reserve(lane).unwrap();
            let release = Arc::clone(&release);
            let started = started.clone();
            handle.schedule(
                ticket,
                &server.request_scheduler,
                connection.connection_id,
                prepared.scope,
                cancellation.token(),
                lane,
                Box::new(move |_, _slot| {
                    Box::pin(async move {
                        started.send(()).unwrap();
                        tokio::task::block_in_place(|| {
                            let mut released = release.0.lock().unwrap();
                            while !*released {
                                released = release.1.wait(released).unwrap();
                            }
                        });
                        Ok(())
                    })
                }),
            );
        }
        entered.recv_timeout(Duration::from_secs(3)).unwrap();
        let (completed, received) = mpsc::channel();
        requests
            .dispatch(
                Arc::clone(&server),
                &connection,
                json!({"jsonrpc":"2.0", "id":4, "method":"session/create", "params":{
                    "commandId":"catalog-independent-session", "title":"ready", "access":"workspace", "executionTarget":null,
                }}).to_string(),
                move |response| async move {
                    completed.send(response).unwrap();
                    Ok(())
                },
            ).await
            .unwrap();
        let response = received.recv_timeout(Duration::from_secs(3));
        drop(unblock);
        requests.finish().await.unwrap();
        assert!(serde_json::from_str::<Value>(&response.unwrap()).unwrap()["result"].is_object());
    };
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stalled_language_requests_leave_syntax_edits_and_highlighting_available() {
    let server = Arc::new(server().await);
    let mut connection = server.connection();
    let initialized = server
        .handle_json(
            &mut connection,
            &json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
                "clientInfo":{"name":"language-dispatch-test", "version":"1"}, "capabilities":{},
            }})
            .to_string(),
        )
        .await;
    assert!(serde_json::from_str::<Value>(&initialized).unwrap()["result"].is_object());
    let opened = server.handle_json(
        &mut connection,
        &json!({"jsonrpc":"2.0", "id":2, "method":"syntax/openShared", "params":{
            "documentId":"document", "language":"javascript", "revision":1, "text":"const value = 1;",
        }})
        .to_string(),
    ).await;
    assert!(
        serde_json::from_str::<Value>(&opened)
            .unwrap()
            .get("result")
            .is_some()
    );

    {
        let requests = RequestDispatcher::start(server.executor()).unwrap();
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let unblock = ReleaseCatalog(Arc::clone(&release));
        let (started, entered) = mpsc::channel();
        let cancellation = CancellationSource::new();
        for method in ["language/semanticTokens", "language/documentSymbols"] {
            let lane = RequestLane::for_message(method, &Value::Null);
            let ticket = requests.reserve(lane).unwrap();
            let release = Arc::clone(&release);
            let started = started.clone();
            requests.schedule(
                ticket,
                &server.request_scheduler,
                connection.connection_id,
                None,
                cancellation.token(),
                lane,
                Box::new(move |_, _slot| {
                    Box::pin(async move {
                        started.send(()).unwrap();
                        tokio::task::block_in_place(|| {
                            let _released = release
                                .1
                                .wait_while(release.0.lock().unwrap(), |state| !*state)
                                .unwrap();
                        });
                        Ok(())
                    })
                }),
            );
        }
        for _ in 0..2 {
            entered.recv_timeout(Duration::from_secs(3)).unwrap();
        }

        let (completed, received) = mpsc::channel();
        let mut request_id = 2;
        for (revision, end_offset, replacement) in [(2, 15, "\"ready\""), (3, 21, "1")] {
            for (method, params) in [
                (
                    "syntax/update",
                    json!({
                        "documentId":"document", "previousRevision":revision - 1, "revision":revision,
                        "edits":[{"startOffset":14, "endOffset":end_offset, "text":replacement}],
                    }),
                ),
                (
                    "syntax/query",
                    json!({
                        "documentId":"document", "operationId":format!("highlight-{revision}"), "revision":revision,
                        "kind":"highlight", "tabSize":4, "ranges":[{"startLineIndex":0,"endLineIndex":1}],
                        "lineIndex":null, "lines":[],
                    }),
                ),
            ] {
                request_id += 1;
                let completed = completed.clone();
                requests
                    .dispatch(
                        Arc::clone(&server),
                        &connection,
                        json!({"jsonrpc":"2.0", "id":request_id, "method":method, "params":params})
                            .to_string(),
                        move |response| async move {
                            let _ = completed.send(response);
                            Ok(())
                        },
                    )
                    .await
                    .unwrap();
            }
        }
        let responses = (0..4)
            .map(|_| received.recv_timeout(Duration::from_secs(3)))
            .collect::<Result<Vec<_>, _>>();
        drop(unblock);
        requests.finish().await.unwrap();

        let replies = responses
            .unwrap()
            .into_iter()
            .map(|reply| serde_json::from_str::<Value>(&reply).unwrap())
            .collect::<Vec<_>>();
        assert!(replies.iter().all(|reply| reply.get("result").is_some()));
        for (id, revision, capture) in [(4, 2, "string"), (6, 3, "number")] {
            let reply = replies.iter().find(|reply| reply["id"] == id).unwrap();
            assert_eq!(reply["result"]["revision"], revision);
            assert!(
                reply["result"]["rows"][0]["tokens"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|token| token["name"] == capture)
            );
        }
    };
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn check_ignore_dispatch_queries_authorized_paths_and_rejects_directory_escape() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    let output = std::process::Command::new("git")
        .args(["init", "--initial-branch=main"])
        .current_dir(root.path())
        .output()
        .unwrap();
    assert!(output.status.success());
    std::fs::write(root.path().join(".gitignore"), "*.log\n!keep.log\n").unwrap();
    std::fs::write(root.path().join("ignored.log"), "ignored").unwrap();
    std::fs::write(root.path().join("keep.log"), "kept").unwrap();
    let authorization = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository]),
    )
    .authorize(Permission::InspectRepository)
    .unwrap();
    let server = Arc::new(server().await.with_git_root(authorization).await.unwrap());
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_product_host_stream(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    for (id, paths, expected) in [
        (
            2,
            json!(["ignored.log", "keep.log"]),
            json!({"ignoredPaths":["ignored.log"]}),
        ),
        (3, json!(["../outside"]), Value::Null),
        (4, json!([]), Value::Null),
    ] {
        client.send(
            id,
            "git/checkIgnore",
            json!({"operationId":format!("ignore-{id}"),"paths":paths}),
        );
        let response = loop {
            let message = client.read();
            if message["id"] == id {
                break message;
            }
        };
        if expected.is_null() {
            assert_eq!(response["error"]["code"], -32602, "{response}");
        } else {
            assert_eq!(response["result"], expected, "{response}");
        }
    }
    let held = server
        .request_scheduler
        .acquire(
            0,
            RequestSerializationScope::Repository {
                common_dir: server
                    .git_runtime_service()
                    .unwrap()
                    .common_dir_for(None)
                    .await
                    .unwrap(),
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    client.send(
        5,
        "git/checkIgnore",
        json!({"operationId":"ignore-queued", "paths":["ignored.log"]}),
    );
    client.send(
        6,
        "git/checkIgnore/cancel",
        json!({"operationId":"ignore-queued"}),
    );
    let mut responses = Vec::new();
    while responses.len() < 2 {
        let response = client.read();
        if response["id"] == 5 || response["id"] == 6 {
            responses.push(response);
        }
    }
    assert!(
        responses
            .iter()
            .any(|message| message["id"] == 5 && message["error"]["message"] == "RequestCancelled")
    );
    assert!(
        responses
            .iter()
            .any(|message| message["id"] == 6 && message["result"]["status"] == "requested")
    );
    drop(held);
    client.send(
        7,
        "git/checkIgnore/cancel",
        json!({"operationId":"ignore-2"}),
    );
    loop {
        let response = client.read();
        if response["id"] == 7 {
            assert_eq!(response["result"], json!({"status":"completed"}));
            break;
        }
    }
    client.close();
    served.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repository_admission_preserves_alias_order_without_blocking_other_requests() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    let nested = root.path().join("nested");
    std::fs::create_dir(&nested).unwrap();
    for path in [root.path(), nested.as_path()] {
        let output = std::process::Command::new("git")
            .args(["init", "--initial-branch=main"])
            .current_dir(path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let authorization = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::MutateRepository]),
    )
    .authorize(Permission::MutateRepository)
    .unwrap();
    let server = Arc::new(server().await.with_git_root(authorization).await.unwrap());
    let git = server.git_runtime_service().unwrap();
    let repositories = git.repositories().repositories;
    let root_id = repositories
        .iter()
        .find(|repo| repo.path.is_empty())
        .unwrap()
        .id
        .clone();
    let nested_id = repositories
        .iter()
        .find(|repo| repo.path == "nested")
        .unwrap()
        .id
        .clone();
    let held = server
        .request_scheduler
        .acquire(
            99,
            RequestSerializationScope::Repository {
                common_dir: git.common_dir_for(None).await.unwrap(),
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_product_host_stream(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    client.send(2, "git/status", json!({}));
    client.send(3, "git/status", json!({"repositoryId":root_id}));
    client.send(4, "session/list", json!({}));
    client.send(5, "git/status", json!({"repositoryId":nested_id}));
    let mut completed = Vec::new();
    while completed.len() != 2 {
        let response = client.read();
        if let Some(id) = response["id"].as_u64() {
            assert!(response["result"].is_object(), "{response}");
            completed.push(id);
        }
    }
    completed.sort();
    assert_eq!(completed, [4, 5]);
    assert_eq!(server.request_scheduler.waiting_count(), 2);
    drop(held);
    let mut released = Vec::new();
    while released.len() != 2 {
        let response = client.read();
        if let Some(id) = response["id"].as_u64() {
            assert!(response["result"].is_object(), "{response}");
            released.push(id);
        }
    }
    released.sort();
    assert_eq!(released, [2, 3]);
    client.close();
    served.await.unwrap().unwrap();
}

pub(crate) async fn server() -> AppServer {
    AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stalled_git_clone_leaves_queries_and_control_requests_available() {
    use std::io::Read;
    use std::net::TcpListener;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    let accepting = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            match listener.accept() {
                Ok((stream, _)) => return stream,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "Git did not connect");
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("Git listener failed: {error}"),
            }
        }
    });
    let destination = tempfile::tempdir().unwrap();
    let server = Arc::new(server().await);
    let serving = Arc::clone(&server);
    let (mut client, host) = Client::pair();
    let served = tokio::spawn(async move {
        let (reader, writer) = ash_app_server_transport::LocalStream::pair(host).unwrap();
        serving
            .serve_product_host_stream(BufReader::new(reader), writer)
            .await
    });
    client.initialize();
    client.send(
        2,
        "git/clone",
        json!({
            "url":format!("git://{address}/repo.git"), "parentPath":destination.path(),
        }),
    );
    let mut remote = accepting.join().unwrap();
    remote.set_nonblocking(false).unwrap();
    remote
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    let mut bytes = [0; 256];
    assert!(remote.read(&mut bytes).unwrap() > 0);
    client.send(3, "model/list", json!({}));
    client.send(4, "session/list", json!({}));
    client.send(5, "language/cancel", json!({"operationId":"not-started"}));
    let mut responses = Vec::new();
    while responses.len() < 3 {
        let response = client.read();
        if let Some(id) = response["id"].as_u64() {
            assert!(response["result"].is_object(), "{response}");
            responses.push(id);
        }
    }
    responses.sort();
    assert_eq!(responses, [3, 4, 5]);
    remote.shutdown(Shutdown::Both).unwrap();
    let failure = client.read();
    assert_eq!(failure["id"], 2);
    assert_eq!(failure["error"]["code"], -32061);
    assert_eq!(destination.path().read_dir().unwrap().count(), 0);
    client.close();
    served.await.unwrap().unwrap();
}

pub(crate) struct Client {
    pub(crate) writer: IpcStream,
    reader: BufReader<IpcStream>,
}

impl Client {
    pub(crate) fn pair() -> (Self, IpcStream) {
        let (client, host) = IpcStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        (
            Self {
                reader: BufReader::new(client.try_clone().unwrap()),
                writer: client,
            },
            host,
        )
    }

    pub(crate) fn send(&mut self, id: u64, method: &str, params: Value) {
        writeln!(
            self.writer,
            "{}",
            json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params})
        )
        .unwrap();
    }

    pub(crate) fn initialize(&mut self) {
        self.send(
            1,
            "initialize",
            json!({"clientInfo":{"name":"dispatch-test","version":"1"},"capabilities":{}}),
        );
        let response = self.read();
        assert_eq!(response["id"], 1);
        assert!(response["result"].is_object(), "{response}");
    }

    pub(crate) fn read(&mut self) -> Value {
        let mut line = String::new();
        assert_ne!(
            self.reader.read_line(&mut line).unwrap(),
            0,
            "server closed before delivering a response"
        );
        serde_json::from_str(&line).unwrap()
    }

    pub(crate) fn close(&self) {
        self.writer.shutdown(Shutdown::Write).unwrap();
    }
}

struct BlockingCatalog {
    started: mpsc::Sender<()>,
    release: Arc<(Mutex<bool>, Condvar)>,
}

#[async_trait::async_trait]
impl ModelCatalog for BlockingCatalog {
    async fn set_preferences(
        &self,
        _: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        unreachable!("this catalog fixture does not accept preference writes")
    }

    async fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError> {
        self.started.send(()).unwrap();
        let mut released = self.release.0.lock().unwrap();
        while !*released {
            released = self.release.1.wait(released).unwrap();
        }
        Ok(Vec::new())
    }

    async fn current_access(&self, _: &ModelRef) -> Result<ModelAccess, CoreError> {
        Ok(ModelAccess::Unknown)
    }

    async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(None)
    }
}

pub(crate) struct ReleaseCatalog(Arc<(Mutex<bool>, Condvar)>);

impl Drop for ReleaseCatalog {
    fn drop(&mut self) {
        *self.0.0.lock().unwrap() = true;
        self.0.1.notify_all();
    }
}

struct BlockingExtensionSource {
    started: mpsc::Sender<()>,
    release: Arc<(Mutex<bool>, Condvar)>,
}

impl DynamicExtensionSourceProvider for BlockingExtensionSource {
    fn snapshot(&self) -> Result<DynamicExtensionSourceSnapshot, String> {
        self.started.send(()).unwrap();
        let (released, wake) = &*self.release;
        let released = released.lock().unwrap();
        let _released = wake.wait_while(released, |ready| !*ready).unwrap();
        Ok(DynamicExtensionSourceSnapshot {
            generation: 1,
            packages: Vec::new(),
            diagnostics: Vec::new(),
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jsonl_binds_workspace_directories_while_extension_inventory_is_blocked() {
    let server = server()
        .await
        .with_local_environment_host(None, crate::server::DirGrantPolicy::InspectOnly)
        .await
        .unwrap();
    let (started, entered) = mpsc::channel();
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let unblock = ReleaseCatalog(Arc::clone(&release));
    server
        .extensions
        .lock()
        .unwrap()
        .bind_dynamic_sources(Arc::new(BlockingExtensionSource { started, release }));
    let (mut client, host) = Client::pair();
    let served = tokio::spawn(async move {
        Arc::new(server)
            .serve_jsonl(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();

    client.send(2, "extensions/list", json!({}));
    entered.recv_timeout(Duration::from_secs(3)).unwrap();
    client.send(3, "env/dirs/set", json!({"dirs":[]}));
    let read_response = |client: &mut Client| loop {
        let message = client.read();
        if message["id"].is_number() {
            break message;
        }
    };
    let bound = read_response(&mut client);
    assert_eq!(bound["id"], 3);
    assert_eq!(bound["result"]["dirs"], json!([]));

    drop(unblock);
    let inventory = read_response(&mut client);
    assert_eq!(inventory["id"], 2);
    assert!(inventory["result"].is_object(), "{inventory}");
    client.close();
    served.await.unwrap().unwrap();
}

pub(crate) async fn blocking_catalog_server() -> (Arc<AppServer>, mpsc::Receiver<()>, ReleaseCatalog)
{
    let (started, entered) = mpsc::channel();
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let server = server().await.with_model_catalog(Arc::new(BlockingCatalog {
        started,
        release: Arc::clone(&release),
    }));
    (Arc::new(server), entered, ReleaseCatalog(release))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jsonl_delivers_notifications_and_other_requests_during_a_slow_request() {
    let (server, entered, release) = blocking_catalog_server().await;
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_jsonl(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    client.send(2, "model/list", json!({}));
    entered.recv_timeout(Duration::from_secs(3)).unwrap();

    server.publish_fs_changed_for_test(
        ash_app_server_protocol::protocol::fs::FsChanged::PathsChanged {
            dir_id: None,
            paths: vec!["src/lib.rs".into()],
        },
    );
    client.send(3, "session/list", json!({}));
    let first = client.read();
    let second = client.read();
    assert!(
        [&first, &second]
            .iter()
            .any(|message| message["method"] == "fs/changed")
    );
    assert!(
        [&first, &second]
            .iter()
            .any(|message| message["id"] == 3 && message["result"].is_object())
    );

    drop(release);
    assert_eq!(client.read()["id"], 2);
    client.close();
    served.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jsonl_keeps_a_mutation_response_before_its_causal_notifications() {
    let server = Arc::new(server().await);
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_jsonl(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    client.send(2, "session/catalog/subscribe", json!({}));
    assert_eq!(client.read()["id"], 2);
    client.send(
        3,
        "session/create",
        json!({"commandId":"causal-session", "title":"causal", "access":"workspace", "executionTarget":null}),
    );
    let response = client.read();
    assert_eq!(response["id"], 3);
    assert!(response["result"].is_object(), "{response}");
    let notification = client.read();
    assert_eq!(notification["method"], "session/changed");
    assert_eq!(
        notification["params"]["sessionId"],
        response["result"]["session"]["sessionId"]
    );
    client.close();
    served.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_resource_requests_leave_execution_and_control_capacity_available() {
    let server = Arc::new(server().await);
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_jsonl(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    let held = server
        .request_scheduler
        .acquire(
            0,
            RequestSerializationScope::Global {
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    for id in 2..=66 {
        client.send(id, "session/list", json!({}));
    }
    client.send(
        1000,
        "language/cancel",
        json!({"operationId":"not-started"}),
    );
    client.send(1001, "session/request", json!({
        "commandId":"interrupt-turn", "sessionId":"unknown-session", "request": {
            "type":"interruptTurn", "threadId":"unknown-thread", "turnId":"unknown-turn", "expectedSequence":0,
        },
    }));
    client.send(
        1002,
        "session/request",
        json!({
            "commandId":"stop-session", "sessionId":"unknown-session", "request":{"type":"stop"},
        }),
    );
    let first = client.read();
    let second = client.read();
    let third = client.read();
    let fourth = client.read();
    assert!([&first, &second, &third, &fourth].iter().any(|message| message["id"] == 66 && message["error"]["message"] == "ServerOverloaded"));
    assert!(
        [&first, &second, &third, &fourth]
            .iter()
            .any(|message| message["id"] == 1000 && message["result"].is_object())
    );
    assert!(
        [&first, &second, &third, &fourth]
            .iter()
            .any(|message| message["id"] == 1001
                && message["error"].is_object()
                && message["error"]["message"] != "ServerOverloaded")
    );
    assert!(
        [&first, &second, &third, &fourth]
            .iter()
            .any(|message| message["id"] == 1002
                && message["error"].is_object()
                && message["error"]["message"] != "ServerOverloaded")
    );
    drop(held);
    for _ in 0..64 {
        assert!(client.read()["result"].is_object());
    }
    client.close();
    served.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn response_backpressure_releases_resources_used_by_other_connections() {
    let server = Arc::new(server().await);
    let mut connection = server.connection();
    let initialize = json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params": {
        "clientInfo":{"name":"backpressure-test", "version":"1"}, "capabilities":{},
    }})
    .to_string();
    assert!(
        serde_json::from_str::<Value>(&server.handle_json(&mut connection, &initialize).await)
            .unwrap()["result"]
            .is_object()
    );
    let (started, delivered) = mpsc::channel();
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let unblock = ReleaseCatalog(Arc::clone(&release));
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        {
            let requests = RequestDispatcher::start(serving.executor()).unwrap();
            requests.dispatch(Arc::clone(&serving), &connection,
                json!({"jsonrpc":"2.0", "id":2, "method":"session/create", "params":{
                    "commandId":"slow-writer-session", "title":"slow writer", "access":"workspace", "executionTarget":null,
                }}).to_string(),
            move |response| async move {
                started.send(serde_json::from_str::<Value>(&response).unwrap()).unwrap();
                tokio::task::block_in_place(|| { let mut ready = release.0.lock().unwrap();
                while !*ready { ready = release.1.wait(ready).unwrap(); } });
                Ok(())
            },
        ).await.unwrap();
            requests.finish().await.unwrap();
            serving.close_connection(connection).await;
        }
    });
    assert!(delivered.recv_timeout(Duration::from_secs(3)).unwrap()["result"].is_object());
    let (finished, received) = mpsc::channel();
    let querying = Arc::clone(&server);
    let queried = tokio::spawn(async move {
        let mut connection = querying.connection();
        let initialized = querying.handle_json(&mut connection, &initialize).await;
        assert!(serde_json::from_str::<Value>(&initialized).unwrap()["result"].is_object());
        let response = querying
            .handle_json(
                &mut connection,
                &json!({
                    "jsonrpc":"2.0", "id":2, "method":"session/list", "params":{},
                })
                .to_string(),
            )
            .await;
        finished
            .send(serde_json::from_str::<Value>(&response).unwrap())
            .unwrap();
        querying.close_connection(connection).await;
    });
    assert!(received.recv_timeout(Duration::from_secs(3)).unwrap()["result"].is_object());
    queried.await.unwrap();
    drop(unblock);
    served.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn language_requests_do_not_wait_for_unrelated_global_mutations() {
    let server = Arc::new(server().await);
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_jsonl(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    let held = server
        .request_scheduler
        .acquire(
            0,
            RequestSerializationScope::Global {
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    client.send(
        2,
        "language/completions",
        json!({"operationId":"queued", "request":{}}),
    );
    let response = client.read();
    assert_eq!(response["id"], 2);
    assert_eq!(
        response["error"]["code"], -32602,
        "invalid language params must be checked while the global mutation is held"
    );
    client.send(3, "language/cancel", json!({"operationId":"queued"}));
    let cancellation = client.read();
    assert_eq!(cancellation["id"], 3);
    assert!(cancellation["result"].is_object());
    drop(held);
    client.close();
    served.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn socket_eof_cancels_waiting_requests_before_joining_workers() {
    let server = Arc::new(server().await);
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let (done, completed) = mpsc::channel();
    let served = tokio::spawn(async move {
        let result = serving
            .serve_product_host_stream(BufReader::new(host.try_clone().unwrap()), host)
            .await;
        done.send(result).unwrap();
    });
    client.initialize();
    let held = server
        .request_scheduler
        .acquire(
            0,
            RequestSerializationScope::Global {
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    client.send(2, "session/list", json!({}));
    client.close();
    let response = client.read();
    assert_eq!(response["id"], 2);
    assert_eq!(response["error"]["message"], "RequestCancelled");
    let result = completed.recv_timeout(Duration::from_secs(3));
    drop(held);
    result.unwrap().unwrap();
    served.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn socket_initialization_does_not_wait_for_unrelated_domain_mutations() {
    let server = Arc::new(server().await);
    let held = server
        .request_scheduler
        .acquire(
            0,
            RequestSerializationScope::Global {
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    let (mut client, host) = Client::pair();
    let serving = Arc::clone(&server);
    let served = tokio::spawn(async move {
        serving
            .serve_product_host_stream(BufReader::new(host.try_clone().unwrap()), host)
            .await
    });
    client.initialize();
    client.close();
    served.await.unwrap().unwrap();
    drop(held);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn request_byte_saturation_rejects_work_but_keeps_control_and_releases_on_completion() {
    for (cancel_method, expected_result) in [
        ("language/cancel", json!({"status":"requested"})),
        ("fs/writeFileElevated/cancel", Value::Null),
        ("file/search/fuzzy/cancel", Value::Null),
    ] {
        use crate::server::message_queue::MessageBudget;
        let server = Arc::new(server().await);
        let mut connection = server.product_host_connection();
        let initialize = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"bytes-test","version":"1"},"capabilities":{}}});
        assert!(
            serde_json::from_str::<Value>(
                &server
                    .handle_json(&mut connection, &initialize.to_string())
                    .await
            )
            .unwrap()["result"]
                .is_object()
        );
        let ordinary =
            json!({"jsonrpc":"2.0","id":2,"method":"session/list","params":{}}).to_string();
        let control = json!({"jsonrpc":"2.0","id":4,"method":cancel_method,"params":{"operationId":"not-started"}}).to_string();
        let budget = MessageBudget::new(ordinary.len());
        let held = server
            .request_scheduler
            .acquire(
                connection.connection_id,
                RequestSerializationScope::Global {
                    access: SerializationAccess::Exclusive,
                },
            )
            .unwrap();
        {
            let mut dispatch = RequestDispatcher::start(server.executor()).unwrap();
            dispatch.handle.budgets.ordinary = budget.clone();
            dispatch.handle.budgets.control = MessageBudget::new(control.len());
            let (responses, received) = mpsc::channel();
            for raw in [
                ordinary.clone(),
                ordinary.replace("\"id\":2", "\"id\":3"),
                control,
            ] {
                let responses = responses.clone();
                dispatch
                    .dispatch(
                        Arc::clone(&server),
                        &connection,
                        raw,
                        move |response| async move {
                            responses
                                .send(serde_json::from_str::<Value>(&response).unwrap())
                                .unwrap();
                            Ok(())
                        },
                    )
                    .await
                    .unwrap();
            }
            let rejected = received.recv_timeout(Duration::from_secs(3)).unwrap();
            assert_eq!(rejected["id"], 3);
            assert_eq!(rejected["error"]["message"], "ServerOverloaded");
            let stopped = received.recv_timeout(Duration::from_secs(3)).unwrap();
            assert_eq!(stopped["id"], 4);
            assert_eq!(
                stopped,
                json!({"jsonrpc":"2.0","id":4,"result":expected_result}),
                "{cancel_method}"
            );
            assert!(budget.try_reserve(1).is_none());
            drop(held);
            assert_eq!(
                received.recv_timeout(Duration::from_secs(3)).unwrap()["id"],
                2
            );
            dispatch.finish().await.unwrap();
        };
        assert!(budget.try_reserve(ordinary.len()).is_some());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn socket_eof_stops_running_git_network_operations_without_waiting_for_remote_reply() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    use std::io::Read;
    use std::net::TcpListener;
    for method in ["git/clone", "git/fetch", "git/pull", "git/push"] {
        let directory = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let mut backend = server().await;
        if method != "git/clone" {
            for args in [
                vec!["init", "--initial-branch=main"],
                vec![
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.com",
                    "commit",
                    "--allow-empty",
                    "-m",
                    "Initial",
                ],
            ] {
                let output = std::process::Command::new("git")
                    .args(args)
                    .current_dir(directory.path())
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
            }
            for (key, value) in [
                ("remote.origin.url", format!("git://{address}/repo.git")),
                (
                    "remote.origin.fetch",
                    "+refs/heads/*:refs/remotes/origin/*".to_string(),
                ),
                ("branch.main.remote", "origin".to_string()),
                ("branch.main.merge", "refs/heads/main".to_string()),
            ] {
                assert!(
                    std::process::Command::new("git")
                        .args(["config", key, &value])
                        .current_dir(directory.path())
                        .status()
                        .unwrap()
                        .success()
                );
            }
            let authorization = Grant::for_environment(
                Dir::open_local(directory.path()).unwrap(),
                GrantSource::HostConfiguration,
                Permissions::new([Permission::MutateRepository]),
            )
            .authorize(Permission::MutateRepository)
            .unwrap();
            backend = backend.with_git_root(authorization).await.unwrap();
        }
        let backend = Arc::new(backend);
        let serving = Arc::clone(&backend);
        let (mut client, host) = Client::pair();
        let (done, completed) = mpsc::channel();
        let served = tokio::spawn(async move {
            let (reader, writer) = ash_app_server_transport::LocalStream::pair(host).unwrap();
            done.send(
                serving
                    .serve_product_host_stream(BufReader::new(reader), writer)
                    .await,
            )
            .unwrap();
        });
        client.initialize();
        let accepting = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                match listener.accept() {
                    Ok((stream, _)) => return stream,
                    Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                        assert!(Instant::now() < deadline, "Git did not connect");
                        thread::sleep(Duration::from_millis(10));
                    }
                    Err(error) => panic!("Git listener failed: {error}"),
                }
            }
        });
        client.send(
            2,
            method,
            if method == "git/clone" {
                json!({"url":format!("git://{address}/repo.git"),"parentPath":directory.path()})
            } else {
                json!({})
            },
        );
        let mut remote = accepting.join().unwrap();
        remote.set_nonblocking(false).unwrap();
        remote
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut bytes = [0; 256];
        assert!(
            remote.read(&mut bytes).unwrap() > 0,
            "{method} must actually start"
        );
        client.close();
        let stopped = completed.recv_timeout(Duration::from_secs(3)).unwrap();
        assert!(
            stopped.as_ref().err().is_none_or(|error| matches!(
                error.kind(),
                io::ErrorKind::ConnectionAborted
                    | io::ErrorKind::ConnectionReset
                    | io::ErrorKind::BrokenPipe
            )),
            "{method}: {stopped:?}"
        );
        served.await.unwrap();
        // Killing Git's process closes its socket; Windows may reset the TCP
        // connection instead of delivering an orderly EOF.
        match remote.read(&mut bytes) {
            Ok(0) => {}
            #[cfg(windows)]
            Err(error) if error.kind() == io::ErrorKind::ConnectionReset => {}
            other => panic!("{method} left its network process alive: {other:?}"),
        }
        if method == "git/clone" {
            for entry in directory.path().read_dir().unwrap() {
                assert!(
                    entry.unwrap().path().read_dir().unwrap().next().is_some(),
                    "empty clone reservation was retained"
                );
            }
        }
        let (mut other, host) = Client::pair();
        let served = tokio::spawn(async move {
            backend
                .serve_product_host_stream(BufReader::new(host.try_clone().unwrap()), host)
                .await
        });
        other.initialize();
        other.send(2, "model/list", json!({}));
        loop {
            let message = other.read();
            if message.get("id").is_some() {
                assert_eq!(message["id"], 2, "{message}");
                assert!(message["result"].is_object(), "{message}");
                break;
            }
            assert!(message["method"].is_string(), "{message}");
        }
        other.close();
        served.await.unwrap().unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dropping_idle_dispatcher_closes_admission() {
    let dispatcher = RequestDispatcher::start(&tokio::runtime::Handle::current()).unwrap();
    let handle = dispatcher.handle();
    drop(dispatcher);
    assert!(handle.reserve(RequestLane::Interactive).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn network_requests_require_connection_initialization() {
    let server = Arc::new(server().await);
    let connection = server.connection();
    {
        let requests = RequestDispatcher::start(server.executor()).unwrap();
        let (send, receive) = mpsc::channel();
        requests
            .dispatch(
                Arc::clone(&server),
                &connection,
                json!({"jsonrpc":"2.0","id":1,"method":"github/labels/list","params":{"operationId":"before-initialize"}})
                    .to_string(),
                move |response| async move {
                    send.send(serde_json::from_str::<Value>(&response).unwrap())
                        .unwrap();
                    Ok(())
                },
            ).await
            .unwrap();
        assert_eq!(
            receive.recv_timeout(Duration::from_secs(3)).unwrap()["error"]["message"],
            "NotInitialized"
        );
        requests.finish().await.unwrap();
    };
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn client_can_replace_a_request_as_soon_as_delivery_begins() {
    let server = Arc::new(server().await);
    let mut connection = server.product_host_connection();
    crate::tests::initialize(&server, &mut connection).await;
    let mut dispatcher = RequestDispatcher::start(server.executor()).unwrap();
    dispatcher.handle.ordinary = Arc::new(tokio::sync::Semaphore::new(1));
    let (started, delivery) = tokio::sync::oneshot::channel();
    let (release, held) = tokio::sync::oneshot::channel();
    dispatcher
        .dispatch(
            Arc::clone(&server),
            &connection,
            json!({"jsonrpc":"2.0","id":2,"method":"model/list","params":{}}).to_string(),
            move |response| async move {
                started.send(response).unwrap();
                held.await.unwrap();
                Ok(())
            },
        )
        .await
        .unwrap();
    let response = delivery.await.unwrap();
    assert!(serde_json::from_str::<Value>(&response).unwrap()["result"].is_object());
    assert!(dispatcher.reserve(RequestLane::Interactive).is_ok());
    assert!(!dispatcher.tasks.is_empty());
    release.send(()).unwrap();
    dispatcher.finish().await.unwrap();
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_capacity_spans_connections_and_keeps_control_available() {
    use crate::server::message_queue::HostInputBudgets;
    use crate::server::message_queue::MessageBudget;
    let server = Arc::new(server().await);
    let mut first = server.product_host_connection();
    let mut second = server.product_host_connection();
    for connection in [&mut first, &mut second] {
        crate::tests::initialize(&server, connection).await;
    }
    let held = server
        .request_scheduler
        .acquire(
            first.connection_id,
            RequestSerializationScope::Global {
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    let host = Arc::new(HostInputBudgets {
        requests: MessageBudget::new(1),
        ..HostInputBudgets::default()
    });
    {
        let held = held;
        let mut first_dispatch = RequestDispatcher::start(server.executor()).unwrap();
        let mut second_dispatch = RequestDispatcher::start(server.executor()).unwrap();
        first_dispatch.handle.budgets.host = Arc::clone(&host);
        second_dispatch.handle.budgets.host = Arc::clone(&host);
        let (send, receive) = mpsc::channel();
        for (dispatch, connection, id, method, params) in [
            (&first_dispatch, &first, 2, "session/list", json!({})),
            (&second_dispatch, &second, 3, "model/list", json!({})),
            (
                &second_dispatch,
                &second,
                4,
                "github/cancel",
                json!({"operationId":"not-started"}),
            ),
        ] {
            let send = send.clone();
            dispatch
                .dispatch(
                    Arc::clone(&server),
                    connection,
                    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string(),
                    move |response| async move {
                        send.send(serde_json::from_str::<Value>(&response).unwrap())
                            .unwrap();
                        Ok(())
                    },
                )
                .await
                .unwrap();
        }
        let rejected = receive.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(rejected["id"], 3);
        assert_eq!(rejected["error"]["message"], "ServerOverloaded");
        let control = receive.recv_timeout(Duration::from_secs(3)).unwrap();
        assert_eq!(control["id"], 4);
        assert_eq!(control["result"]["status"], "requested");
        assert!(host.requests.try_reserve(1).is_none());
        drop(held);
        assert_eq!(
            receive.recv_timeout(Duration::from_secs(3)).unwrap()["id"],
            2
        );
        first_dispatch.finish().await.unwrap();
        let send = send.clone();
        second_dispatch
            .dispatch(
                Arc::clone(&server),
                &second,
                json!({"jsonrpc":"2.0","id":5,"method":"model/list","params":{}}).to_string(),
                move |response| async move {
                    send.send(serde_json::from_str::<Value>(&response).unwrap())
                        .unwrap();
                    Ok(())
                },
            )
            .await
            .unwrap();
        assert!(receive.recv_timeout(Duration::from_secs(3)).unwrap()["result"].is_object());
        second_dispatch.finish().await.unwrap();
    };
    assert!(host.requests.try_reserve(1).is_some());
    server.close_connection(first).await;
    server.close_connection(second).await;
}

#[test]
fn host_input_bytes_follow_routed_clones_and_leave_control_capacity_available() {
    use crate::server::message_queue::HostInputBudgets;
    use crate::server::message_queue::MessageBudget;
    let host = Arc::new(HostInputBudgets {
        ordinary: MessageBudget::new(4),
        control: MessageBudget::new(1),
        ..HostInputBudgets::default()
    });
    let first = InputBudgets {
        host: Arc::clone(&host),
        ..InputBudgets::default()
    };
    let second = InputBudgets {
        host: Arc::clone(&host),
        ..InputBudgets::default()
    };
    let mut raw = IncomingRequest::from("1234".to_owned());
    raw.retain(&first, RequestLane::Network).unwrap();
    let mut routed = raw.clone();
    routed.retain(&second, RequestLane::Network).unwrap();
    let mut rejected = IncomingRequest::from("x".to_owned());
    assert!(rejected.retain(&second, RequestLane::Interactive).is_err());
    rejected.retain(&second, RequestLane::Control).unwrap();
    raw.clear();
    drop(raw);
    assert!(host.ordinary.try_reserve(1).is_none());
    drop(routed);
    assert!(host.ordinary.try_reserve(4).is_some());
    drop(rejected);
    assert!(host.control.try_reserve(1).is_some());
}

#[test]
fn registered_cancel_methods_have_reserved_control_execution() {
    use ash_app_server_protocol::protocol::registry::CLIENT_METHODS;
    for method in CLIENT_METHODS
        .iter()
        .filter(|method| method.method.ends_with("/cancel"))
    {
        assert_eq!(
            RequestLane::for_message(method.method, &json!({})),
            RequestLane::Control,
            "{}",
            method.method
        );
    }
}

#[test]
fn pdf_render_cancellation_and_close_keep_control_priority() {
    assert_eq!(
        RequestLane::for_message("pdf/process", &json!({"operationId":"copy"})),
        RequestLane::Interactive
    );
    assert_eq!(
        RequestLane::for_message("pdf/search", &json!({"operationId":"find"})),
        RequestLane::Interactive
    );
    assert_eq!(
        RequestLane::for_message("pdf/renderPage", &json!({"operationId":"render"})),
        RequestLane::Interactive
    );
    for method in ["pdf/cancelRender", "pdf/close"] {
        assert_eq!(
            RequestLane::for_message(method, &json!({})),
            RequestLane::Control
        );
    }
}

#[test]
fn dictation_upload_and_cleanup_cannot_occupy_their_cancellation_lane() {
    assert_eq!(
        RequestLane::for_message("dictation/cleanup", &json!({})),
        RequestLane::Background
    );
    assert_eq!(
        RequestLane::for_message("dictation/cleanup/cancel", &json!({})),
        RequestLane::Control
    );
    assert_eq!(
        RequestLane::for_message("dictation/stop", &json!({})),
        RequestLane::Background
    );
    assert_eq!(
        RequestLane::for_message("dictation/cancel", &json!({})),
        RequestLane::Control
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_observations_overlap_but_do_not_overtake_a_queued_write() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    let init = std::process::Command::new("git")
        .args(["init", "--initial-branch=main"])
        .current_dir(root.path())
        .output()
        .unwrap();
    assert!(init.status.success());
    std::fs::write(root.path().join("fresh.txt"), "fresh\n").unwrap();
    std::fs::write(root.path().join(".git/info/exclude"), "*.log\n").unwrap();
    std::fs::write(root.path().join("ignored.log"), "ignored\n").unwrap();
    let authorization = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::MutateRepository]),
    )
    .authorize(Permission::MutateRepository)
    .unwrap();
    let server = Arc::new(server().await.with_git_root(authorization).await.unwrap());
    let mut connection = server.connection();
    let initialized = server.handle_json(&mut connection, &json!({"jsonrpc":"2.0", "id":1,
        "method":"initialize", "params":{"clientInfo":{"name":"git-observation-test","version":"1"},"capabilities":{}}}).to_string()).await;
    assert!(serde_json::from_str::<Value>(&initialized).unwrap()["result"].is_object());
    let git = server.git_runtime_service().unwrap();
    let repository_id = git.repositories().repositories[0].id.clone();
    let held = server
        .request_scheduler
        .acquire(
            99,
            RequestSerializationScope::Repository {
                common_dir: git.common_dir_for(None).await.unwrap(),
                access: SerializationAccess::SharedRead,
            },
        )
        .unwrap();
    {
        let requests = RequestDispatcher::start(server.executor()).unwrap();
        let (sent, received) = mpsc::channel();
        let dispatch = async |id, method, params| {
            let sent = sent.clone();
            requests
                .dispatch(
                    Arc::clone(&server),
                    &connection,
                    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string(),
                    move |response| async move {
                        sent.send(serde_json::from_str::<Value>(&response).unwrap())
                            .unwrap();
                        Ok(())
                    },
                )
                .await
                .unwrap();
        };
        // Omitted and explicit repository IDs resolve to the same admission resource.
        dispatch(
            2,
            "git/changesSummary",
            json!({"repositoryId":repository_id}),
        )
        .await;
        dispatch(
            3,
            "git/changeFile",
            json!({"path":"fresh.txt","comparison":"unstaged"}),
        )
        .await;
        dispatch(
            4,
            "git/checkIgnore",
            json!({"repositoryId":repository_id,"operationId":"ignore-first","paths":["ignored.log","fresh.txt"]}),
        ).await;
        let observations = [(); 3].map(|_| received.recv_timeout(Duration::from_secs(3)));
        // Record before releasing, but release on the failure path before joining workers.
        let shared_completed = observations.iter().all(Result::is_ok);
        if shared_completed {
            dispatch(5, "git/stage", json!({"paths":["fresh.txt"]})).await;
            let deadline = Instant::now() + Duration::from_secs(3);
            while server.request_scheduler.waiting_count() != 1 && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
            dispatch(6, "git/changesSummary", json!({})).await;
            dispatch(
                7,
                "git/checkIgnore",
                json!({"operationId":"ignore-after-stage","paths":["ignored.log"]}),
            )
            .await;
            dispatch(
                8,
                "git/changeFile",
                json!({"path":"fresh.txt","comparison":"staged"}),
            )
            .await;
        }
        let overtook_write = received.recv_timeout(Duration::from_millis(100)).is_ok();
        drop(held);
        let completed = [(); 4].map(|_| received.recv_timeout(Duration::from_secs(3)));
        requests.finish().await.unwrap();
        assert!(
            shared_completed,
            "observations queued behind another shared observation"
        );
        assert!(!overtook_write, "read overtook the queued stage operation");
        let mut observations = observations.map(Result::unwrap);
        observations.sort_by_key(|response| response["id"].as_u64());
        assert_eq!(observations[0]["result"]["files"], 1);
        assert_eq!(observations[0]["result"]["statistics"]["additions"], 1);
        assert_eq!(observations[1]["result"]["modified"]["text"], "fresh\n");
        assert_eq!(
            observations[2]["result"]["ignoredPaths"],
            json!(["ignored.log"])
        );
        let completed = completed.map(Result::unwrap);
        assert!(
            completed
                .iter()
                .all(|response| response["result"].is_object()),
            "{completed:?}"
        );
        assert!(completed.iter().any(|response| response["id"] == 7
            && response["result"]["ignoredPaths"] == json!(["ignored.log"])));
        assert!(
            completed.iter().any(|response| response["id"] == 8
                && response["result"]["modified"]["text"] == "fresh\n")
        );
        let staged = std::process::Command::new("git")
            .args(["show", ":fresh.txt"])
            .current_dir(root.path())
            .output()
            .unwrap();
        assert!(staged.status.success());
        assert_eq!(staged.stdout, b"fresh\n");
    };
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn immutable_git_history_bypasses_repository_write_admission() {
    use ash_file_access::Dir;
    use ash_file_access::Grant;
    use ash_file_access::GrantSource;
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    let root = tempfile::tempdir().unwrap();
    let git = |arguments: &[&str]| {
        let output = std::process::Command::new("git")
            .args(arguments)
            .current_dir(root.path())
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    git(&["init", "--initial-branch=main"]);
    std::fs::write(root.path().join("fresh.txt"), "fresh\n").unwrap();
    git(&["add", "fresh.txt"]);
    git(&[
        "-c",
        "user.name=History test",
        "-c",
        "user.email=history@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-m",
        "History fixture",
    ]);
    let object_id = git(&["rev-parse", "HEAD"]);
    let authorization = Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::MutateRepository]),
    )
    .authorize(Permission::MutateRepository)
    .unwrap();
    let server = Arc::new(server().await.with_git_root(authorization).await.unwrap());
    let mut connection = server.connection();
    let initialized = server.handle_json(&mut connection, &json!({"jsonrpc":"2.0", "id":1,
        "method":"initialize", "params":{"clientInfo":{"name":"git-history-test","version":"1"},"capabilities":{}}}).to_string()).await;
    assert!(serde_json::from_str::<Value>(&initialized).unwrap()["result"].is_object());
    let git = server.git_runtime_service().unwrap();
    let repository_id = git.repositories().repositories[0].id.clone();
    let held = server
        .request_scheduler
        .acquire(
            99,
            RequestSerializationScope::Repository {
                common_dir: git.common_dir_for(None).await.unwrap(),
                access: SerializationAccess::Exclusive,
            },
        )
        .unwrap();
    {
        let requests = RequestDispatcher::start(server.executor()).unwrap();
        let (sent, received) = mpsc::channel();
        for (id, method, params) in [
            (
                2,
                "git/commitChanges",
                json!({"objectId":object_id,"repositoryId":repository_id}),
            ),
            (
                3,
                "git/compareChanges",
                json!({"objectId":object_id,"baseReference":"main","mode":"direct"}),
            ),
            (4, "git/commitMessage", json!({"objectId":object_id})),
            (5, "git/commitDetails", json!({"objectId":object_id})),
            (
                6,
                "git/commitFile",
                json!({"objectId":object_id,"path":"fresh.txt"}),
            ),
            // No admission scope must not bypass input/authorization checks.
            (
                7,
                "git/commitChanges",
                json!({"objectId":object_id,"repositoryId":""}),
            ),
            (
                8,
                "git/commitFile",
                json!({"objectId":object_id,"path":"../outside"}),
            ),
        ] {
            let sent = sent.clone();
            requests
                .dispatch(
                    Arc::clone(&server),
                    &connection,
                    json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string(),
                    move |response| async move {
                        sent.send(serde_json::from_str::<Value>(&response).unwrap())
                            .unwrap();
                        Ok(())
                    },
                )
                .await
                .unwrap();
        }
        let mut responses = Vec::new();
        for _ in 0..7 {
            match received.recv_timeout(Duration::from_secs(3)) {
                Ok(response) => responses.push(response),
                Err(_) => break,
            }
        }
        let completed_while_held = responses.len() == 7;
        // Release before joining so a regression reports a failure without hanging.
        drop(held);
        requests.finish().await.unwrap();
        assert!(
            completed_while_held,
            "history waited behind a repository mutation: {responses:?}"
        );
        responses.sort_by_key(|response| response["id"].as_u64());
        assert_eq!(
            responses[0]["result"]["changes"].as_array().unwrap().len(),
            1
        );
        assert!(
            responses[1]["result"]["changes"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert_eq!(responses[1]["result"]["baseObjectId"], object_id);
        assert_eq!(responses[2]["result"]["message"], "History fixture");
        assert_eq!(responses[3]["result"]["statistics"]["files"], 1);
        assert_eq!(responses[4]["result"]["original"]["kind"], "missing");
        assert_eq!(responses[4]["result"]["modified"]["text"], "fresh\n");
        for response in &responses[5..] {
            assert_eq!(response["error"]["code"], -32602, "{response}");
        }
    };
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn saturated_search_leaves_interactive_and_cancel_slots_available() {
    let dispatcher = RequestDispatcher::start(&tokio::runtime::Handle::current()).unwrap();
    let handle = dispatcher.handle();
    let lane = RequestLane::for_message("file/search/glob", &Value::Null);
    assert_eq!(lane, RequestLane::Search);
    assert_eq!(
        RequestLane::for_message("file/search/fuzzy", &Value::Null),
        lane
    );
    let slots = &handle.lanes[lane.index()];
    let busy = slots.try_acquire_many(2).unwrap();
    assert!(slots.try_acquire().is_err());
    for (method, expected) in [
        ("config/read", RequestLane::Config),
        ("project/list", RequestLane::Interactive),
        ("file/search/glob/cancel", RequestLane::Control),
        ("file/search/fuzzy/cancel", RequestLane::Control),
    ] {
        let other = RequestLane::for_message(method, &Value::Null);
        assert_eq!(other, expected);
        assert!(handle.lanes[other.index()].try_acquire().is_ok());
    }
    let config = &handle.lanes[RequestLane::Config.index()];
    let reading = config.try_acquire().unwrap();
    assert!(config.try_acquire().is_err());
    assert!(
        handle.lanes[RequestLane::Interactive.index()]
            .try_acquire_many(2)
            .is_ok()
    );
    drop(reading);
    drop(busy);
    dispatcher.finish().await.unwrap();
}

#[tokio::test]
async fn queued_config_reads_share_only_until_snapshot_start() {
    let reads = ConfigReads::default();
    let lane = Arc::new(Semaphore::new(1));
    let slots = || ReadSlots::new(&lane);
    let first = reads.join();
    let queued = reads.join();
    let mut late = None;
    let producer = slots();
    let result = reads
        .read(&first, &producer, async || {
            late = Some(reads.join());
            Ok::<_, ()>(json!(1))
        })
        .await;
    let result = result.unwrap();
    assert_eq!(result.get(), "1");
    // Published small replies do not wait behind a subsequent producer.
    assert_eq!(lane.available_permits(), 0);
    {
        let delivery = slots();
        let follower = reads
            .read(&queued, &delivery, async || Err(()))
            .await
            .unwrap();
        assert!(std::ptr::eq(result, follower));
        let response = ash_app_server_protocol::rpc::JsonRpcSuccess::new(
            ash_app_server_protocol::rpc::JsonRpcId::Number(9),
            Reply::Shared(follower),
        );
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            json!({"jsonrpc":"2.0","id":9,"result":1})
        );
        drop(producer);
    }
    let late = late.unwrap();
    assert!(reads.read(&late, &slots(), async || Err(())).await.is_err());
    assert_eq!(
        reads
            .read(&late, &slots(), async || Ok::<_, ()>(json!(2)))
            .await
            .unwrap()
            .get(),
        "2"
    );
    assert!(!Arc::ptr_eq(&reads.join(), &late));
}

#[tokio::test]
async fn shared_reader_gives_up_its_permit_until_the_result_is_ready() {
    let reads = ConfigReads::default();
    let batch = reads.join();
    let lane = Arc::new(Semaphore::new(2));
    let first = ReadSlots::new(&lane);
    let second = ReadSlots::new(&lane);
    let (send, receive) = tokio::sync::oneshot::channel();
    let mut producer = std::pin::pin!(reads.read(&batch, &first, async || receive.await));
    let mut follower = std::pin::pin!(reads.read(&batch, &second, async || Err(())));
    assert!(futures::poll!(&mut producer).is_pending());
    assert!(futures::poll!(&mut follower).is_pending());
    let other = lane
        .try_acquire()
        .expect("the follower must release its slot");
    let value = json!("x".repeat(INLINE_CONFIG_BYTES));
    send.send(value).unwrap();
    let encoded = producer.await.unwrap();
    assert!(encoded.get().len() > INLINE_CONFIG_BYTES);
    assert!(futures::poll!(&mut follower).is_pending());
    drop(other);
    assert!(std::ptr::eq(encoded, follower.await.unwrap()));
    assert_eq!(lane.available_permits(), 0);
}

#[tokio::test]
async fn config_waiters_retry_when_the_producer_is_dropped() {
    let reads = ConfigReads::default();
    let lane = Arc::new(Semaphore::new(2));
    let busy = lane.try_acquire_many(2).unwrap();
    let leader = reads.join();
    let queued = reads.join();
    let delivery = ReadSlots::new(&lane);
    let mut follower =
        std::pin::pin!(reads.read(&queued, &delivery, async || Ok::<_, ()>(json!(3))));
    {
        let producer = ReadSlots::new(&lane);
        let mut load = std::pin::pin!(reads.read(&leader, &producer, async || {
            std::future::pending::<Result<Value, ()>>().await
        }));
        assert!(futures::poll!(&mut load).is_pending());
        assert!(Arc::ptr_eq(&leader, &reads.join()));
        drop(busy);
        assert!(futures::poll!(&mut load).is_pending());
        assert!(!Arc::ptr_eq(&leader, &reads.join()));
        assert!(futures::poll!(&mut follower).is_pending());
        // Only the producer consumes a permit while its result is pending.
        assert_eq!(lane.available_permits(), 1);
    }
    assert_eq!(lane.available_permits(), 2);
    assert_eq!(follower.await.unwrap().get(), "3");
}

#[test]
fn abandoned_reads_and_late_completions_do_not_own_the_next_batch() {
    let reads = ConfigReads::default();
    let batch = reads.join();
    let abandoned = Arc::downgrade(&batch);
    drop(batch);
    assert!(abandoned.upgrade().is_none());
    let first = reads.join();
    let concurrent = reads.join();
    assert!(Arc::ptr_eq(&first, &concurrent));
    reads.detach(&first);
    let later = reads.join();
    assert!(!Arc::ptr_eq(&first, &later));
    reads.detach(&concurrent);
    assert!(Arc::ptr_eq(&later, &reads.join()));
}

#[tokio::test]
async fn queued_lists_only_share_matching_reads_admitted_before_io() {
    let reads = Arc::new(ListReads::default());
    let join = || ReadBatch::List(reads.join());
    let first = join();
    let same = join();
    let other = join();
    let params = json!({"clientId":"native", "accountIds":["a"]});
    let mut late = None;
    let result = reads
        .read(Some(&first), &params, async || {
            late = Some(join());
            Ok::<_, ()>(json!(1))
        })
        .await;
    assert_eq!(result, Ok(json!(1)));
    assert_eq!(
        reads
            .read(
                Some(&other),
                &json!({"clientId":"native","accountIds":["b"]}),
                async || Ok::<_, ()>(json!(2))
            )
            .await,
        Ok(json!(2))
    );
    drop(first);
    drop(other);
    assert_eq!(
        reads.read(Some(&same), &params, async || Err(())).await,
        result
    );
    assert_eq!(
        reads
            .read(late.as_ref(), &params, async || Ok::<_, ()>(json!(3)))
            .await,
        Ok(json!(3))
    );
}

#[tokio::test]
async fn aborted_and_failed_list_loads_leave_queued_readers_free_to_retry() {
    let reads = Arc::new(ListReads::default());
    let join = || ReadBatch::List(reads.join());
    let canceled = join();
    let failed = join();
    let next = join();
    let params = json!({});
    {
        let task = reads.read(Some(&canceled), &params, async || {
            std::future::pending::<Result<Value, ()>>().await
        });
        let mut task = std::pin::pin!(task);
        assert!(futures::poll!(&mut task).is_pending());
    }
    assert_eq!(
        reads.read(Some(&failed), &params, async || Err(())).await,
        Err(())
    );
    assert_eq!(
        reads
            .read(Some(&next), &params, async || Ok::<_, ()>(json!(4)))
            .await,
        Ok(json!(4))
    );
}
