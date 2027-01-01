use super::*;
use crate::local_tools::LocalShellSessions;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_sandboxing::PreparedCommand;
use ash_sandboxing::SandboxBackend;
use ash_sandboxing::SandboxCommand;
use ash_sandboxing::SandboxError;
use ash_sandboxing::SandboxKind;
use ash_sandboxing::SandboxPolicy;
use std::fs;

struct PassThroughBackend;

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_review_binds_literal_redirects_and_denies_escaping_or_protected_targets() {
    let directory = tempfile::tempdir().unwrap();
    let suite = text_edit_suite(directory.path());
    let tools = tools_with_shell(suite);
    let prepare = async |script: &str| {
        let call = tool_call(
            "shell-command",
            json!({"program":"sh","arguments":["-c",script],"working_directory":"."}),
        );
        tools
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
    };
    let review = prepare("git status > result.txt").await.unwrap();
    let shell = review.shell().unwrap();
    assert!(shell.requires_confirmation);
    assert!(shell.session_prefixes.is_empty());
    assert!(
        review
            .action()
            .required_capabilities()
            .iter()
            .any(|capability| {
                capability.kind() == &CapabilityKind::FileWrite
                    && capability.scope().ends_with("/result.txt")
            })
    );

    let outside = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink(outside.path(), directory.path().join("escape")).unwrap();
    for script in [
        "git status > ../escape.txt",
        "git status > escape/marker",
        "git status > .env",
    ] {
        assert!(prepare(script).await.is_err(), "{script}");
    }
    let pending = prepare("git status > \"$TARGET\"").await.unwrap();
    assert!(pending.shell().unwrap().commands.is_empty());
    assert!(pending.requires_manual_confirmation());
}

#[test]
fn patch_move_review_checks_both_paths_and_preserves_the_move_header() {
    let directory = tempfile::tempdir().unwrap();
    fs::write(directory.path().join("old.txt"), "old\n").unwrap();
    let grant = authorization(directory.path());
    let authorized = grant.authorize(Permission::MutateRepository).unwrap();
    let source = directory.path().join("old.txt");
    let target = directory.path().join("new.txt");
    let patch = format!(
        "*** Begin Patch\n*** Update File: {}\n*** Move to: {}\n*** End Patch\n",
        source.display(),
        target.display()
    );
    let (_, rewritten, write) = super::super::materialize_patch_targets(
        std::slice::from_ref(&authorized),
        authorized.dir(),
        &patch,
        &[],
    )
    .unwrap();
    assert!(rewritten.contains("*** Update File: old.txt"));
    assert!(rewritten.contains("*** Move to: new.txt"));
    assert_eq!(write.targets.len(), 2);
    assert!(write.targets.iter().any(|path| path.ends_with("old.txt")));
    assert!(write.targets.iter().any(|path| path.ends_with("new.txt")));
    let outside = tempfile::tempdir().unwrap();
    let escaping = patch.replace(
        &target.display().to_string(),
        &outside.path().join("new.txt").display().to_string(),
    );
    assert!(
        super::super::materialize_patch_targets(
            std::slice::from_ref(&authorized),
            authorized.dir(),
            &escaping,
            &[]
        )
        .is_err()
    );
    assert_eq!(fs::read_to_string(source).unwrap(), "old\n");
    assert!(!target.exists());
}

#[test]
fn patch_review_protects_new_sensitive_targets_and_freezes_every_write_path() {
    let directory = tempfile::tempdir().unwrap();
    let grant = authorization(directory.path());
    let authorized = grant.authorize(Permission::WriteFiles).unwrap();
    let patch = "*** Begin Patch\n*** Add File: normal.txt\n+normal\n*** Add File: .vscode/tasks.json\n+{}\n*** End Patch";
    let (prepared, _, write) = super::super::materialize_patch_targets(
        std::slice::from_ref(&authorized),
        authorized.dir(),
        patch,
        &[],
    )
    .unwrap();
    assert!(write.protected);
    assert_eq!(write.targets.len(), 2);
    for path in ["normal.txt", ".vscode/tasks.json"] {
        assert!(
            prepared
                .path_policy()
                .allows(Path::new(path), ash_file_access::PathOperation::Write)
        );
    }
    assert!(!prepared.path_policy().allows(
        Path::new("other.txt"),
        ash_file_access::PathOperation::Write
    ));
    assert!(prepared.path_policy().allows(
        Path::new(".editorconfig"),
        ash_file_access::PathOperation::Read
    ));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn direct_write_review_follows_sensitive_aliases_and_rejects_retargeting() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    fs::create_dir(root.join(".vscode")).unwrap();
    fs::write(root.join(".vscode/tasks.json"), "{}").unwrap();
    fs::write(root.join("other.json"), "{}").unwrap();
    let alias = root.join("alias.json");
    std::os::unix::fs::symlink(".vscode/tasks.json", &alias).unwrap();
    let suite = text_edit_suite(root);
    let call = tool_call(
        "write_file",
        json!({"path": "alias.json", "content": "new content"}),
    );
    let review = suite
        .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
        .await
        .unwrap();
    let reviewed = review.file_write().unwrap();
    assert!(reviewed.protected);
    assert!(reviewed.targets[0].ends_with(".vscode/tasks.json"));

    fs::remove_file(&alias).unwrap();
    std::os::unix::fs::symlink("other.json", &alias).unwrap();
    let cancellation = ash_async_utils::CancellationSource::new().token();
    assert!(matches!(
        suite.execute_document_tool(&call, "direct", None, None, None, Some(reviewed), &cancellation).await,
        Err(CoreError::Policy(message)) if message.contains("target changed")
    ));
    assert_eq!(fs::read_to_string(root.join("other.json")).unwrap(), "{}");
    fs::remove_file(&alias).unwrap();
    std::os::unix::fs::symlink("missing.json", &alias).unwrap();
    assert!(
        suite
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .is_err()
    );
}

fn text_edit_suite(path: &std::path::Path) -> LocalToolSuite<PassThroughBackend> {
    local_tool_suite(path, PassThroughBackend)
}

fn tools_with_shell(suite: LocalToolSuite<PassThroughBackend>) -> Arc<dyn ToolService> {
    let reviewer = suite
        .shell
        .reviewer(suite.grant.clone(), suite.dir_grants.clone(), None);
    let executor = suite.shell.executor.clone();
    let source =
        crate::tool_composition::ToolSource::local(Arc::new(suite), Arc::new(ApproveDocuments))
            .unwrap()
            .with_executor(executor, ash_tools::EnvironmentId::local(), reviewer);
    crate::tool_composition::compose_test_tools(vec![source])
        .unwrap()
        .unwrap()
        .tools
}

fn local_tool_suite<B: SandboxBackend>(path: &std::path::Path, backend: B) -> LocalToolSuite<B> {
    let grant = authorization(path);
    let ripgrep =
        super::super::resolve_ripgrep(&ash_install_context::InstallContext::current()).unwrap();
    let shell = LocalShellSessions::new_with_action_policy_revision(
        grant.authorize(Permission::ExecuteCommands).unwrap(),
        ripgrep.clone(),
        backend,
        ActionPolicyRevision::new("test-policy-v1"),
        super::super::shell_sandbox(),
        Arc::default(),
    )
    .unwrap();
    LocalToolSuite::new(
        shell,
        Arc::new(search::Service::new(search::Backend::Ripgrep, ripgrep, None).unwrap()),
        Arc::new(crate::dir_grants::DirGrants::default()),
        grant,
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_attachments_only_authorize_visible_user_selections_in_this_thread() {
    use ash_protocol::LocalAttachmentKind;
    use ash_protocol::UserInput;
    use std::path::Path;

    let workspace = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let picked = outside.path().join("selected file.txt");
    let other = outside.path().join("other.txt");
    let folder = outside.path().join("shared");
    let child = folder.join("nested/notes.txt");
    fs::create_dir_all(child.parent().unwrap()).unwrap();
    for path in [&picked, &other, &child] {
        fs::write(path, "local text").unwrap();
    }
    let uri = |path: &Path| url::Url::from_file_path(path).unwrap().to_string();
    let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let session = SessionId::new("attachment-session").unwrap();
    let thread = ThreadId::new("attachment-thread").unwrap();
    let peer = ThreadId::new("peer-thread").unwrap();
    let start = async |target: &ThreadId, id: &str, input| {
        threads
            .start_turn(
                target,
                ash_core::StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    command_id: ash_protocol::CommandId::new(id).unwrap(),
                    expected_sequence: core_api::SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: "test-policy".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input,
                },
            )
            .await
            .unwrap()
            .turn_id
    };
    for target in [&thread, &peer] {
        threads
            .create_thread(ash_core::CreateThreadRequest {
                execution_target: None,
                agent_id: ash_protocol::AgentId::new("attachment-agent").unwrap(),
                origin: Default::default(),
                agent: None,
                session_id: session.clone(),
                thread_id: target.clone(),
                title: "inspect attachments".into(),
            })
            .await
            .unwrap();
    }
    let config = super::super::LocalToolConfig::default();
    let mut suite = text_edit_suite(workspace.path());
    suite.permission_requests = Some(super::super::permission_requests::PermissionRequests {
        threads: threads.clone(),
        grants: suite.dir_grants.clone(),
        authorization: suite.authorization.clone(),
        profile: config.sandbox_configuration().unwrap().0,
        requirements: config.requirements.unwrap().values,
        enabled: false,
        revision: ActionPolicyRevision::new("test-policy-v1"),
    });
    let resolve = async |path: &Path, permission| {
        suite
            .resolve(
                path.to_str().unwrap(),
                false,
                Some(&session),
                Some(&thread),
                permission,
            )
            .await
    };
    let file = crate::local_attachments::input(uri(&picked), LocalAttachmentKind::File).unwrap();
    let directory =
        crate::local_attachments::input(uri(&folder), LocalAttachmentKind::Directory).unwrap();
    assert!(
        crate::local_attachments::input(uri(&picked), LocalAttachmentKind::Directory).is_none()
    );
    assert!(
        crate::local_attachments::input("https://example.org/a".into(), LocalAttachmentKind::File)
            .is_none()
    );
    assert!(resolve(&picked, Permission::ReadFiles).await.is_err());

    let turn = start(
        &thread,
        "select",
        vec![
            file,
            directory,
            UserInput::Context {
                name: "other.txt".into(),
                content: format!("File: {}", uri(&other)),
                source_url: None,
                local_attachment: None,
            },
        ],
    )
    .await;
    let granted = resolve(&picked, Permission::ReadFiles).await.unwrap();
    assert!(
        !granted
            .authorization
            .path_policy()
            .allows(Path::new("other.txt"), ash_file_access::PathOperation::Read)
    );
    assert!(resolve(&other, Permission::ReadFiles).await.is_err());
    assert!(
        resolve(outside.path(), Permission::BrowseFiles)
            .await
            .is_err()
    );
    assert!(resolve(&picked, Permission::WriteFiles).await.is_err());
    assert!(resolve(&folder, Permission::ExecuteCommands).await.is_err());
    assert!(resolve(&folder, Permission::SearchFiles).await.is_ok());
    assert!(resolve(&folder, Permission::BrowseFiles).await.is_ok());
    assert!(resolve(&child, Permission::ReadFiles).await.is_ok());
    assert!(resolve(&child, Permission::WriteFiles).await.is_err());
    assert!(
        resolve(&folder.join("../other.txt"), Permission::ReadFiles)
            .await
            .is_err()
    );
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&other, folder.join("escape")).unwrap();
        assert!(
            resolve(&folder.join("escape"), Permission::ReadFiles)
                .await
                .is_err()
        );
    }
    threads
        .complete_turn(&thread, &turn, "done".into())
        .await
        .unwrap();
    let follow_up = || {
        vec![UserInput::Text {
            text: "read the file again".into(),
        }]
    };
    start(&thread, "follow-up", follow_up()).await;
    let peer_turn = start(&peer, "peer", follow_up()).await;
    assert!(resolve(&picked, Permission::ReadFiles).await.is_ok());
    assert!(
        suite
            .resolve(
                &uri(&child),
                false,
                Some(&session),
                Some(&thread),
                Permission::ReadFiles
            )
            .await
            .is_ok()
    );
    assert!(
        suite
            .resolve(
                &uri(&child),
                false,
                Some(&session),
                Some(&peer),
                Permission::ReadFiles
            )
            .await
            .is_err()
    );
    threads
        .complete_turn(&peer, &peer_turn, "done".into())
        .await
        .unwrap();
    let mut rewound = threads.read_thread(&thread).await.unwrap();
    rewound.items.retain(|item| {
        !matches!(item, ash_protocol::ThreadItem::UserContext { name, .. } if name == "selected file.txt")
    });
    assert!(
        crate::local_attachments::authorize(&rewound, &picked, Permission::ReadFiles).is_none()
    );
    assert!(crate::local_attachments::authorize(&rewound, &child, Permission::ReadFiles).is_some());
    rewound.items.retain(|item| item.turn_id() != &turn);
    assert!(crate::local_attachments::authorize(&rewound, &child, Permission::ReadFiles).is_none());
    #[cfg(unix)]
    {
        let selected = outside.path().join("selected-link");
        std::os::unix::fs::symlink(&folder, &selected).unwrap();
        let linked =
            crate::local_attachments::input(uri(&selected), LocalAttachmentKind::Directory)
                .unwrap();
        start(&peer, "select-link", vec![linked]).await;
        let snapshot = threads.read_thread(&peer).await.unwrap();
        let canonical_child = fs::canonicalize(&child).unwrap();
        for path in [&selected.join("nested/notes.txt"), &canonical_child] {
            assert!(
                crate::local_attachments::authorize(&snapshot, path, Permission::ReadFiles)
                    .is_some()
            );
        }
        fs::remove_file(&selected).unwrap();
        std::os::unix::fs::symlink(outside.path(), &selected).unwrap();
        assert!(
            crate::local_attachments::authorize(&snapshot, &canonical_child, Permission::ReadFiles)
                .is_none()
        );

        fs::rename(&folder, outside.path().join("original")).unwrap();
        std::os::unix::fs::symlink(outside.path(), &folder).unwrap();
        assert!(
            resolve(&folder.join("other.txt"), Permission::ReadFiles)
                .await
                .is_err()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn relative_paths_do_not_move_to_an_extra_root_when_cwd_lacks_permission() {
    let cwd = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    let mut suite = text_edit_suite(cwd.path());
    suite.grant = Grant::for_environment(
        Dir::open_local(cwd.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles, Permission::ExecuteCommands]),
    );
    let session = SessionId::new("stable-relative-directory").unwrap();
    suite
        .dir_grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session.clone(),
                Dir::open_local(extra.path()).unwrap(),
                GrantSource::ExplicitUser,
                Permissions::new([Permission::WriteFiles]),
            ),
        )
        .unwrap();
    assert!(
        suite
            .resolve(
                "created.txt",
                false,
                Some(&session),
                None,
                Permission::WriteFiles
            )
            .await
            .is_err()
    );
    let absolute = extra.path().join("created.txt");
    let resolved = suite
        .resolve(
            &absolute.display().to_string(),
            false,
            Some(&session),
            None,
            Permission::WriteFiles,
        )
        .await
        .unwrap();
    assert_eq!(
        resolved.absolute,
        dunce::canonicalize(extra.path())
            .unwrap()
            .join("created.txt")
    );
    let files = suite
        .dir_grants
        .snapshot_for(&session, Permission::WriteFiles)
        .unwrap()
        .unwrap();
    let patch = "*** Begin Patch\n*** Add File: created.txt\n+hello\n*** End Patch";
    assert!(
        super::super::materialize_patch_targets(
            files.authorizations(),
            suite.grant.dir(),
            patch,
            &[]
        )
        .is_err()
    );
    let absolute_patch = patch.replace("created.txt", &absolute.display().to_string());
    assert!(
        super::super::materialize_patch_targets(
            files.authorizations(),
            suite.grant.dir(),
            &absolute_patch,
            &[]
        )
        .is_ok()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn command_scope_keeps_cwd_read_only_and_includes_explicit_extra_write_roots() {
    let cwd = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    let mut suite = text_edit_suite(cwd.path());
    suite.grant = Grant::for_environment(
        Dir::open_local(cwd.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles, Permission::ExecuteCommands]),
    );
    let session = SessionId::new("separate-command-scope").unwrap();
    let extra_grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(extra.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles, Permission::WriteFiles]),
    );
    suite
        .dir_grants
        .add_dir(session.clone(), extra_grant.clone())
        .unwrap();
    let command = suite.grant.authorize(Permission::ExecuteCommands).unwrap();
    let scope = suite
        .sandbox_scope_for(&command, Some(&session), None)
        .await
        .unwrap();
    let files = scope
        .resolve_filesystem_with_continuous_patterns(
            ash_sandboxing::FileSystemAccess::DirectoryWrite,
        )
        .unwrap();
    assert_eq!(scope.command_dir(), command.dir());
    assert!(!files.allows_write(&command.dir().canonical_path().join("new.txt")));
    assert!(files.allows_write(&extra_grant.dir().canonical_path().join("new.txt")));
    extra_grant.revoke();
    assert!(
        suite
            .sandbox_scope_for(&command, Some(&session), None)
            .await
            .is_err()
    );
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn command_scope_enforces_cwd_and_extra_root_permissions_in_a_real_process() {
    let cwd = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    let mut suite = text_edit_suite(cwd.path());
    suite.grant = Grant::for_environment(
        Dir::open_local(cwd.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles, Permission::ExecuteCommands]),
    );
    let session = SessionId::new("real-command-scope").unwrap();
    let extra_dir = Dir::open_local(extra.path()).unwrap();
    suite
        .dir_grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session.clone(),
                extra_dir.clone(),
                GrantSource::ExplicitUser,
                Permissions::new([Permission::ReadFiles, Permission::WriteFiles]),
            ),
        )
        .unwrap();
    let command = suite.grant.authorize(Permission::ExecuteCommands).unwrap();
    let scope = suite
        .sandbox_scope_for(&command, Some(&session), None)
        .await
        .unwrap();
    let shell = LocalShellSessions::new_with_action_policy_revision(
        command.clone(),
        super::super::resolve_ripgrep(&ash_install_context::InstallContext::current()).unwrap(),
        exec_server::LocalSandbox::new(ash_install_context::InstallContext::current()).build(),
        ActionPolicyRevision::new("real-scope-test"),
        super::super::shell_sandbox(),
        Arc::default(),
    )
    .unwrap();
    fs::write(extra_dir.canonical_path().join(".env"), "private").unwrap();
    let request = ShellCommandRequest::new("/bin/sh", vec!["-c".into(),
        "test \"$PWD\" = \"$1\" || exit 90; if (printf forbidden > \"$2\") 2>/dev/null; then exit 91; fi; printf allowed > \"$3\" || exit 92; if cat \"$4\" 2>/dev/null; then exit 93; fi".into(),
        "scope-check".into(), command.dir().canonical_path().display().to_string(),
        command.dir().canonical_path().join("forbidden.txt").display().to_string(),
        extra_dir.canonical_path().join("allowed.txt").display().to_string(),
        extra_dir.canonical_path().join(".env").display().to_string()], ".").unwrap()
        .with_dir_root(command.dir().canonical_path());
    for authority in [
        ToolAuthorization::Sandboxed(super::super::shell_sandbox()),
        ToolAuthorization::UnsandboxedGrant {
            grant_id: ash_action_policy::GrantId::new("real-scope-approval"),
        },
    ] {
        let authority =
            super::super::local_command_authority(&authority, shell.shell_policy, Some(&scope))
                .unwrap();
        let output = shell
            .executor
            .execute_authorized_scoped(
                request.clone(),
                authority,
                &ash_async_utils::CancellationSource::new().token(),
                Some(&scope),
            )
            .unwrap();
        let ash_shell_command::CommandExecutionOutcome::Completed(result) = output else {
            panic!("command failed: {output:?}");
        };
        assert_eq!(result.exit_code, Some(0), "{result:?}");
    }
    assert!(!cwd.path().join("forbidden.txt").exists());
    assert_eq!(
        fs::read_to_string(extra.path().join("allowed.txt")).unwrap(),
        "allowed"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_catalog_reports_file_grants_for_optional_tools() {
    use crate::tool_composition::ReloadableTools;
    use ash_app_server_protocol::protocol::agent::ToolAuthorityDto;

    let root = tempfile::tempdir().unwrap();
    let suite = text_edit_suite(root.path());
    let source = crate::local_tools::LocalToolComposition::without_executors(
        Arc::new(suite),
        Arc::new(ApproveDocuments),
    )
    .into_tool_source()
    .unwrap();
    let generation = crate::tool_composition::compose_test_tools(vec![source]).unwrap();
    let tools = generation.as_ref().unwrap().tools.clone();
    let catalog = ReloadableTools::new(generation).catalog();
    for (name, arguments, expected) in [
        (
            "read_file",
            json!({"path":"reference.txt"}),
            ToolAuthorityDto::DirectoryRead,
        ),
        (
            "write_file",
            json!({"path":"reference.txt"}),
            ToolAuthorityDto::DirectoryWrite,
        ),
    ] {
        let entry = catalog.iter().find(|entry| entry.name == name).unwrap();
        assert_eq!(entry.authority, expected, "{name}");
        let review = tools
            .prepare_with_facts(
                &tool_call(name, arguments),
                &ash_core::ToolExecutionFacts::test_turn(),
            )
            .await
            .unwrap();
        let capabilities = review.action().required_capabilities();
        assert!(
            capabilities
                .iter()
                .any(|cap| cap.kind() == &CapabilityKind::FileRead)
        );
        assert_eq!(
            capabilities
                .iter()
                .any(|cap| cap.kind() == &CapabilityKind::FileWrite),
            entry.authority == ToolAuthorityDto::DirectoryWrite,
            "{name}",
        );
    }
}

#[test]
fn execution_policy_only_admits_parallel_calls_from_opted_in_handlers() {
    let dir = tempfile::tempdir().unwrap();
    let suite = tools_with_shell(text_edit_suite(dir.path()));
    for name in ["read_file", "grep", "glob"] {
        assert!(
            suite.supports_parallel(&tool_call(name, json!({}))),
            "{name}"
        );
    }
    for name in ["edit", "shell-command", "unknown"] {
        assert!(
            !suite.supports_parallel(&tool_call(name, json!({}))),
            "{name}"
        );
    }
}

#[test]
fn bound_tool_activity_keeps_the_actual_file_search_and_command_inputs() {
    use ash_protocol::ToolActivity;
    let dir = tempfile::tempdir().unwrap();
    let suite = tools_with_shell(text_edit_suite(dir.path()));
    let path = dir.path().join("daemon.rs").display().to_string();
    let cases = [
        (
            "read_file",
            json!({"path":path,"offset":7,"limit":40}),
            ToolActivity::FileRead {
                path: path.clone(),
                offset: 7,
                limit: 40,
            },
        ),
        (
            "read_file",
            json!({"path":path,"offset":null,"limit":null}),
            ToolActivity::FileRead {
                path: path.clone(),
                offset: 1,
                limit: 2000,
            },
        ),
        (
            "grep",
            json!({"pattern":"start_daemon","path":null,"glob":null,"case_insensitive":false,"output_mode":"content"}),
            ToolActivity::FileSearch {
                pattern: "start_daemon".into(),
                path: Dir::open_local(dir.path())
                    .unwrap()
                    .canonical_path()
                    .display()
                    .to_string(),
            },
        ),
        (
            "glob",
            json!({"pattern":"*.rs","path":path}),
            ToolActivity::FileList {
                pattern: "*.rs".into(),
                path: path.clone(),
            },
        ),
        (
            "edit",
            json!({"path":path,"old_string":"old","new_string":"new"}),
            ToolActivity::FileEdit { path },
        ),
        (
            "shell-command",
            json!({"program":"just","arguments":["test","a b"],"working_directory":"."}),
            ToolActivity::Command {
                program: "just".into(),
                arguments: vec!["test".into(), "a b".into()],
                working_directory: ".".into(),
            },
        ),
    ];
    for (name, arguments, expected) in cases {
        let binding = suite
            .bind_call(
                &tool_call(name, arguments),
                ash_protocol::ToolCallCaller::Direct,
            )
            .unwrap()
            .unwrap();
        assert_eq!(binding.activity, Some(expected));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_file_defaults_to_2000_lines_and_accepts_larger_ranges() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("numbered.txt");
    fs::write(&path, "line\n".repeat(2000) + "last\n").unwrap();
    let suite = text_edit_suite(dir.path());
    let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
    let token = ash_async_utils::CancellationSource::new().token();
    let read = async |offset: Option<u64>, limit: Option<u64>| {
        let call = tool_call(
            "read_file",
            json!({"path":path,"offset":offset,"limit":limit}),
        );
        let ToolExecutionOutput::Success(text) = suite
            .execute_scoped(&call, &authority, &token, "direct", None, None)
            .await
            .unwrap()
        else {
            panic!("expected a successful read");
        };
        text
    };
    let first = read(None, None).await;
    assert!(first.starts_with("     1\tline\n"));
    let (lines, continuation) = first.rsplit_once('\n').unwrap();
    assert_eq!(lines.lines().count(), 2000);
    assert!(continuation.contains("offset=2001"));
    assert_eq!(read(Some(2001), None).await, "  2001\tlast");
    let all = read(None, Some(2001)).await;
    assert_eq!(all.lines().count(), 2001);
    assert!(all.ends_with("  2001\tlast"));
    assert_eq!(read(Some(u64::MAX), Some(1)).await, "");

    let long = "界".repeat(2000);
    fs::write(&path, format!("first\r\n{long}🙂\r\n\r\nlast")).unwrap();
    assert_eq!(
        read(Some(2), Some(1)).await,
        format!(
            "     2\t{long} [... line truncated ...]\n[... more lines available, continue with offset=3]"
        )
    );
    assert_eq!(
        read(Some(3), Some(u64::MAX)).await,
        "     3\t\n     4\tlast"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_file_resumes_distant_offsets_and_huge_lines_without_permitting_large_edits() {
    use std::io::Write;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("large.log");
    {
        let mut file = fs::File::create(&path).unwrap();
        let block = vec![b'x'; 64 * 1024];
        for _ in 0..(MAX_READ_SCAN_BYTES * 2 / block.len()) {
            file.write_all(&block).unwrap();
        }
        file.write_all(b"end\nsecond\nthird\n").unwrap();
    }
    let length = fs::metadata(&path).unwrap().len();
    let suite = text_edit_suite(dir.path());
    let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
    let token = ash_async_utils::CancellationSource::new().token();
    let execute = async |call: ToolCall| {
        suite
            .execute_scoped(&call, &authority, &token, "direct", None, None)
            .await
            .unwrap()
    };
    let read = async |offset: u64| {
        let result = execute(tool_call(
            "read_file",
            json!({"path":path,"offset":offset,"limit":1}),
        ))
        .await;
        let ToolExecutionOutput::Success(text) = result else {
            panic!("{result:?}")
        };
        text
    };
    assert_eq!(
        read(3).await,
        "[... scan limit reached at byte 10485760, continue with offset=3]"
    );
    assert_eq!(
        read(3).await,
        "[... scan limit reached at byte 20971520, continue with offset=3]"
    );
    assert_eq!(read(3).await, "     3\tthird");
    let first = read(1).await;
    assert_eq!(
        first,
        format!(
            "     1\t{} [... line truncated ...]\n[... line tail skipped on next read, continue with offset=2]",
            "x".repeat(2000)
        )
    );
    assert_eq!(
        read(2).await,
        "[... scan limit reached at byte 10493772, continue with offset=2]"
    );
    assert_eq!(
        read(2).await,
        "     2\tsecond\n[... more lines available, continue with offset=3]"
    );
    for call in [
        tool_call("write_file", json!({"path":path,"content":"replacement"})),
        tool_call(
            "edit",
            json!({"path":path,"old_string":"second","new_string":"new","replace_all":false}),
        ),
    ] {
        assert!(
            matches!(execute(call).await, ToolExecutionOutput::Failure(message) if message.contains("10 MiB"))
        );
    }
    assert_eq!(fs::metadata(&path).unwrap().len(), length);
    let new_path = dir.path().join("new.txt");
    let create = tool_call(
        "write_file",
        json!({"path":new_path,"content":"y".repeat(MAX_WRITE_FILE_BYTES+1)}),
    );
    assert!(
        matches!(execute(create).await, ToolExecutionOutput::Failure(message) if message.contains("10 MiB"))
    );
    assert!(!new_path.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_file_pages_include_numbering_and_resume_at_the_first_omitted_line() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("multibyte.txt");
    let body = "界".repeat(1992);
    fs::write(
        &path,
        (1..=100)
            .map(|n| format!("{n:03} {body}\r\n"))
            .collect::<String>(),
    )
    .unwrap();
    let suite = text_edit_suite(dir.path());
    let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
    let token = ash_async_utils::CancellationSource::new().token();
    let mut offset = 1;
    let mut pages = 0;
    while offset <= 100 {
        let call = tool_call(
            "read_file",
            json!({"path":path, "offset":offset, "limit":u64::MAX}),
        );
        let ToolExecutionOutput::Success(text) = suite
            .execute_scoped(&call, &authority, &token, "direct", None, None)
            .await
            .unwrap()
        else {
            panic!("expected a successful read");
        };
        assert!(text.len() <= 256 * 1024);
        let previous = offset;
        for line in text.lines() {
            if line.starts_with("[...") {
                assert_eq!(
                    line,
                    format!("[... more lines available, continue with offset={offset}]")
                );
            } else {
                assert_eq!(line, format!("{offset:>6}\t{offset:03} {body}"));
                offset += 1;
            }
        }
        assert!(offset > previous);
        assert_eq!(text.ends_with(']'), offset <= 100);
        pages += 1;
    }
    assert_eq!(offset, 101);
    assert_eq!(pages, 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_file_defers_unread_text_validation_until_edit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("partial.txt");
    let mut original = b"first\n".to_vec();
    original.extend_from_slice(&[b'x'; 8192]);
    original.push(0);
    fs::write(&path, &original).unwrap();
    let suite = text_edit_suite(dir.path());
    let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
    let token = ash_async_utils::CancellationSource::new().token();
    let read = tool_call("read_file", json!({"path":path,"offset":1,"limit":1}));
    let page = suite
        .execute_scoped(&read, &authority, &token, "direct", None, None)
        .await
        .unwrap();
    assert!(
        matches!(page, ToolExecutionOutput::Success(text) if text.contains("first") && text.contains("offset=2"))
    );
    let write = tool_call("write_file", json!({"path":path,"content":"replacement"}));
    let error = suite
        .execute_scoped(&write, &authority, &token, "direct", None, None)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("binary document"));
    assert_eq!(fs::read(&path).unwrap(), original);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_file_partial_edits_reject_changed_or_deleted_unseen_content() {
    for change in ["rewrite", "replace", "delete"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("partial.txt");
        fs::write(&path, "one\ntwo\n").unwrap();
        let suite = text_edit_suite(dir.path());
        let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
        let token = ash_async_utils::CancellationSource::new().token();
        let execute = async |call: ToolCall| {
            suite
                .execute_scoped(&call, &authority, &token, "direct", None, None)
                .await
                .unwrap()
        };
        let read = || tool_call("read_file", json!({"path":path,"offset":1,"limit":1}));
        let edit = || {
            tool_call(
                "edit",
                json!({"path":path,"old_string":"one","new_string":"new","replace_all":false}),
            )
        };
        assert!(matches!(
            execute(read()).await,
            ToolExecutionOutput::Success(_)
        ));
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        if change == "delete" {
            fs::remove_file(&path).unwrap();
            let write = tool_call("write_file", json!({"path":path,"content":"new"}));
            assert!(matches!(
                execute(write).await,
                ToolExecutionOutput::Failure(_)
            ));
            assert!(!path.exists());
            continue;
        }
        if change == "replace" {
            fs::rename(&path, dir.path().join("old.txt")).unwrap();
        }
        fs::write(&path, "one\nsix\n").unwrap();
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(
            matches!(execute(edit()).await, ToolExecutionOutput::Failure(_)),
            "{change}"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "one\nsix\n");
        assert!(matches!(
            execute(read()).await,
            ToolExecutionOutput::Success(_)
        ));
        assert!(matches!(
            execute(edit()).await,
            ToolExecutionOutput::Success(_)
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), "new\nsix\n");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn document_writes_reacquire_snapshots_when_the_write_grant_selects_a_different_root() {
    for changed_on_disk in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let nested = temp.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let path = nested.join("file");
        fs::write(&path, "old").unwrap();
        let suite = text_edit_suite(temp.path());
        let session = SessionId::new("document-roots").unwrap();
        let token = ash_async_utils::CancellationSource::new().token();
        assert!(matches!(
            suite
                .execute_document_tool(
                    &tool_call("read_file", json!({"path":path,"offset":null,"limit":null})),
                    "document-roots",
                    Some(&session),
                    None,
                    None,
                    None,
                    &token,
                )
                .await
                .unwrap(),
            ToolExecutionOutput::Success(_)
        ));
        // Only writes select this narrower root; reads still use the original grant.
        suite
            .dir_grants
            .add_dir(
                session.clone(),
                Grant::for_session_tree(
                    session.clone(),
                    Dir::open_local(&nested).unwrap(),
                    GrantSource::ExplicitUser,
                    Permissions::new([Permission::WriteFiles]),
                ),
            )
            .unwrap();
        if changed_on_disk {
            fs::write(&path, "external").unwrap();
        }
        let result = suite
            .execute_document_tool(
                &tool_call("write_file", json!({"path":path,"content":"new"})),
                "document-roots",
                Some(&session),
                None,
                None,
                None,
                &token,
            )
            .await
            .unwrap();
        if changed_on_disk {
            assert!(
                matches!(result, ToolExecutionOutput::Failure(_)),
                "{result:?}"
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        } else {
            assert!(
                matches!(result, ToolExecutionOutput::Success(_)),
                "{result:?}"
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_text_edits_preserve_file_format_and_allow_subsequent_writes() {
    for file_eol in ["\n", "\r\n"] {
        for model_eol in ["\n", "\r\n"] {
            for eof in ["", file_eol] {
                let dir = tempfile::tempdir().unwrap();
                let path = dir.path().join("file.txt");
                fs::write(&path, format!("first{file_eol}old{file_eol}last{eof}")).unwrap();
                let suite = text_edit_suite(dir.path());
                let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
                let cancellation = ash_async_utils::CancellationSource::new().token();
                for call in [
                    tool_call(
                        "read_file",
                        json!({"path": path, "offset": null, "limit": null}),
                    ),
                    tool_call(
                        "edit",
                        json!({"path": path, "old_string": format!("old{model_eol}last"), "new_string": format!("new{model_eol}last"), "replace_all": false}),
                    ),
                ] {
                    assert!(matches!(
                        suite
                            .execute_scoped(&call, &authority, &cancellation, "direct", None, None)
                            .await
                            .unwrap(),
                        ToolExecutionOutput::Success(_)
                    ));
                }
                assert_eq!(
                    fs::read_to_string(&path).unwrap(),
                    format!("first{file_eol}new{file_eol}last{eof}")
                );
                // The normalized bytes, rather than the model input, must be the
                // revision recorded for the next mutation in this conversation.
                let rewrite = tool_call(
                    "write_file",
                    json!({"path": path, "content": format!("rewritten{model_eol}last{model_eol}")}),
                );
                assert!(matches!(
                    suite
                        .execute_scoped(&rewrite, &authority, &cancellation, "direct", None, None)
                        .await
                        .unwrap(),
                    ToolExecutionOutput::Success(_)
                ));
                assert_eq!(
                    fs::read_to_string(&path).unwrap(),
                    format!("rewritten{file_eol}last{eof}")
                );
                let edit = tool_call(
                    "edit",
                    json!({"path": path, "old_string": "rewritten", "new_string": "final", "replace_all": false}),
                );
                assert!(matches!(
                    suite
                        .execute_scoped(&edit, &authority, &cancellation, "direct", None, None)
                        .await
                        .unwrap(),
                    ToolExecutionOutput::Success(_)
                ));
                assert_eq!(
                    fs::read_to_string(&path).unwrap(),
                    format!("final{file_eol}last{eof}")
                );
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_replacements_match_mixed_endings_without_rewriting_untouched_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file.txt");
    fs::write(&path, "头🙂\n旧🙂\r\nmore\n旧🙂\nmore\r\n尾🙂\r\n").unwrap();
    let suite = text_edit_suite(dir.path());
    let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
    let cancellation = ash_async_utils::CancellationSource::new().token();
    let read = tool_call(
        "read_file",
        json!({"path": path, "offset": null, "limit": null}),
    );
    assert!(matches!(
        suite
            .execute_scoped(&read, &authority, &cancellation, "direct", None, None)
            .await
            .unwrap(),
        ToolExecutionOutput::Success(_)
    ));
    let edit = tool_call(
        "edit",
        json!({"path": path, "old_string": "旧🙂\nmore", "new_string": "changed\r\nnext", "replace_all": true}),
    );
    assert!(matches!(
        suite
            .execute_scoped(&edit, &authority, &cancellation, "direct", None, None)
            .await
            .unwrap(),
        ToolExecutionOutput::Success(_)
    ));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "头🙂\nchanged\nnext\nchanged\nnext\r\n尾🙂\r\n"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_new_file_writes_follow_editorconfig_and_existing_content_takes_precedence() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(".editorconfig"), "root = true\n[*]\nend_of_line = lf\ninsert_final_newline = true\n[{*.bat,*.cmd}]\nend_of_line = crlf\n").unwrap();
    let suite = text_edit_suite(dir.path());
    let authority = ToolAuthorization::Sandboxed(super::super::read_only_sandbox());
    let cancellation = ash_async_utils::CancellationSource::new().token();
    for (name, expected) in [("new.txt", "one\ntwo\n"), ("new.bat", "one\r\ntwo\r\n")] {
        let path = dir.path().join("new").join(name);
        let write = tool_call("write_file", json!({"path": path, "content": "one\r\ntwo"}));
        assert!(matches!(
            suite
                .execute_scoped(&write, &authority, &cancellation, "direct", None, None)
                .await
                .unwrap(),
            ToolExecutionOutput::Success(_)
        ));
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    }
    let path = dir.path().join("existing.txt");
    fs::write(&path, "one\r\ntwo").unwrap();
    for call in [
        tool_call(
            "read_file",
            json!({"path": path, "offset": null, "limit": null}),
        ),
        tool_call(
            "write_file",
            json!({"path": path, "content": "changed\nlast\n"}),
        ),
    ] {
        assert!(matches!(
            suite
                .execute_scoped(&call, &authority, &cancellation, "direct", None, None)
                .await
                .unwrap(),
            ToolExecutionOutput::Success(_)
        ));
    }
    assert_eq!(fs::read_to_string(path).unwrap(), "changed\r\nlast");
}

impl SandboxBackend for PassThroughBackend {
    fn kind(&self) -> SandboxKind {
        SandboxKind::Unrestricted
    }

    fn prepare(
        &self,
        command: &SandboxCommand,
        _: SandboxPolicy,
        _: &Dir,
    ) -> Result<PreparedCommand, SandboxError> {
        Ok(PreparedCommand::unrestricted(command))
    }

    fn prepare_scoped(
        &self,
        command: &SandboxCommand,
        _: SandboxPolicy,
        _: &ash_sandboxing::SandboxScope,
    ) -> Result<PreparedCommand, SandboxError> {
        Ok(PreparedCommand::unrestricted(command))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dir_resolution_is_bound_to_the_exact_session_and_grant() {
    let cwd_dir = tempfile::tempdir().unwrap();
    let session_dir = tempfile::tempdir().unwrap();
    let session_file = session_dir.path().join("extra.txt");
    std::fs::write(&session_file, "extra").unwrap();
    let cwd_grant = authorization(cwd_dir.path());
    let session_grant = authorization(session_dir.path());
    let dir = session_grant.dir().clone();
    let cwd_authorization = cwd_grant.authorize(Permission::ExecuteCommands).unwrap();
    let access = Arc::new(crate::dir_grants::DirGrants::default());
    let session_id = SessionId::new("session-with-extra").unwrap();
    access
        .add_dir(
            session_id.clone(),
            Grant::for_session_tree(
                session_id.clone(),
                session_grant.dir().clone(),
                session_grant.source(),
                session_grant.permissions().clone(),
            ),
        )
        .unwrap();
    let ripgrep =
        super::super::resolve_ripgrep(&ash_install_context::InstallContext::current()).unwrap();
    let shell = LocalShellSessions::new_with_action_policy_revision(
        cwd_authorization,
        ripgrep.clone(),
        PassThroughBackend,
        ActionPolicyRevision::new("test-policy-v1"),
        super::super::shell_sandbox(),
        Arc::default(),
    )
    .unwrap();
    let grep =
        Arc::new(search::Service::new(search::Backend::Ripgrep, ripgrep.clone(), None).unwrap());
    let suite = LocalToolSuite::new(shell, grep, Arc::clone(&access), cwd_grant);

    let resolved = suite
        .resolve(
            &session_file.display().to_string(),
            true,
            Some(&session_id),
            None,
            Permission::InspectRepository,
        )
        .await
        .unwrap();
    assert_eq!(
        resolved.absolute,
        dunce::canonicalize(&session_file).unwrap()
    );
    let read = suite
        .execute_document_tool(
            &tool_call(
                "read_file",
                serde_json::json!({
                    "path": session_file.display().to_string(),
                    "offset": null,
                    "limit": null,
                }),
            ),
            "thread",
            Some(&session_id),
            None,
            None,
            None,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert!(matches!(read, ToolExecutionOutput::Success(text) if text.contains("extra")));
    let created = session_dir.path().join("created.txt");
    let write = suite
        .execute_document_tool(
            &tool_call(
                "write_file",
                serde_json::json!({
                    "path": created.display().to_string(),
                    "content": "created"
                }),
            ),
            "thread",
            Some(&session_id),
            None,
            None,
            None,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert!(matches!(write, ToolExecutionOutput::Success(_)));
    assert_eq!(std::fs::read_to_string(created).unwrap(), "created");
    let denied = session_dir.path().join(".env");
    std::fs::write(&denied, "secret").unwrap();
    for permission in [Permission::InspectRepository, Permission::MutateRepository] {
        let Err(error) = suite
            .resolve(
                &denied.display().to_string(),
                true,
                Some(&session_id),
                None,
                permission,
            )
            .await
        else {
            panic!("denied path unexpectedly resolved")
        };
        assert!(error.contains("denied by the local filesystem policy"));
    }
    let alias = session_dir.path().join("alias");
    std::fs::hard_link(&denied, &alias).unwrap();
    let Err(error) = suite
        .resolve(
            &alias.display().to_string(),
            true,
            Some(&session_id),
            None,
            Permission::InspectRepository,
        )
        .await
    else {
        panic!("hard-link alias unexpectedly resolved")
    };
    assert!(error.contains("hard links"));
    std::fs::remove_file(alias).unwrap();
    assert!(
        suite
            .resolve(
                &session_file.display().to_string(),
                true,
                Some(&SessionId::new("other-session").unwrap()),
                None,
                Permission::InspectRepository,
            )
            .await
            .is_err()
    );

    assert_eq!(
        access.remove_dir(&session_id, dir.canonical_path()),
        ash_file_access::Mutation::RemovedDir
    );
    assert!(
        suite
            .resolve(
                &session_file.display().to_string(),
                true,
                Some(&session_id),
                None,
                Permission::InspectRepository,
            )
            .await
            .is_err()
    );
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_tools_read_a_large_workspace_without_scanning_every_entry() {
    let dir = tempfile::tempdir().unwrap();
    let build = dir.path().join("build");
    fs::create_dir(&build).unwrap();
    for index in 0..50_001 {
        fs::File::create(build.join(format!("entry-{index}"))).unwrap();
    }
    let public = dir.path().join("public.txt");
    fs::write(&public, "public-value").unwrap();
    let nested = dir.path().join("config");
    fs::create_dir(&nested).unwrap();
    let private = nested.join(".env");
    fs::write(&private, "private-value").unwrap();
    let grant = authorization(dir.path());
    let ripgrep =
        super::super::resolve_ripgrep(&ash_install_context::InstallContext::current()).unwrap();
    let shell = LocalShellSessions::new(
        grant.authorize(Permission::ExecuteCommands).unwrap(),
        ripgrep.clone(),
        PassThroughBackend,
    )
    .unwrap();
    let grep = Arc::new(search::Service::new(search::Backend::Ripgrep, ripgrep, None).unwrap());
    let suite = LocalToolSuite::new(
        shell,
        grep,
        Arc::new(crate::dir_grants::DirGrants::default()),
        grant,
    );
    let read = suite
        .execute_document_tool(
            &tool_call(
                "read_file",
                serde_json::json!({"path": public, "offset": null, "limit": null}),
            ),
            "thread",
            None,
            None,
            None,
            None,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert!(matches!(read, ToolExecutionOutput::Success(text) if text.contains("public-value")));
    let denied = suite
        .execute_document_tool(
            &tool_call(
                "read_file",
                serde_json::json!({"path": private, "offset": null, "limit": null}),
            ),
            "thread",
            None,
            None,
            None,
            None,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await;
    assert!(
        matches!(denied, Err(error) if error.to_string().contains("denied by the local filesystem policy"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_session_tool_returns_early_then_drives_the_same_process() {
    let cwd_dir = tempfile::tempdir().unwrap();
    let grant = authorization(cwd_dir.path());
    let shell_authorization = grant.authorize(Permission::ExecuteCommands).unwrap();
    let access = Arc::new(crate::dir_grants::DirGrants::default());
    let session_id = SessionId::new("session-command").unwrap();
    let thread_id = ThreadId::new("thread-command").unwrap();
    access
        .add_dir(
            session_id.clone(),
            Grant::for_session_tree(
                session_id.clone(),
                grant.dir().clone(),
                grant.source(),
                grant.permissions().clone(),
            ),
        )
        .unwrap();
    let ripgrep =
        super::super::resolve_ripgrep(&ash_install_context::InstallContext::current()).unwrap();
    let shell = LocalShellSessions::new_with_action_policy_revision(
        shell_authorization,
        ripgrep.clone(),
        PassThroughBackend,
        ActionPolicyRevision::new("test-policy-v1"),
        super::super::shell_sandbox(),
        Arc::default(),
    )
    .unwrap();
    let grep =
        Arc::new(search::Service::new(search::Backend::Ripgrep, ripgrep.clone(), None).unwrap());
    let suite = LocalToolSuite::new(shell, grep, access, authorization(cwd_dir.path()));
    #[cfg(windows)]
    let (program, arguments) = (
        std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe")
            .display()
            .to_string(),
        vec![
            "-NoLogo".to_owned(),
            "-NoProfile".to_owned(),
            "-NonInteractive".to_owned(),
            "-Command".to_owned(),
            "$line=[Console]::In.ReadLine(); [Console]::Out.Write(\"got:$line\")".to_owned(),
        ],
    );
    #[cfg(unix)]
    let (program, arguments) = (
        "/bin/sh".to_owned(),
        vec![
            "-c".to_owned(),
            "read line; printf 'got:%s' \"$line\"".to_owned(),
        ],
    );
    let cancellation = ash_async_utils::CancellationSource::new();
    let authority = ToolAuthorization::Sandboxed(super::super::shell_sandbox());
    let start = suite
        .shell_session(
            &tool_call(
                "shell-session",
                serde_json::json!({
                    "action": "start",
                    "session_id": null,
                    "program": program,
                    "arguments": arguments,
                    "working_directory": cwd_dir.path().display().to_string(),
                    "input": null,
                    "stdout_cursor": null,
                    "stderr_cursor": null,
                    "wait_ms": 0,
                }),
            ),
            &authority,
            &cancellation.token(),
            &session_id,
            &thread_id,
            None,
        )
        .await
        .unwrap();
    let ToolExecutionOutput::Success(start) = start else {
        panic!("session start failed")
    };
    let start: serde_json::Value = serde_json::from_str(&start).unwrap();
    assert_eq!(start["status"], "running");
    let command_id = start["session_id"].as_str().unwrap();
    let id = CommandSessionId::new(command_id).unwrap();
    let snapshot = suite.background_shells(&session_id, &thread_id, Some(&id));
    assert_eq!(snapshot.commands.len(), 1);
    assert_eq!(snapshot.commands[0].0, id);
    assert!(snapshot.commands[0].1.starts_with(&program));
    assert_eq!(
        snapshot.output.unwrap().status,
        CommandSessionStatus::Running
    );
    let foreign_thread = ThreadId::new("unrelated-thread").unwrap();
    let foreign = suite.background_shells(&session_id, &foreign_thread, Some(&id));
    assert!(foreign.commands.is_empty());
    assert!(foreign.output.is_none());
    assert!(
        !suite
            .stop_background_shell(&session_id, &foreign_thread, &id)
            .unwrap()
    );
    suite
        .shell_session(
            &tool_call(
                "shell-session",
                serde_json::json!({"action":"write","session_id":command_id,"input":"hello\n"}),
            ),
            &authority,
            &cancellation.token(),
            &session_id,
            &thread_id,
            None,
        )
        .await
        .unwrap();
    let mut stdout = String::new();
    let mut stdout_cursor = 0;
    let mut stderr_cursor = 0;
    loop {
        let read = suite
            .shell_session(
                &tool_call(
                    "shell-session",
                    serde_json::json!({
                        "action":"wait",
                        "session_id":command_id,
                        "stdout_cursor":stdout_cursor,
                        "stderr_cursor":stderr_cursor,
                        "wait_ms":1000,
                    }),
                ),
                &authority,
                &cancellation.token(),
                &session_id,
                &thread_id,
                None,
            )
            .await
            .unwrap();
        let ToolExecutionOutput::Success(read) = read else {
            panic!("session read failed")
        };
        let read: serde_json::Value = serde_json::from_str(&read).unwrap();
        stdout.push_str(read["stdout"]["text"].as_str().unwrap());
        stdout_cursor = read["stdout"]["next_cursor"].as_u64().unwrap();
        stderr_cursor = read["stderr"]["next_cursor"].as_u64().unwrap();
        if read["status"] != "running" {
            assert_eq!(read["status"], "exited");
            break;
        }
    }
    assert_eq!(stdout, "got:hello");
    let completed = suite.background_shells(&session_id, &thread_id, Some(&id));
    assert!(completed.commands.is_empty());
    let output = completed.output.unwrap();
    assert_eq!(
        output.status,
        CommandSessionStatus::Exited(ash_protocol::ProcessExitStatus::Code(0))
    );
    assert_eq!(output.stdout.text, "got:hello");
    assert!(
        !suite
            .stop_background_shell(&session_id, &thread_id, &id)
            .unwrap()
    );
}

// Keep the turn token alive throughout these tests: revocation must stop the
// command independently of the normal end-of-turn cancellation path.
#[cfg(unix)]
async fn start_input_session(
    suite: &LocalToolSuite<PassThroughBackend>,
    session: &SessionId,
    cwd: &std::path::Path,
    cancellation: &CancellationToken,
) -> CommandSessionId {
    let output = suite
        .shell_session(
            &tool_call(
                "shell-session",
                json!({
                    "action": "start", "program": "/bin/sh",
                    "arguments": ["-c", "read line; printf '%s' \"$line\" > accepted.txt"],
                    "working_directory": cwd, "wait_ms": 0,
                }),
            ),
            &ToolAuthorization::Sandboxed(super::super::shell_sandbox()),
            cancellation,
            session,
            &ThreadId::new("revocation-thread").unwrap(),
            None,
        )
        .await
        .unwrap();
    let ToolExecutionOutput::Success(output) = output else {
        panic!("session start failed")
    };
    let output: Value = serde_json::from_str(&output).unwrap();
    assert_eq!(output["status"], "running");
    CommandSessionId::new(output["session_id"].as_str().unwrap()).unwrap()
}

#[cfg(unix)]
async fn assert_session_revoked(
    suite: &LocalToolSuite<PassThroughBackend>,
    session: &SessionId,
    id: &CommandSessionId,
    cwd: &std::path::Path,
    turn: &CancellationToken,
) {
    let owner = command_session_owner(session, &ThreadId::new("revocation-thread").unwrap());
    let update = suite
        .shell
        .executor
        .wait_session(
            &owner,
            id,
            CommandSessionCursor::default(),
            Duration::from_secs(5),
            turn,
        )
        .await
        .unwrap();
    assert_eq!(update.status, CommandSessionStatus::Cancelled);
    for action in ["write", "close_input", "interrupt", "resize"] {
        assert!(
            suite
                .shell_session(
                    &tool_call(
                        "shell-session",
                        json!({
                            "action": action, "session_id": id.as_str(), "input": "revoked\n",
                            "terminal_rows": 24, "terminal_cols": 80,
                        })
                    ),
                    &ToolAuthorization::Sandboxed(super::super::shell_sandbox()),
                    turn,
                    session,
                    &ThreadId::new("revocation-thread").unwrap(),
                    None,
                )
                .await
                .is_err(),
            "{action} accepted after revocation"
        );
    }
    assert!(!cwd.join("accepted.txt").exists());
    assert!(
        turn.check().is_ok(),
        "directory revocation cancelled the whole turn"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(unix)]
async fn shell_session_revocation_stops_process_without_ending_turn() {
    let cwd = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    let suite = text_edit_suite(cwd.path());
    let session = SessionId::new("revoked-session").unwrap();
    let other_session = SessionId::new("unaffected-session").unwrap();
    let grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(extra.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([
            Permission::ExecuteCommands,
            Permission::ReadFiles,
            Permission::WriteFiles,
        ]),
    );
    suite.dir_grants.add_dir(session.clone(), grant).unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let affected = start_input_session(&suite, &session, extra.path(), &turn.token()).await;
    let unaffected = start_input_session(&suite, &other_session, cwd.path(), &turn.token()).await;
    suite.dir_grants.remove_dir(&session, extra.path());
    let snapshot = suite.background_shells(
        &session,
        &ThreadId::new("revocation-thread").unwrap(),
        Some(&affected),
    );
    assert!(snapshot.commands.is_empty());
    assert!(snapshot.output.is_none());
    assert!(
        suite
            .stop_background_shell(
                &session,
                &ThreadId::new("revocation-thread").unwrap(),
                &affected
            )
            .is_err()
    );
    assert_session_revoked(&suite, &session, &affected, extra.path(), &turn.token()).await;

    suite
        .shell_session(
            &tool_call(
                "shell-session",
                json!({"action": "write", "session_id": unaffected.as_str(), "input": "allowed\n"}),
            ),
            &ToolAuthorization::Sandboxed(super::super::shell_sandbox()),
            &turn.token(),
            &other_session,
            &ThreadId::new("revocation-thread").unwrap(),
            None,
        )
        .await
        .unwrap();
    let update = suite
        .shell
        .executor
        .wait_session(
            &command_session_owner(&other_session, &ThreadId::new("revocation-thread").unwrap()),
            &unaffected,
            CommandSessionCursor::default(),
            Duration::from_secs(5),
            &turn.token(),
        )
        .await
        .unwrap();
    assert!(matches!(update.status, CommandSessionStatus::Exited(_)));
    assert_eq!(
        fs::read_to_string(cwd.path().join("accepted.txt")).unwrap(),
        "allowed"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(unix)]
async fn shell_session_stopping_removes_only_the_selected_background_command() {
    let cwd = tempfile::tempdir().unwrap();
    let suite = text_edit_suite(cwd.path());
    let session = SessionId::new("background-shell-stop").unwrap();
    let thread = ThreadId::new("revocation-thread").unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let stopped = start_input_session(&suite, &session, cwd.path(), &turn.token()).await;
    let remaining = start_input_session(&suite, &session, cwd.path(), &turn.token()).await;
    assert!(
        suite
            .stop_background_shell(&session, &thread, &stopped)
            .unwrap()
    );
    let output = suite
        .shell
        .executor
        .wait_session(
            &command_session_owner(&session, &thread),
            &stopped,
            CommandSessionCursor::default(),
            Duration::from_secs(5),
            &turn.token(),
        )
        .await
        .unwrap();
    assert_eq!(output.status, CommandSessionStatus::Terminated);
    let list = suite.background_shells(&session, &thread, None);
    assert_eq!(list.commands.len(), 1);
    assert_eq!(list.commands[0].0, remaining);
    assert!(turn.token().check().is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(unix)]
async fn shell_session_revocation_covers_extra_file_roots_and_permission_changes() {
    for permission in [Permission::ReadFiles, Permission::WriteFiles] {
        for remove in [false, true] {
            let cwd = tempfile::tempdir().unwrap();
            let extra = tempfile::tempdir().unwrap();
            let suite = text_edit_suite(cwd.path());
            let session = SessionId::new("extra-files-session").unwrap();
            suite
                .dir_grants
                .add_dir(
                    session.clone(),
                    Grant::for_session_tree(
                        session.clone(),
                        Dir::open_local(extra.path()).unwrap(),
                        GrantSource::ExplicitUser,
                        Permissions::new([permission]),
                    ),
                )
                .unwrap();
            let turn = ash_async_utils::CancellationSource::new();
            let id = start_input_session(&suite, &session, cwd.path(), &turn.token()).await;
            if remove {
                suite.dir_grants.remove_dir(&session, extra.path());
            } else {
                suite
                    .dir_grants
                    .set_permissions(
                        &session,
                        extra.path(),
                        suite.dir_grants.revision(&session),
                        Permissions::default(),
                    )
                    .unwrap();
            }
            assert_session_revoked(&suite, &session, &id, cwd.path(), &turn.token()).await;
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[cfg(unix)]
async fn shell_session_input_rechecks_its_original_leases() {
    let cwd = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    let suite = text_edit_suite(cwd.path());
    let session = SessionId::new("rechecked-session").unwrap();
    let grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(extra.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ReadFiles]),
    );
    suite
        .dir_grants
        .add_dir(session.clone(), grant.clone())
        .unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let id = start_input_session(&suite, &session, cwd.path(), &turn.token()).await;
    // Bypass the owner's sweep: the input boundary must independently reject and
    // cancel stale sessions, even if a grant is revoked by another lifetime owner.
    grant.revoke();
    let result = suite
        .shell_session(
            &tool_call(
                "shell-session",
                json!({"action": "write", "session_id": id.as_str(), "input": "revoked\n"}),
            ),
            &ToolAuthorization::Sandboxed(super::super::shell_sandbox()),
            &turn.token(),
            &session,
            &ThreadId::new("revocation-thread").unwrap(),
            None,
        )
        .await;
    assert!(result.is_err());
    assert_session_revoked(&suite, &session, &id, cwd.path(), &turn.token()).await;
}

#[test]
fn command_registration_and_revocation_cover_both_launch_orderings() {
    let dir = tempfile::tempdir().unwrap();
    let access = DirGrants::default();
    let session = SessionId::new("launch-race").unwrap();
    let grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands]),
    );
    access.add_dir(session.clone(), grant.clone()).unwrap();
    let authorization = grant.authorize(Permission::ExecuteCommands).unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let command = access
        .authorize_command(vec![authorization.clone()], &turn.token())
        .unwrap();
    access.remove_dir(&session, dir.path());
    assert!(command.cancellation().check().is_err());
    assert!(
        access
            .authorize_command(vec![authorization], &turn.token())
            .is_err()
    );
    assert!(turn.token().check().is_ok());
}

#[test]
fn command_terminal_output_drains_after_turn_cancellation_until_its_grant_is_revoked() {
    let dir = tempfile::tempdir().unwrap();
    let access = DirGrants::default();
    let session = SessionId::new("terminal-output-grant").unwrap();
    let grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands]),
    );
    access.add_dir(session.clone(), grant.clone()).unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let command = access
        .authorize_command(
            vec![grant.authorize(Permission::ExecuteCommands).unwrap()],
            &turn.token(),
        )
        .unwrap();
    turn.cancel();
    assert!(access.execute_command(&command, || Ok(())).is_err());
    assert_eq!(
        access.read_command_output(&command, || Ok("tail")).unwrap(),
        "tail"
    );
    access.remove_dir(&session, dir.path());
    assert!(access.read_command_output(&command, || Ok(())).is_err());
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn command_terminal_input_is_owner_bound_and_released_on_connection_close() {
    let dir = tempfile::tempdir().unwrap();
    // A successful launch must use the unrestricted branch even on a host
    // that also has a platform sandbox installed.
    let suite = local_tool_suite(dir.path(), ash_sandboxing::SandboxBackends::new(Vec::new()));
    let session = SessionId::new("terminal-owner").unwrap();
    let thread = ThreadId::new("terminal-thread").unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let authority = ToolAuthorization::UnsandboxedGrant {
        grant_id: ash_action_policy::GrantId::new("terminal-test"),
    };
    let (program, arguments) = (
        PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe")
            .display()
            .to_string(),
        vec![
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Write-Output ('before:{0}:{1}' -f $PID, (Get-Location).Path); \
             $line = [Console]::ReadLine(); Write-Output ('accepted:' + $line); \
             Write-Output ('after:{0}:{1}' -f $PID, (Get-Location).Path)",
        ],
    );
    let start = tool_call(
        "shell-session",
        json!({
            "action": "start", "program": program, "arguments": arguments,
            "working_directory": ".", "wait_ms": 0, "timeout_ms": 30_000,
            "terminal_rows": 24, "terminal_cols": 200,
        }),
    );
    let outside = tempfile::tempdir().unwrap();
    let mut outside_start = start.clone();
    outside_start.arguments["working_directory"] = json!(outside.path());
    assert!(
        suite
            .shell_session(
                &outside_start,
                &authority,
                &turn.token(),
                &session,
                &thread,
                None
            )
            .await
            .is_err(),
        "the execution grant cannot authorize a different directory"
    );
    let ToolExecutionOutput::Success(result) = suite
        .shell_session(&start, &authority, &turn.token(), &session, &thread, None)
        .await
        .unwrap()
    else {
        panic!("expected shell-session success");
    };
    let result: Value = serde_json::from_str(&result).unwrap();
    assert_eq!(result["status"], "running", "{result}");
    let id = CommandSessionId::new(result["session_id"].as_str().unwrap()).unwrap();
    let target = || CommandTerminalTarget {
        session: session.clone(),
        thread: thread.clone(),
        call: start.id.clone(),
        id: id.clone(),
    };
    let terminal =
        |connection, action| suite.command_terminal(target(), connection, &|| false, action);
    let write = || CommandTerminalAction::Write(b"allowed\n".to_vec());
    for foreign in [
        CommandTerminalTarget {
            session: SessionId::new("other-session").unwrap(),
            ..target()
        },
        CommandTerminalTarget {
            thread: ThreadId::new("other-thread").unwrap(),
            ..target()
        },
        CommandTerminalTarget {
            call: ToolCallId::new("other-call").unwrap(),
            ..target()
        },
    ] {
        assert!(matches!(
            suite.command_terminal(foreign, 2, &|| false, CommandTerminalAction::TakeInput),
            Err(CoreError::NotFound(_))
        ));
    }
    terminal(1, CommandTerminalAction::Attach).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let original_identity = loop {
        let output = terminal(1, CommandTerminalAction::Read(0))
            .unwrap()
            .unwrap();
        let text = String::from_utf8_lossy(&output.bytes);
        if let Some((_, tail)) = text.split_once("before:")
            && let Some((identity, _)) = tail.split_once(['\r', '\n', '\u{1b}'])
        {
            break identity.to_owned();
        }
        assert!(
            !output.exited && std::time::Instant::now() < deadline,
            "{text:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    let (pid, cwd) = original_identity.split_once(':').unwrap();
    assert!(pid.parse::<u32>().is_ok_and(|pid| pid > 0));
    assert_eq!(
        Dir::open_local(cwd).unwrap(),
        Dir::open_local(dir.path()).unwrap()
    );
    assert!(matches!(terminal(1, write()), Err(CoreError::Policy(_))));
    terminal(1, CommandTerminalAction::TakeInput).unwrap();
    assert!(matches!(
        terminal(2, CommandTerminalAction::TakeInput),
        Err(CoreError::Policy(_))
    ));
    terminal(1, CommandTerminalAction::Detach).unwrap();
    terminal(2, CommandTerminalAction::Attach).unwrap();
    terminal(2, CommandTerminalAction::TakeInput).unwrap();
    suite.release_connection(2);
    assert!(matches!(
        suite.command_terminal(target(), 2, &|| true, CommandTerminalAction::TakeInput),
        Err(CoreError::Policy(_))
    ));
    terminal(3, CommandTerminalAction::Attach).unwrap();
    assert!(matches!(terminal(3, write()), Err(CoreError::Policy(_))));
    terminal(3, CommandTerminalAction::TakeInput).unwrap();
    terminal(
        3,
        CommandTerminalAction::Resize(CommandTerminalSize {
            rows: 30,
            cols: 200,
        }),
    )
    .unwrap();
    terminal(3, write()).unwrap();
    let owner = command_session_owner(&session, &thread);
    let completed = suite
        .shell
        .executor
        .wait_session(
            &owner,
            &id,
            CommandSessionCursor::default(),
            Duration::from_secs(10),
            &turn.token(),
        )
        .await
        .unwrap();
    let output = terminal(3, CommandTerminalAction::Read(0))
        .unwrap()
        .unwrap();
    let text = String::from_utf8_lossy(&output.bytes);
    assert!(
        matches!(completed.status, CommandSessionStatus::Exited(_)),
        "{text:?}"
    );
    assert_eq!(output.exit_code, Some(0), "{text:?}");
    assert!(text.contains("accepted:allowed"), "{text:?}");
    let (_, after) = text
        .split_once("after:")
        .expect("missing post-handoff identity");
    let identity = after.split(['\r', '\n', '\u{1b}']).next().unwrap();
    assert_eq!(identity, original_identity, "{text:?}");
    terminal(3, CommandTerminalAction::Detach).unwrap();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attached_command_terminals_drain_after_a_new_command_retires_the_tool_session() {
    let dir = tempfile::tempdir().unwrap();
    let suite = local_tool_suite(
        dir.path(),
        exec_server::LocalSandbox::new(ash_install_context::InstallContext::current()).build(),
    );
    let session = SessionId::new("terminal-drain").unwrap();
    let thread = ThreadId::new("terminal-drain-thread").unwrap();
    let cwd = dir.path();
    suite
        .dir_grants
        .add_dir(
            session.clone(),
            Grant::for_session_tree(
                session.clone(),
                Dir::open_local(cwd).unwrap(),
                GrantSource::ExplicitUser,
                Permissions::new([Permission::ExecuteCommands]),
            ),
        )
        .unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let authority = ToolAuthorization::Sandboxed(super::super::shell_sandbox());
    let shell = async |arguments| {
        let result = suite
            .shell_session(
                &tool_call("shell-session", arguments),
                &authority,
                &turn.token(),
                &session,
                &thread,
                None,
            )
            .await
            .unwrap();
        let ToolExecutionOutput::Success(result) = result else {
            panic!("expected shell-session success");
        };
        serde_json::from_str::<Value>(&result).unwrap()
    };
    let start = shell(json!({
        "action": "start", "program": "/bin/sh",
        "arguments": ["-c", "read line; printf 'tail:%s' \"$line\"; exit 23"],
        "working_directory": cwd, "wait_ms": 0, "terminal_rows": 24, "terminal_cols": 80,
    }))
    .await;
    assert_eq!(start["status"], "running");
    let id = CommandSessionId::new(start["session_id"].as_str().unwrap()).unwrap();
    let terminal = |connection, action| {
        suite.command_terminal(
            CommandTerminalTarget {
                session: session.clone(),
                thread: thread.clone(),
                call: ToolCallId::new("shell-session-call").unwrap(),
                id: id.clone(),
            },
            connection,
            &|| false,
            action,
        )
    };
    for connection in [1, 2, 3] {
        terminal(connection, CommandTerminalAction::Attach).unwrap();
    }
    let initial = terminal(1, CommandTerminalAction::Read(0))
        .unwrap()
        .unwrap();
    assert!(!initial.exited);
    terminal(1, CommandTerminalAction::TakeInput).unwrap();
    terminal(1, CommandTerminalAction::Write(b"finish\n".to_vec())).unwrap();
    let completed = shell(json!({
        "action": "wait", "session_id": id.as_str(), "wait_ms": 5000,
    }))
    .await;
    assert_eq!(completed["status"], "exited");

    // Force the competing start to finish its cleanup before the next terminal poll.
    {
        shell(json!({
            "action": "start", "program": "/bin/sh", "arguments": ["-c", "exit 0"],
            "working_directory": cwd, "wait_ms": 1000,
        }))
        .await;
    };
    assert!(terminal(4, CommandTerminalAction::Read(0)).is_err());
    terminal(2, CommandTerminalAction::Detach).unwrap();
    suite.release_connection(3);
    for connection in [2, 3] {
        assert!(terminal(connection, CommandTerminalAction::Read(0)).is_err());
    }
    let final_output = terminal(1, CommandTerminalAction::Read(initial.next_cursor))
        .unwrap()
        .unwrap();
    assert!(String::from_utf8_lossy(&final_output.bytes).contains("tail:finish"));
    assert!(final_output.exited);
    assert_eq!(final_output.exit_code, Some(23));
    terminal(1, CommandTerminalAction::Detach).unwrap();
    assert!(terminal(1, CommandTerminalAction::Read(0)).is_err());
}

#[test]
fn command_input_and_directory_revocation_share_an_admission_gate() {
    let dir = tempfile::tempdir().unwrap();
    let access = Arc::new(DirGrants::default());
    let session = SessionId::new("input-revoke-race").unwrap();
    let grant = Grant::for_session_tree(
        session.clone(),
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands]),
    );
    access.add_dir(session.clone(), grant.clone()).unwrap();
    let turn = ash_async_utils::CancellationSource::new();
    let command = access
        .authorize_command(
            vec![grant.authorize(Permission::ExecuteCommands).unwrap()],
            &turn.token(),
        )
        .unwrap();
    let (admitted_tx, admitted_rx) = std::sync::mpsc::sync_channel(1);
    let (deliver_tx, deliver_rx) = std::sync::mpsc::sync_channel(1);
    let input_access = access.clone();
    let input_command = command.clone();
    let input = std::thread::spawn(move || {
        input_access.execute_command(&input_command, || {
            admitted_tx.send(()).unwrap();
            deliver_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            Ok(())
        })
    });
    admitted_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let (revoking_tx, revoking_rx) = std::sync::mpsc::sync_channel(1);
    let (revoked_tx, revoked_rx) = std::sync::mpsc::sync_channel(1);
    let revoke_access = access.clone();
    let root = dir.path().to_path_buf();
    let revoke = std::thread::spawn(move || {
        revoking_tx.send(()).unwrap();
        revoke_access.remove_dir(&session, &root);
        revoked_tx.send(()).unwrap();
    });
    revoking_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    // Revocation cannot finish in the gap between input admission and delivery.
    assert!(matches!(
        revoked_rx.recv_timeout(Duration::from_millis(50)),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout)
    ));
    deliver_tx.send(()).unwrap();
    input.join().unwrap().unwrap();
    revoked_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    revoke.join().unwrap();
    assert!(command.cancellation().check().is_err());
    let mut delivered = false;
    assert!(
        access
            .execute_command(&command, || {
                delivered = true;
                Ok(())
            })
            .is_err()
    );
    assert!(!delivered);
    assert!(turn.token().check().is_ok());
}

fn authorization(path: &std::path::Path) -> Grant {
    Grant::for_environment(
        Dir::open_local(path).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([
            Permission::ReadFiles,
            Permission::WriteFiles,
            Permission::ExecuteCommands,
            Permission::SearchFiles,
            Permission::InspectRepository,
            Permission::MutateRepository,
        ]),
    )
}

fn tool_call(name: &str, arguments: serde_json::Value) -> ToolCall {
    ToolCall {
        id: ToolCallId::new(format!("{name}-call")).unwrap(),
        name: ToolName::new(name).unwrap(),
        arguments,
    }
}

struct DocumentWorkflowModel {
    path: PathBuf,
}
impl core_api::ModelService for DocumentWorkflowModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let turn_start = request.input.iter().rposition(|item| matches!(item, ash_protocol::InputItem::Message(message) if message.role == ash_protocol::MessageRole::User)).unwrap();
            let results = request.input[turn_start + 1..]
                .iter()
                .filter_map(|item| match item {
                    ash_protocol::InputItem::ToolResult(result) => Some(result),
                    _ => None,
                })
                .collect::<Vec<_>>();
            if matches!(&request.input[turn_start], ash_protocol::InputItem::Message(message) if message.content.iter().any(|part| matches!(part, ash_protocol::ContentPart::Text(text) if text == "find and rename symbol")))
            {
                let item = match results.as_slice() {
                    [] => ash_protocol::ResponseItem::ToolCall(tool_call(
                        "find_symbol_references",
                        json!({"path":self.path,"line":1,"column":1}),
                    )),
                    [lookup] => {
                        assert!(!lookup.is_error, "{lookup:?}");
                        let result = lookup
                            .content
                            .iter()
                            .find_map(|part| match part {
                                ash_protocol::ContentPart::Text(text) => {
                                    serde_json::from_str::<Value>(text).ok()
                                }
                                _ => None,
                            })
                            .expect("references result");
                        assert_eq!(result["references"].as_array().unwrap().len(), 1);
                        assert_eq!(result["references"][0]["line"], 1);
                        ash_protocol::ResponseItem::ToolCall(tool_call(
                            "rename_symbol",
                            json!({"path":self.path,"line":1,"column":1,"symbol":"rewritten","new_name":"renamed"}),
                        ))
                    }
                    [_, renamed] => {
                        assert!(!renamed.is_error, "{renamed:?}");
                        ash_protocol::ResponseItem::Text("renamed".into())
                    }
                    _ => panic!("unexpected symbol tool results: {results:?}"),
                };
                return Ok(ash_protocol::ModelResponse {
                    output: vec![item],
                    usage: None,
                    billing: None,
                    stop_reason: ash_protocol::StopReason::Completed,
                });
            }
            if matches!(&request.input[turn_start], ash_protocol::InputItem::Message(message) if message.content.iter().any(|part| matches!(part, ash_protocol::ContentPart::Text(text) if text == "write without reading again")))
            {
                if results.is_empty() {
                    let mut write = tool_call(
                        "write_file",
                        json!({"path":self.path,"content":"must not overwrite\n"}),
                    );
                    write.id = ToolCallId::new("next-turn-write").unwrap();
                    return Ok(ash_protocol::ModelResponse {
                        output: vec![ash_protocol::ResponseItem::ToolCall(write)],
                        usage: None,
                        billing: None,
                        stop_reason: ash_protocol::StopReason::Completed,
                    });
                }
                assert_eq!(results.len(), 1);
                assert!(results[0].is_error);
                assert!(results[0].content.iter().any(|part| matches!(part, ash_protocol::ContentPart::Text(text) if text.contains("must be read again"))));
                return Ok(ash_protocol::ModelResponse {
                    output: vec![ash_protocol::ResponseItem::Text("read required".into())],
                    usage: None,
                    billing: None,
                    stop_reason: ash_protocol::StopReason::Completed,
                });
            }
            assert!(results.iter().all(|result| !result.is_error), "{results:?}");
            if results.len() == 2 {
                assert!(results[1].content.iter().any(|part| matches!(part, ash_protocol::ContentPart::Text(text) if text.contains("unsaved"))));
            }
            if results.len() == 5 {
                assert!(results[4].content.iter().any(|part| matches!(part, ash_protocol::ContentPart::Text(text) if text.contains("rewritten"))), "{results:?}");
            }
            let (name, arguments) = match results.len() {
                0 => (
                    "read_file",
                    json!({"path": self.path, "offset":null, "limit":null}),
                ),
                1 => (
                    "grep",
                    json!({"pattern":"unsaved", "path":self.path.parent().unwrap(), "glob":"*.txt", "case_insensitive":false, "output_mode":"content"}),
                ),
                2 => (
                    "edit",
                    json!({"path": self.path, "old_string":"unsaved", "new_string":"edited", "replace_all":false}),
                ),
                3 => (
                    "write_file",
                    json!({"path": self.path, "content":"rewritten\n"}),
                ),
                4 => {
                    #[cfg(windows)]
                    let (program, arguments) = (
                        std::env::var("COMSPEC").unwrap(),
                        vec!["/d", "/c", "type", "file.txt"],
                    );
                    #[cfg(not(windows))]
                    let (program, arguments) = ("/bin/cat".to_string(), vec!["file.txt"]);
                    (
                        "shell-command",
                        json!({"program":program,"arguments":arguments,"working_directory":self.path.parent().unwrap()}),
                    )
                }
                _ => {
                    return Ok(ash_protocol::ModelResponse {
                        output: vec![ash_protocol::ResponseItem::Text("done".into())],
                        usage: None,
                        billing: None,
                        stop_reason: ash_protocol::StopReason::Completed,
                    });
                }
            };
            Ok(ash_protocol::ModelResponse {
                output: vec![ash_protocol::ResponseItem::ToolCall(tool_call(
                    name, arguments,
                ))],
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}
struct ApproveDocuments;
impl core_api::ActionPolicyService for ApproveDocuments {
    fn revision(&self) -> String {
        super::super::local_policy_revision().as_str().into()
    }
    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ash_action_policy::ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
        Box::pin(async move {
            Ok(ash_action_policy::ExecutionDecision::RunUnsandboxed {
                grant_id: ash_action_policy::GrantId::new("document-test"),
            })
        })
    }
}
struct SelectedDocumentModel;
#[async_trait::async_trait]
impl crate::model_catalog::ModelCatalog for SelectedDocumentModel {
    async fn set_preferences(
        &self,
        _: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        unreachable!("fixture does not change preferences")
    }
    async fn list(
        &self,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, CoreError> {
        Ok(Vec::new())
    }
    async fn current_access(
        &self,
        _: &ash_protocol::ModelRef,
    ) -> Result<ash_protocol::ModelAccess, CoreError> {
        Ok(ash_protocol::ModelAccess::Unknown)
    }
    async fn configured_default(&self) -> Result<Option<ash_protocol::ModelRef>, CoreError> {
        Ok(Some(ash_protocol::ModelRef::new(
            ash_protocol::ProviderId::new("openai").unwrap(),
            ash_protocol::ModelId::new("gpt-6-astra").unwrap(),
        )))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rpc_agent_tools_use_unsaved_symbols_and_edit_through_the_originating_document() {
    use crate::server::AppServer;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("file.txt");
    fs::write(&path, "disk\n").unwrap();
    let threads = Arc::new(ash_core::ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let server = AppServer::new(
        Arc::clone(&threads),
        Arc::new(DocumentWorkflowModel { path: path.clone() }),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let suite = text_edit_suite(directory.path())
        .with_text_document_editor(server.text_document_host.clone());
    let server = server
        .with_tool_service(tools_with_shell(suite), Arc::new(ApproveDocuments))
        .with_model_catalog(Arc::new(SelectedDocumentModel));
    let mut origin = server.connection();
    let mut other = server.connection();
    let next_id = std::cell::Cell::new(0);
    let call =
        async |connection: &mut crate::server::ConnectionState,
               method: &str,
               params: Value|
               -> Value {
            next_id.set(next_id.get() + 1);
            let response: Value = serde_json::from_str(
                &server.handle_json(
                    connection,
                    &json!({"jsonrpc":"2.0","id":next_id.get(),"method":method,"params":params})
                        .to_string(),
                ).await,
            )
            .unwrap();
            assert!(response.get("error").is_none(), "{response}");
            response["result"].clone()
        };
    for connection in [&mut origin, &mut other] {
        call(
            connection,
            "initialize",
            json!({"clientInfo":{"name":"desktop-test","version":"1"},"capabilities":{
                "textDocuments":{"version":2},
                "agentInteractions":{"version":1,"kinds":["approval"]}
            }}),
        )
        .await;
    }
    let created = call(
        &mut origin,
        "session/create",
        json!({"commandId":"documents-session","title":"Edit document","access":"workspace", "executionTarget":null,"agent":{"type":"default"}}),
    ).await;
    let session = created["session"]["sessionId"].as_str().unwrap();
    call(
        &mut origin,
        "session/thread/subscribe",
        json!({"sessionId":session,"threadId":session,"afterSequence":0}),
    )
    .await;
    call(
        &mut origin,
        "session/request",
        json!({"commandId":"documents-turn","sessionId":session,"request":{"type":"startTurn","threadId":session,"expectedSequence":1,"input":[{"type":"text","text":"edit this file"}]}}),
    ).await;
    let mut live_text = "unsaved\r\n".to_string();
    let mut edits = 0;
    let mut renames = 0;
    let outside = tempfile::tempdir().unwrap();
    for (turn_index, followup) in [
        None,
        Some("write without reading again"),
        Some("find and rename symbol"),
    ]
    .into_iter()
    .enumerate()
    {
        if let Some(followup) = followup {
            let snapshot = threads
                .read_thread(&ash_protocol::ThreadId::new(session).unwrap())
                .await
                .unwrap();
            call(
                &mut origin,
                "session/request",
                json!({"commandId":format!("documents-turn-{turn_index}"),"sessionId":session,"request":{"type":"startTurn","threadId":session,"expectedSequence":snapshot.sequence,"input":[{"type":"text","text":followup}]}}),
            ).await;
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            for frame in server.drain_notifications(&mut origin) {
                let request: Value = serde_json::from_str(&frame).unwrap();
                let result = match request["method"].as_str() {
                    Some("textDocument/list") => {
                        json!({"kind":"documents","documents":[{"relativePath":"file.txt","text":live_text}]})
                    }
                    Some("textDocument/read") if request["params"]["mode"]["kind"] == "range" => {
                        assert_eq!(
                            request["params"]["mode"],
                            json!({"kind":"range","offset":1,"limit":2000})
                        );
                        json!({"kind":"range","version":"model:1","text":live_text,"more":false})
                    }
                    Some("textDocument/read") => {
                        if edits == 0 {
                            assert_eq!(
                                request["params"]["mode"],
                                json!({"kind":"checked","version":"model:1"})
                            );
                        }
                        json!({"kind":"document","snapshot":"snapshot-1","text":live_text})
                    }
                    Some("textDocument/references") => {
                        assert_eq!(
                            request["params"]["position"],
                            json!({"lineIndex":0,"columnIndex":0})
                        );
                        let range = json!({"start":{"lineIndex":0,"columnIndex":0},"end":{"lineIndex":0,"columnIndex":9}});
                        json!({"kind":"references","truncated":false,"locations":[
                            {"path":request["params"]["path"],"range":range,"selectionRange":range},
                            {"path":outside.path().join("private.txt"),"range":range,"selectionRange":range}
                        ]})
                    }
                    Some("textDocument/prepareRename") => {
                        assert_eq!(request["params"]["symbol"], "rewritten");
                        assert_eq!(request["params"]["newName"], "renamed");
                        json!({"kind":"prepared","paths":[request["params"]["target"]["path"]]})
                    }
                    Some("textDocument/applyRename") => {
                        call(
                            &mut origin,
                            "textDocument/confirmRename",
                            json!({"access":request["params"]["access"]}),
                        )
                        .await;
                        live_text = "renamed\r\n".into();
                        fs::write(&path, &live_text).unwrap();
                        renames += 1;
                        json!({"kind":"applied"})
                    }
                    Some("textDocument/apply") => {
                        assert_eq!(request["params"]["changes"][0]["kind"], "update");
                        live_text = request["params"]["changes"][0]["text"]
                            .as_str()
                            .unwrap()
                            .to_string();
                        fs::write(&path, &live_text).unwrap();
                        edits += 1;
                        json!({"kind":"applied"})
                    }
                    Some("textDocument/release") => Value::Null,
                    _ => continue,
                };
                server
                    .client_host
                    .handle_response(
                        origin.connection_id,
                        json!({"jsonrpc":"2.0","id":request["id"],"result":result}),
                    )
                    .unwrap();
            }
            assert!(!server.drain_notifications(&mut other).iter().any(|frame| {
                serde_json::from_str::<Value>(frame).unwrap()["method"]
                    .as_str()
                    .is_some_and(|method| method.starts_with("textDocument/"))
            }));
            let snapshot = threads
                .read_thread(&ash_protocol::ThreadId::new(session).unwrap())
                .await
                .unwrap();
            if let Some(interaction) = &snapshot.turns[turn_index].pending_interaction {
                let ash_protocol::AgentRequest::Approval { request } = &interaction.request else {
                    panic!("unexpected document fixture interaction: {interaction:?}");
                };
                // Windows cmd built-ins require confirmation even under the fixture's policy.
                // Resolve the real interaction instead of weakening the shared command policy.
                assert_eq!(turn_index, 0);
                let command = request.command.as_ref().expect("shell command approval");
                assert_eq!(command.arguments, ["/d", "/c", "type", "file.txt"]);
                call(
                    &mut origin,
                    "session/request",
                    json!({"commandId":"documents-shell-approval","sessionId":session,"request":{
                        "type":"resolveInteraction","threadId":session,"turnId":snapshot.turns[turn_index].turn_id,
                        "expectedSequence":snapshot.sequence,"requestId":interaction.request_id,
                        "response":{"type":"approval","response":{"decision":"approveOnce"}}
                    }}),
                ).await;
            }
            if snapshot.turns[turn_index].status == ash_protocol::TurnStatus::Completed {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "document turn did not complete: {:?}",
                snapshot.turns[turn_index]
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    assert_eq!((edits, renames, live_text.as_str()), (2, 1, "renamed\r\n"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "renamed\r\n");
    server.close_connection(origin).await;
    server.close_connection(other).await;
}

struct SearchEditor(Vec<ash_file_system::TextDocumentContent>);

impl TextDocumentEditor for SearchEditor {
    fn open_documents<'a>(
        &'a self,
        _: &'a Path,
        _: &'a CancellationToken,
    ) -> ash_file_system::DocumentFuture<'a, Vec<ash_file_system::TextDocumentContent>> {
        Box::pin(async move { Ok(self.0.clone()) })
    }
    fn read_with_policy<'a>(
        &'a self,
        _: &'a Path,
        _: &'a PathAccessPolicy,
        _: &'a CancellationToken,
    ) -> ash_file_system::DocumentFuture<'a, Option<TextDocumentSnapshot>> {
        unreachable!()
    }
    fn apply_with_policy<'a>(
        &'a self,
        _: Vec<TextDocumentChange>,
        _: &'a PathAccessPolicy,
        _: &'a CancellationToken,
    ) -> ash_file_system::DocumentFuture<'a, ()> {
        unreachable!()
    }
    fn release(&self, _: Vec<String>) {}
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grep_projects_authorized_files_and_counts_without_a_content_cap() {
    let temporary = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(temporary.path()).unwrap();
    fs::write(root.join("a.rs"), "needle needle\n".repeat(125)).unwrap();
    fs::write(root.join("b.rs"), "old").unwrap();
    fs::write(root.join(".env"), "needle").unwrap();
    let editor = SearchEditor(vec![ash_file_system::TextDocumentContent {
        path: root.join("b.rs"),
        text: "needle\nneedle".into(),
    }]);
    let suite = text_edit_suite(&root);
    let token = ash_async_utils::CancellationSource::new().token();
    for (mode, expected) in [
        (
            "count",
            format!(
                "{0}/a.rs:125\n{0}/b.rs:2\nTotal: 127 matching lines in 2 files",
                root.display()
            ),
        ),
        (
            "files_with_matches",
            format!("{0}/a.rs\n{0}/b.rs", root.display()),
        ),
    ] {
        let call = tool_call(
            "grep",
            json!({"pattern":"needle","path":null,"glob":"*","case_insensitive":false,"output_mode":mode}),
        );
        let result = suite
            .grep(&call, &token, None, None, Some(&editor))
            .await
            .unwrap();
        let ToolExecutionOutput::Success(output) = result else {
            panic!("{result:?}")
        };
        assert_eq!(output.replace('\\', "/"), expected.replace('\\', "/"));
    }
}

#[tokio::test]
async fn grep_requires_an_explicit_output_mode() {
    let temporary = tempfile::tempdir().unwrap();
    let suite = text_edit_suite(temporary.path());
    let token = ash_async_utils::CancellationSource::new().token();
    for mode in [
        None,
        Some(Value::Null),
        Some(json!(false)),
        Some(json!("unsupported")),
    ] {
        let mut args = json!({"pattern":"needle","path":null,"glob":null,"case_insensitive":false});
        if let Some(mode) = mode {
            args["output_mode"] = mode;
        }
        let call = tool_call("grep", args);
        assert!(matches!(
            suite.grep(&call, &token, None, None, None).await,
            Err(CoreError::Execution(message)) if message.contains("output_mode")
        ));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "manual agent grep comparison, with and without unrelated unsaved text"]
async fn agent_grep_pipeline_benchmark() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    for i in 0..32 {
        let folder = root.join(format!("src/d{i:02}"));
        fs::create_dir_all(&folder).unwrap();
        for j in 0..64 {
            let mut text = format!("pub fn op_{i:02}_{j:02}() {{}}\n").repeat(64);
            if i == 31 && j == 63 {
                text.push_str("fn rare_text_qxv(){}\n");
            }
            fs::write(folder.join(format!("f{j:02}.rs")), text).unwrap();
        }
    }
    fs::write(root.join("notes.md"), "old").unwrap();
    let dirty = SearchEditor(vec![ash_file_system::TextDocumentContent {
        path: root.join("notes.md"),
        text: "editing notes".into(),
    }]);
    let clean = SearchEditor(vec![]);
    let mut suite = text_edit_suite(&root);
    suite.search = Arc::new(search::Service::installed(search::Backend::Tgrep, None).unwrap());
    let token = ash_async_utils::CancellationSource::new().token();
    let q = search::Query {
        query: "rare_text_qxv".into(),
        pattern: search::Pattern::Regex,
        case_sensitivity: search::CaseSensitivity::Sensitive,
        scope: "src".into(),
        include_patterns: vec![],
        exclude_patterns: vec![],
        max_results: 100,
        mode: search::TextSearchMode::WaitForIndex,
    };
    let warm = suite
        .search
        .text(suite.authorization.dir(), &q, &[], &token)
        .unwrap();
    assert_eq!(warm.freshness, search::Freshness::Indexed);
    for pattern in ["op_", "rare_text_qxv", "never_seen_qxv"] {
        let call = tool_call(
            "grep",
            json!({"pattern":pattern,"path":"src","glob":null,"case_insensitive":false,"output_mode":"content"}),
        );
        let mut timings = [Vec::new(), Vec::new()];
        for round in 0..34 {
            for side in [round % 2, 1 - round % 2] {
                let editor = if side == 0 { &clean } else { &dirty };
                let start = Instant::now();
                let result = suite
                    .grep(&call, &token, None, None, Some(editor))
                    .await
                    .unwrap();
                let elapsed = start.elapsed().as_micros();
                let ToolExecutionOutput::Success(output) = result else {
                    panic!("{result:?}")
                };
                match pattern {
                    "op_" => {
                        assert!(output.contains("showing first 100"));
                        assert!(output.contains("f01.rs:36:"));
                    }
                    "rare_text_qxv" => assert!(output.contains("f63.rs:65:fn rare_text_qxv")),
                    _ => assert!(output.starts_with("no matches")),
                }
                if round >= 4 {
                    timings[side].push(elapsed);
                }
            }
        }
        for (dirty, samples) in timings.iter().enumerate() {
            eprintln!("agent {pattern} dirty={dirty} us={samples:?}");
        }
    }

    for mode in ["files_with_matches", "count"] {
        let call = tool_call(
            "grep",
            json!({"pattern":"op_","path":"src","glob":null,"case_insensitive":false,"output_mode":mode}),
        );
        let mut timings = Vec::new();
        for round in 0..34 {
            let start = Instant::now();
            let result = suite
                .grep(&call, &token, None, None, Some(&dirty))
                .await
                .unwrap();
            let elapsed = start.elapsed().as_micros();
            let ToolExecutionOutput::Success(output) = result else {
                panic!("{result:?}")
            };
            assert!(output.contains("file limit reached"), "{output}");
            assert!(output.contains("d01/f35.rs"));
            if mode == "count" {
                assert!(
                    output.contains("Subtotal: 6400 matching lines in 100 files"),
                    "{output}"
                );
            }
            if round >= 4 {
                timings.push(elapsed);
            }
        }
        eprintln!("agent {mode} dirty=1 us={timings:?}");
    }
}
