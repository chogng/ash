use std::sync::Arc;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

use serde_json::Value;
use serde_json::json;

pub(super) const SERVER: &str = r#"
log="$LSP_LOG/$$"
printf '{"environment":"%s","argument":"%s"}\n' "$LSP_OPTION" "$1" >> "$log"
text= saved=
cr=$(printf '\r')
while :; do
  length=
  while IFS= read -r line; do
    line=${line%"$cr"}
    [ -z "$line" ] && break
    case "$line" in Content-Length:*) length=${line#Content-Length: };; esac
  done
  [ -n "$length" ] || exit 0
  message=$(dd bs=1 count="$length" 2>/dev/null)
  printf '%s\n' "$message" >> "$log"
  id=$(printf '%s' "$message" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  case "$message" in
    *'"method":"exit"'*) exit 0;;
    *'"method":"textDocument/didOpen"'*|*'"method":"textDocument/didChange"'*)
      text=$(printf '%s' "$message" | sed -n 's/.*"text":"\([^"]*\)".*/\1/p');;
    *'"method":"textDocument/didSave"'*)
      saved=$(printf '%s' "$message" | sed -n 's/.*"text":"\([^"]*\)".*/\1/p');;
  esac
  [ -n "$id" ] || continue
  result=null
  case "$message" in
    *'"method":"initialize"'*)
      root_uri=$(printf '%s' "$message" | sed -n 's/.*"rootUri":"\([^"]*\)".*/\1/p')
      if [ "$LSP_OPTION" = projection ] || [ "${LSP_OPTION#rename-}" != "$LSP_OPTION" ]; then
        result='{"capabilities":{"positionEncoding":"utf-8","textDocumentSync":{"openClose":true,"change":1},"definitionProvider":true,"renameProvider":true,"codeActionProvider":{"resolveProvider":true},"workspaceSymbolProvider":true,"completionProvider":{},"documentFormattingProvider":true,"documentRangeFormattingProvider":true}}'
      elif [ "$LSP_OPTION" = diagnostics ]; then
        result='{"capabilities":{"textDocumentSync":{"openClose":true,"change":1},"hoverProvider":true,"diagnosticProvider":{"interFileDependencies":true,"workspaceDiagnostics":true}}}'
      else
        result='{"capabilities":{"textDocumentSync":{"openClose":true,"change":1,"save":{"includeText":true}},"hoverProvider":true,"completionProvider":{"triggerCharacters":["="]},"signatureHelpProvider":{"triggerCharacters":["["],"retriggerCharacters":["]"]}}}'
      fi;;
    *'"method":"textDocument/definition"'*)
      result="[{\"uri\":\"$root_uri/target.demo\",\"range\":{\"start\":{\"line\":0,\"character\":12},\"end\":{\"line\":0,\"character\":18}}}]";;
    *'"method":"textDocument/rename"'*|*'"method":"textDocument/codeAction"'*|*'"method":"codeAction/resolve"'*)
      case "$LSP_OPTION" in rename-*)
        : > "$LSP_LOG/blocked"
        while [ ! -f "$LSP_LOG/release" ]; do sleep 0.01; done;;
      esac
      result="{\"changes\":{\"$root_uri/target.demo\":[{\"range\":{\"start\":{\"line\":0,\"character\":12},\"end\":{\"line\":0,\"character\":18}},\"newText\":\"renamed\"}]}}"
      if [ "$LSP_OPTION" = rename-versioned ]; then
        result="{\"documentChanges\":[{\"textDocument\":{\"uri\":\"$root_uri/target.demo\",\"version\":1},\"edits\":[{\"range\":{\"start\":{\"line\":0,\"character\":12},\"end\":{\"line\":0,\"character\":18}},\"newText\":\"renamed\"}]}]}"
      fi
      if [ "$LSP_OPTION" = rename-sequential ]; then
        result="{\"documentChanges\":[{\"textDocument\":{\"uri\":\"$root_uri/target.demo\",\"version\":1},\"edits\":[{\"range\":{\"start\":{\"line\":0,\"character\":12},\"end\":{\"line\":0,\"character\":18}},\"newText\":\"renamed\"}]},{\"textDocument\":{\"uri\":\"$root_uri/target.demo\",\"version\":null},\"edits\":[{\"range\":{\"start\":{\"line\":0,\"character\":0},\"end\":{\"line\":0,\"character\":0}},\"newText\":\"step \"}]}]}"
      fi
      case "$message" in
        *'"method":"textDocument/codeAction"'*) result="[{\"title\":\"Rename target\",\"edit\":$result}]";;
        *'"method":"codeAction/resolve"'*) result="{\"title\":\"Rename target\",\"edit\":$result}";;
      esac;;
    *'"method":"workspace/symbol"'*)
      result="[{\"name\":\"target\",\"kind\":12,\"location\":{\"uri\":\"$root_uri/target.demo\",\"range\":{\"start\":{\"line\":0,\"character\":12},\"end\":{\"line\":0,\"character\":18}}}}]";;
    *'"method":"workspace/diagnostic"'*)
      result="{\"items\":[{\"uri\":\"$root_uri/same.demo\",\"version\":null,\"kind\":\"full\",\"items\":[{\"range\":{\"start\":{\"line\":0,\"character\":0},\"end\":{\"line\":0,\"character\":4}},\"severity\":2,\"message\":\"workspace fixture\"}]}]}";;
    *'"method":"textDocument/completion"'*)
      result='[{"label":"keyword","textEdit":{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"newText":"keyword"}}]';;
    *'"method":"textDocument/formatting"'*|*'"method":"textDocument/rangeFormatting"'*)
      result='[{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"newText":"formatted"}]';;
    *'"method":"textDocument/hover"'*)
      if [ "$text" = slow ]; then
        : > "$LSP_LOG/blocked"
        while [ ! -f "$LSP_LOG/release" ]; do sleep 0.01; done
      fi
      result="{\"contents\":\"$text|$saved|$$\"}";;
  esac
  response="{\"jsonrpc\":\"2.0\",\"id\":$id,\"result\":$result}"
  printf 'Content-Length: %s\r\n\r\n%s' "${#response}" "$response"
done
"#;

struct Fixture {
    server: Arc<crate::AppServer>,
    root: tempfile::TempDir,
    sequence: AtomicU64,
    revision: AtomicU64,
}

struct ReleaseOnDrop(std::path::PathBuf);

impl Drop for ReleaseOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::write(&self.0, "");
    }
}

impl Fixture {
    async fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("server.sh"), SERVER).unwrap();
        std::fs::create_dir(root.path().join("logs")).unwrap();
        for file in ["same.demo", "other.other"] {
            std::fs::write(root.path().join(file), "disk").unwrap();
        }
        let grant = ash_file_access::Grant::for_environment(
            ash_file_access::Dir::open_local(root.path()).unwrap(),
            ash_file_access::GrantSource::ExplicitUser,
            ash_file_access::Permissions::new([
                ash_file_access::Permission::UseLanguageServices,
                ash_file_access::Permission::ExecuteCommands,
                ash_file_access::Permission::ReadFiles,
            ]),
        );
        let mut server = crate::tests::server()
            .await
            .with_config_store(Arc::new(
                ash_config::ConfigStore::open(root.path().join("config.sqlite3")).unwrap(),
            ))
            .with_file_system(Arc::new(ash_file_system::LocalFileSystem::new(
                grant.clone(),
            )));
        server.environment_runtime_mut().selected_grant = Some(grant);
        Self {
            server: Arc::new(server),
            root,
            sequence: AtomicU64::new(2),
            revision: AtomicU64::new(0),
        }
    }

    async fn connection(&self) -> crate::ConnectionState {
        let mut connection = self.server.connection();
        crate::tests::initialize(&self.server, &mut connection).await;
        connection
    }

    async fn call(
        &self,
        connection: &mut crate::ConnectionState,
        method: &str,
        params: Value,
    ) -> Value {
        let id = self.sequence.fetch_add(1, Ordering::Relaxed);
        crate::tests::call(
            &self.server,
            connection,
            json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}),
        )
        .await
    }

    async fn configure(
        &self,
        connection: &mut crate::ConnectionState,
        id: &str,
        language: &str,
        enabled: bool,
        option: &str,
    ) {
        let revision = self.revision.fetch_add(1, Ordering::Relaxed);
        let config = if enabled {
            json!({"mode":"enabled", "executable":"/bin/sh", "languageIds":[language],
                "args":[self.root.path().join("server.sh"), "--fixture"],
                "environment":{"LSP_LOG":self.root.path().join("logs"), "LSP_OPTION":option}})
        } else {
            json!({"mode":"disabled"})
        };
        let response = self.call(connection, "languageServer/configure", json!({
            "commandId":format!("configure-{revision}"), "expectedRevision":revision, "serverId":id, "config":config,
        })).await;
        assert!(response.get("result").is_some(), "{response}");
    }

    async fn hover(
        &self,
        connection: &mut crate::ConnectionState,
        language: &str,
        revision: u64,
        text: &str,
    ) -> Value {
        let operation = self.sequence.fetch_add(1, Ordering::Relaxed);
        self.call(connection, "language/hover", json!({"operationId":format!("hover-{operation}"),"request":{
            "document":{"path":if language == "demo" {"same.demo"} else {"other.other"}, "languageId":language, "revision":revision, "text":text},
            "position":{"lineIndex":0, "columnIndex":0},
        }})).await
    }

    fn wait_until_blocked(&self) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.root.path().join("logs/blocked").exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(
            self.root.path().join("logs/blocked").exists(),
            "fixture received slow hover"
        );
    }

    async fn workspace_diagnostics(
        &self,
        connection: &mut crate::ConnectionState,
        language: &str,
    ) -> Value {
        let operation = self.sequence.fetch_add(1, Ordering::Relaxed);
        self.call(
            connection,
            "language/directoryDiagnostics",
            json!({
                "operationId":format!("diagnostics-{operation}"), "request":{"languageId":language}
            }),
        )
        .await
    }

    fn release(&self) {
        std::fs::write(self.root.path().join("logs/release"), "").unwrap();
    }
}

fn contents(response: &Value) -> &str {
    response["result"]["contents"]
        .as_str()
        .unwrap_or_else(|| panic!("hover failed: {response}"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cross_file_results_use_the_connections_unsaved_target_text() {
    let fixture = Fixture::new().await;
    let disk = "/*a*/ fn target() {}";
    std::fs::write(fixture.root.path().join("target.demo"), disk).unwrap();
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "projection")
        .await;
    let dirty = "/*🦀*/ fn target() {}";
    let opened = fixture
        .call(
            &mut connection,
            "language/synchronize",
            json!({
                "document":{"path":"target.demo", "languageId":"demo", "revision":1, "text":disk}
            }),
        )
        .await;
    assert!(opened.get("result").is_some(), "{opened}");
    let update = json!({
        "path":"target.demo", "languageId":"demo", "baseRevision":1, "revision":2,
        "edits":[{"startOffset":2, "endOffset":3, "text":"🦀"}]
    });
    let mut invalid = update.clone();
    invalid["edits"]
        .as_array_mut()
        .unwrap()
        .push(json!({"startOffset":3,"endOffset":4,"text":"x"}));
    let rejected = fixture
        .call(&mut connection, "language/synchronizeEdits", invalid)
        .await;
    assert_eq!(rejected["result"]["applied"], false, "{rejected}");
    let changed = fixture
        .call(&mut connection, "language/synchronizeEdits", update.clone())
        .await;
    assert_eq!(changed["result"]["applied"], true, "{changed}");
    let stale = fixture
        .call(&mut connection, "language/synchronizeEdits", update.clone())
        .await;
    assert_eq!(stale["result"]["applied"], false, "{stale}");
    // Another renderer's snapshot of the same path must not replace this connection's text.
    let mut peer = fixture.connection().await;
    let missing = fixture
        .call(&mut peer, "language/synchronizeEdits", update)
        .await;
    assert_eq!(missing["result"]["applied"], false, "{missing}");
    let peer_opened = fixture
        .call(
            &mut peer,
            "language/synchronize",
            json!({
                "document":{"path":"target.demo", "languageId":"demo", "revision":1, "text":disk}
            }),
        )
        .await;
    assert!(peer_opened.get("result").is_some(), "{peer_opened}");
    let document =
        json!({"path":"same.demo", "languageId":"demo", "revision":1, "text":"target()"});
    let position = json!({"lineIndex":0,"columnIndex":0});
    let expected =
        json!({"start":{"lineIndex":0,"columnIndex":10},"end":{"lineIndex":0,"columnIndex":16}});
    let mut definition = json!({
        "operationId":"definition", "request":{"document":document, "position":position, "kind":"definition", "includeDeclaration":false}
    });
    let locations = fixture
        .call(&mut connection, "language/locations", definition.clone())
        .await;
    assert_eq!(
        locations["result"]["locations"][0]["range"], expected,
        "{locations}"
    );
    let mut shared = definition.clone();
    shared["operationId"] = json!("ambiguous-definition");
    shared["request"]["useSynchronizedDocument"] = json!(true);
    let ambiguous = fixture
        .call(&mut connection, "language/locations", shared.clone())
        .await;
    assert_eq!(
        ambiguous["error"]["message"], "InvalidParams",
        "{ambiguous}"
    );
    shared["operationId"] = json!("shared-definition");
    shared["request"]["document"]["text"] = json!("");
    let missing = fixture
        .call(&mut peer, "language/locations", shared.clone())
        .await;
    assert_eq!(missing["error"]["message"], "RevisionConflict");
    let mut wrong_version = shared.clone();
    wrong_version["operationId"] = json!("stale-definition");
    wrong_version["request"]["document"]["revision"] = json!(2);
    let conflict = fixture
        .call(&mut connection, "language/locations", wrong_version)
        .await;
    assert_eq!(
        conflict["error"]["message"], "RevisionConflict",
        "{conflict}"
    );
    let current = fixture
        .call(&mut connection, "language/locations", shared)
        .await;
    assert_eq!(current["result"], locations["result"], "{current}");
    let renamed = fixture.call(&mut connection, "language/rename", json!({
        "operationId":"rename", "request":{"document":document, "position":position, "newName":"renamed"}
    })).await;
    let edit = &renamed["result"]["entries"][0]["document"];
    assert_eq!(edit["expectedText"], dirty, "{renamed}");
    assert_eq!(edit["edits"][0]["range"], expected, "{renamed}");
    let symbols = fixture
        .call(
            &mut connection,
            "language/directorySymbols",
            json!({
                "operationId":"symbols", "request":{"languageId":"demo", "query":"target"}
            }),
        )
        .await;
    assert_eq!(
        symbols["result"]["symbols"][0]["range"], expected,
        "{symbols}"
    );
    let closed = fixture
        .call(
            &mut connection,
            "language/close",
            json!({"path":"target.demo"}),
        )
        .await;
    assert!(closed.get("result").is_some(), "{closed}");
    definition["operationId"] = json!("definition-after-close");
    let after_close = fixture
        .call(&mut connection, "language/locations", definition)
        .await;
    assert_eq!(
        after_close["result"]["locations"][0]["range"],
        json!({
            "start":{"lineIndex":0,"columnIndex":12},"end":{"lineIndex":0,"columnIndex":18}
        }),
        "closed targets use disk text: {after_close}"
    );
    fixture.server.close_connection(peer).await;
    fixture.server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn empty_document_completions_and_formatting_survive_the_protocol_adapter() {
    let fixture = Fixture::new().await;
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "projection")
        .await;
    let document = json!({"path":"same.demo", "languageId":"demo", "revision":1, "text":""});
    let range =
        json!({"start":{"lineIndex":0,"columnIndex":0},"end":{"lineIndex":0,"columnIndex":0}});
    let completions = fixture.call(&mut connection, "language/completions", json!({
        "operationId":"completion", "request":{"document":document, "position":{"lineIndex":0,"columnIndex":0}, "triggerKind":"invoke", "triggerCharacter":null}
    })).await;
    assert_eq!(
        completions["result"]["items"][0]["insertText"], "keyword",
        "{completions}"
    );
    assert_eq!(
        completions["result"]["items"][0]["range"], range,
        "{completions}"
    );
    for method in ["language/formatDocument", "language/formatRange"] {
        let mut request = json!({"document":document,
            "options":{"tabSize":4,"insertSpaces":true,"trimTrailingWhitespace":null}});
        if method == "language/formatRange" {
            request["range"] = range.clone();
        }
        let formatted = fixture
            .call(
                &mut connection,
                method,
                json!({"operationId":method, "request":request}),
            )
            .await;
        assert_eq!(
            formatted["result"]["edits"][0]["range"], range,
            "{formatted}"
        );
        assert_eq!(
            formatted["result"]["edits"][0]["newText"], "formatted",
            "{formatted}"
        );
    }
    fixture.server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slow_connection_does_not_block_peers_or_source_revocation() {
    let fixture = Arc::new(Fixture::new().await);
    let _release = ReleaseOnDrop(fixture.root.path().join("logs/release"));
    let mut control = fixture.connection().await;
    fixture
        .configure(&mut control, "fixture", "demo", true, "first")
        .await;
    let first = fixture.connection().await;
    let mut second = fixture.connection().await;
    let before = fixture.hover(&mut second, "demo", 1, "beta").await;
    let slow_fixture = fixture.clone();
    let (slow_sender, slow_receiver) = std::sync::mpsc::channel();
    let slow = tokio::spawn(async move {
        let mut connection = first;
        let result = slow_fixture.hover(&mut connection, "demo", 1, "slow").await;
        slow_fixture.server.close_connection(connection).await;
        slow_sender.send(result).unwrap();
    });
    fixture.wait_until_blocked();
    let fast_fixture = fixture.clone();
    let (fast_sender, fast_receiver) = std::sync::mpsc::channel();
    let fast = tokio::spawn(async move {
        let response = fast_fixture.hover(&mut second, "demo", 2, "beta").await;
        fast_sender.send((response, second)).unwrap();
    });
    let peer = fast_receiver.recv_timeout(Duration::from_secs(1));
    // Always unblock the fixture before assertions so a failing test cannot strand a peer.
    if peer.is_err() {
        fixture.release();
    }
    assert!(
        peer.is_ok(),
        "another connection must finish while the first server is blocked"
    );
    let (response, mut second) = peer.unwrap();
    assert_eq!(contents(&response), contents(&before));
    let retirement_started = Instant::now();
    fixture
        .configure(&mut control, "fixture", "demo", false, "")
        .await;
    let retirement_elapsed = retirement_started.elapsed();
    let cancelled = slow_receiver.recv_timeout(Duration::from_secs(1));
    fixture.release();
    slow.await.unwrap();
    fast.await.unwrap();
    assert!(
        retirement_elapsed < Duration::from_secs(1),
        "revocation must not wait for the outstanding language RPC"
    );
    assert!(
        cancelled.unwrap().get("error").is_some(),
        "a retired source must not deliver its late result"
    );
    fixture
        .configure(&mut control, "fixture", "demo", true, "replacement")
        .await;
    let after = fixture.hover(&mut second, "demo", 2, "beta").await;
    assert!(contents(&after).starts_with("beta||"));
    assert_ne!(
        contents(&after),
        contents(&before),
        "reenabling creates a fresh process"
    );
    fixture.server.close_connection(second).await;
    fixture.server.close_connection(control).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changing_one_server_preserves_other_processes_and_in_flight_results() {
    let fixture = Arc::new(Fixture::new().await);
    let _release = ReleaseOnDrop(fixture.root.path().join("logs/release"));
    let mut control = fixture.connection().await;
    fixture
        .configure(&mut control, "fixture", "demo", true, "first")
        .await;
    fixture
        .configure(&mut control, "other", "other", true, "other")
        .await;
    let mut connection = fixture.connection().await;
    let before = fixture.hover(&mut connection, "demo", 1, "dirty").await;
    let other_before = fixture.hover(&mut connection, "other", 1, "beta").await;
    let slow_fixture = fixture.clone();
    let (sender, receiver) = std::sync::mpsc::channel();
    let slow = tokio::spawn(async move {
        let response = slow_fixture
            .hover(&mut connection, "other", 2, "slow")
            .await;
        sender.send((response, connection)).unwrap();
    });
    fixture.wait_until_blocked();
    fixture
        .configure(&mut control, "fixture", "demo", true, "changed")
        .await;
    fixture.release();
    let (response, mut connection) = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
    slow.await.unwrap();
    assert_eq!(
        contents(&response).rsplit('|').next(),
        contents(&other_before).rsplit('|').next(),
        "the unrelated in-flight response retains its process"
    );
    let other_after = fixture.hover(&mut connection, "other", 3, "beta").await;
    assert_eq!(contents(&other_before), contents(&other_after));
    let after = fixture.hover(&mut connection, "demo", 1, "dirty").await;
    assert!(contents(&after).starts_with("dirty||"));
    assert_ne!(contents(&before), contents(&after));
    fixture.server.close_connection(connection).await;
    fixture.server.close_connection(control).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_reset_accepts_the_new_authorized_root_and_discards_old_documents() {
    let fixture = Fixture::new().await;
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "first")
        .await;
    let old = fixture.hover(&mut connection, "demo", 9, "alpha").await;
    fixture
        .server
        .language
        .lock()
        .unwrap()
        .retain_dir_roots(super::LanguageDirectoryRoots {
            granted: [fixture.root.path().canonicalize().unwrap()]
                .into_iter()
                .collect(),
            ..Default::default()
        });
    let next = tempfile::tempdir().unwrap();
    std::fs::write(next.path().join("same.demo"), "disk").unwrap();
    let grant = ash_file_access::Grant::for_environment(
        ash_file_access::Dir::open_local(next.path()).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            ash_file_access::Permission::UseLanguageServices,
            ash_file_access::Permission::ExecuteCommands,
            ash_file_access::Permission::ReadFiles,
        ]),
    );
    fixture
        .server
        .environment_runtime
        .write()
        .unwrap()
        .selected_grant = Some(grant);
    fixture.server.language.lock().unwrap().reset_dirs();
    let current = fixture.hover(&mut connection, "demo", 1, "beta").await;
    assert!(contents(&current).starts_with("beta||"));
    assert_ne!(
        contents(&old).rsplit('|').next(),
        contents(&current).rsplit('|').next()
    );
    fixture.server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn removing_one_workspace_stops_its_process_and_preserves_the_other() {
    let fixture = Fixture::new().await;
    let mut a = fixture.connection().await;
    fixture
        .configure(&mut a, "fixture", "demo", true, "roots")
        .await;
    let first = fixture.hover(&mut a, "demo", 1, "alpha").await;
    let old_pid = contents(&first).rsplit('|').next().unwrap();
    let b_root = tempfile::tempdir().unwrap();
    std::fs::write(b_root.path().join("same.demo"), "beta").unwrap();
    let grant = ash_file_access::Grant::for_environment(
        ash_file_access::Dir::open_local(b_root.path()).unwrap(),
        ash_file_access::GrantSource::ExplicitUser,
        ash_file_access::Permissions::new([
            ash_file_access::Permission::UseLanguageServices,
            ash_file_access::Permission::ExecuteCommands,
            ash_file_access::Permission::ReadFiles,
        ]),
    );
    fixture
        .server
        .environment_runtime
        .write()
        .unwrap()
        .selected_grant = Some(grant);
    let mut b = fixture.connection().await;
    let peer = fixture.hover(&mut b, "demo", 1, "beta").await;
    assert_ne!(old_pid, contents(&peer).rsplit('|').next().unwrap());
    fixture
        .server
        .language
        .lock()
        .unwrap()
        .retain_dir_roots(super::LanguageDirectoryRoots {
            granted: [b_root.path().canonicalize().unwrap()]
                .into_iter()
                .collect(),
            ..Default::default()
        });
    // Keep connection A alive: directory retirement alone must terminate its child.
    let deadline = Instant::now() + Duration::from_secs(10);
    while std::process::Command::new("kill")
        .args(["-0", old_pid])
        .output()
        .unwrap()
        .status
        .success()
    {
        assert!(
            Instant::now() < deadline,
            "removed root still owns process {old_pid}"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        contents(&fixture.hover(&mut b, "demo", 1, "beta").await),
        contents(&peer)
    );
    fixture.server.close_connection(a).await;
    fixture.server.close_connection(b).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn client_settings_restart_only_the_owning_connections_server_and_clear_on_removal() {
    let fixture = Fixture::new().await;
    let mut first = fixture.connection().await;
    let mut second = fixture.connection().await;
    fixture
        .configure(&mut first, "fixture", "demo", true, "settings")
        .await;
    let settings = json!({"settings":{"fixture":{"enabled":true}}});
    assert!(
        fixture
            .call(&mut first, "language/servers", settings.clone())
            .await
            .get("result")
            .is_some()
    );
    let before = fixture.hover(&mut first, "demo", 1, "alpha").await;
    let peer = fixture.hover(&mut second, "demo", 1, "beta").await;
    assert!(
        fixture
            .call(&mut first, "language/servers", settings)
            .await
            .get("result")
            .is_some()
    );
    assert_eq!(
        contents(&fixture.hover(&mut first, "demo", 1, "alpha").await),
        contents(&before)
    );
    assert!(
        fixture
            .call(&mut first, "language/servers", json!({"settings":{}}))
            .await
            .get("result")
            .is_some()
    );
    let after = fixture.hover(&mut first, "demo", 1, "alpha").await;
    assert_ne!(
        contents(&after),
        contents(&before),
        "removing settings replaces the launch"
    );
    assert!(
        contents(&after).starts_with("alpha||"),
        "the document is replayed after replacing the server"
    );
    assert_eq!(
        contents(&fixture.hover(&mut second, "demo", 1, "beta").await),
        contents(&peer)
    );
    fixture.server.close_connection(first).await;
    fixture.server.close_connection(second).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn language_server_controls_preserve_configuration_documents_and_connection_isolation() {
    let fixture = Fixture::new().await;
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "first")
        .await;
    fixture
        .configure(&mut connection, "other", "other", true, "second")
        .await;
    let mut peer = fixture.connection().await;
    let first = fixture.hover(&mut connection, "demo", 1, "alpha").await;
    let other = fixture.hover(&mut connection, "other", 1, "beta").await;
    let peer_before = fixture.hover(&mut peer, "demo", 1, "peer").await;
    let pid = contents(&first).rsplit('|').next().unwrap();
    let control =
        async |connection: &mut crate::ConnectionState, action: &str, server: Option<&str>| {
            let mut params = json!({"action": action});
            if let Some(server) = server {
                params["serverId"] = json!(server);
            }
            let response = fixture
                .call(connection, "language/serverControl", params)
                .await;
            assert!(response.get("result").is_some(), "{response}");
        };

    control(&mut connection, "stop", Some("fixture")).await;
    assert!(
        !std::process::Command::new("/bin/kill")
            .args(["-0", pid])
            .output()
            .unwrap()
            .status
            .success(),
        "stop acknowledges after reap"
    );
    let stopped = fixture
        .call(&mut connection, "language/servers", json!({}))
        .await;
    assert!(
        stopped["result"]["servers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|server| server["id"] == "fixture" && server["state"]["type"] == "stopped"),
        "{stopped}"
    );
    let retry = fixture.hover(&mut connection, "demo", 2, "changed").await;
    assert!(
        retry.get("error").is_some(),
        "a background request must not resume a stopped server: {retry}"
    );
    assert_eq!(
        contents(&fixture.hover(&mut peer, "demo", 2, "peer").await),
        contents(&peer_before)
    );
    assert_eq!(
        contents(&fixture.hover(&mut connection, "other", 2, "beta").await),
        contents(&other)
    );

    control(&mut connection, "restart", Some("fixture")).await;
    let restarted = fixture.hover(&mut connection, "demo", 3, "changed").await;
    assert!(
        contents(&restarted).starts_with("changed||"),
        "current document is replayed: {restarted}"
    );
    assert_ne!(contents(&restarted).rsplit('|').next().unwrap(), pid);
    control(&mut connection, "stop", None).await;
    assert!(
        fixture
            .hover(&mut connection, "demo", 4, "changed")
            .await
            .get("error")
            .is_some()
    );
    assert!(
        fixture
            .hover(&mut connection, "other", 3, "beta")
            .await
            .get("error")
            .is_some()
    );
    control(&mut connection, "restart", None).await;
    assert!(
        contents(&fixture.hover(&mut connection, "demo", 5, "changed").await)
            .starts_with("changed||")
    );
    assert!(
        contents(&fixture.hover(&mut connection, "other", 4, "beta").await).starts_with("beta||")
    );
    let config = fixture
        .call(&mut connection, "config/read", json!({}))
        .await;
    assert_eq!(
        config["result"]["revision"], 2,
        "process controls never mutate persistent configuration"
    );
    let unknown = fixture
        .call(
            &mut connection,
            "language/serverControl",
            json!({"action":"restart", "serverId":"unknown"}),
        )
        .await;
    assert!(unknown.get("error").is_some(), "{unknown}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn language_server_discovery_and_batch_restart_leave_idle_servers_unstarted() {
    let fixture = Fixture::new().await;
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "first")
        .await;
    fixture
        .configure(&mut connection, "other", "other", true, "second")
        .await;
    let response = fixture
        .call(&mut connection, "language/servers", json!({}))
        .await;
    assert!(
        response["result"]["servers"]
            .as_array()
            .unwrap()
            .iter()
            .all(|server| server.get("state").is_none())
    );
    let response = fixture
        .call(
            &mut connection,
            "language/serverControl",
            json!({"action":"restart"}),
        )
        .await;
    assert!(response.get("result").is_some(), "{response}");
    assert_eq!(
        std::fs::read_dir(fixture.root.path().join("logs"))
            .unwrap()
            .count(),
        0
    );
    let response = fixture
        .call(
            &mut connection,
            "language/serverControl",
            json!({"action":"restart", "serverId":"fixture"}),
        )
        .await;
    assert!(response.get("result").is_some(), "{response}");
    let first = fixture.hover(&mut connection, "demo", 1, "alpha").await;
    assert_eq!(
        std::fs::read_dir(fixture.root.path().join("logs"))
            .unwrap()
            .count(),
        1,
        "single-server restart does not start an unrelated idle declaration"
    );
    assert!(
        contents(&fixture.hover(&mut connection, "other", 1, "beta").await).starts_with("beta||")
    );
    assert_eq!(
        contents(&fixture.hover(&mut connection, "demo", 2, "alpha").await),
        contents(&first)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_diagnostics_do_not_start_unused_languages_or_peer_connections() {
    let fixture = Fixture::new().await;
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "diagnostics")
        .await;
    fixture
        .configure(&mut connection, "other", "other", true, "second")
        .await;
    std::fs::write(fixture.root.path().join("Cargo.toml"), "[workspace]\n").unwrap();
    let mut peer = fixture.connection().await;
    for client in [&mut connection, &mut peer] {
        for language in ["demo", "other", "rust"] {
            let response = fixture.workspace_diagnostics(client, language).await;
            assert_eq!(
                response["result"],
                json!({"supported":false,"snapshots":[]}),
                "{response}"
            );
        }
    }
    assert_eq!(
        std::fs::read_dir(fixture.root.path().join("logs"))
            .unwrap()
            .count(),
        0
    );

    let started = fixture.hover(&mut connection, "demo", 1, "alpha").await;
    assert!(contents(&started).starts_with("alpha||"));
    for (client, language) in [(&mut connection, "other"), (&mut peer, "demo")] {
        let response = fixture.workspace_diagnostics(client, language).await;
        assert_eq!(
            response["result"],
            json!({"supported":false,"snapshots":[]}),
            "{response}"
        );
    }
    assert_eq!(
        std::fs::read_dir(fixture.root.path().join("logs"))
            .unwrap()
            .count(),
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_diagnostics_reuse_ready_servers_without_resuming_idle_or_stopped_servers() {
    let fixture = Fixture::new().await;
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, "diagnostics")
        .await;
    let opened = fixture
        .call(
            &mut connection,
            "language/synchronize",
            json!({
                "document":{"path":"same.demo", "languageId":"demo", "revision":1, "text":"alpha"}
            }),
        )
        .await;
    assert!(opened.get("result").is_some(), "{opened}");
    let first = fixture.hover(&mut connection, "demo", 1, "alpha").await;
    let pull = async |client: &mut crate::ConnectionState| {
        fixture.workspace_diagnostics(client, "demo").await
    };
    let ready = pull(&mut connection).await;
    assert_eq!(ready["result"]["supported"], true, "{ready}");
    assert_eq!(
        ready["result"]["snapshots"][0]["path"], "same.demo",
        "{ready}"
    );
    assert_eq!(
        ready["result"]["snapshots"][0]["diagnostics"][0]["message"], "workspace fixture",
        "{ready}"
    );

    let closed = fixture
        .call(
            &mut connection,
            "language/close",
            json!({"path":"same.demo"}),
        )
        .await;
    assert!(closed.get("result").is_some(), "{closed}");
    assert_eq!(pull(&mut connection).await["result"]["supported"], true);
    assert_eq!(
        contents(&fixture.hover(&mut connection, "demo", 2, "alpha").await),
        contents(&first),
        "closing and reopening a document reuses the running server"
    );
    let closed = fixture
        .call(
            &mut connection,
            "language/close",
            json!({"path":"same.demo"}),
        )
        .await;
    assert!(closed.get("result").is_some(), "{closed}");

    let suspended = fixture
        .call(
            &mut connection,
            "language/serverControl",
            json!({"action":"suspend", "serverId":"fixture"}),
        )
        .await;
    assert!(suspended.get("result").is_some(), "{suspended}");
    for _ in 0..3 {
        let response = pull(&mut connection).await;
        assert_eq!(
            response["result"],
            json!({"supported":false,"snapshots":[]}),
            "{response}"
        );
    }
    assert_eq!(
        std::fs::read_dir(fixture.root.path().join("logs"))
            .unwrap()
            .count(),
        1,
        "background diagnostics never resume the idle process"
    );
    let resumed = fixture.hover(&mut connection, "demo", 3, "alpha").await;
    assert_ne!(
        contents(&resumed),
        contents(&first),
        "semantic demand resumes the idle server"
    );
    assert_eq!(pull(&mut connection).await["result"]["supported"], true);

    let stopped = fixture
        .call(
            &mut connection,
            "language/serverControl",
            json!({"action":"stop", "serverId":"fixture"}),
        )
        .await;
    assert!(stopped.get("result").is_some(), "{stopped}");
    let synchronized = fixture.call(
        &mut connection,
        "language/synchronize",
        json!({"document":{"path":"same.demo", "languageId":"demo", "revision":4, "text":"edited while stopped"}}),
    ).await;
    assert!(
        synchronized.get("result").is_some(),
        "edits remain synchronized without waking a stopped server: {synchronized}"
    );
    let response = pull(&mut connection).await;
    assert_eq!(
        response["result"],
        json!({"supported":false,"snapshots":[]}),
        "{response}"
    );
    assert_eq!(
        std::fs::read_dir(fixture.root.path().join("logs"))
            .unwrap()
            .count(),
        2
    );
    let restarted = fixture
        .call(
            &mut connection,
            "language/serverControl",
            json!({"action":"restart", "serverId":"fixture"}),
        )
        .await;
    assert!(restarted.get("result").is_some(), "{restarted}");
    let demand = fixture
        .hover(&mut connection, "demo", 4, "edited while stopped")
        .await;
    assert_ne!(contents(&demand), contents(&resumed));
    let messages = std::fs::read_dir(fixture.root.path().join("logs"))
        .unwrap()
        .flat_map(|entry| {
            std::fs::read_to_string(entry.unwrap().path())
                .unwrap()
                .lines()
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
        .collect::<Vec<_>>();
    assert!(
        messages
            .iter()
            .any(|message| message["method"] == "textDocument/didOpen"
                && message["params"]["textDocument"]["text"] == "edited while stopped"),
        "restart replays the latest stopped document before semantic work"
    );
    assert_eq!(pull(&mut connection).await["result"]["supported"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delayed_cross_file_rename_keeps_the_request_targets_dirty_unicode_baseline() {
    assert_delayed_rename_baseline("rename-unversioned", RenameTargetUpdate::Synchronize).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn versioned_delayed_cross_file_rename_keeps_the_request_baseline() {
    assert_delayed_rename_baseline("rename-versioned", RenameTargetUpdate::Synchronize).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_a_target_during_rename_retains_its_dirty_request_baseline() {
    assert_delayed_rename_baseline("rename-unversioned", RenameTargetUpdate::Close).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_a_delayed_cross_file_rename_returns_no_edit() {
    assert_delayed_rename_baseline("rename-unversioned", RenameTargetUpdate::Cancel).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delayed_code_action_edits_keep_the_request_target_baseline() {
    assert_delayed_rename_baseline("rename-code-actions", RenameTargetUpdate::Synchronize).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delayed_resolved_code_action_edits_keep_the_request_target_baseline() {
    assert_delayed_rename_baseline("rename-resolve", RenameTargetUpdate::Synchronize).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn delayed_rename_preserves_sequential_edit_baselines() {
    assert_delayed_rename_baseline("rename-sequential", RenameTargetUpdate::Synchronize).await;
}

enum RenameTargetUpdate {
    Synchronize,
    Close,
    Cancel,
}

async fn assert_delayed_rename_baseline(option: &str, update: RenameTargetUpdate) {
    let fixture = Arc::new(Fixture::new().await);
    let _release = ReleaseOnDrop(fixture.root.path().join("logs/release"));
    let mut connection = fixture.connection().await;
    fixture
        .configure(&mut connection, "fixture", "demo", true, option)
        .await;
    let original = "/*🦀*/ fn target() {}";
    let changed = "xxx /*🦀*/ fn target() {}";
    std::fs::write(fixture.root.path().join("target.demo"), "disk").unwrap();
    let opened = fixture.call(
        &mut connection,
        "language/synchronize",
        json!({
            "document":{"path":"target.demo", "languageId":"demo", "revision":1, "text":original}
        }),
    ).await;
    assert!(opened.get("result").is_some(), "{opened}");
    let pending = Arc::clone(&fixture);
    let option = option.to_owned();
    let operation = option.clone();
    let mut worker = connection.clone();
    let rename = tokio::spawn(async move {
        let document =
            json!({"path":"same.demo", "languageId":"demo", "revision":1, "text":"target()"});
        let (method, request) = match operation.as_str() {
            "rename-code-actions" => (
                "language/codeActions",
                json!({"document":document,
                "range":{"start":{"lineIndex":0,"columnIndex":0},"end":{"lineIndex":0,"columnIndex":6}},
                "diagnostics":[], "only":[]}),
            ),
            "rename-resolve" => (
                "language/resolveCodeAction",
                json!({"document":document,
                "providerData":{"title":"Rename target","data":{"fixture":true}}}),
            ),
            _ => (
                "language/rename",
                json!({"document":document,
                "position":{"lineIndex":0,"columnIndex":0},"newName":"renamed"}),
            ),
        };
        let result = pending
            .call(
                &mut connection,
                method,
                json!({"operationId":"rename-race", "request":request}),
            )
            .await;
        (connection, result)
    });
    fixture.wait_until_blocked();
    let synchronized = match update {
        RenameTargetUpdate::Synchronize => fixture.call(
            &mut worker,
            "language/synchronize",
            json!({
                "document":{"path":"target.demo", "languageId":"demo", "revision":2, "text":changed}
            }),
        ).await,
        RenameTargetUpdate::Close => {
            fixture.call(&mut worker, "language/close", json!({"path":"target.demo"})).await
        }
        RenameTargetUpdate::Cancel => fixture.call(
            &mut worker,
            "language/cancel",
            json!({"operationId":"rename-race"}),
        ).await,
    };
    fixture.release();
    let (connection, response) = rename.await.unwrap();
    assert!(synchronized.get("result").is_some(), "{synchronized}");
    if matches!(update, RenameTargetUpdate::Cancel) {
        assert!(response.get("error").is_some(), "{response}");
        fixture.server.close_connection(connection).await;
        return;
    }
    let edits = match option.as_str() {
        "rename-code-actions" => &response["result"]["actions"][0]["edit"]["entries"],
        "rename-resolve" => &response["result"]["edit"]["entries"],
        _ => &response["result"]["entries"],
    };
    let edit = &edits[0]["document"];
    assert_eq!(edit["expectedText"], original, "{option}: {response}");
    if option == "rename-sequential" {
        assert_eq!(
            edits[1]["document"]["expectedText"],
            original.replace("target", "renamed"),
            "{response}"
        );
    }
    assert_eq!(
        edit["edits"][0]["range"],
        json!({
            "start":{"lineIndex":0,"columnIndex":10},"end":{"lineIndex":0,"columnIndex":16}
        }),
        "{response}"
    );
    fixture.server.close_connection(connection).await;
}
