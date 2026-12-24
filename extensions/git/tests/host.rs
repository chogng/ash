use ash_external_ext as host;
use external_ext_protocol::ExtensionClientOperation as Operation;
use external_ext_protocol::ExtensionClientResult as ResultValue;
use serde_json::Value;
use serde_json::json;
use std::collections::BTreeMap;
use std::num::NonZeroU64;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

struct Authority(AtomicBool);
struct Lease;
impl host::ActivationLease for Lease {}
impl host::ActivationAuthority for Authority {
    fn authorizes(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
    fn acquire(&self) -> Option<Box<dyn host::ActivationLease>> {
        self.authorizes()
            .then(|| Box::new(Lease) as Box<dyn host::ActivationLease>)
    }
}
struct Client {
    root: PathBuf,
    editor_requests: Mutex<Vec<Value>>,
    editor_document: Mutex<Option<String>>,
    revision: AtomicU64,
    editor_sequence: AtomicU64,
    editor_resources: Mutex<Vec<Value>>,
    binary_comparison: AtomicBool,
    reveal_comparison: AtomicBool,
    conflict_comparison: AtomicBool,
    cancel_protected_commit: AtomicBool,
    cancel_clone_input: AtomicBool,
    configuration: Mutex<Value>,
    configuration_reset: AtomicBool,
    shared_configuration: Mutex<Value>,
    snapshots: Mutex<Vec<Value>>,
    requests: Mutex<Vec<(String, Value)>>,
    status_override: Mutex<Option<Value>>,
}
impl Client {
    fn git(&self, args: &[&str]) -> String {
        let output = std::process::Command::new("git")
            .arg("-C")
            .arg(&self.root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }
    fn status(&self) -> Value {
        if let Some(status) = self.status_override.lock().unwrap().as_ref() {
            return status.clone();
        }
        if self.binary_comparison.load(Ordering::Acquire) {
            return json!({"repositoryId":"root","streamInstanceId":"11111111-1111-4111-8111-111111111111","revision":self.revision.load(Ordering::Relaxed),"historyRevision":1,"path":"","head":{"type":"branch","name":"main","objectId":self.git(&["rev-parse","HEAD"]),"upstream":null},"changes":[{"path":"image.bin","indexStatus":"modified","worktreeStatus":"modified","conflicted":self.conflict_comparison.load(Ordering::Acquire),"submodule":{"isSubmodule":false,"commitChanged":false,"trackedChanges":false,"untrackedChanges":false}}]});
        }
        let head = self.git(&["rev-parse", "HEAD"]);
        let staged = !self.git(&["diff", "--cached", "--name-only"]).is_empty();
        let unstaged = !self.git(&["diff", "--name-only"]).is_empty();
        json!({"repositoryId":"root","streamInstanceId":"11111111-1111-4111-8111-111111111111","revision":self.revision.load(Ordering::Relaxed),"historyRevision":1,"path":"","head":{"type":"branch","name":"main","objectId":head,"upstream":null},"changes":if staged||unstaged {vec![json!({"path":"file.txt","originalPath":null,"indexStatus":if staged {"modified"} else {"unmodified"},"worktreeStatus":if unstaged {"modified"} else {"unmodified"},"conflicted":false,"submodule":{"isSubmodule":false,"commitChanged":false,"trackedChanges":false,"untrackedChanges":false}})]} else {vec![]}})
    }
    fn comparison(&self, path: &Value, comparison: &Value) -> Value {
        if self.binary_comparison.load(Ordering::Acquire) {
            assert_eq!(*path, "image.bin");
            json!({"original":{"kind":"binary","data":"AAEA"},"modified":{"kind":"binary","data":"AAIA"}})
        } else {
            if path.as_str().is_some_and(|path| path.starts_with("batch/")) {
                return json!({"original":{"kind":"text","text":format!("old {}", path.as_str().unwrap())},"modified":{"kind":"text","text":format!("new {}", path.as_str().unwrap())}});
            }
            assert_eq!(*path, "file.txt");
            let staged = *comparison == "staged";
            let status = self.status();
            let changed = &status["changes"][0][if staged {
                "indexStatus"
            } else {
                "worktreeStatus"
            }];
            if changed == "unmodified" || changed.is_null() {
                json!({"backendError":{"name":"GitOperationFailed","message":"No change in this comparison"}})
            } else {
                let original =
                    self.git(&["show", if staged { "HEAD:file.txt" } else { ":file.txt" }]);
                let modified = if staged {
                    self.git(&["show", ":file.txt"])
                } else {
                    std::fs::read_to_string(self.root.join("file.txt"))
                        .unwrap()
                        .trim()
                        .to_string()
                };
                json!({"original":{"kind":"text","text":original},"modified":{"kind":"text","text":modified}})
            }
        }
    }
    fn request(&self, operation: Operation) -> Result<ResultValue, host::HostFailure> {
        let result = match operation {
            Operation::BackendState {
                after,
                wait_for_change,
                ..
            } => {
                if wait_for_change == Some(true) {
                    // This fixture has no notification producer; model the bounded idle tick.
                    std::thread::sleep(Duration::from_millis(500));
                }
                ResultValue::Value {
                    value: json!({"connection":"ready","sequence":self.editor_sequence.load(Ordering::Acquire),"generation":1,"reset":self.configuration_reset.load(Ordering::Acquire),"editorFoldersChanged":after < self.editor_sequence.load(Ordering::Acquire),"events":[],"folders":[{"id":"workspace","name":"test","uri":url::Url::from_directory_path(&self.root).unwrap().to_string().trim_end_matches('/')} ]}),
                }
            }
            Operation::InspectConfiguration { section, .. } => ResultValue::Configuration {
                value: json!({"userLocalValue":self.configuration.lock().unwrap()[section.strip_prefix("git.").unwrap_or(&section)]}),
            },
            Operation::ResetConfiguration { section, .. } => {
                self.configuration
                    .lock()
                    .unwrap()
                    .as_object_mut()
                    .unwrap()
                    .remove(section.strip_prefix("git.").unwrap_or(&section));
                ResultValue::Done
            }
            Operation::ReadConfiguration { .. } => ResultValue::Configuration {
                value: self.configuration.lock().unwrap().clone(),
            },
            Operation::EditorOperation { payload } => {
                self.editor_requests.lock().unwrap().push(payload.clone());
                ResultValue::Value {
                    value: match payload["method"].as_str() {
                        Some("openEditorResources") => {
                            json!(*self.editor_resources.lock().unwrap())
                        }
                        Some("revealDiff") => json!(self.reveal_comparison.load(Ordering::Acquire)),
                        Some("activeEditor") => {
                            json!({"input":self.editor_document.lock().unwrap().as_ref().map(|uri|json!({"resource":uri})),"selection":null,"version":null,"contents":null})
                        }
                        Some("prepareRepositoryOperation") => json!(true),
                        Some("input") => {
                            if self.cancel_clone_input.swap(false, Ordering::AcqRel) {
                                Value::Null
                            } else {
                                json!("fixture password")
                            }
                        }
                        Some("readEditorDocument") => {
                            json!({"text":"Edited from terminal","dirty":true})
                        }
                        Some("openEditorDocument") => {
                            *self.editor_document.lock().unwrap() =
                                Some(payload["uri"].as_str().unwrap().into());
                            Value::Null
                        }
                        Some("closeEditorDocument") => {
                            *self.editor_document.lock().unwrap() = None;
                            Value::Null
                        }
                        Some("confirm") => json!({"confirmed":true}),
                        Some("open") => Value::Null,
                        _ => panic!("Unexpected editor request {payload}"),
                    },
                }
            }
            Operation::ExecuteCommand { command, arguments } => {
                assert_eq!(command, "github.isBranchProtected");
                assert_eq!(arguments[0], "main");
                assert_eq!(arguments[1][0]["identity"]["provider"], "github");
                ResultValue::Command {
                    value: json!(true),
                    has_value: true,
                }
            }
            Operation::ShowQuickPick { items, .. } => {
                if items.len() == 1 {
                    assert!(matches!(
                        items[0].label.as_str(),
                        "file.txt" | "initial → changed"
                    ));
                } else {
                    assert_eq!(items.len(), 2);
                }
                ResultValue::Selection {
                    index: if items.len() == 2
                        && self.cancel_protected_commit.swap(false, Ordering::AcqRel)
                    {
                        None
                    } else {
                        Some(0)
                    },
                }
            }
            Operation::ShowMessage { .. } => ResultValue::Done,
            Operation::ScmUpdate { providers, .. } => {
                self.snapshots.lock().unwrap().push(json!(providers));
                ResultValue::Done
            }
            Operation::BackendRequest {
                method,
                params,
                progress,
                ..
            } => {
                self.requests
                    .lock()
                    .unwrap()
                    .push((method.clone(), params.clone()));
                let value = match method.as_str() {
                    "readConfig" => self.shared_configuration.lock().unwrap().clone(),
                    "updateConfig" => {
                        let mut shared = self.shared_configuration.lock().unwrap();
                        assert_eq!(params["expectedRevision"], shared["revision"]);
                        shared["git"] = params["git"].clone();
                        shared["gitConfigured"] = json!(true);
                        shared["revision"] = json!(shared["revision"].as_u64().unwrap() + 1);
                        // Match the manifest's updateConfig resultFields grant.
                        json!({"revision":shared["revision"]})
                    }
                    "version" => {
                        json!({"installation":{"kind":"available","version":"git version 2.50.0"}})
                    }
                    "repositories" => {
                        json!({"repositories":[{"id":"root","label":"test","path":"","dirId":"workspace"}]})
                    }
                    "status" => self.status(),
                    "runTransport" => {
                        let cancellable = self.configuration.lock().unwrap()["supportCancellation"]
                            .as_bool()
                            .unwrap_or(false);
                        assert_eq!(
                            progress.is_some(),
                            cancellable && params["operation"]["kind"] != "push",
                            "transport kind: {}",
                            params["operation"]["kind"]
                        );
                        if let Some(progress) = progress {
                            assert!(progress.cancellable);
                        }
                        json!({"status":self.status(),"outcome":{"kind":"completed"}})
                    }
                    "catalog" => {
                        json!({"tags":[],"stashes":[],"remotes":["origin"],"upstreamReadOnly":false,"operation":null})
                    }
                    "graph" => {
                        json!({"commits":[],"references":[],"hasMore":false,"remotes":[{"name":"origin","identity":{"provider":"github","host":"github.com","owner":"synthetic","repository":"fixture"}}]})
                    }
                    "historyRefs" => {
                        json!({"status":self.status(),"references":[{"kind":"localBranch","name":"main","objectId":"abc","current":true},{"kind":"remoteBranch","name":"origin/main","objectId":"abc","current":false},{"kind":"tag","name":"v1","objectId":"abc","current":false}],"branches":[],"remotes":[],"graphRevision":1})
                    }
                    "changesSummary" => {
                        assert!(self.binary_comparison.load(Ordering::Acquire));
                        json!({"files":1,"statistics":{"files":0,"additions":0,"deletions":0}})
                    }
                    "conflictFile" => {
                        assert!(self.conflict_comparison.load(Ordering::Acquire));
                        json!({"stageIds":[null,null,null],"resultObjectId":null,"base":{"kind":"missing"},"current":{"kind":"binary","data":"AAEA"},"incoming":{"kind":"missing"},"result":{"kind":"binary","data":"AAIA"}})
                    }
                    "changeFile" => self.comparison(&params["path"], &params["comparison"]),
                    "changeFiles" => {
                        json!({"files":params["paths"].as_array().unwrap().iter().map(|path| self.comparison(path, &params["comparison"])).collect::<Vec<_>>()})
                    }
                    "stage" => {
                        self.revision.fetch_add(1, Ordering::Relaxed);
                        self.git(&["add", "--", "file.txt"]);
                        json!({"status":self.status()})
                    }
                    "indexDiff" => {
                        assert_eq!(params["path"], "file.txt");
                        json!({"original":"initial\n","modified":"changed\n","hunks":[{"index":0,"oldStart":1,"oldCount":1,"newStart":1,"newCount":1,"preview":"initial → changed"}]})
                    }
                    "editIndex" => {
                        assert_eq!(params["path"], "file.txt");
                        assert_eq!(params["selection"], json!({"kind":"hunk","index":0}));
                        assert_eq!(params["expectedOriginal"], "initial\n");
                        assert_eq!(params["expectedModified"], "changed\n");
                        match params["comparison"].as_str().unwrap() {
                            "unstaged" => self.git(&["add", "--", "file.txt"]),
                            "staged" => self.git(&["reset", "--quiet", "HEAD", "--", "file.txt"]),
                            comparison => panic!("Unexpected comparison {comparison}"),
                        };
                        self.revision.fetch_add(1, Ordering::Relaxed);
                        json!({"status":self.status()})
                    }
                    "unstage" => {
                        self.revision.fetch_add(1, Ordering::Relaxed);
                        self.git(&["reset", "--quiet", "HEAD", "--", "file.txt"]);
                        json!({"status":self.status()})
                    }
                    "commit" => {
                        self.revision.fetch_add(1, Ordering::Relaxed);
                        assert_eq!(params["hooks"], "run");
                        assert_eq!(params["identity"], "configured");
                        let mut arguments =
                            vec!["commit", "-m", params["message"].as_str().unwrap()];
                        if params["mode"] == "amend" {
                            arguments.push("--amend");
                        }
                        self.git(&arguments);
                        json!({"objectId":self.git(&["rev-parse","HEAD"]),"status":self.status()})
                    }
                    _ => panic!("Unexpected backend method {method}: {params}"),
                };
                ResultValue::Value { value }
            }
            other => panic!("Unexpected client operation {other:?}"),
        };
        Ok(result)
    }
}
fn invocation(registration: &str, operation: &str, payload: Value) -> host::ExtensionInvocation {
    host::ExtensionInvocation {
        registration_id: registration.into(),
        operation: operation.into(),
        payload,
        deadline_unix_millis: NonZeroU64::new(
            (SystemTime::now().duration_since(UNIX_EPOCH).unwrap() + Duration::from_secs(10))
                .as_millis() as u64,
        )
        .unwrap(),
    }
}
async fn execute(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    request: host::ExtensionInvocation,
) -> Value {
    supervisor
        .begin_invoke(request)
        .await
        .unwrap()
        .wait_with_client_async(
            || true,
            |operation, _, _| std::future::ready(client.request(operation)),
        )
        .await
        .unwrap()
        .payload
}
fn initialize_git(root: &Path) {
    let run = |args: &[&str]| {
        assert!(
            std::process::Command::new("git")
                .arg("-C")
                .arg(root)
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.name", "Extension Test"]);
    run(&["config", "user.email", "extension@example.test"]);
    std::fs::write(root.join("file.txt"), "initial\n").unwrap();
    run(&["add", "file.txt"]);
    run(&["commit", "-m", "initial"]);
    std::fs::write(root.join("file.txt"), "changed\n").unwrap();
}
fn product_supervisor(root: &Path) -> (host::ExtensionHostSupervisor, Arc<Authority>) {
    let executable = PathBuf::from(env!("CARGO_BIN_EXE_ash-git-extension"));
    let authority = Arc::new(Authority(AtomicBool::new(true)));
    let supervisor = host::ExtensionHostSupervisor::new(
        Arc::new(host::ProductExecutableLauncher::new(executable.clone()).unwrap()),
        host::ExtensionLaunchCommand::new(
            executable,
            Vec::<String>::new(),
            root,
            // Exercise the product launcher's minimal OS environment. Inheriting
            // the test environment masks Windows loopback startup failures.
            BTreeMap::new(),
        )
        .unwrap(),
        host::ExtensionActivationSpec::new(
            host::ActivateParams {
                initialization: None,
                extension_id: "ash.git".into(),
                package: host::PackageBinding {
                    package_id: "ash.git@0.1.0".into(),
                    package_digest: format!("sha256:{}", "a".repeat(64)),
                    entrypoint: "ash-git-extension".into(),
                },
                runtime_api_version: 1,
                activation_events: vec!["onStartupFinished".into()],
                capabilities: vec![
                    host::ExtensionCapability::Command,
                    host::ExtensionCapability::SourceControl,
                    host::ExtensionCapability::TerminalProfileProvider,
                ],
            },
            NonZeroU64::new(1).unwrap(),
            authority.clone(),
        ),
        host::ExtensionHostLimits {
            isolation: host::ProcessIsolationPolicy::AuthorizedProduct,
            ..Default::default()
        },
        host::RestartPolicy::default(),
    )
    .unwrap();
    (supervisor, authority)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn product_git_activates_with_only_its_required_process_environment() {
    let directory = tempfile::tempdir().unwrap();
    let (supervisor, _) = product_supervisor(directory.path());
    let started = supervisor.start().await.unwrap();
    assert!(started.registrations.iter().any(|registration| matches!(
        registration.kind,
        host::RegistrationKind::SourceControl { .. }
    )));
    assert!(started.registrations.iter().any(|registration| matches!(
        registration.kind,
        host::RegistrationKind::TerminalEnvironment {}
    )));
    supervisor.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_command_titles_use_the_activating_windows_language_pack_with_bundled_fallback() {
    let directory = tempfile::tempdir().unwrap();
    let (supervisor, _) = product_supervisor(directory.path());
    let started = supervisor
        .start_with_initialization(Some(external_ext_protocol::ExtensionHostInitialization {
            language: Some("zh-CN".into()),
            localization: Some(external_ext_protocol::ExtensionLocalization {
                uri: "data:application/json,{}".into(),
                package: BTreeMap::from([("git.menu.createBranch".into(), "新版创建分支…".into())]),
                bundle: BTreeMap::new(),
            }),
            workspace_folders: vec![],
            workspace_name: None,
            workspace_file: None,
            configuration_values: json!({}),
            configuration_data: json!({}),
        }))
        .await
        .unwrap();
    let title = |id: &str| {
        started
            .registrations
            .iter()
            .find_map(|registration| match &registration.kind {
                host::RegistrationKind::Command { command, title, .. } if command == id => {
                    Some(title.as_str())
                }
                _ => None,
            })
    };
    assert_eq!(title("git.branch"), Some("新版创建分支…"));
    assert_eq!(title("git.commit"), Some("提交"));
    supervisor.shutdown().await.unwrap();
}

fn git_client(root: &Path) -> Arc<Client> {
    Arc::new(Client {
        root: root.to_path_buf(),
        editor_requests: Mutex::new(Vec::new()),
        editor_document: Mutex::new(None),
        revision: AtomicU64::new(1),
        editor_sequence: AtomicU64::new(0),
        editor_resources: Mutex::new(Vec::new()),
        binary_comparison: AtomicBool::new(false),
        reveal_comparison: AtomicBool::new(false),
        conflict_comparison: AtomicBool::new(false),
        cancel_protected_commit: AtomicBool::new(true),
        cancel_clone_input: AtomicBool::new(false),
        configuration: Mutex::new(
            json!({"useEditorAsCommitInput":false,"enableSmartCommit":false,"suggestSmartCommit":false,"postCommitCommand":"none","autofetch":true,"autofetchPeriod":120}),
        ),
        configuration_reset: AtomicBool::new(false),
        shared_configuration: Mutex::new(
            json!({"revision":1,"gitConfigured":false,"git":{"autofetch":"off","autofetchPeriod":180,"rebaseWhenSync":false}}),
        ),
        snapshots: Mutex::new(Vec::new()),
        requests: Mutex::new(Vec::new()),
        status_override: Mutex::new(None),
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn parent_notification_allows_discovery_to_finish_before_always_is_selected() {
    let directory = tempfile::tempdir().unwrap();
    initialize_git(directory.path());
    let client = git_client(directory.path());
    let (supervisor, _authority) = product_supervisor(directory.path());
    let binding = Arc::clone(&client);
    let (release, pending) = std::sync::mpsc::channel();
    let pending = Mutex::new(pending);
    let (events, received) = std::sync::mpsc::channel();
    let timeout = Duration::from_secs(10);
    supervisor
        .start_with_client(
            None,
            Some(Arc::new(move |_, operation, _, _| {
                Box::pin(std::future::ready(match operation {
                    Operation::ShowMessage { items, .. } if !items.is_empty() => {
                        events.send(json!(items)).unwrap();
                        pending.lock().unwrap().recv_timeout(timeout).unwrap();
                        Ok(ResultValue::Selection { index: Some(1) })
                    }
                    Operation::UpdateConfiguration { section, value, .. } => {
                        events.send(json!([section, value])).unwrap();
                        Ok(ResultValue::Done)
                    }
                    Operation::EditorOperation { payload }
                        if payload["method"] == "openWorkspace" =>
                    {
                        events.send(payload).unwrap();
                        Ok(ResultValue::Value { value: Value::Null })
                    }
                    _ => binding.request(operation),
                }))
            })),
        )
        .await
        .unwrap();
    supervisor.begin_invoke(invocation("git.getRepositoryContexts", "execute", json!({"arguments":[]}))).await.unwrap()
        .wait_with_client_async(||true,|operation, _, _| std::future::ready(match operation {
            Operation::BackendRequest { method, .. } if method == "repositories" => Ok(ResultValue::Value {
                value: json!({"repositories":[{"id":"root","label":"test","path":"","dirId":"workspace","parentPath":"/parent"}]}),
            }),
            Operation::EditorOperation { payload } if payload["method"] == "hostFacts" => Ok(ResultValue::Value {
                value: json!({"isSessionsWindow":false}),
            }),
            _ => client.request(operation),
        })).await.unwrap();
    assert_eq!(
        received.recv_timeout(timeout).unwrap(),
        json!(["Open Repository Folder", "Always", "Never"])
    );
    release.send(()).unwrap();
    assert_eq!(
        received.recv_timeout(timeout).unwrap(),
        json!(["git.openRepositoryInParentFolders", "always"])
    );
    assert_eq!(
        received.recv_timeout(timeout).unwrap(),
        json!({"method":"openWorkspace","path":"/parent"})
    );
    supervisor.shutdown().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rust_git_registers_scm_and_commits_through_public_client_without_a_js_host() {
    for language in ["en", "zh-CN"] {
        let directory = tempfile::tempdir().unwrap();
        initialize_git(directory.path());
        let client = git_client(directory.path());
        let (supervisor, authority) = product_supervisor(directory.path());
        let binding = Arc::clone(&client);
        let started = supervisor
            .start_with_client(
                Some(external_ext_protocol::ExtensionHostInitialization {
                    language: Some(language.into()),
                    localization: None,
                    workspace_folders: vec![],
                    workspace_name: None,
                    workspace_file: None,
                    configuration_values: json!({}),
                    configuration_data: json!({}),
                }),
                Some(Arc::new(move |_, operation, _, _| {
                    Box::pin(std::future::ready(binding.request(operation)))
                })),
            )
            .await
            .unwrap();
        assert!(started.registrations.iter().any(|registration| matches!(
            registration.kind,
            host::RegistrationKind::SourceControl { .. }
        )));
        assert!(started.registrations.iter().any(|registration|matches!(&registration.kind,host::RegistrationKind::Command{command,title,..} if command=="git.commit" && title==if language=="zh-CN" {"提交"} else {"Commit"})));
        // A failed Changes initialization must leave the same workspace cursor retryable.
        let failed_initialization = supervisor
            .begin_invoke(invocation("ash.scm", "scm", json!({"method":"initialize"}))).await
            .unwrap()
            .wait_with_client_async(||true,|operation, _, _| std::future::ready((||{{
                if matches!(&operation, Operation::BackendRequest { method, .. } if method == "catalog")
                {
                    return Ok(ResultValue::Value {
                        value: json!({"backendError":{"name":"GitOperationFailed","message":"Synthetic discovery catalog failure"}}),
                    });
                }
                client.request(operation)
            }})())).await;
        assert!(
            failed_initialization
                .unwrap_err()
                .to_string()
                .contains("Synthetic discovery catalog failure")
        );
        assert!(client.snapshots.lock().unwrap().is_empty());

        let cold_contexts = execute(
            &supervisor,
            &client,
            invocation(
                "git.getRepositoryContexts",
                "execute",
                json!({"arguments":[]}),
            ),
        )
        .await;
        assert_eq!(cold_contexts[0]["id"], "root");
        // An editor in another subdirectory is still inside the known repository.
        // The command crosses the host cursor without rescanning or rereading its catalog.
        *client.editor_resources.lock().unwrap() = vec![json!(
            url::Url::from_file_path(client.root.join("src/another/file.ts"))
                .unwrap()
                .to_string()
        )];
        client.editor_sequence.store(1, Ordering::Release);
        client.editor_requests.lock().unwrap().clear();
        client.requests.lock().unwrap().clear();
        let contexts = execute(
            &supervisor,
            &client,
            invocation(
                "git.getRepositoryContexts",
                "execute",
                json!({"arguments":[]}),
            ),
        )
        .await;
        assert_eq!(contexts[0]["id"], "root");
        assert_eq!(
            client
                .editor_requests
                .lock()
                .unwrap()
                .iter()
                .filter(|request| request["method"] == "openEditorResources")
                .count(),
            1
        );

        assert!(
            !client
                .requests
                .lock()
                .unwrap()
                .iter()
                .any(|(method, _)| matches!(method.as_str(), "repositories" | "catalog"))
        );

        execute(
            &supervisor,
            &client,
            invocation("ash.scm", "scm", json!({"method":"initialize"})),
        )
        .await;
        verify_sync_confirmation(&supervisor, &client, language).await;
        // Both public refresh entries must publish busy state before reading disk.
        // Holding the status response here makes progress observable without timing Git.
        for (request, fail) in [
            (
                invocation("git.refresh", "execute", json!({"arguments":["root"]})),
                false,
            ),
            (
                invocation(
                    "ash.scm",
                    "scm",
                    json!({"method":"refresh","providerId":"root"}),
                ),
                false,
            ),
            (
                invocation("git.refresh", "execute", json!({"arguments":["root"]})),
                true,
            ),
        ] {
            client.snapshots.lock().unwrap().clear();
            client.requests.lock().unwrap().clear();
            let mut reads = 0;
            let result = supervisor
                .begin_invoke(request).await
                .unwrap()
                .wait_with_client_async(||true,|operation, _, _| std::future::ready((||{{
                    if matches!(&operation, Operation::BackendRequest { method, .. } if method == "status")
                    {
                        reads += 1;
                        let deadline = std::time::Instant::now() + Duration::from_secs(5);
                        loop {
                            if client
                                .snapshots
                                .lock()
                                .unwrap()
                                .last()
                                .is_some_and(|providers| providers[0]["isBusy"] == true)
                            {
                                break;
                            }
                            assert!(
                                std::time::Instant::now() < deadline,
                                "refresh must report busy state while status is pending"
                            );
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        if fail {
                            return Ok(ResultValue::Value {
                                value: json!({"backendError":{"name":"GitOperationFailed","message":"Synthetic refresh failure"}}),
                            });
                        }
                    }
                    client.request(operation)
                }})())).await;
            if fail {
                assert!(
                    result
                        .unwrap_err()
                        .to_string()
                        .contains("Synthetic refresh failure")
                );
            } else {
                result.unwrap();
            }
            assert_eq!(reads, 1, "refresh reads only the selected repository once");
            assert!(
                client
                    .requests
                    .lock()
                    .unwrap()
                    .iter()
                    .all(|(method, _)| method != "repositories"),
                "refresh must not force repository discovery"
            );
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                if client
                    .snapshots
                    .lock()
                    .unwrap()
                    .last()
                    .is_some_and(|providers| providers[0]["isBusy"] == false)
                {
                    break;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "refresh must clear busy state after completing"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        for arguments in [json!([]), json!(["root"])] {
            client.cancel_clone_input.store(true, Ordering::Release);
            assert_eq!(
                execute(
                    &supervisor,
                    &client,
                    invocation("git.clone", "execute", json!({"arguments":arguments})),
                )
                .await,
                Value::Null
            );
            assert_eq!(
                client.editor_requests.lock().unwrap().last().unwrap()["title"],
                if language == "zh-CN" {
                    "克隆仓库"
                } else {
                    "Clone Repository"
                }
            );
        }
        for (command, staged) in [("git.stageHunk", true), ("git.unstageHunk", false)] {
            execute(
                &supervisor,
                &client,
                invocation(command, "execute", json!({"arguments":["root"]})),
            )
            .await;
            assert_eq!(
                client.git(&["diff", "--cached", "--name-only"]) == "file.txt",
                staged
            );
        }
        let status_reads = || {
            client
                .requests
                .lock()
                .unwrap()
                .iter()
                .filter(|(method, _)| method == "status")
                .count()
        };
        let before_stage = status_reads();
        execute(
            &supervisor,
            &client,
            invocation(
                "git.stageAll",
                "execute",
                json!({"arguments":["root"],"activeEditor":null}),
            ),
        )
        .await;
        assert_eq!(client.git(&["diff", "--cached", "--name-only"]), "file.txt");
        assert_eq!(status_reads(), before_stage);
        // Moving a displayed file between groups uses watched state and each
        // mutation's returned status, without serial status round trips first.
        for (action, staged) in [
            ("unstage:staged:file.txt", false),
            ("stage:changes:file.txt", true),
        ] {
            execute(
                &supervisor,
                &client,
                invocation(
                    "ash.scm",
                    "scm",
                    json!({"method":"action","providerId":"root","actionId":action}),
                ),
            )
            .await;
            assert_eq!(
                client.git(&["diff", "--cached", "--name-only"]) == "file.txt",
                staged
            );
            assert_eq!(status_reads(), before_stage);
        }
        assert!(
            client
                .configuration
                .lock()
                .unwrap()
                .get("autofetch")
                .is_none()
        );
        assert!(
            client
                .configuration
                .lock()
                .unwrap()
                .get("autofetchPeriod")
                .is_none()
        );
        let settings = execute(
            &supervisor,
            &client,
            invocation("git.readSettings", "execute", json!({"arguments":[]})),
        )
        .await;
        assert_eq!(
            settings,
            json!({"autoFetch":true,"autoFetchPeriod":120,"rebaseWhenSync":false})
        );
        assert_eq!(
            client.shared_configuration.lock().unwrap()["git"]["autofetch"],
            "default"
        );

        execute(
            &supervisor,
            &client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"setInput","providerId":"root","value":"Rust extension commit","inputRevision":1}),
            ),
        ).await;
        // Cancelling the remotely protected branch prompt keeps HEAD and the staged files.
        execute(
            &supervisor,
            &client,
            invocation(
                "git.commit",
                "execute",
                json!({"arguments":["root"],"activeEditor":null}),
            ),
        )
        .await;
        assert_eq!(client.git(&["log", "-1", "--format=%s"]), "initial");
        assert!(!client.git(&["diff", "--cached", "--name-only"]).is_empty());
        // A rejected hook leaves the staged files and the draft available for retry.
        let mut prompts = 0;
        supervisor
            .begin_invoke(invocation("git.commit", "execute", json!({"arguments":["root"]}))).await
            .unwrap()
            .wait_with_client_async(||true,|operation, _, _| std::future::ready(match operation {
                Operation::BackendRequest { ref method, .. } if method == "commit" => {
                    Ok(ResultValue::Value {
                        value: json!({"backendError":{"name":"GitOperationFailed",
                            "message":"GitOperationFailed: `git commit` failed with exit code Some(1): lint...Passed\nformat...Failed"}}),
                    })
                }
                Operation::EditorOperation { payload } if payload["method"] == "prompt" => {
                    prompts += 1;
                    assert_eq!(payload["message"], "Git: format...Failed");
                    assert_eq!(payload["buttons"].as_array().unwrap().len(), 2);
                    Ok(ResultValue::Value { value: json!({"selection":null}) })
                }
                operation => client.request(operation),
            })).await
            .unwrap();
        assert_eq!(prompts, 1);
        assert_eq!(client.git(&["log", "-1", "--format=%s"]), "initial");
        execute(
            &supervisor,
            &client,
            invocation(
                "git.commit",
                "execute",
                json!({"arguments":["root"],"activeEditor":null}),
            ),
        )
        .await;
        assert_eq!(
            client.git(&["log", "-1", "--format=%s"]),
            "Rust extension commit"
        );
        assert!(client.git(&["status", "--porcelain"]).is_empty());
        // UI publication is coalesced independently of the mutation response. Observe the
        // public snapshot acknowledgement before asserting the settled input and busy state.
        let scm_snapshot = || {
            let snapshot = supervisor.snapshot();
            let scm = snapshot
                .registrations
                .iter()
                .find(|registration| registration.registration_id == "ash.scm")
                .unwrap();
            let host::RegistrationKind::SourceControl { providers, .. } = &scm.kind else {
                panic!("SCM registration missing")
            };
            providers[0].clone()
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let commit_selection = loop {
            let provider = scm_snapshot();
            if provider["input"]["value"] == "" && provider["isBusy"] == false {
                assert_eq!(
                    provider["inputRevision"], 1,
                    "a command acknowledges the client's draft revision"
                );
                break provider["selectionRevision"].as_u64().unwrap();
            }
            assert!(
                std::time::Instant::now() < deadline,
                "commit snapshot did not settle: {provider:?}"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        execute(
            &supervisor,
            &client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"setInput","providerId":"root","value":"Rust extension commit","inputRevision":1}),
            ),
        ).await;
        // Selection marks a snapshot built after the replay, even when publications coalesce.
        execute(
            &supervisor,
            &client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"activate","providerId":"root"}),
            ),
        )
        .await;
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let provider = scm_snapshot();
            if provider["selectionRevision"].as_u64().unwrap() > commit_selection {
                assert_eq!(
                    provider["input"]["value"], "",
                    "a delayed input must not restore the committed draft"
                );
                assert_eq!(provider["inputRevision"], 1);
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the replay was not published"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        let committed_head = client.git(&["rev-parse", "HEAD"]);
        assert_eq!(
            execute(
                &supervisor,
                &client,
                invocation(
                    "ash.scm",
                    "scm",
                    json!({"method":"acceptInput","providerId":"root","value":"Rust extension commit","inputRevision":1}),
                ),
            ).await,
            json!({"result":null,"value":""})
        );
        assert_eq!(client.git(&["rev-parse", "HEAD"]), committed_head);
        let parent = client.git(&["rev-parse", "HEAD^"]);
        execute(
            &supervisor,
            &client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"setInput","providerId":"root","value":"Amended subject\n\nComplete body.","inputRevision":2}),
            ),
        ).await;
        // Smart commit is disabled: a message-only amend must still proceed.
        execute(
            &supervisor,
            &client,
            invocation("git.commitAmend", "execute", json!({"arguments":["root"]})),
        )
        .await;
        assert_eq!(
            client.git(&["log", "-1", "--format=%B"]),
            "Amended subject\n\nComplete body."
        );
        assert_eq!(client.git(&["rev-parse", "HEAD^"]), parent);
        assert!(client.git(&["status", "--porcelain"]).is_empty());
        verify_history_references(&supervisor, &client).await;
        verify_checkout_picker(&supervisor, &client, language).await;
        verify_workspace_comparisons(&supervisor, &client, language).await;
        verify_batched_workspace_comparisons(&supervisor, &client).await;
        verify_binary_comparisons(&supervisor, &client).await;
        client.configuration.lock().unwrap()["openDiffOnClick"] = json!(false);
        for cancellable in [false, true] {
            client.configuration.lock().unwrap()["supportCancellation"] = json!(cancellable);
            // A configuration change resets the client's cursor; editor-only changes do not.
            client.configuration_reset.store(true, Ordering::Release);
            let before = client.requests.lock().unwrap().len();
            execute(
                &supervisor,
                &client,
                invocation("git.fetch", "execute", json!({"arguments":["root"]})),
            )
            .await;
            assert!(
                client.requests.lock().unwrap()[before..]
                    .iter()
                    .any(|(method, _)| method == "runTransport")
            );
            client.configuration_reset.store(false, Ordering::Release);
        }
        client.configuration.lock().unwrap()["supportCancellation"] = json!(false);
        verify_terminal_helpers(&supervisor, &client, directory.path()).await;
        let mut status = client.status();
        status["revision"] = json!(client.revision.fetch_add(1, Ordering::Relaxed) + 1);
        status["integration"] = json!({"operation":"rebase","version":"a".repeat(64)});
        status["changes"] = json!([
            {"path":"staged-link","indexStatus":"typeChanged","worktreeStatus":"unmodified","conflicted":false,
             "submodule":{"isSubmodule":false,"commitChanged":false,"trackedChanges":false,"untrackedChanges":false}},
            {"path":"unstaged-link","indexStatus":"unmodified","worktreeStatus":"typeChanged","conflicted":false,
             "submodule":{"isSubmodule":false,"commitChanged":false,"trackedChanges":false,"untrackedChanges":false}}
        ]);
        *client.status_override.lock().unwrap() = Some(status);
        execute(
            &supervisor,
            &client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"refresh","providerId":"root"}),
            ),
        )
        .await;
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        let provider = loop {
            let provider = client.snapshots.lock().unwrap().last().unwrap()[0].clone();
            if provider["statusMessageVisible"] == true && provider["isBusy"] == false {
                break provider;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "missing Git integration progress"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(
            provider["statusMessage"],
            if language == "zh-CN" {
                "变基进行中 · 0 个文件待解决"
            } else {
                "Rebase in progress · 0 unresolved files"
            }
        );
        let groups = provider["groups"].as_array().unwrap();
        let tooltip = if language == "zh-CN" {
            "类型已更改"
        } else {
            "Type changed"
        };
        let before = client.requests.lock().unwrap().len();
        for (id, path) in [("staged", "staged-link"), ("changes", "unstaged-link")] {
            let group = groups.iter().find(|group| group["id"] == id).unwrap();
            let resources = group["resources"].as_array().unwrap();
            assert_eq!(resources.len(), 1);
            assert_eq!(resources[0]["path"], path);
            assert_eq!(
                resources[0]["decorations"],
                json!({"badge":"T","kind":"typeChanged","tooltip":tooltip})
            );
            execute(
                &supervisor,
                &client,
                invocation(
                    "ash.scm",
                    "scm",
                    json!({"method":"open","providerId":"root","resourceId":resources[0]["id"]}),
                ),
            )
            .await;
            let requests = client.editor_requests.lock().unwrap();
            let opened = requests
                .iter()
                .rev()
                .find(|request| request["method"] == "open")
                .unwrap();
            assert_eq!(
                opened["input"],
                json!({"resource":resources[0]["sourceUri"],"label":path})
            );
        }
        assert!(
            client.requests.lock().unwrap()[before..]
                .iter()
                .all(|(method, _)| method != "changeFile")
        );
        supervisor.shutdown().await.unwrap();
        let reads = client.requests.lock().unwrap().len();
        std::thread::sleep(Duration::from_millis(600));
        assert_eq!(client.requests.lock().unwrap().len(), reads);
        authority.0.store(false, Ordering::Release);
        assert!(supervisor.start().await.is_err());
    }
}

async fn terminal_environment(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
) -> BTreeMap<String, String> {
    let value = execute(
        supervisor,
        client,
        invocation("git.environment", "getTerminalEnvironment", json!({})),
    )
    .await;
    assert_eq!(value["persistent"], false);
    value["map"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            (
                entry[0].as_str().unwrap().into(),
                entry[1]["value"].as_str().unwrap().into(),
            )
        })
        .collect()
}
fn helper(
    root: &Path,
    environment: &BTreeMap<String, String>,
    mode: &str,
    argument: &str,
) -> std::process::Command {
    let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_ash-git-extension"));
    command
        .current_dir(root)
        .envs(environment)
        .args([mode, argument])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    command
}
fn finish_helper(mut child: std::process::Child) -> std::process::Output {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while child.try_wait().unwrap().is_none() {
        if std::time::Instant::now() > deadline {
            child.kill().unwrap();
            let output = child.wait_with_output().unwrap();
            panic!("helper failed to finish: {:?}", output.status);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    child.wait_with_output().unwrap()
}
async fn verify_sync_confirmation(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    language: &str,
) {
    let mut status = client.status();
    status["changes"] = json!([]);
    status["head"]["upstream"] = json!({"name":"origin/main","ahead":1,"behind":0});
    // The foreground request and background watcher must observe the same facts.
    *client.status_override.lock().unwrap() = Some(status.clone());
    let confirmation = if language == "zh-CN" {
        "此操作将从“origin/main”拉取提交并向其推送提交。"
    } else {
        "This action will pull and push commits from and to \"origin/main\"."
    };
    // Seed the public SCM snapshot with an outstanding sync action.
    supervisor
        .begin_invoke(invocation(
            "git.refresh",
            "execute",
            json!({"arguments":["root"]}),
        ))
        .await
        .unwrap()
        .wait_with_client_async(
            || true,
            |operation, _, _| {
                std::future::ready(match operation {
                    Operation::BackendRequest { ref method, .. } if method == "status" => {
                        Ok(ResultValue::Value {
                            value: status.clone(),
                        })
                    }
                    operation => client.request(operation),
                })
            },
        )
        .await
        .unwrap();

    for command in ["git.sync", "git.syncRebase"] {
        for selection in [None, Some(0), Some(1)] {
            let before = wait_for_sync_snapshot(client, false, true);
            let mut prompts = 0;
            let mut transports = Vec::new();
            supervisor
                .begin_invoke(invocation(
                    command,
                    "execute",
                    json!({"arguments":["root"]}),
                ))
                .await
                .unwrap()
                .wait_with_client_async(
                    || true,
                    |operation, _, _| {
                        std::future::ready(match operation {
                            Operation::EditorOperation { payload }
                                if payload["method"] == "prompt" =>
                            {
                                prompts += 1;
                                assert_eq!(payload["message"], confirmation);
                                let preparing = wait_for_sync_snapshot(client, false, false);
                                assert_eq!(
                                    preparing["historyOperationRevision"],
                                    before["historyOperationRevision"]
                                );
                                assert!(
                                    !preparing["actionButton"]["command"]["title"]
                                        .as_str()
                                        .unwrap()
                                        .contains("~spin")
                                );
                                assert_eq!(preparing["statusMessage"], before["statusMessage"]);
                                assert!(
                                    transports.is_empty(),
                                    "confirmation must precede all transport"
                                );
                                Ok(ResultValue::Value {
                                    value: json!({"selection":selection}),
                                })
                            }
                            Operation::BackendRequest { method, params, .. }
                                if method == "runTransport" =>
                            {
                                assert_eq!(prompts, 1);
                                assert!(selection.is_some(), "cancelling must not run transport");
                                let running = wait_for_sync_snapshot(client, true, false);
                                assert_ne!(running["statusMessage"], before["statusMessage"]);
                                assert!(
                                    running["actionButton"]["command"]["title"]
                                        .as_str()
                                        .unwrap()
                                        .contains("~spin")
                                );
                                transports
                                    .push(params["operation"]["kind"].as_str().unwrap().to_owned());
                                Ok(ResultValue::Value {
                                    value: json!({"status":status,"outcome":{"kind":"completed"}}),
                                })
                            }
                            Operation::BackendRequest { ref method, .. } if method == "status" => {
                                Ok(ResultValue::Value {
                                    value: status.clone(),
                                })
                            }
                            Operation::BackendRequest { ref method, .. }
                                if method == "pullPreflight" =>
                            {
                                Ok(ResultValue::Value {
                                    value: json!({"upstreamRewritten":false}),
                                })
                            }
                            Operation::UpdateConfiguration { section, value, .. } => {
                                assert_eq!(selection, Some(1));
                                assert_eq!(section, "git.confirmSync");
                                assert_eq!(value, json!(false));
                                Ok(ResultValue::Done)
                            }
                            operation => client.request(operation),
                        })
                    },
                )
                .await
                .unwrap();
            assert_eq!(prompts, 1);
            assert_eq!(
                transports,
                if selection.is_some() {
                    vec!["pull", "push"]
                } else {
                    vec![]
                }
            );
            let settled = wait_for_sync_snapshot(client, false, true);
            assert_eq!(
                settled["historyOperationRevision"].as_u64().unwrap(),
                before["historyOperationRevision"].as_u64().unwrap()
                    + u64::from(selection.is_some())
            );
        }
    }
    verify_remote_command_feedback(supervisor, client, &status, language).await;
    verify_sync_followup_prompts(supervisor, client, &status, &confirmation).await;
    verify_cancelled_remote_picker(supervisor, client, status).await;
    *client.status_override.lock().unwrap() = None;
}

async fn verify_remote_command_feedback(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    status: &Value,
    language: &str,
) {
    let stderr = "\r\n> husky - pre-pull\r\nerror: From https://example.invalid/fixture\r\nhint: Synthetic transport failure\r\nfatal: Need to specify how to reconcile divergent branches.\r\n";
    let diagnostic = format!(
        "`/usr/bin/git pull --no-edit --tags -- origin refs/heads/main` failed with exit code Some(128): {stderr}"
    );
    for command in ["git.fetchAll", "git.pull", "git.push"] {
        // Exercise both actions and dismissal through the registered command in
        // the real extension process, then prove it recovers after cancellation.
        for (failure, message, summary, selection) in [
            (
                Some("GitOperationFailed"),
                "Synthetic transport failure",
                "Synthetic transport failure",
                Some(0),
            ),
            (
                Some("GitOperationFailed"),
                diagnostic.as_str(),
                "From https://example.invalid/fixture",
                Some(0),
            ),
            (
                Some("GitOperationFailed"),
                diagnostic.as_str(),
                "From https://example.invalid/fixture",
                Some(1),
            ),
            (
                Some("GitOperationFailed"),
                diagnostic.as_str(),
                "From https://example.invalid/fixture",
                None,
            ),
            (
                Some("GitOperationFailed"),
                "`git pull` failed with exit code Some(1): ",
                "`git pull` failed with exit code Some(1):",
                Some(0),
            ),
            (
                Some("RequestCancelled"),
                "Synthetic transport failure",
                "",
                None,
            ),
            (None, "", "", None),
        ] {
            let before = supervisor.snapshot().output_events.len();
            let mut prompts = 0;
            let mut transports = 0;
            let mut documents = 0;
            let result = supervisor
                .begin_invoke(invocation(command, "execute", json!({"arguments":["root"]}))).await
                .unwrap()
                .wait_with_client_async(||true,|operation, _, _| std::future::ready(match operation {
                    Operation::BackendRequest { ref method, .. } if method == "runTransport" => {
                        transports += 1;
                        wait_for_sync_snapshot(client, true, false);
                        Ok(ResultValue::Value {
                            value: match failure {
                                Some(name) => json!({"backendError":{"name":name,"message":format!("{name}: {message}")}}),
                                None => json!({"status":status,"outcome":{"kind":"completed"}}),
                            },
                        })
                    }
                    Operation::BackendRequest { ref method, .. } if method == "pullPreflight" => {
                        Ok(ResultValue::Value { value: json!({"upstreamRewritten":false}) })
                    }
                    Operation::EditorOperation { payload } if payload["method"] == "prompt" => {
                        prompts += 1;
                        assert_eq!(failure, Some("GitOperationFailed"));
                        assert_eq!(payload["title"], "Git");
                        assert_eq!(payload["severity"], "error");
                        assert_eq!(payload["message"], format!("Git: {summary}"));
                        let mut buttons = vec![if language == "zh-CN" { "打开 Git 日志" } else { "Open Git Log" }];
                        if message == diagnostic {
                            buttons.push(if language == "zh-CN" { "显示命令输出" } else { "Show Command Output" });
                        }
                        assert_eq!(payload["buttons"], json!(buttons));
                        let settled = wait_for_sync_snapshot(client, false, true);
                        assert_eq!(settled["statusMessage"], message);
                        Ok(ResultValue::Value { value: json!({"selection":selection}) })
                    }
                    Operation::EditorOperation { payload } if payload["method"] == "open" => {
                        documents += 1;
                        assert_eq!(selection, Some(1));
                        let input = &payload["input"];
                        assert!(input["resource"].as_str().unwrap().starts_with("git-output:/git-error-"));
                        assert_eq!(input["initialText"], format!("> /usr/bin/git pull --no-edit --tags -- origin refs/heads/main\n{stderr}"));
                        assert_eq!(input["label"], if language == "zh-CN" { "Git 命令输出" } else { "Git Command Output" });
                        assert_eq!(input["languageId"], "plaintext");
                        assert_eq!(input["readOnly"], true);
                        assert_eq!(payload["options"]["pinned"], true);
                        Ok(ResultValue::Value { value: Value::Null })
                    }
                    operation => client.request(operation),
                })).await
                .unwrap();
            assert_eq!(transports, 1, "{command}, {failure:?}");
            let failed = failure == Some("GitOperationFailed");
            assert_eq!(prompts, usize::from(failed), "{command}, {failure:?}");
            assert_eq!(documents, usize::from(failed && selection == Some(1)));
            if failure.is_some() {
                assert_eq!(
                    result.payload,
                    Value::Null,
                    "handled errors must not reach a second UI error handler"
                );
            }
            let output = supervisor.snapshot().output_events;
            assert_eq!(
                output[before..]
                    .iter()
                    .filter(|event| matches!(
                        event.event.operation,
                        host::HostOutputOperation::Show { .. }
                    ))
                    .count(),
                usize::from(failed && selection == Some(0))
            );
            if failed {
                assert!(output[before..].iter().any(|event| matches!(&event.event.operation,
                    host::HostOutputOperation::Append { text, .. } if text.contains(command) && text.contains(message))));
            }
            wait_for_sync_snapshot(client, false, true);
        }
    }
}

async fn verify_cancelled_remote_picker(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    mut status: Value,
) {
    status["head"]["upstream"] = Value::Null;
    *client.status_override.lock().unwrap() = Some(status);
    execute(
        supervisor,
        client,
        invocation("git.refresh", "execute", json!({"arguments":["root"]})),
    )
    .await;
    for command in ["git.fetch", "git.publish", "git.sync", "git.syncRebase"] {
        let before = wait_for_sync_snapshot(client, false, true);
        let mut pickers = 0;
        let request = invocation(command, "execute", json!({"arguments":["root"]}));
        supervisor
            .begin_invoke(request)
            .await
            .unwrap()
            .wait_with_client_async(
                || true,
                |operation, _, _| {
                    std::future::ready(match operation {
                        Operation::BackendRequest { ref method, .. } if method == "catalog" => {
                            Ok(ResultValue::Value {
                                value: json!({"tags":[],"stashes":[],"remotes":["one","two"],
                            "upstreamReadOnly":false,"operation":null}),
                            })
                        }
                        Operation::ShowQuickPick { .. } => {
                            pickers += 1;
                            let waiting = wait_for_sync_snapshot(client, false, false);
                            assert_eq!(
                                waiting["historyOperationRevision"],
                                before["historyOperationRevision"]
                            );
                            Ok(ResultValue::Selection { index: None })
                        }
                        Operation::BackendRequest { ref method, .. }
                            if matches!(method.as_str(), "runTransport" | "executeCommand") =>
                        {
                            panic!("Cancelled remote picker must not execute {command}: {method}")
                        }
                        operation => client.request(operation),
                    })
                },
            )
            .await
            .unwrap();
        assert_eq!(pickers, 1);
        let settled = wait_for_sync_snapshot(client, false, true);
        assert_eq!(
            settled["historyOperationRevision"],
            before["historyOperationRevision"]
        );
    }
}

async fn verify_sync_followup_prompts(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    status: &Value,
    confirmation: &str,
) {
    #[derive(Clone, Copy, Debug)]
    enum Scenario {
        Rewritten { fetch_first: bool },
        TagConflict,
        Failure,
        Cancelled,
        ReadOnly,
        NoConfirmation,
    }
    let saved_configuration = client.configuration.lock().unwrap().clone();
    let idle_message = wait_for_sync_snapshot(client, false, true)["statusMessage"].clone();
    for scenario in [
        Scenario::Rewritten { fetch_first: false },
        Scenario::Rewritten { fetch_first: true },
        Scenario::TagConflict,
        Scenario::Failure,
        Scenario::Cancelled,
        Scenario::ReadOnly,
        Scenario::NoConfirmation,
    ] {
        for selection in [None, Some(0)] {
            {
                let mut configuration = client.configuration.lock().unwrap();
                configuration["fetchOnPull"] = json!(matches!(
                    scenario,
                    Scenario::Rewritten { fetch_first: true }
                ));
                configuration["confirmSync"] = json!(!matches!(scenario, Scenario::NoConfirmation));
            }
            client.configuration_reset.store(true, Ordering::Release);
            // Re-read scoped policy and restore the synthetic upstream between cases.
            supervisor
                .begin_invoke(invocation(
                    "git.refresh",
                    "execute",
                    json!({"arguments":["root"]}),
                ))
                .await
                .unwrap()
                .wait_with_client_async(
                    || true,
                    |operation, _, _| {
                        std::future::ready(match operation {
                            Operation::BackendRequest { ref method, .. } if method == "status" => {
                                Ok(ResultValue::Value {
                                    value: status.clone(),
                                })
                            }
                            operation => client.request(operation),
                        })
                    },
                )
                .await
                .unwrap();
            client.configuration_reset.store(false, Ordering::Release);
            let before = wait_for_sync_snapshot(client, false, true);
            let mut transports = Vec::new();
            let mut followups = 0;
            let mut confirmations = 0;
            let request = invocation("git.sync", "execute", json!({"arguments":["root"]}));
            let result = supervisor.begin_invoke(request).await
                .unwrap().wait_with_client_async(||true,|operation, _, _| std::future::ready((||{match operation {
                    Operation::EditorOperation { payload } if payload["method"] == "prompt" => {
                        if payload["severity"] == "error" && matches!(scenario, Scenario::Failure) {
                            assert!(payload["message"].as_str().unwrap().contains("Synthetic transport failure"));
                            wait_for_sync_snapshot(client, false, true);
                            return Ok(ResultValue::Value { value: json!({"selection":null}) });
                        }
                        let waiting = wait_for_sync_snapshot(client, false, false);
                        assert_eq!(
                            waiting["historyOperationRevision"],
                            before["historyOperationRevision"]
                        );
                        assert_eq!(waiting["statusMessage"], idle_message, "{scenario:?}");
                        assert!(!waiting["actionButton"]["command"]["title"]
                            .as_str().unwrap().contains("~spin"));
                        let choice = if payload["message"] == confirmation {
                            confirmations += 1;
                            assert!(transports.is_empty());
                            Some(0)
                        } else {
                            followups += 1;
                            match scenario {
                                Scenario::Rewritten { fetch_first } => {
                                    assert_eq!(transports, if fetch_first { vec!["fetch"] } else { vec![] });
                                }
                                Scenario::TagConflict => assert_eq!(transports, vec!["pull"]),
                                Scenario::Failure | Scenario::Cancelled | Scenario::ReadOnly | Scenario::NoConfirmation => {
                                    panic!("Unexpected follow-up prompt: {scenario:?}")
                                }
                            }
                            selection
                        };
                        Ok(ResultValue::Value {
                            value: json!({"selection":choice}),
                        })
                    }
                    Operation::BackendRequest { method, params, .. } if method == "runTransport" => {
                        let running = wait_for_sync_snapshot(client, true, false);
                        assert_eq!(
                            running["historyOperationRevision"],
                            before["historyOperationRevision"]
                        );
                        let kind = params["operation"]["kind"].as_str().unwrap();
                        transports.push(kind.to_owned());
                        let value = match scenario {
                            Scenario::Failure | Scenario::Cancelled => json!({"backendError":{
                                "name":if matches!(scenario, Scenario::Cancelled) { "RequestCancelled" } else { "GitOperationFailed" },
                                "message":"Synthetic transport failure"}}),
                            Scenario::TagConflict if transports.len() == 1 => {
                                json!({"status":status,"outcome":{"kind":"tagConflict","tags":["v1"]}})
                            }
                            Scenario::Rewritten { .. } | Scenario::TagConflict
                                | Scenario::ReadOnly | Scenario::NoConfirmation => {
                                json!({"status":status,"outcome":{"kind":"completed"}})
                            }
                        };
                        Ok(ResultValue::Value { value })
                    }
                    Operation::BackendRequest { ref method, .. } if method == "status" => {
                        Ok(ResultValue::Value {
                            value: status.clone(),
                        })
                    }
                    Operation::BackendRequest { ref method, .. } if method == "catalog" => {
                        Ok(ResultValue::Value {
                            value: json!({"tags":[],"stashes":[],"remotes":["origin"],
                                "upstreamReadOnly":matches!(scenario,Scenario::ReadOnly),"operation":null}),
                        })
                    }
                    Operation::BackendRequest { ref method, .. } if method == "pullPreflight" => {
                        Ok(ResultValue::Value {
                            value: json!({"upstreamRewritten":matches!(scenario, Scenario::Rewritten { .. })}),
                        })
                    }
                    Operation::UpdateConfiguration { section, .. } => {
                        assert_eq!(selection, Some(0));
                        assert!(matches!(section.as_str(), "git.ignoreRebaseWarning" | "git.replaceTagsWhenPull"));
                        Ok(ResultValue::Done)
                    }
                    operation => client.request(operation),
                }})())).await;
            result.unwrap();
            assert_eq!(
                confirmations,
                usize::from(!matches!(
                    scenario,
                    Scenario::ReadOnly | Scenario::NoConfirmation
                ))
            );
            assert_eq!(
                followups,
                usize::from(matches!(
                    scenario,
                    Scenario::Rewritten { .. } | Scenario::TagConflict
                ))
            );
            let expected = match scenario {
                Scenario::Rewritten { fetch_first } => {
                    let mut expected = if fetch_first { vec!["fetch"] } else { vec![] };
                    if selection.is_some() {
                        expected.extend(["pull", "push"]);
                    }
                    expected
                }
                Scenario::TagConflict => {
                    if selection.is_some() {
                        vec!["pull", "pull", "push"]
                    } else {
                        vec!["pull"]
                    }
                }
                Scenario::Failure | Scenario::Cancelled | Scenario::ReadOnly => vec!["pull"],
                Scenario::NoConfirmation => vec!["pull", "push"],
            };
            assert_eq!(
                transports, expected,
                "{scenario:?}, selection={selection:?}"
            );
            let settled = wait_for_sync_snapshot(client, false, true);
            assert_eq!(
                settled["historyOperationRevision"].as_u64().unwrap(),
                before["historyOperationRevision"].as_u64().unwrap()
                    + u64::from(!transports.is_empty())
            );
        }
    }
    *client.configuration.lock().unwrap() = saved_configuration;
    client.configuration_reset.store(true, Ordering::Release);
    execute(
        supervisor,
        client,
        invocation("git.refresh", "execute", json!({"arguments":["root"]})),
    )
    .await;
    client.configuration_reset.store(false, Ordering::Release);
}

#[track_caller]
fn wait_for_sync_snapshot(client: &Client, progress: bool, enabled: bool) -> Value {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(providers) = client.snapshots.lock().unwrap().last() {
            let provider = &providers[0];
            if provider["isBusy"] == progress && provider["actionButton"]["enabled"] == enabled {
                let sync = provider["statusBarCommands"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|command| command["id"] == "ash.status.git.sync")
                    .unwrap();
                if sync["showProgress"] == progress {
                    return provider.clone();
                }
            }
        }
        assert!(
            std::time::Instant::now() < deadline,
            "expected sync progress={progress}, action enabled={enabled}; latest={:?}",
            client.snapshots.lock().unwrap().last()
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

async fn verify_terminal_helpers(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    root: &Path,
) {
    client.configuration.lock().unwrap()["githubAuthentication"] = json!(false);
    let environment = terminal_environment(supervisor, client).await;
    assert!(environment.contains_key("GIT_ASKPASS"));
    assert!(!environment.contains_key("GIT_EDITOR"));
    let result = finish_helper(
        helper(
            root,
            &environment,
            "--askpass",
            "Password for 'https://example.test': ",
        )
        .spawn()
        .unwrap(),
    );
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(result.stdout, b"fixture password\n");
    let mut forged = environment.clone();
    forged.insert("ASH_GIT_BRIDGE_TOKEN".into(), "0".repeat(64));
    let inputs = client
        .editor_requests
        .lock()
        .unwrap()
        .iter()
        .filter(|request| request["method"] == "input")
        .count();
    assert!(
        !finish_helper(
            helper(root, &forged, "--askpass", "Password: ")
                .spawn()
                .unwrap()
        )
        .status
        .success()
    );
    // Background publication may inspect the active editor while the helper runs. The
    // security boundary is that a forged token never opens an authentication input.
    assert_eq!(
        client
            .editor_requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request["method"] == "input")
            .count(),
        inputs
    );

    client.configuration.lock().unwrap()["terminalAuthentication"] = json!(false);
    assert!(
        !terminal_environment(supervisor, client)
            .await
            .contains_key("GIT_ASKPASS")
    );
    assert!(
        !finish_helper(
            helper(root, &environment, "--askpass", "Password: ")
                .spawn()
                .unwrap()
        )
        .status
        .success()
    );
    client.configuration.lock().unwrap()["terminalGitEditor"] = json!(true);
    let environment = terminal_environment(supervisor, client).await;
    assert!(environment.contains_key("GIT_EDITOR"));
    assert!(!environment.contains_key("GIT_ASKPASS"));
    let message = root.join(".git/COMMIT_EDITMSG");
    for (command, expected, success) in [
        ("git.finishTerminalEdit", "Edited from terminal", true),
        ("git.cancelTerminalEdit", "Original message", false),
    ] {
        std::fs::write(&message, "Original message").unwrap();
        let mut child = helper(root, &environment, "--editor", message.to_str().unwrap())
            .spawn()
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while client.editor_document.lock().unwrap().is_none() {
            if child.try_wait().unwrap().is_some() || std::time::Instant::now() >= deadline {
                let _ = child.kill();
                let output = child.wait_with_output().unwrap();
                panic!(
                    "terminal editor {command} did not open: {}; extension: {:?}; recent client requests: {:?}",
                    String::from_utf8_lossy(&output.stderr),
                    supervisor.snapshot().stderr,
                    client
                        .editor_requests
                        .lock()
                        .unwrap()
                        .iter()
                        .rev()
                        .take(5)
                        .collect::<Vec<_>>()
                );
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        execute(
            supervisor,
            client,
            invocation(command, "execute", json!({"arguments":[]})),
        )
        .await;
        assert_eq!(finish_helper(child).status.success(), success);
        assert_eq!(std::fs::read_to_string(&message).unwrap(), expected);
    }
    client.configuration.lock().unwrap()["enabled"] = json!(false);
    assert!(terminal_environment(supervisor, client).await.is_empty());
}

async fn verify_checkout_picker(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    language: &str,
) {
    for (show_details, with_metadata) in [(true, true), (false, true), (true, false)] {
        client.configuration.lock().unwrap()["showReferenceDetails"] = json!(show_details);
        client.configuration.lock().unwrap()["commitShortHashLength"] = json!(9);
        client.configuration_reset.store(true, Ordering::Release);
        let mut shown = false;
        let result = supervisor
            .begin_invoke(invocation(
                "git.switchBranch",
                "execute",
                json!({"arguments":["root"]}),
            )).await
            .unwrap()
            .wait_with_client_async(||true,|operation, _, _| std::future::ready((||{match operation {
                Operation::BackendRequest { ref method, .. } if method == "historyRefs" => {
                    let ResultValue::Value { mut value } = client.request(operation)? else {
                        panic!("Expected reference response");
                    };
                    for reference in value["references"].as_array_mut().unwrap() {
                        reference["objectId"] = json!("0123456789abcdef");
                        if with_metadata {
                            reference["commitDetails"] = json!({
                                "authorName":"Author $(cloud)",
                                "timestampSeconds":SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() - 7320,
                                "subject":if reference["kind"] == "tag" { "" } else { "Commit $(git-branch) subject" }
                            });
                        }
                    }
                    value["references"].as_array_mut().unwrap().push(json!({
                        "kind":"localBranch","name":"topic/$(cloud)","objectId":"0123456789abcdef","current":false
                    }));
                    value["branches"] = json!([
                        {"name":"main","objectId":"0123456789abcdef","current":true,"upstream":"origin/main","checkedOutElsewhere":false},
                        {"name":"topic/$(cloud)","objectId":"0123456789abcdef","current":false,"upstream":null,"checkedOutElsewhere":true}
                    ]);
                    Ok(ResultValue::Value { value })
                }
                Operation::ShowQuickPick { items, placeholder } => {
                    shown = true;
                    let chinese = language == "zh-CN";
                    assert_eq!(
                        placeholder,
                        if chinese {
                            "选择要检出的分支或标签"
                        } else {
                            "Select a branch or tag to checkout"
                        }
                    );
                    assert_eq!(
                        items[..3].iter().map(|item| item.label.as_str()).collect::<Vec<_>>(),
                        if chinese {
                            ["$(add) 创建新分支...", "$(add) 从指定引用创建新分支...", "$(debug-disconnect) 以分离 HEAD 模式检出..."]
                        } else {
                            ["$(add) Create new branch...", "$(add) Create new branch from...", "$(debug-disconnect) Checkout detached..."]
                        }
                    );
                    assert!(items[..3].iter().all(|item| item.always_show == Some(true)));
                    let items = &items[3..];
                    assert_eq!(
                        items.iter().map(|item| item.label.as_str()).collect::<Vec<_>>(),
                        ["$(git-branch) main", "$(git-branch) topic/\\$(cloud)", "$(cloud) origin/main", "$(tag) v1"]
                    );
                    assert_eq!(
                        items.iter().filter_map(|item| item.separator.as_deref()).collect::<Vec<_>>(),
                        if chinese { ["分支", "远程分支", "标签"] } else { ["branches", "remote branches", "tags"] }
                    );
                    let current = if chinese { "当前分支" } else { "Current" };
                    assert_eq!(
                        items.iter().map(|item| item.description.clone()).collect::<Vec<_>>(),
                        if show_details && with_metadata {
                            vec![
                                Some(format!("{current} · {}", if chinese { "2 小时前" } else { "2 hours ago" })),
                                Some("012345678".into()),
                                Some(if chinese { "2 小时前" } else { "2 hours ago" }.into()),
                                Some(if chinese { "2 小时前" } else { "2 hours ago" }.into()),
                            ]
                        } else {
                            vec![
                                Some(format!("{current} · 012345678")),
                                Some("012345678".into()),
                                Some(if chinese { "远程分支位于 012345678" } else { "Remote branch at 012345678" }.into()),
                                Some(if chinese { "标签位于 012345678" } else { "Tag at 012345678" }.into()),
                            ]
                        }
                    );
                    for index in [0, 2] {
                        assert_eq!(items[index].detail.as_deref(), (show_details && with_metadata).then_some("Author \\$(cloud) · 012345678 · Commit \\$(git-branch) subject"));
                    }
                    assert!(items[3].detail.is_none(), "An empty commit subject must not produce an empty metadata line");
                    assert!(items[1].detail.as_ref().is_some_and(|detail| !detail.is_empty()));
                    // Cancel through the real SDK response; no decorated label reaches Git.
                    Ok(ResultValue::Selection { index: None })
                }
                operation => client.request(operation),
            }})())).await
            .unwrap();
        assert!(shown);
        assert_eq!(result.payload, Value::Null);
    }
    let mut configuration = client.configuration.lock().unwrap();
    configuration
        .as_object_mut()
        .unwrap()
        .remove("showReferenceDetails");
    configuration
        .as_object_mut()
        .unwrap()
        .remove("commitShortHashLength");
    drop(configuration);
    client.configuration_reset.store(true, Ordering::Release);

    for action in 0..3 {
        let mut choices = 0;
        let mut named = false;
        let result = supervisor
            .begin_invoke(invocation(
                "git.switchBranch",
                "execute",
                json!({"arguments":["root"]}),
            ))
            .await
            .unwrap()
            .wait_with_client_async(
                || true,
                |operation, _, _| {
                    std::future::ready((|| match operation {
                        Operation::ShowQuickPick { items, .. } => {
                            choices += 1;
                            if choices == 1 {
                                return Ok(ResultValue::Selection {
                                    index: Some(action),
                                });
                            }
                            assert!(
                                items.iter().all(|item| item.always_show != Some(true)),
                                "Nested reference selection must not repeat the creation actions"
                            );
                            if action == 2 {
                                assert!(
                                    items.iter().all(|item| !item.label.starts_with("$(tag)")),
                                    "Detached checkout offers branches"
                                );
                            } else {
                                assert!(
                                    items.iter().any(|item| item.label == "$(tag) v1"),
                                    "A tag can be the start of a new branch"
                                );
                            }
                            Ok(ResultValue::Selection { index: None })
                        }
                        Operation::EditorOperation { ref payload }
                            if payload["method"] == "input" =>
                        {
                            named = true;
                            Ok(ResultValue::Value { value: Value::Null })
                        }
                        Operation::BackendRequest { ref method, .. }
                            if matches!(
                                method.as_str(),
                                "createBranch" | "executeCommand" | "switchBranch"
                            ) =>
                        {
                            panic!(
                                "Cancelled checkout action must not mutate the repository: {method}"
                            )
                        }
                        operation => client.request(operation),
                    })())
                },
            )
            .await
            .unwrap();
        assert_eq!(choices, if action == 0 { 1 } else { 2 });
        assert_eq!(named, action == 0);
        assert_eq!(
            result.payload,
            if action == 0 {
                json!(false)
            } else {
                Value::Null
            }
        );
    }
}

async fn verify_history_references(supervisor: &host::ExtensionHostSupervisor, client: &Client) {
    client.requests.lock().unwrap().clear();
    execute(
        supervisor,
        client,
        invocation(
            "ash.scm",
            "scm",
            json!({"method":"history","providerId":"root","methodName":"refresh","arguments":[]}),
        ),
    )
    .await;
    let requests = client.requests.lock().unwrap().clone();
    assert!(requests.iter().any(|(method, _)| method == "historyRefs"));
    assert!(requests.iter().all(|(method, _)| method != "status"));
    let references = execute(
        supervisor,
        client,
        invocation(
            "ash.scm",
            "scm",
            json!({"method":"history","providerId":"root","methodName":"provideHistoryItemRefs","arguments":[]}),
        ),
    ).await;
    let ids: Vec<_> = references
        .as_array()
        .unwrap()
        .iter()
        .map(|reference| reference["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        ids,
        [
            "refs/heads/main",
            "refs/remotes/origin/main",
            "refs/tags/v1"
        ]
    );
    let filtered = execute(
        supervisor,
        client,
        invocation(
            "ash.scm",
            "scm",
            json!({"method":"history","providerId":"root","methodName":"provideHistoryItemRefs","arguments":[["refs/tags/v1"]]}),
        ),
    ).await;
    assert_eq!(filtered.as_array().unwrap().len(), 1);
    assert_eq!(filtered[0]["id"], "refs/tags/v1");
}

async fn verify_workspace_comparisons(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
    language: &str,
) {
    let original = client.git(&["show", "HEAD:file.txt"]);
    for (stage, modify_again, expected) in [
        (false, false, "workspace only"),
        (true, false, "workspace only"),
        (true, true, "working after index"),
    ] {
        client.git(&["reset", "--hard", "HEAD"]);
        std::fs::write(client.root.join("file.txt"), "workspace only\n").unwrap();
        if stage {
            client.git(&["add", "file.txt"]);
        }
        if modify_again {
            std::fs::write(client.root.join("file.txt"), "working after index\n").unwrap();
        }
        client.revision.fetch_add(1, Ordering::Relaxed);
        execute(
            supervisor,
            client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"refresh","providerId":"root"}),
            ),
        )
        .await;
        for group in ["changes", "staged"] {
            if (group == "changes" && stage && !modify_again) || (group == "staged" && !stage) {
                continue;
            }
            execute(
                supervisor,
                client,
                invocation(
                    "ash.scm",
                    "scm",
                    json!({"method":"open","providerId":"root","resourceId":format!("{group}:file.txt")}),
                ),
            ).await;
            let requests = client.editor_requests.lock().unwrap();
            let input = &requests
                .iter()
                .rev()
                .find(|request| request["method"] == "open")
                .unwrap()["input"];
            let resource = url::Url::from_file_path(client.root.join("file.txt"))
                .unwrap()
                .to_string();
            assert_eq!(input["kind"], "diff");
            let title = match (group, language) {
                ("changes", "zh-CN") => "file.txt（工作树）",
                ("staged", "zh-CN") => "file.txt（索引）",
                ("changes", _) => "file.txt (Working Tree)",
                ("staged", _) => "file.txt (Index)",
                _ => unreachable!(),
            };
            assert_eq!(input["label"], title);
            assert_eq!(input["original"]["preferredResource"], resource);
            assert_eq!(input["original"]["readOnly"], true);
            if group == "changes" {
                assert_eq!(input["modified"]["resource"], resource);
                assert!(input["modified"]["initialText"].is_null());
                assert_ne!(input["modified"]["readOnly"], true);
                assert_eq!(input["readOnly"], false);
            } else {
                assert!(
                    input["modified"]["resource"]
                        .as_str()
                        .unwrap()
                        .starts_with("git-change:/staged/")
                );
                assert_eq!(input["modified"]["preferredResource"], resource);
                assert_eq!(input["modified"]["readOnly"], true);
            }
            drop(requests);
            let action = client.snapshots.lock().unwrap().last().unwrap()[0]["groups"]
                .as_array()
                .unwrap()
                .iter()
                .find(|entry| entry["id"] == group)
                .unwrap()["actions"][0]
                .clone();
            assert_eq!(action["icon"], "diff-multiple-1");
            assert_eq!(action["enabled"], true);
            assert_eq!(
                action["label"],
                match (group, language) {
                    ("staged", "zh-CN") => "查看所有暂存的更改",
                    ("changes", "zh-CN") => "查看所有更改",
                    ("staged", _) => "View All Staged Changes",
                    ("changes", _) => "View All Changes",
                    _ => unreachable!(),
                }
            );
            execute(
                supervisor,
                client,
                invocation(
                    "ash.scm",
                    "scm",
                    json!({"method":"action","providerId":"root","actionId":action["id"]}),
                ),
            )
            .await;
            let requests = client.editor_requests.lock().unwrap();
            let request = requests
                .iter()
                .rev()
                .find(|request| request["method"] == "open")
                .unwrap();
            let input = &request["input"];
            assert_eq!(input["kind"], "multiDiff");
            assert_eq!(request["options"]["pinned"], true);
            assert_eq!(input["items"].as_array().unwrap().len(), 1);
            assert_eq!(
                input["items"][0]["original"]["initialText"],
                if group == "changes" && modify_again {
                    "workspace only"
                } else {
                    &original
                }
            );
            assert_eq!(
                input["items"][0]["modified"]["initialText"],
                if group == "staged" {
                    "workspace only"
                } else {
                    expected
                }
            );
        }
        execute(
            supervisor,
            client,
            invocation(
                "git.openWorkspaceChanges",
                "execute",
                json!({"arguments":[]}),
            ),
        )
        .await;
        let requests = client.editor_requests.lock().unwrap();
        let input = &requests
            .iter()
            .rev()
            .find(|request| request["method"] == "open")
            .unwrap()["input"];
        assert_eq!(input["items"].as_array().unwrap().len(), 1);
        assert_eq!(input["items"][0]["original"]["initialText"], original);
        assert_eq!(input["items"][0]["modified"]["initialText"], expected);
    }
    client.git(&["reset", "--hard", "HEAD"]);
}

async fn verify_batched_workspace_comparisons(
    supervisor: &host::ExtensionHostSupervisor,
    client: &Client,
) {
    let mut status = client.status();
    status["changes"] = json!((0..35).map(|index| json!({
        "path": format!("batch/{index:02}.txt"), "originalPath":null,
        "indexStatus":"unmodified", "worktreeStatus":"modified", "conflicted":false,
        "submodule":{"isSubmodule":false,"commitChanged":false,"trackedChanges":false,"untrackedChanges":false}
    })).collect::<Vec<_>>());
    *client.status_override.lock().unwrap() = Some(status);
    let before = client.requests.lock().unwrap().len();
    let request = || {
        invocation(
            "git.openUncommittedChanges",
            "execute",
            json!({"arguments":["root"]}),
        )
    };
    execute(supervisor, client, request()).await;
    {
        let requests = client.editor_requests.lock().unwrap();
        let input = &requests
            .iter()
            .rev()
            .find(|request| request["method"] == "open")
            .unwrap()["input"];
        let items = input["items"].as_array().unwrap();
        assert_eq!(items.len(), 35);
        for (index, item) in items.iter().enumerate() {
            assert_eq!(item["id"], format!("batch/{index:02}.txt"));
            assert_eq!(
                item["modified"]["initialText"],
                format!("new batch/{index:02}.txt")
            );
        }
    }
    {
        let requests = client.requests.lock().unwrap();
        let batch_sizes = requests[before..]
            .iter()
            .filter(|(method, _)| method == "changeFiles")
            .map(|(_, params)| params["paths"].as_array().unwrap().len())
            .collect::<Vec<_>>();
        assert_eq!(batch_sizes, [16, 16, 3]);
        assert!(
            requests[before..]
                .iter()
                .all(|(method, _)| method != "changeFile")
        );
    }
    let opened = || {
        client
            .editor_requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request["method"] == "open")
            .count()
    };
    let open_count = opened();
    let failed = supervisor.begin_invoke(request()).await.unwrap().wait_with_client_async(||true,|operation, _, _| std::future::ready((||{{
        if matches!(&operation, Operation::BackendRequest { method, .. } if method == "changeFiles") {
            return Ok(ResultValue::Value { value: json!({"files":[]}) });
        }
        client.request(operation)
    }})())).await;
    assert!(
        failed.is_err(),
        "An incomplete batch must not publish an editor input"
    );
    assert_eq!(opened(), open_count);
    let handle = supervisor.begin_invoke(request()).await.unwrap();
    let cancelled = handle.wait_with_client_async(||true,|operation, _, _| std::future::ready({
        if matches!(&operation, Operation::BackendRequest { method, .. } if method == "changeFiles")
        {
            handle.cancel(host::CancelReason::Caller).unwrap();
        }
        client.request(operation)
    })).await;
    assert!(cancelled.is_err());
    assert_eq!(opened(), open_count);
    *client.status_override.lock().unwrap() = None;
}

async fn verify_binary_comparisons(supervisor: &host::ExtensionHostSupervisor, client: &Client) {
    client.binary_comparison.store(true, Ordering::Release);
    client.revision.fetch_add(1, Ordering::Relaxed);
    let summary = execute(
        supervisor,
        client,
        invocation("git.getChangesSummary", "execute", json!({"arguments":[]})),
    )
    .await;
    assert_eq!(
        summary,
        json!({"files":1,"additions":0,"deletions":0,"partial":true})
    );
    assert!(
        client
            .requests
            .lock()
            .unwrap()
            .iter()
            .any(|(method, _)| method == "changesSummary")
    );

    execute(
        supervisor,
        client,
        invocation(
            "git.openWorkspaceChanges",
            "execute",
            json!({"arguments":[]}),
        ),
    )
    .await;
    {
        let requests = client.editor_requests.lock().unwrap();
        let input = &requests
            .iter()
            .rev()
            .find(|request| request["method"] == "open")
            .unwrap()["input"];
        assert_eq!(input["resource"], "ash-scm-workspace:/changes");
        assert_eq!(input["items"][0]["id"], "root:image.bin");
        assert_eq!(input["items"][0]["binary"], true);
        assert_eq!(
            input["items"][0]["modified"]["initialBytes"],
            json!([0, 2, 0])
        );
    }
    for scope in ["staged", "unstaged", "uncommitted"] {
        let comparison = execute(
            supervisor,
            client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"multiDiff","providerId":"root","resource":format!("ash-scm://ash.git/root?scope={scope}")}),
            ),
        ).await;
        assert_eq!(comparison["items"].as_array().unwrap().len(), 1);
        let item = &comparison["items"][0];
        assert_eq!(item["binary"], true);
        assert_eq!(item["label"], "image.bin");
        assert_eq!(item["original"]["readOnly"], true);
        assert_eq!(item["modified"]["readOnly"], true);
        assert_eq!(item["original"]["initialBytes"], json!([0, 1, 0]));
        assert_eq!(item["modified"]["initialBytes"], json!([0, 2, 0]));
        assert!(
            item["goToFile"]["resource"]
                .as_str()
                .unwrap()
                .ends_with("/image.bin")
        );
    }
    execute(
        supervisor,
        client,
        invocation(
            "ash.scm",
            "scm",
            json!({"method":"refresh","providerId":"root"}),
        ),
    )
    .await;
    let before = client.requests.lock().unwrap().len();
    for group in ["changes", "staged"] {
        execute(
            supervisor,
            client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"open","providerId":"root","resourceId":format!("{group}:image.bin"),"options":{"pinned":false}}),
            ),
        ).await;
        let baseline = execute(
            supervisor,
            client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"quickDiff","providerId":"root","resource":url::Url::from_file_path(client.root.join("image.bin")).unwrap().to_string()}),
            ),
        ).await;
        assert!(baseline.is_null());
    }
    {
        let requests = client.requests.lock().unwrap();
        assert!(
            requests[before..]
                .iter()
                .all(|(method, _)| method != "status"),
            "Opening a published resource must not rescan the repository"
        );
        assert_eq!(
            requests[before..]
                .iter()
                .filter(|(method, _)| method == "changeFile")
                .count(),
            4
        );
    }
    client.reveal_comparison.store(true, Ordering::Release);
    let open_comparisons: Vec<Value> = client.editor_requests.lock().unwrap().iter().filter_map(|request| {
        let input = &request["input"];
        Some(json!({"original":input["original"]["resource"].as_str()?,"modified":input["modified"]["resource"].as_str()?}))
    }).collect();
    let reads = client.requests.lock().unwrap().len();
    let editor_requests = client.editor_requests.lock().unwrap().len();
    for group in ["changes", "staged"] {
        execute(
            supervisor,
            client,
            invocation(
                "ash.scm",
                "scm",
                json!({"method":"open","providerId":"root","resourceId":format!("{group}:image.bin"),"options":{"pinned":false},"openComparisons":open_comparisons}),
            ),
        ).await;
    }
    assert_eq!(
        client.requests.lock().unwrap().len(),
        reads,
        "Revealing an existing comparison must not read either side"
    );
    {
        let requests = client.editor_requests.lock().unwrap();
        assert_eq!(requests.len() - editor_requests, 2);
        for request in &requests[editor_requests..] {
            assert_eq!(request["method"], "revealDiff");
            assert!(
                request["originalResource"]
                    .as_str()
                    .unwrap()
                    .contains("revision=")
            );
            assert!(request["modifiedResources"].as_array().unwrap().len() <= 2);
        }
    }
    client.reveal_comparison.store(false, Ordering::Release);
    let baseline = execute(
        supervisor,
        client,
        invocation(
            "ash.scm",
            "scm",
            json!({"method":"quickDiff","providerId":"root","resource":url::Url::from_file_path(client.root.join("image.bin")).unwrap().to_string()}),
        ),
    ).await;
    assert!(baseline.is_null());
    client.conflict_comparison.store(true, Ordering::Release);
    client.revision.fetch_add(1, Ordering::Relaxed);
    execute(
        supervisor,
        client,
        invocation(
            "git.openWorkspaceChanges",
            "execute",
            json!({"arguments":[]}),
        ),
    )
    .await;
    {
        let requests = client.editor_requests.lock().unwrap();
        let input = &requests
            .iter()
            .rev()
            .find(|request| request["method"] == "open")
            .unwrap()["input"];
        assert_eq!(input["items"].as_array().unwrap().len(), 1);
        let item = &input["items"][0];
        assert_eq!(item["binary"], true);
        assert_eq!(item["original"]["initialBytes"], json!([0, 1, 0]));
        assert_eq!(item["modified"]["initialBytes"], json!([0, 2, 0]));
        assert_ne!(item["original"]["resource"], item["modified"]["resource"]);
        assert!(
            item["modified"]["resource"]
                .as_str()
                .unwrap()
                .starts_with("git-conflict:/image.bin?repository=root&stream=")
        );
    }
    client.conflict_comparison.store(false, Ordering::Release);
    client.binary_comparison.store(false, Ordering::Release);
    client.revision.fetch_add(1, Ordering::Relaxed);
    execute(
        supervisor,
        client,
        invocation(
            "ash.scm",
            "scm",
            json!({"method":"refresh","providerId":"root"}),
        ),
    )
    .await;
}
