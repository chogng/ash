use super::*;
use crate::AppServer;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permissions;
use ash_protocol::CommandId;
use core_api::StartThreadRequest;
use serde_json::json;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

struct Model;
impl core_api::ModelService for Model {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        _: &'a ash_protocol::ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move { unreachable!("Import must not invoke a model") })
    }
}

async fn setup(root: &Path) -> (AppServer, Value) {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(Model),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("import-root").unwrap(),
            title: "import".into(),
        })
        .await
        .unwrap();
    server
        .environment_runtime
        .read()
        .unwrap()
        .dir_grants
        .add_dir(
            thread.session_id.clone(),
            Grant::for_session_tree(
                thread.session_id.clone(),
                Dir::open_local(root).unwrap(),
                GrantSource::HostConfiguration,
                Permissions::new([
                    Permission::BrowseFiles,
                    Permission::ReadFiles,
                    Permission::WriteFiles,
                    Permission::LoadInstructions,
                ]),
            ),
        )
        .unwrap();
    (server, json!({"sessionId":thread.session_id, "path":root}))
}

fn fixture(root: &Path) {
    std::fs::create_dir_all(root.join(".github/instructions")).unwrap();
    std::fs::write(root.join("AGENTS.md"), "Shared original").unwrap();
    std::fs::write(
        root.join(".github/copilot-instructions.md"),
        "Common imported rule. [Rust](instructions/rust.instructions.md)",
    )
    .unwrap();
    std::fs::write(
        root.join(".github/instructions/rust.instructions.md"),
        "---\napplyTo: '**/*.rs,**/Cargo.toml'\n---\nRust imported rule.",
    )
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_rpc_publishes_reviewed_files_and_retries_without_overwriting() {
    let root = tempfile::tempdir().unwrap();
    fixture(root.path());
    let (server, directory) = setup(root.path()).await;
    let mut connection = server.connection();
    let mut request_id = 0;
    let mut rpc = async |method: &str, params: Value| -> Value {
        request_id += 1;
        let response: Value = serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &json!({"jsonrpc":"2.0","id":request_id,"method":method,"params":params})
                        .to_string(),
                )
                .await,
        )
        .unwrap();
        assert!(response.get("error").is_none(), "{response}");
        response["result"].clone()
    };
    rpc(
        "initialize",
        json!({"clientInfo":{"name":"test","version":"1"},"capabilities":{}}),
    )
    .await;
    let preview = rpc(
        "instructions/importPreview",
        json!({"scope":"directory","source":"copilot","directory":directory,"sources":[]}),
    )
    .await;
    assert_eq!(preview["items"].as_array().unwrap().len(), 2);
    assert!(!root.path().join("ASH.md").exists());
    let params = json!({"scope":"directory","source":"copilot","directory":directory,"sources":[],"digest":preview["digest"]});
    let applied = rpc("instructions/import", params.clone()).await;
    assert!(
        applied["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["status"] == "imported"),
        "{applied}"
    );
    assert_eq!(
        std::fs::read_to_string(root.path().join("AGENTS.md")).unwrap(),
        "Shared original"
    );
    assert!(
        std::fs::read_to_string(root.path().join("ASH.md"))
            .unwrap()
            .contains("(.ash/instructions/copilot-rust.md)")
    );
    let snapshot = ash_instructions::InstructionCatalog::discover(root.path()).snapshot();
    assert!(snapshot.diagnostics().is_empty());
    assert!(
        snapshot
            .automatic_content(&[PathBuf::from("src/main.rs")])
            .unwrap()
            .contains("Rust imported rule.")
    );
    assert!(
        !snapshot
            .automatic_content(&[PathBuf::from("src/main.ts")])
            .unwrap()
            .contains("Rust imported rule.")
    );
    let retried = rpc("instructions/import", params.clone()).await;
    assert!(
        retried["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["status"] == "unchanged")
    );
    std::fs::write(root.path().join("ASH.md"), "User edited rule").unwrap();
    let conflict = rpc("instructions/import", params).await;
    assert_eq!(conflict["items"][0]["status"], "conflict");
    assert_eq!(
        std::fs::read_to_string(root.path().join("ASH.md")).unwrap(),
        "User edited rule"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_rejects_stale_sources_and_revoked_write_permission() {
    let root = tempfile::tempdir().unwrap();
    fixture(root.path());
    let (server, directory) = setup(root.path()).await;
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":[]}),
        )
        .await
        .unwrap();
    let params = json!({"scope":"directory","source":"copilot","directory":directory,"sources":[],"digest":preview["digest"]});
    std::fs::write(
        root.path().join(".github/copilot-instructions.md"),
        "Changed since preview",
    )
    .unwrap();
    assert!(
        server
            .instruction_import_processor()
            .instruction_import(&params)
            .await
            .is_err()
    );
    assert!(!root.path().join("ASH.md").exists());
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":[]}),
        )
        .await
        .unwrap();
    let session = serde_json::from_value(directory["sessionId"].clone()).unwrap();
    let runtime = server.environment_runtime.read().unwrap();
    let revision = runtime.dir_grants.revision(&session);
    runtime
        .dir_grants
        .set_permissions(
            &session,
            root.path(),
            revision,
            Permissions::new([Permission::ReadFiles, Permission::BrowseFiles]),
        )
        .unwrap();
    drop(runtime);
    assert!(
        server
            .instruction_import_processor().instruction_import(
                &json!({"scope":"directory","source":"copilot","directory":directory,"sources":[],"digest":preview["digest"]})
            )
            .await.is_err()
    );
    assert!(!root.path().join("ASH.md").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_preserves_manual_selection_and_rejects_invalid_targets() {
    let root = tempfile::tempdir().unwrap();
    fixture(root.path());
    std::fs::write(
        root.path()
            .join(".github/instructions/manual.instructions.md"),
        "---\ndescription: Manual rule\n---\nSelect explicitly",
    )
    .unwrap();
    std::fs::write(
        root.path()
            .join(".github/instructions/INVALID.instructions.md"),
        "---\napplyTo: '**'\n---\nInvalid target",
    )
    .unwrap();
    let (server, directory) = setup(root.path()).await;
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":[]}),
        )
        .await
        .unwrap();
    assert!(
        preview["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["status"] == "unsupported")
    );
    let selected = vec![".github/instructions/manual.instructions.md"];
    let preview = server
        .instruction_import_processor().instruction_import_preview(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":selected}),
        )
        .await.unwrap();
    server
        .instruction_import_processor().instruction_import(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":selected,"digest":preview["digest"]}),
        )
        .await.unwrap();
    let snapshot = ash_instructions::InstructionCatalog::discover(root.path()).snapshot();
    assert_eq!(
        snapshot.entries()[0].load_policy(),
        &ash_instructions::InstructionLoadPolicy::OnDemand
    );
    assert!(
        server
            .instruction_import_processor().instruction_import_preview(
                &json!({"scope":"directory","source":"copilot","directory":directory,"sources":["AGENTS.md"]})
            )
            .await.is_err()
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_refuses_symlink_targets_even_within_the_project() {
    let root = tempfile::tempdir().unwrap();
    fixture(root.path());
    std::fs::write(root.path().join("existing.md"), "").unwrap();
    std::os::unix::fs::symlink("existing.md", root.path().join("ASH.md")).unwrap();
    let (server, directory) = setup(root.path()).await;
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":[]}),
        )
        .await
        .unwrap();
    assert_eq!(preview["items"][0]["status"], "conflict");
    server
        .instruction_import_processor().instruction_import(&json!({"scope":"directory","source":"copilot","directory":directory,"sources":[],"digest":preview["digest"]}))
        .await.unwrap();
    assert_eq!(
        std::fs::read_to_string(root.path().join("existing.md")).unwrap(),
        ""
    );
    assert!(
        !root
            .path()
            .join(".ash/instructions/copilot-rust.md")
            .exists()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_binds_source_identity_and_reports_colliding_rule_names() {
    let root = tempfile::tempdir().unwrap();
    fixture(root.path());
    std::fs::write(root.path().join("CLAUDE.md"), "Other source").unwrap();
    let (server, directory) = setup(root.path()).await;
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(
            &json!({"scope":"directory","source":"copilot","directory":directory,"sources":[]}),
        )
        .await
        .unwrap();
    assert!(server.instruction_import_processor().instruction_import(&json!({"scope":"directory","source":"claude","directory":directory,"sources":[],"digest":preview["digest"]})).await.is_err());
    assert!(
        server
            .instruction_import_processor()
            .instruction_import_preview(
                &json!({"scope":"directory","directory":directory,"sources":[]})
            )
            .await
            .is_err()
    );
    assert!(!root.path().join("ASH.md").exists());
    std::fs::create_dir_all(root.path().join(".claude/rules/a")).unwrap();
    for path in [".claude/rules/a/b.md", ".claude/rules/a-b.md"] {
        std::fs::write(root.path().join(path), "Rule").unwrap();
    }
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(
            &json!({"scope":"directory","source":"claude","directory":directory,"sources":[]}),
        )
        .await
        .unwrap();
    assert_eq!(
        preview["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|item| item["status"] == "unsupported")
            .count(),
        2
    );
    server.instruction_import_processor().instruction_import(&json!({"scope":"directory","source":"claude","directory":directory,"sources":[],"digest":preview["digest"]})).await.unwrap();
    assert!(!root.path().join("ASH.md").exists());
}

fn grant_target(server: &AppServer, directory: &Value, root: &Path, permissions: Permissions) {
    let session: ash_protocol::SessionId =
        serde_json::from_value(directory["sessionId"].clone()).unwrap();
    server
        .environment_runtime
        .read()
        .unwrap()
        .dir_grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session,
                Dir::open_local(root).unwrap(),
                GrantSource::HostConfiguration,
                permissions,
            ),
        )
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_user_rpc_publishes_to_selected_home_and_refreshes_user_catalog() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(source.path().join(".claude/rules")).unwrap();
    std::fs::write(
        source.path().join(".claude/CLAUDE.md"),
        "User root [rule](rules/global.md) [notes](notes.md)",
    )
    .unwrap();
    std::fs::write(
        source.path().join(".claude/rules/global.md"),
        "User global rule",
    )
    .unwrap();
    std::fs::write(
        source.path().join(".claude/rules/rust.md"),
        "---\npaths: ['**/*.rs']\n---\nUser Rust rule",
    )
    .unwrap();
    std::fs::write(source.path().join(".claude/notes.md"), "Linked notes").unwrap();
    let (server, directory) = setup(source.path()).await;
    let home = Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(target.path()).unwrap(),
    ));
    let server = server.with_home(home.clone());
    grant_target(
        &server,
        &directory,
        target.path(),
        Permissions::new([
            Permission::ReadFiles,
            Permission::BrowseFiles,
            Permission::WriteFiles,
        ]),
    );
    let mut connection = server.connection();
    let mut id = 0;
    let mut rpc = async |method: &str, params: Value| {
        id += 1;
        let response: Value = serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}).to_string(),
                )
                .await,
        )
        .unwrap();
        assert!(response.get("error").is_none(), "{response}");
        response["result"].clone()
    };
    rpc(
        "initialize",
        json!({"clientInfo":{"name":"test","version":"1"},"capabilities":{}}),
    )
    .await;
    let preview = rpc(
        "instructions/importPreview",
        json!({"scope":"user","source":"claude","directory":directory,"sources":[]}),
    )
    .await;
    assert_eq!(
        PathBuf::from(preview["targetDirectory"].as_str().unwrap()),
        dunce::canonicalize(target.path()).unwrap()
    );
    assert_eq!(preview["items"].as_array().unwrap().len(), 3);
    assert!(
        preview["items"][0]["content"]
            .as_str()
            .unwrap()
            .contains("(instructions/claude-global.md)")
    );
    let content = preview["items"][0]["content"].as_str().unwrap();
    let notes_link = pulldown_cmark::Parser::new(content)
        .find_map(|event| match event {
            pulldown_cmark::Event::Start(pulldown_cmark::Tag::Link { dest_url, .. })
                if dest_url.ends_with("notes.md") =>
            {
                Some(dest_url.into_string())
            }
            _ => None,
        })
        .unwrap();
    assert_eq!(
        dunce::canonicalize(target.path().join(notes_link)).unwrap(),
        dunce::canonicalize(source.path().join(".claude/notes.md")).unwrap()
    );
    let params = json!({"scope":"user","source":"claude","directory":directory,"sources":[],"digest":preview["digest"]});
    let applied = rpc("instructions/import", params.clone()).await;
    assert!(
        applied["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["status"] == "imported")
    );
    assert!(!source.path().join("ASH.md").exists());
    assert!(!target.path().join(".ash").exists());
    let catalog = home.instructions();
    assert!(catalog.diagnostics().is_empty());
    let body = catalog
        .automatic_content(&[PathBuf::from("src/main.rs")])
        .unwrap();
    assert!(
        body.contains("User root")
            && body.contains("User global rule")
            && body.contains("User Rust rule")
    );
    assert!(
        !catalog
            .automatic_content(&[PathBuf::from("src/main.ts")])
            .unwrap()
            .contains("User Rust rule")
    );
    let listing = rpc(
        "instructions/list",
        json!({"sessionId":directory["sessionId"]}),
    )
    .await;
    assert!(
        listing["instructions"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["scope"] == "user")
    );
    assert_eq!(listing["instructions"].as_array().unwrap().len(), 3);
    let retry = rpc("instructions/import", params.clone()).await;
    assert!(
        retry["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["status"] == "unchanged")
    );
    std::fs::write(target.path().join("ASH.md"), "User edits").unwrap();
    let conflict = rpc("instructions/import", params).await;
    assert_eq!(conflict["items"][0]["status"], "conflict");
    assert_eq!(
        std::fs::read_to_string(target.path().join("ASH.md")).unwrap(),
        "User edits"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_user_checks_separate_target_permissions_scope_and_home_identity() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    std::fs::create_dir(source.path().join(".codex")).unwrap();
    std::fs::write(source.path().join(".codex/AGENTS.md"), "Ordinary").unwrap();
    std::fs::write(source.path().join(".codex/AGENTS.override.md"), "Override").unwrap();
    let (server, directory) = setup(source.path()).await;
    let request = json!({"scope":"user","source":"codex","directory":directory,"sources":[]});
    assert!(
        server
            .instruction_import_processor()
            .instruction_import_preview(&request)
            .await
            .is_err()
    );
    let mut server = server.with_home(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(target.path()).unwrap(),
    )));
    assert!(
        server
            .instruction_import_processor()
            .instruction_import_preview(&request)
            .await
            .is_err()
    );
    grant_target(
        &server,
        &directory,
        target.path(),
        Permissions::new([Permission::ReadFiles, Permission::BrowseFiles]),
    );
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(&request)
        .await
        .unwrap();
    assert_eq!(preview["items"][0]["content"], "Override");
    assert_eq!(preview["items"].as_array().unwrap().len(), 1);
    let apply = json!({"scope":"user","source":"codex","directory":directory,"sources":[],"digest":preview["digest"]});
    assert!(
        server
            .instruction_import_processor()
            .instruction_import(&apply)
            .await
            .is_err()
    );
    let session = serde_json::from_value(directory["sessionId"].clone()).unwrap();
    let runtime = server.environment_runtime.read().unwrap();
    runtime
        .dir_grants
        .set_permissions(
            &session,
            target.path(),
            runtime.dir_grants.revision(&session),
            Permissions::new([
                Permission::ReadFiles,
                Permission::BrowseFiles,
                Permission::WriteFiles,
            ]),
        )
        .unwrap();
    drop(runtime);
    let mut wrong_scope = apply.clone();
    wrong_scope["scope"] = json!("directory");
    assert!(
        server
            .instruction_import_processor()
            .instruction_import(&wrong_scope)
            .await
            .is_err()
    );
    grant_target(
        &server,
        &directory,
        other.path(),
        Permissions::new([
            Permission::ReadFiles,
            Permission::BrowseFiles,
            Permission::WriteFiles,
        ]),
    );
    server.home = Some(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(other.path()).unwrap(),
    )));
    assert!(
        server
            .instruction_import_processor()
            .instruction_import(&apply)
            .await
            .is_err()
    );
    assert!(!other.path().join("ASH.md").exists());
    server.home = Some(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(target.path()).unwrap(),
    )));
    std::fs::write(source.path().join(".codex/AGENTS.override.md"), "Changed").unwrap();
    assert!(
        server
            .instruction_import_processor()
            .instruction_import(&apply)
            .await
            .is_err()
    );
    assert!(!target.path().join("ASH.md").exists());
    for unsupported in ["cursor", "copilot"] {
        let mut request = request.clone();
        request["source"] = json!(unsupported);
        assert!(
            server
                .instruction_import_processor()
                .instruction_import_preview(&request)
                .await
                .is_err()
        );
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_import_user_rejects_symlink_rule_directory() {
    let source = tempfile::tempdir().unwrap();
    let target = tempfile::tempdir().unwrap();
    let actual = target.path().join("actual");
    std::fs::create_dir(&actual).unwrap();
    std::fs::create_dir_all(source.path().join(".claude/rules")).unwrap();
    std::fs::write(source.path().join(".claude/rules/global.md"), "User rule").unwrap();
    std::os::unix::fs::symlink(&actual, target.path().join("instructions")).unwrap();
    let (server, directory) = setup(source.path()).await;
    let server = server.with_home(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(target.path()).unwrap(),
    )));
    grant_target(
        &server,
        &directory,
        target.path(),
        Permissions::new([
            Permission::ReadFiles,
            Permission::BrowseFiles,
            Permission::WriteFiles,
        ]),
    );
    let request = json!({"scope":"user","source":"claude","directory":directory,"sources":[]});
    let preview = server
        .instruction_import_processor()
        .instruction_import_preview(&request)
        .await
        .unwrap();
    assert_eq!(preview["items"][0]["status"], "conflict");
    server.instruction_import_processor().instruction_import(&json!({"scope":"user","source":"claude","directory":directory,"sources":[],"digest":preview["digest"]})).await.unwrap();
    assert!(!actual.join("claude-global.md").exists());
}
