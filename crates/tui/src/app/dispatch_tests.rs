use super::execute_product_command;
use crate::app::command_panel::CommandPanel;
use crate::app::{App, AppCommand, AppEvent, Status};
use crate::dirs::Command as DirCommand;
use crate::keymap::KeyEvent;
use crate::models::Command as ModelCommand;
use crate::sessions::ActiveConversation;
use crate::sessions::Command as SessionCommand;
use crate::sessions::ConversationChange;
use crate::sessions::ConversationTranscript;
use crate::skills::Command as SkillCommand;
use crate::skills::Event as SkillEvent;
use crate::thread::composer::{
    ChatInputItem, ChatSubmission, SlashCommandInvocation, TuiSlashCommandAction,
    built_in_catalog_command,
};
use crate::thread::read_thread;
use crate::thread::transcript::MessageRole;
use crate::thread::{ThreadRequestScope, submit_prompt};
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_client::{AppServerClient, InProcessTransport, start_in_process_client};
use ash_app_server_protocol::protocol::common::ClientInfo;
use ash_app_server_protocol::protocol::config::HookActionDto;
use ash_app_server_protocol::protocol::config::HookConfigDto;
use ash_app_server_protocol::protocol::config::HookEnablementDto;
use ash_app_server_protocol::protocol::config::HookEventDto;
use ash_app_server_protocol::protocol::config::HookMatcherDto;
use ash_app_server_protocol::protocol::config::HookUpsertParams;
use ash_app_server_protocol::protocol::config::{ProviderConfigDto, ProviderConfigureParams};
use ash_app_server_protocol::protocol::environment::PermissionDto;
use ash_app_server_protocol::protocol::environment::SessionDirListParams;
use ash_app_server_protocol::protocol::session::SessionReadParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_app_server_protocol::protocol::skills::SkillEnablementDto;
use ash_client::ClientError;
use ash_client::ClientRequest;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_protocol::ApprovalMode;
use ash_protocol::CommandId;
use ash_protocol::DirectoryCapability;
use ash_protocol::ReasoningEffort;
use ash_protocol::SessionStatus;
use ash_protocol::Thread;
use ash_protocol::ThreadStatus;
use crossterm::event::KeyCode;
use crossterm::event::KeyModifiers;
use std::fs;
use std::ops::Deref;
use std::ops::DerefMut;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::MutexGuard;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

#[test]
fn advisor_question_uses_consult_request_instead_of_worker_turn() {
    let (mut client, state_root, model) = client_with_model_probe();
    let conversation = ActiveConversation::start(&mut client, "advisor".into()).unwrap();
    let result = submit_prompt(
        &mut client,
        ThreadRequestScope::new(
            conversation.session_id(),
            conversation.thread_id(),
            conversation.thread_sequence(),
        ),
        ChatSubmission {
            command_id: crate::client::new_command_id("input"),
            display_text: "/advisor Check cancellation".into(),
            input: vec![ChatInputItem::Text("/advisor Check cancellation".into())],
        },
        ApprovalMode::Manual,
    );
    let error = result.unwrap_err();
    assert!(error.to_string().contains("AdvisorDisabled"), "{error}");
    assert_eq!(model.calls(), 0);
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn compact_from_the_composer_creates_a_compaction_turn() {
    let (mut client, state_root, _) = client_with_model_probe();
    let conversation = ActiveConversation::start(&mut client, "compact".into()).unwrap();
    let mut app = App::for_dir_with_slash_commands(
        std::path::Path::new("."),
        crate::thread::composer::SlashCommandCatalog::with_local_and_server(
            crate::thread::composer::built_in_slash_command_definitions(),
            ash_slash_commands::SlashCommandCatalog::default()
                .commands()
                .to_vec(),
        )
        .unwrap(),
    );
    app.insert_text("/compact Keep the file paths");
    let Some(AppCommand::Thread(crate::thread::Command::SubmitTurn { submission })) =
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("compact should reach the shared submission boundary");
    };
    let command_id = submission.command_id.clone();
    let started = submit_prompt(
        &mut client,
        ThreadRequestScope::new(
            conversation.session_id(),
            conversation.thread_id(),
            conversation.thread_sequence(),
        ),
        submission,
        ApprovalMode::Manual,
    )
    .unwrap();
    let snapshot = read_thread(
        &mut *client,
        conversation.session_id(),
        conversation.thread_id(),
    )
    .unwrap();
    let turn = snapshot
        .turns
        .iter()
        .find(|turn| turn.turn_id == started.turn_id)
        .unwrap();
    assert!(turn.instructions.is_none());
    // Replay the typed operation: an ordinary StartTurn with this command ID would conflict.
    let replay = client
        .request_session(
            ash_app_server_protocol::protocol::session::SessionRequestParams {
                command_id,
                session_id: conversation.session_id().clone(),
                request:
                    ash_app_server_protocol::protocol::session::SessionRequest::CompactContext {
                        thread_id: conversation.thread_id().clone(),
                        expected_sequence: conversation.thread_sequence(),
                        retention_prompt: Some("Keep the file paths".into()),
                    },
            },
        )
        .unwrap();
    assert!(
        matches!(replay, ash_app_server_protocol::protocol::session::SessionRequestResult::Turn(result) if result.turn_id == started.turn_id)
    );
    let mut terminal = ratatui::Terminal::new(ratatui::backend::TestBackend::new(80, 20)).unwrap();
    terminal
        .draw(|frame| crate::app::frame::draw(frame, &app))
        .unwrap();
    crate::tui_assert_snapshot!(app = &app; "compact_submitted", terminal.backend().to_string());
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn branch_persists_lineage_switches_threads_and_does_not_call_the_model() {
    let (mut client, state_root, model) = client_with_model_probe_options(true);
    let mut conversation = ActiveConversation::start(&mut client, "original".into()).unwrap();
    let original_session = conversation.session_id().clone();
    let original_thread = conversation.thread_id().clone();
    let workspace = state_root.join("workspace").canonicalize().unwrap();
    let mut app = App::for_dir(&workspace);

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Branch, "investigation"),
        &mut app,
    );

    assert_eq!(conversation.session_id(), &original_session);
    assert_ne!(conversation.thread_id(), &original_thread);
    assert_eq!(app.status(), &Status::Ready);

    let forked_thread_id = conversation.thread_id().clone();
    let notice = app
        .messages()
        .last()
        .unwrap()
        .text()
        .replace(forked_thread_id.as_str(), "THREAD");
    crate::tui_assert_snapshot!("branch_switch_notice", notice);
    let persisted_session = client
        .read_session(SessionReadParams {
            session_id: original_session.clone(),
        })
        .unwrap()
        .session;
    let forked_membership = persisted_session
        .threads
        .iter()
        .find(|thread| thread.thread_id == forked_thread_id)
        .unwrap();
    assert_eq!(forked_membership.status, ThreadStatus::Active);
    assert_eq!(forked_membership.parent_thread_id, None);
    assert_eq!(
        forked_membership.forked_from_id.as_ref(),
        Some(&original_thread)
    );
    let persisted_thread = client
        .read_session_thread(SessionThreadReadParams {
            session_id: original_session.clone(),
            thread_id: forked_thread_id,
            history: None,
        })
        .unwrap()
        .thread;
    assert_eq!(conversation.thread_sequence(), persisted_thread.sequence);
    assert!(persisted_thread.turns.is_empty());
    assert_eq!(model.calls(), 0);

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::New, "fresh task"),
        &mut app,
    );
    assert_eq!(
        app.status(),
        &Status::Ready,
        "{}",
        app.messages().last().unwrap().text()
    );
    assert_ne!(
        conversation.session_id(),
        &original_session,
        "{}",
        app.messages().last().unwrap().text()
    );
    let fresh_session = client
        .read_session(SessionReadParams {
            session_id: conversation.session_id().clone(),
        })
        .unwrap()
        .session;
    assert_eq!(fresh_session.title, "fresh task");
    assert_eq!(fresh_session.access, ash_protocol::SessionAccess::Workspace);
    assert_eq!(
        fresh_session.execution_target,
        Some(ash_protocol::SessionExecutionTarget::Local { root: workspace })
    );
    assert_eq!(fresh_session.threads.len(), 1);
    assert_ne!(conversation.thread_id(), &original_thread);
    assert_eq!(fresh_session.threads[0].forked_from_id, None);
    assert_eq!(
        app.messages().last().unwrap().text(),
        "Started a new session."
    );

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Resume, original_session.as_str()),
        &mut app,
    );
    assert_eq!(conversation.session_id(), &original_session);
    assert_eq!(app.messages().last().unwrap().role(), MessageRole::Notice);
    assert!(
        app.messages()
            .last()
            .unwrap()
            .text()
            .starts_with("Resumed session")
    );
    assert_eq!(model.calls(), 0);

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn branch_then_new_preserves_execution_target_and_resume_restores_original_session() {
    let _guard = dispatch_test_guard();
    let state_root = tempfile::tempdir().unwrap();
    let workspace = state_root.path().join("workspace");
    fs::create_dir(&workspace).unwrap();
    let model = Arc::new(OfflineOperationClient::default());
    let mut client = start_in_process_client(
        crate::test_support::in_process_options(
            state_root.path(),
            ClientInfo {
                name: "ash-tui-new-test".into(),
                version: "1".into(),
            },
        )
        .with_codex_home(state_root.path().join("codex"))
        .with_dir_root(&workspace)
        .with_model_operation_client(model.clone()),
    )
    .unwrap();
    let workspace = workspace.canonicalize().unwrap();
    let mut conversation =
        ActiveConversation::start_at(&mut client, "original".into(), &workspace).unwrap();
    let original_session = conversation.session_id().clone();
    // Deliberately keep the startup workspace different from the selected Session.
    let mut app = App::for_dir(state_root.path());
    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Branch, "investigation"),
        &mut app,
    );
    assert_eq!(app.status(), &Status::Ready);
    let branch_thread = conversation.thread_id().clone();
    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::New, "fresh task"),
        &mut app,
    );
    assert_eq!(
        app.status(),
        &Status::Ready,
        "{}",
        app.messages().last().unwrap().text()
    );
    assert_ne!(conversation.session_id(), &original_session);
    assert_ne!(conversation.thread_id(), &branch_thread);
    let fresh_session_id = conversation.session_id().clone();
    let fresh = client
        .read_session(SessionReadParams {
            session_id: fresh_session_id.clone(),
        })
        .unwrap()
        .session;
    assert_eq!(fresh.title, "fresh task");
    assert_eq!(
        fresh.execution_target,
        Some(ash_protocol::SessionExecutionTarget::Local { root: workspace })
    );
    assert_eq!(fresh.threads.len(), 1);
    assert_eq!(fresh.threads[0].forked_from_id, None);
    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Resume, original_session.as_str()),
        &mut app,
    );
    assert_eq!(app.status(), &Status::Ready);
    assert_eq!(conversation.session_id(), &original_session);
    let original = client
        .read_session(SessionReadParams {
            session_id: original_session,
        })
        .unwrap()
        .session;
    assert!(
        original
            .threads
            .iter()
            .any(|thread| thread.thread_id == branch_thread)
    );
    assert_eq!(
        client
            .read_session(SessionReadParams {
                session_id: fresh_session_id
            })
            .unwrap()
            .session
            .title,
        "fresh task"
    );
    assert_eq!(model.calls(), 0);
}

#[test]
fn archive_persists_status_starts_a_new_session_and_does_not_call_the_model() {
    let (mut client, state_root, model) = client_with_model_probe_options(true);
    let mut conversation = ActiveConversation::start(&mut client, "archive me".into()).unwrap();
    let archived_session_id = conversation.session_id().clone();
    let mut app = App::for_dir(&state_root.join("workspace"));

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Archive, ""),
        &mut app,
    );

    let archived = client
        .read_session(SessionReadParams {
            session_id: archived_session_id.clone(),
        })
        .unwrap()
        .session;
    assert_eq!(archived.status, SessionStatus::Archived);
    assert_ne!(conversation.session_id(), &archived_session_id);
    let next_session_id = conversation.session_id().clone();
    let next = client
        .read_session(SessionReadParams {
            session_id: next_session_id.clone(),
        })
        .unwrap()
        .session;
    assert_eq!(next.status, SessionStatus::Active);
    assert_eq!(next.access, ash_protocol::SessionAccess::Workspace);
    assert_eq!(
        app.messages().last().unwrap().text(),
        "Archived the previous session and started a new session."
    );
    assert_eq!(model.calls(), 0);

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn status_mcp_connectors_and_skills_return_real_surfaces() {
    let (mut client, state_root) = client();
    let mut conversation = ActiveConversation::start(&mut client, "commands".into()).unwrap();
    let mut app = App::new();

    for command in [
        TuiSlashCommandAction::Usage,
        TuiSlashCommandAction::DebugContext,
        TuiSlashCommandAction::Status,
    ]
    .into_iter()
    .filter(|command| *command != TuiSlashCommandAction::DebugContext || cfg!(debug_assertions))
    {
        execute(
            &mut conversation,
            &mut client,
            invocation(command, ""),
            &mut app,
        );
        assert!(matches!(
            (command, app.command_panel()),
            (
                TuiSlashCommandAction::DebugContext,
                Some(CommandPanel::Context(_))
            ) | (TuiSlashCommandAction::Usage, Some(CommandPanel::Usage(_)))
                | (TuiSlashCommandAction::Status, Some(CommandPanel::Status(_)))
        ));
        assert!(app.overlay().is_none());
        if command == TuiSlashCommandAction::DebugContext {
            assert_eq!(
                app.command_panel()
                    .unwrap()
                    .body()
                    .title(crate::nls::Language::English),
                "Developer: Context diagnostics"
            );
        }
        app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));
    }

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Mcp, ""),
        &mut app,
    );
    assert_eq!(app.list_selection().unwrap().title(), "Extensions");
    assert!(app.list_selection().unwrap().search().is_some());
    app.update(AppEvent::CommandPanelClosed);

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Connectors, ""),
        &mut app,
    );
    assert_eq!(app.list_selection().unwrap().title(), "Connectors");
    assert!(app.list_selection().unwrap().search().is_some());
    app.update(AppEvent::CommandPanelClosed);

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Skills, ""),
        &mut app,
    );
    assert_eq!(app.status(), &Status::Ready);
    let selection = app.list_selection().unwrap();
    assert_eq!(selection.title(), "Extensions");
    assert_eq!(selection.active_tab().label(), "Skills");
    assert_eq!(
        selection
            .visible_items()
            .iter()
            .map(|item| item.label())
            .collect::<Vec<_>>(),
        [
            "ash-data-dashboard",
            "ash-design-systems",
            "ash-extension-development",
            "ash-mod-creator",
            "ash-theme-creator",
            "code-review",
            "create-instructions",
            "github-workflow",
            "skill-creator"
        ]
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn hooks_browser_reads_external_toml_edits_and_refreshes_without_writing() {
    use ash_app_server_protocol::protocol::config::HookListParams;
    let (mut client, state_root) = client();
    let revision = client.read_config().unwrap().revision;
    client
        .upsert_hook(HookUpsertParams {
            command_id: CommandId::new("configure-review-hook").unwrap(),
            expected_revision: revision,
            hook: HookConfigDto {
                builtin: None,
                id: "user:hook:review".into(),
                event: HookEventDto::PreToolUse,
                matcher: HookMatcherDto { tool_names: vec![] },
                action: HookActionDto::Process {
                    program: "review-hook".into(),
                    args: vec![],
                },
                enablement: HookEnablementDto::Disabled,
                claude_pre_tool_use: None,
            },
        })
        .unwrap();
    let catalog = client.list_hooks(HookListParams::default()).unwrap();
    let path = catalog.sources[0].config_path.clone();
    let before = fs::read_to_string(&path).unwrap();
    let mut app = App::new();
    app.update(crate::hooks::Event::Opened(catalog));
    app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    assert_eq!(app.list_selection().unwrap().title(), "user:hook:review");
    assert!(
        matches!(app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)), Some(AppCommand::Host(crate::host::Command::OpenTextFile { path: target })) if target == path)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
    fs::write(&path, before.replace("review-hook", "review-hook-v2")).unwrap();
    let Some(AppCommand::Hooks(command)) =
        app.handle_key(KeyEvent::new(KeyCode::Char('r'), KeyModifiers::NONE))
    else {
        panic!("expected refresh")
    };
    app.update(crate::hooks::execute(&mut client, None, command).unwrap());
    let Some(CommandPanel::Hooks(panel)) = app.command_panel() else {
        panic!("expected Hook browser")
    };
    assert!(
        panel
            .detail()
            .unwrap()
            .0
            .rows()
            .iter()
            .any(|row| row.label() == "Program" && row.value() == "review-hook-v2")
    );
    assert_eq!(
        client.read_config().unwrap().hooks["user:hook:review"].enablement,
        HookEnablementDto::Disabled
    );
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn hooks_documented_user_examples_pass_backend_configuration_validation() {
    let (mut client, state_root) = client();
    let catalog = client.list_hooks(Default::default()).unwrap();
    let path = &catalog.sources[0].config_path;
    let document = match fs::read_to_string(path) {
        Ok(document) => document,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => panic!("Could not read {}: {error}", path.display()),
    };
    let readme = include_str!("../../../hooks/README.md");
    let examples = readme
        .split("```toml\n")
        .skip(1)
        .map(|example| example.split_once("```").unwrap().0)
        .collect::<Vec<_>>();
    let [prompt, runtime_action, tool] = examples.as_slice() else {
        panic!("expected the prompt hook, its runtime alternative and the tool hook");
    };
    let (header, _) = prompt
        .split_once(r#"["user:hook:prompt-check".action]"#)
        .unwrap();
    // The managed runtime replaces the process action in the same TOML table.
    for hook in [prompt.to_string(), format!("{header}{runtime_action}")] {
        let document = format!("{document}\n{hook}\n{tool}");
        // Publish a complete editor save: the configuration monitor can migrate an
        // empty file observed between truncation and write into a new default document.
        let pending = path.with_extension("toml.pending");
        fs::write(&pending, document).unwrap();
        fs::rename(pending, path).unwrap();
        let catalog = client.list_hooks(Default::default()).unwrap();
        assert_eq!(
            catalog.sources[0]
                .hooks
                .iter()
                .filter(|hook| hook.builtin.is_none())
                .count(),
            2
        );
        assert!(
            catalog.sources[0]
                .hooks
                .iter()
                .all(|hook| hook.enablement == HookEnablementDto::Disabled)
        );
    }
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn hooks_catalog_reads_only_session_directories_with_configuration_and_hook_permissions() {
    use ash_app_server_protocol::protocol::config::HookListParams;
    use ash_app_server_protocol::protocol::environment::SessionDirAddParams;
    let _guard = dispatch_test_guard();
    let root = tempfile::tempdir().unwrap();
    let workspace = root.path().join("workspace");
    fs::create_dir_all(workspace.join(".ash")).unwrap();
    let dir = ash_file_access::Dir::open_local(&workspace).unwrap();
    let id = format!("dir:{}:hook:project-check", dir.id());
    fs::write(
        workspace.join(".ash/hooks.toml"),
        format!(
            r#"
["{id}"]
id = "{id}"
event = "preToolUse"
enablement = "disabled"
["{id}".action]
type = "process"
program = "project-check"
args = ["--check"]
"#
        ),
    )
    .unwrap();
    let mut client = start_in_process_client(
        crate::test_support::in_process_options(
            root.path().join("profile"),
            ClientInfo {
                name: "ash-tui-test".into(),
                version: "1".into(),
            },
        )
        .with_capabilities(crate::client_capabilities())
        .with_codex_home(root.path().join("codex"))
        .with_dir_root(&workspace)
        .with_model_operation_client(Arc::new(OfflineOperationClient::default())),
    )
    .unwrap();
    let conversation = ActiveConversation::start(&mut client, "hooks".into()).unwrap();
    let added = client
        .add_session_dir(SessionDirAddParams {
            session_id: conversation.session_id().clone(),
            path: workspace.clone(),
            // Adding a directory also reconciles its execution consumers. The disabled Hook
            // keeps this fixture runtime-free while satisfying that existing host contract.
            permissions: vec![
                PermissionDto::from(DirectoryCapability::LoadConfig),
                PermissionDto::from(DirectoryCapability::DiscoverHooks),
                PermissionDto::from(DirectoryCapability::ExecuteCommands),
            ],
        })
        .unwrap();
    let catalog = client
        .list_hooks(HookListParams {
            session_id: Some(conversation.session_id().clone()),
        })
        .unwrap();
    assert_eq!(catalog.sources.len(), 2);
    assert_eq!(catalog.sources[1].hooks[0].id, id);
    assert_eq!(
        catalog.sources[1].config_path,
        dir.canonical_path().join(".ash/hooks.toml")
    );
    client
        .set_session_directory_grant(
            ash_app_server_protocol::protocol::environment::SessionDirectoryGrantSetParams {
                session_id: conversation.session_id().clone(),
                path: workspace.clone(),
                expected_revision: added.revision,
                permissions: vec![PermissionDto::from(DirectoryCapability::ReadFiles)],
            },
        )
        .unwrap();
    // Invalid config must remain unread while discovery is revoked.
    fs::write(workspace.join(".ash/hooks.toml"), "invalid TOML").unwrap();
    assert_eq!(
        client
            .list_hooks(HookListParams {
                session_id: Some(conversation.session_id().clone())
            })
            .unwrap()
            .sources
            .len(),
        1
    );
    assert!(
        client
            .list_hooks(HookListParams {
                session_id: Some(ash_protocol::SessionId::new("missing-session").unwrap())
            })
            .is_err()
    );
}

#[test]
fn skills_view_toggles_catalog_entries_by_enablement() {
    let (mut client, state_root) = client();
    let mut conversation = ActiveConversation::start(&mut client, "skills".into()).unwrap();
    let mut app = App::new();

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Skills, ""),
        &mut app,
    );

    let all = app.list_selection().unwrap();
    assert_eq!(all.active_tab().label(), "Skills");
    let items = all.visible_items();
    let skill_count = items.len();
    let skill_index = items
        .iter()
        .position(|item| item.label() == "skill-creator")
        .expect("the catalog includes the built-in skill-creator");
    assert!(
        !items[skill_index]
            .description()
            .unwrap()
            .contains("builtin:skill-source")
    );

    for _ in 0..skill_index {
        app.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    }
    let action = app
        .handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
        .unwrap();
    let AppCommand::Skills(SkillCommand::SetEnablement {
        skill_id,
        enablement,
    }) = action
    else {
        panic!("Enter should request a skill enablement change");
    };
    assert_eq!(skill_id.name.as_str(), "skill-creator");
    assert_eq!(enablement, SkillEnablementDto::Disabled);

    let view = crate::skills::set_enablement(
        &mut client,
        Some(conversation.session_id()),
        skill_id,
        enablement,
    )
    .unwrap();
    app.update(SkillEvent::SettingsUpdated(view));
    let disabled = app.list_selection().unwrap();
    assert_eq!(disabled.active_tab().label(), "Skills");
    assert_eq!(
        disabled.selected_item().unwrap().label(),
        "skill-creator [disable]"
    );
    let action = app
        .handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
        .unwrap();
    let AppCommand::Skills(SkillCommand::SetEnablement {
        skill_id,
        enablement,
    }) = action
    else {
        panic!("Enter should enable the disabled skill");
    };
    assert_eq!(skill_id.name.as_str(), "skill-creator");
    assert_eq!(enablement, SkillEnablementDto::Enabled);
    let view = crate::skills::set_enablement(
        &mut client,
        Some(conversation.session_id()),
        skill_id,
        enablement,
    )
    .unwrap();
    app.update(SkillEvent::SettingsUpdated(view));
    let enabled = app.list_selection().unwrap();
    assert_eq!(enabled.active_tab().label(), "Skills");
    assert_eq!(enabled.visible_items().len(), skill_count);
    assert_eq!(enabled.selected_item().unwrap().label(), "skill-creator");
    let action = app
        .handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
        .unwrap();
    assert!(matches!(
        action,
        AppCommand::Skills(SkillCommand::SetEnablement { skill_id, enablement })
            if skill_id.name.as_str() == "skill-creator"
                && enablement == SkillEnablementDto::Disabled
    ));

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn skills_enablement_uses_the_same_session_scope_as_selection() {
    use ash_app_server_protocol::protocol::environment::SessionDirAddParams;
    use ash_app_server_protocol::protocol::skills::SkillCatalogReloadDto;
    use ash_app_server_protocol::protocol::skills::SkillListParams;

    let _guard = dispatch_test_guard();
    let root = tempfile::tempdir().unwrap();
    let primary = root.path().join("primary");
    fs::create_dir_all(&primary).unwrap();
    let workspace = root.path().join("workspace");
    let skill_root = workspace.join(".ash/skills/session-review");
    fs::create_dir_all(&skill_root).unwrap();
    fs::write(
        skill_root.join("SKILL.md"),
        "---\nname: session-review\ndescription: Review this Session\n---\nReview changes.\n",
    )
    .unwrap();
    let mut client = start_in_process_client(
        crate::test_support::in_process_options(
            root.path().join("profile"),
            ClientInfo {
                name: "ash-tui-skills-test".into(),
                version: "1".into(),
            },
        )
        .with_capabilities(crate::client_capabilities())
        .with_codex_home(root.path().join("codex"))
        .with_dir_root(&primary)
        .with_model_operation_client(Arc::new(OfflineOperationClient::default())),
    )
    .unwrap();
    let conversation = ActiveConversation::start(&mut client, "skills".into()).unwrap();
    client
        .add_session_dir(SessionDirAddParams {
            session_id: conversation.session_id().clone(),
            path: workspace,
            permissions: vec![PermissionDto::from(DirectoryCapability::DiscoverSkills)],
        })
        .unwrap();

    let scope = Some(conversation.session_id());
    let selection =
        crate::skills::load_selection(&mut client, scope, SkillCatalogReloadDto::Refresh).unwrap();
    let mut app = App::new();
    app.update(SkillEvent::SettingsOpened(selection));
    let index = app
        .list_selection()
        .unwrap()
        .visible_items()
        .iter()
        .position(|entry| entry.label() == "session-review")
        .unwrap();
    for _ in 0..index {
        app.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
    }
    let AppCommand::Skills(command) = app
        .handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
        .unwrap()
    else {
        panic!("Enter should change the selected Skill");
    };
    // Resolve the exact wire identity; selector display text must not become a mutation key.
    let catalog = client
        .list_skills(SkillListParams {
            session_id: scope.cloned(),
            ..SkillListParams::default()
        })
        .unwrap();
    let skill_id = catalog
        .skills
        .iter()
        .find(|entry| entry.id.name.as_str() == "session-review")
        .unwrap()
        .id
        .clone();
    assert!(
        !client
            .list_skills(SkillListParams::default())
            .unwrap()
            .skills
            .iter()
            .any(|entry| entry.id == skill_id)
    );
    assert!(
        crate::skills::set_enablement(
            &mut client,
            None,
            skill_id.clone(),
            SkillEnablementDto::Disabled
        )
        .is_err()
    );
    assert_eq!(
        command,
        SkillCommand::SetEnablement {
            skill_id: skill_id.clone(),
            enablement: SkillEnablementDto::Disabled
        }
    );
    app.update(crate::skills::execute(&mut client, scope, command).unwrap());
    assert!(
        app.list_selection()
            .unwrap()
            .visible_items()
            .iter()
            .any(|entry| entry.label() == "session-review [disable]")
    );
    let disabled = client
        .list_skills(SkillListParams {
            session_id: scope.cloned(),
            ..SkillListParams::default()
        })
        .unwrap();
    assert_eq!(
        disabled
            .skills
            .iter()
            .find(|entry| entry.id == skill_id)
            .unwrap()
            .enablement,
        SkillEnablementDto::Disabled
    );
    crate::skills::set_enablement(
        &mut client,
        scope,
        skill_id.clone(),
        SkillEnablementDto::Enabled,
    )
    .unwrap();
    let enabled = client
        .list_skills(SkillListParams {
            session_id: scope.cloned(),
            ..SkillListParams::default()
        })
        .unwrap();
    assert_eq!(
        enabled
            .skills
            .iter()
            .find(|entry| entry.id == skill_id)
            .unwrap()
            .enablement,
        SkillEnablementDto::Enabled
    );
}

#[test]
fn model_command_updates_and_clears_model_with_config_revision() {
    let (mut client, state_root) = client();
    let revision = client.read_config().unwrap().revision;
    client
        .configure_provider(ProviderConfigureParams {
            command_id: CommandId::new("configure-test-provider").unwrap(),
            expected_revision: revision,
            config: ProviderConfigDto {
                model_acceleration: Default::default(),
                ultra_models: Default::default(),
                disabled_acceleration_options: Default::default(),
                connection: "custom-test".into(),
                custom: Some(ash_app_server_protocol::protocol::config::CustomProviderConfigDto {
                    model_aliases: None,
                    context_window: 272_000,
                    order: 0,
                    name: "Test".into(),
                    model: Some("model-one".into()),
                    protocol: ash_app_server_protocol::protocol::config::CustomProviderProtocolDto::Responses,
                }),
                provider: "custom-test".into(),
                base_url: Some("https://example.invalid/v1".into()),
                max_output_tokens: None,
                model_context: Default::default(),
            },
        })
        .unwrap();
    let mut app = App::new();
    let catalog = client.list_models().unwrap();
    let update = crate::models::execute(
        &mut *client,
        ModelCommand::SetModel {
            preference: "custom-test/model-one".into(),
        },
        &catalog,
    )
    .unwrap();
    app.update(crate::models::Event::SummaryReceived(update.summary));

    let configured = client.read_config().unwrap();
    let selected = configured.model.unwrap();
    assert_eq!(selected.provider, "custom-test");
    assert_eq!(selected.model, "model-one");
    assert_eq!(
        app.status_line()
            .top_text_for_width(80, app.status_line_runtime()),
        "⏸ Manual · model-one"
    );

    let update = crate::models::execute(
        &mut *client,
        ModelCommand::SetModel {
            preference: "clear".into(),
        },
        &catalog,
    )
    .unwrap();
    app.update(crate::models::Event::SummaryReceived(update.summary));
    assert_eq!(client.read_config().unwrap().model, None);
    assert_eq!(
        app.status_line()
            .top_text_for_width(80, app.status_line_runtime()),
        "⏸ Manual · Automatic model"
    );
    assert_eq!(app.status(), &Status::Ready);

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn theme_selection_updates_the_tui_toml_section() {
    let (mut client, state_root) = client();

    crate::theme::set_preference(&mut client, "ash-code-light".into()).unwrap();

    assert_eq!(
        crate::theme::preference(&client.read_config().unwrap()).unwrap(),
        "ash-code-light"
    );
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn keybindings_and_status_line_are_persisted_in_the_tui_toml_section() {
    let (mut client, state_root) = client();
    let revision = client.read_config().unwrap().revision;

    crate::keymap_setup::set_keymap(
        &mut client,
        crate::keymap_setup::KeymapEdit {
            expected_revision: revision,
            command_id: "ashCode.action.copyLastResponse".into(),
            kind: crate::keymap_setup::KeymapEditKind::Set {
                key: "ctrl+y".into(),
                intent: crate::keymap_setup::KeymapEditIntent::AddAlternate,
            },
        },
    )
    .unwrap();
    let revision = client.read_config().unwrap().revision;
    crate::status::set_status_line(
        &mut client,
        crate::status::StatusLineEdit {
            expected_revision: revision,
            item: crate::status::StatusLineItem::GitChanges,
            enabled: false,
        },
    )
    .unwrap();

    let config = client.read_config().unwrap();
    assert_eq!(
        config.tui.0.get("keybindings"),
        Some(&serde_json::json!([{
            "key": "ctrl+y",
            "command": "ashCode.action.copyLastResponse"
        }]))
    );
    assert_eq!(
        config.tui.0.get("statusLine"),
        Some(&serde_json::json!(["permissions", "model", "git-branch"]))
    );
    assert_eq!(
        config.tui.0.get("showGitChangesAsDiff"),
        Some(&serde_json::json!(false))
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn show_git_changes_as_diff_is_persisted_in_the_tui_toml_section() {
    let (mut client, state_root) = client();
    let server_config = client.read_config().unwrap();
    let terminal = crate::config::TerminalSettings::from_tui(&server_config.tui).unwrap();
    let mut status_line = crate::status::StatusLineSettings::from_tui(&server_config.tui).unwrap();
    status_line.set_show_git_changes_as_diff(true);

    crate::config::set_settings(
        &mut client,
        crate::config::ConfigEdit {
            terminal,
            status_line,
            server_config,
            providers: ash_app_server_protocol::protocol::provider::ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
        },
    )
    .unwrap();

    assert_eq!(
        client
            .read_config()
            .unwrap()
            .tui
            .0
            .get("showGitChangesAsDiff"),
        Some(&serde_json::json!(true))
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn language_is_persisted_in_the_tui_toml_section() {
    let (mut client, state_root) = client();
    let server_config = client.read_config().unwrap();
    let mut terminal = crate::config::TerminalSettings::from_tui(&server_config.tui).unwrap();
    terminal.set_language(crate::nls::Language::Chinese);
    let status_line = crate::status::StatusLineSettings::from_tui(&server_config.tui).unwrap();

    crate::config::set_settings(
        &mut client,
        crate::config::ConfigEdit {
            terminal,
            status_line,
            server_config,
            providers: ash_app_server_protocol::protocol::provider::ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
        },
    )
    .unwrap();

    assert_eq!(
        client.read_config().unwrap().tui.0.get("language"),
        Some(&serde_json::json!("zh-CN"))
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn key_hint_style_is_persisted_in_the_tui_toml_section() {
    let (mut client, state_root) = client();
    let server_config = client.read_config().unwrap();
    let mut terminal = crate::config::TerminalSettings::from_tui(&server_config.tui).unwrap();
    terminal.set_key_hint_style(crate::config::KeyHintStyle::Muted);
    let status_line = crate::status::StatusLineSettings::from_tui(&server_config.tui).unwrap();

    crate::config::set_settings(
        &mut client,
        crate::config::ConfigEdit {
            terminal,
            status_line,
            server_config,
            providers: ash_app_server_protocol::protocol::provider::ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
        },
    )
    .unwrap();

    assert_eq!(
        client.read_config().unwrap().tui.0.get("keyHintStyle"),
        Some(&serde_json::json!("muted"))
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn glyph_set_is_persisted_in_the_tui_toml_section() {
    let (mut client, state_root) = client();
    let server_config = client.read_config().unwrap();
    let mut terminal = crate::config::TerminalSettings::from_tui(&server_config.tui).unwrap();
    terminal.set_glyph_set(crate::config::GlyphSet::Plain);
    let status_line = crate::status::StatusLineSettings::from_tui(&server_config.tui).unwrap();

    let result = crate::config::set_settings(
        &mut client,
        crate::config::ConfigEdit {
            terminal,
            status_line,
            server_config,
            providers: ash_app_server_protocol::protocol::provider::ProviderListResult {
                connection_selection: Default::default(),
                providers: Vec::new(),
            },
        },
    )
    .unwrap();

    assert_eq!(result.terminal.glyph_set(), crate::config::GlyphSet::Plain);
    assert_eq!(
        client.read_config().unwrap().tui.0.get("glyphSet"),
        Some(&serde_json::json!("plain"))
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn resume_without_arguments_opens_an_actionable_picker() {
    let (mut client, state_root) = client();
    let mut conversation = ActiveConversation::start(&mut client, "current".into()).unwrap();
    let current_session = conversation.session_id().to_string();
    let mut app = App::new();

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Resume, ""),
        &mut app,
    );
    assert_eq!(app.list_selection().unwrap().title(), "Resume session");
    assert!(app.list_selection().unwrap().search().is_some());
    assert!(app.session_manager_view().is_none());
    assert_eq!(
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE)),
        Some(AppCommand::Sessions(SessionCommand::Resume {
            session_id: current_session,
            preferred_thread_id: None,
        }))
    );
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn rewind_without_arguments_opens_the_checkpoint_picker() {
    let (mut client, state_root) = client();
    let mut conversation = ActiveConversation::start(&mut client, "rewind".into()).unwrap();
    let mut app = App::new();

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Rewind, ""),
        &mut app,
    );

    assert_eq!(app.list_selection().unwrap().title(), "Rewind");
    assert!(app.list_selection().unwrap().search().is_some());
    assert!(app.list_selection().unwrap().visible_items().is_empty());

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn add_dir_adds_lists_and_removes_the_exact_session_directory() {
    let _test_guard = dispatch_test_guard();
    let state_root = std::env::temp_dir().join(format!(
        "ash-tui-add-dir-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let dir = state_root.join("dir");
    let additional = state_root.join("additional");
    fs::create_dir_all(&dir).unwrap();
    fs::create_dir_all(&additional).unwrap();
    let mut client = start_in_process_client(
        crate::test_support::in_process_options(
            &state_root,
            ClientInfo {
                name: "ash-tui-add-dir-test".into(),
                version: "1".into(),
            },
        )
        .with_capabilities(crate::client_capabilities())
        .with_dir_root(&dir)
        .with_model_operation_client(Arc::new(OfflineOperationClient::default())),
    )
    .unwrap();
    let mut conversation = ActiveConversation::start(&mut client, "add dir".into()).unwrap();
    let mut app = App::new();

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::AddDir, ""),
        &mut app,
    );
    assert!(app.list_selection().unwrap().visible_items().is_empty());
    app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));

    let output = super::execute_product_command(
        Some(conversation),
        &mut client,
        &dir,
        invocation(
            TuiSlashCommandAction::AddDir,
            &additional.display().to_string(),
        ),
    )
    .unwrap();
    conversation = output
        .conversation
        .expect("an existing conversation remains selected");
    for event in output.events {
        app.update(event);
    }

    let repeated = execute_product_command(
        Some(conversation.clone()),
        &mut client,
        &dir,
        invocation(
            TuiSlashCommandAction::AddDir,
            &additional.display().to_string(),
        ),
    )
    .unwrap();
    assert!(repeated.conversation_change.is_none());
    assert_eq!(repeated.events.len(), 2);
    assert!(matches!(
        &repeated.events[0],
        AppEvent::Thread(crate::thread::Event::CommandStarted(command))
            if command == &format!("/add-dir {}", additional.display())
    ));
    assert!(matches!(
        &repeated.events[1],
        AppEvent::Thread(crate::thread::Event::CommandCompleted { command, result })
            if command == &format!("/add-dir {}", additional.display())
                && result == &format!("Directory already added: {}", additional.display())
    ));

    let listed = client
        .list_session_dirs(SessionDirListParams {
            session_id: conversation.session_id().clone(),
        })
        .unwrap();
    assert_eq!(listed.dirs.len(), 1);
    assert_eq!(
        listed.dirs[0].path.canonicalize().unwrap(),
        additional.canonicalize().unwrap()
    );
    assert_eq!(listed.dirs[0].permissions, Vec::<PermissionDto>::new());
    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::AddDir, ""),
        &mut app,
    );
    assert_eq!(app.list_selection().unwrap().title(), "Directories");
    let Some(AppCommand::Dirs(DirCommand::Remove { path })) =
        app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
    else {
        panic!("the selected directory emits an exact remove command")
    };
    assert_eq!(
        path.canonicalize().unwrap(),
        additional.canonicalize().unwrap()
    );

    let event = crate::dirs::execute(
        &mut client,
        conversation.session_id(),
        DirCommand::Remove { path },
    )
    .unwrap();
    app.update(AppEvent::Dirs(event));
    assert!(app.list_selection().unwrap().visible_items().is_empty());
    assert!(
        client
            .list_session_dirs(SessionDirListParams {
                session_id: conversation.session_id().clone(),
            })
            .unwrap()
            .dirs
            .is_empty()
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn product_commands_reject_image_arguments_instead_of_silently_dropping_them() {
    let (mut client, state_root) = client();
    let mut conversation = ActiveConversation::start(&mut client, "images".into()).unwrap();
    let mut app = App::new();
    let invocation = SlashCommandInvocation {
        command: built_in_catalog_command(TuiSlashCommandAction::Model),
        origin: ash_slash_commands::SlashCommandOrigin::Local,
        display_arguments: "[Image #1]".into(),
        arguments: vec![ChatInputItem::Image {
            url: "data:image/png;base64,cG5n".into(),
        }],
    };

    execute(&mut conversation, &mut client, invocation, &mut app);

    assert_eq!(app.status(), &Status::Error);
    assert_eq!(app.messages().last().unwrap().role(), MessageRole::Error);
    assert!(
        app.messages()
            .last()
            .unwrap()
            .text()
            .contains("do not accept image arguments")
    );

    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

fn invocation(command: TuiSlashCommandAction, arguments: &str) -> SlashCommandInvocation {
    SlashCommandInvocation {
        command: built_in_catalog_command(command),
        origin: ash_slash_commands::SlashCommandOrigin::Local,
        display_arguments: arguments.into(),
        arguments: (!arguments.is_empty())
            .then(|| ChatInputItem::Text(arguments.into()))
            .into_iter()
            .collect(),
    }
}

fn client() -> (DispatchTestClient, PathBuf) {
    let (client, state_root, _) = client_with_model_probe();
    (client, state_root)
}

fn client_with_model_probe() -> (DispatchTestClient, PathBuf, Arc<OfflineOperationClient>) {
    client_with_model_probe_options(false)
}

fn client_with_model_probe_options(
    bind_startup_workspace: bool,
) -> (DispatchTestClient, PathBuf, Arc<OfflineOperationClient>) {
    let guard = dispatch_test_guard();
    static NEXT_STATE_ROOT: AtomicU64 = AtomicU64::new(1);
    let state_root = std::env::temp_dir().join(format!(
        "ash-tui-slash-dispatch-{}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
        NEXT_STATE_ROOT.fetch_add(1, Ordering::Relaxed)
    ));
    let model = Arc::new(OfflineOperationClient::default());
    let mut options = crate::test_support::in_process_options(
        &state_root,
        ClientInfo {
            name: "ash-tui-test".into(),
            version: "1".into(),
        },
    )
    .with_codex_home(state_root.join("codex"))
    .with_model_operation_client(model.clone());
    if bind_startup_workspace {
        let workspace = state_root.join("workspace");
        fs::create_dir(&workspace).unwrap();
        options = options.with_dir_root(workspace);
    }
    let client = start_in_process_client(options).unwrap();
    (
        DispatchTestClient {
            client,
            _guard: guard,
        },
        state_root,
        model,
    )
}

fn dispatch_test_guard() -> MutexGuard<'static, ()> {
    crate::test_support::in_process_test_guard()
}

struct DispatchTestClient {
    client: AppServerClient<InProcessTransport>,
    _guard: MutexGuard<'static, ()>,
}

fn model_choices_from_client(client: &mut DispatchTestClient) -> crate::models::ModelChoices {
    let catalog = client.list_models().unwrap();
    let config = client.read_config().unwrap();
    crate::models::model_choices(&catalog, &config).unwrap()
}

impl Deref for DispatchTestClient {
    type Target = AppServerClient<InProcessTransport>;

    fn deref(&self) -> &Self::Target {
        &self.client
    }
}

impl DerefMut for DispatchTestClient {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.client
    }
}

#[derive(Default)]
struct OfflineOperationClient {
    calls: AtomicU64,
}

impl OfflineOperationClient {
    fn calls(&self) -> u64 {
        self.calls.load(Ordering::SeqCst)
    }
}

impl OperationClient for OfflineOperationClient {
    fn execute_async<'a>(
        &'a self,
        _: &'a ash_client::ClientRequest,
        _: &'a ash_client::CancellationToken,
        sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_client::ClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            self.calls.fetch_add(1, Ordering::SeqCst);
            Err(ClientError::Transport(
                "model transport is disabled in TUI command tests".into(),
            ))
        })
    }
}

#[test]
fn status_line_style_persists_and_rejects_stale_edits() {
    let (mut client, state_root) = client();
    let server_config = client.read_config().unwrap();
    let terminal = crate::config::TerminalSettings::from_tui(&server_config.tui).unwrap();
    let mut status_line = crate::status::StatusLineSettings::from_tui(&server_config.tui).unwrap();
    status_line.set_style(crate::status::StatusLineStyle::Rich);
    let edit = crate::config::ConfigEdit {
        terminal,
        status_line,
        server_config,
        providers: ash_app_server_protocol::protocol::provider::ProviderListResult {
            connection_selection: Default::default(),
            providers: vec![],
        },
    };
    let result = crate::config::set_settings(&mut client, edit.clone()).unwrap();
    assert_eq!(
        result.status_line.style(),
        crate::status::StatusLineStyle::Rich
    );
    assert!(crate::config::set_settings(&mut client, edit).is_err());
    let revision = client.read_config().unwrap().revision;
    crate::status::set_status_line(
        &mut client,
        crate::status::StatusLineEdit {
            expected_revision: revision,
            item: crate::status::StatusLineItem::Context,
            enabled: true,
        },
    )
    .unwrap();
    let saved = client.read_config().unwrap();
    assert_eq!(saved.tui.0["statusLineStyle"], serde_json::json!("rich"));
    assert!(
        crate::status::StatusLineSettings::from_tui(&saved.tui)
            .unwrap()
            .enabled(crate::status::StatusLineItem::Context)
    );
    drop(client);
    let _ = fs::remove_dir_all(state_root);
}

#[test]
fn model_pins_keep_provider_identity_and_provider_deletion_cleans_preferences() {
    let (mut client, root, model) = client_with_model_probe();
    for id in ["custom-first", "custom-second"] {
        let revision = client.read_config().unwrap().revision;
        client.configure_provider(ProviderConfigureParams {
            command_id: CommandId::new(format!("configure-{id}")).unwrap(), expected_revision: revision,
            config: ProviderConfigDto {
 model_acceleration: Default::default(),
                ultra_models: Default::default(),
        disabled_acceleration_options: Default::default(),
 connection: id.into(),
                provider: id.into(), base_url: Some("https://example.invalid/v1".into()), max_output_tokens: None, model_context: Default::default(),
                custom: Some(ash_app_server_protocol::protocol::config::CustomProviderConfigDto {
                    model_aliases: None,
                    context_window: 272_000, order: 0, name: id.into(), model: Some("shared-alias".into()),
                    protocol: ash_app_server_protocol::protocol::config::CustomProviderProtocolDto::Responses,
                }),
            },
        }).unwrap();
    }
    let config = client.read_config().unwrap();
    let mut tui = config.tui.clone();
    tui.0.insert(
        "pinnedModels".into(),
        serde_json::json!([
            {"provider":"custom-first","model":"shared-alias"},
            {"provider":"custom-second","model":"shared-alias"}
        ]),
    );
    client
        .update_config(
            ash_app_server_protocol::protocol::config::ConfigUpdateParams {
                execution: ash_protocol::Patch::Missing,
                trace: ash_protocol::Patch::Missing,
                context: ash_protocol::Patch::Missing,
                command_id: CommandId::new("save-existing-pins").unwrap(),
                expected_revision: config.revision,
                advisor: Default::default(),
                time_context: Default::default(),
                features: Default::default(),
                model: Default::default(),
                model_reasoning_effort: Default::default(),
                thread_title_model: Default::default(),
                thread_recap_model: Default::default(),
                thread_recap_enabled: Default::default(),
                code_review_model: Default::default(),
                commit_message_model: Default::default(),
                commit_message_enabled: Default::default(),
                commit_message_instructions: Default::default(),
                approval_review_model: Default::default(),
                tool_mode: Default::default(),
                grep_backend: Default::default(),
                git: Default::default(),
                gui: Default::default(),
                tui: ash_protocol::Patch::Value(tui),
            },
        )
        .unwrap();
    let config = client.read_config().unwrap();
    assert_eq!(config.tui.0["pinnedModels"].as_array().unwrap().len(), 2);
    let choices = model_choices_from_client(&mut client);
    let state = crate::widgets::list_selection::ListSelectionState::new(choices.model);
    assert!(!state.show_tabs());
    assert!(!state.visible_items().is_empty());
    assert_eq!(state.tabs().len(), 1);
    let catalog = client.list_models().unwrap();
    crate::models::execute(
        &mut *client,
        ModelCommand::Pin {
            preference: "custom-first/shared-alias".into(),
            pinned: false,
        },
        &catalog,
    )
    .unwrap();
    let config = client.read_config().unwrap();
    crate::config::execute(
        &mut *client,
        crate::config::Command::Connection(crate::config::provider::Request {
            id: CommandId::new("delete-pinned-provider").unwrap(),
            revision: config.revision,
            config: config.providers["custom-second"].clone(),
            key: None,
            model: None,
            operation: crate::config::provider::Operation::Remove,
        }),
    )
    .unwrap();
    let config = client.read_config().unwrap();
    assert_eq!(config.tui.0["pinnedModels"], serde_json::json!([]));
    assert!(!config.providers.contains_key("custom-second"));
    assert_eq!(model.calls(), 0, "the picker reads the built-in catalog");
    drop(client);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn model_picker_uses_builtin_catalog_and_allows_manual_custom_selection() {
    let (mut client, root, transport) = client_with_model_probe();
    let mut config = ProviderConfigDto {
        model_acceleration: Default::default(),
        ultra_models: Default::default(),
        disabled_acceleration_options: Default::default(),
        connection: "custom-gateway".into(),
        provider: "custom-gateway".into(),
        base_url: Some("https://example.invalid/v1".into()),
        max_output_tokens: None,
        model_context: Default::default(),
        custom: Some(
            ash_app_server_protocol::protocol::config::CustomProviderConfigDto {
                model_aliases: None,
                context_window: 272_000,
                order: 0,
                model: None,
                name: "Gateway".into(),
                protocol:
                    ash_app_server_protocol::protocol::config::CustomProviderProtocolDto::Responses,
            },
        ),
    };
    let revision = client.read_config().unwrap().revision;
    client
        .configure_provider(ProviderConfigureParams {
            command_id: CommandId::new("create-gateway").unwrap(),
            expected_revision: revision,
            config: config.clone(),
        })
        .unwrap();
    let choices = model_choices_from_client(&mut client);
    assert!(choices.actions.values().any(|action| matches!(action, crate::models::ModelSelectionAction::Select { preference, .. } if preference == "openai/gpt-6-astra")));
    let catalog = client.list_models().unwrap();
    crate::models::set_model(&mut *client, "custom-gateway/gpt-5.6", &catalog).unwrap();
    config.custom.as_mut().unwrap().model = Some("private-alias".into());
    let revision = client.read_config().unwrap().revision;
    client
        .configure_provider(ProviderConfigureParams {
            command_id: CommandId::new("change-gateway-model").unwrap(),
            expected_revision: revision,
            config,
        })
        .unwrap();
    let choices = model_choices_from_client(&mut client);
    assert!(choices.actions.values().any(|action| matches!(action, crate::models::ModelSelectionAction::Select { preference, .. } if preference == "openai/gpt-6-astra")));
    assert_eq!(transport.calls(), 0);
    drop(client);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn model_picker_lists_builtin_models_without_provider_discovery() {
    let (mut client, root, transport) = client_with_model_probe();
    let revision = client.read_config().unwrap().revision;
    client
        .configure_provider(ProviderConfigureParams {
            command_id: CommandId::new("configure-openai-picker").unwrap(),
            expected_revision: revision,
            config: ProviderConfigDto {
                model_acceleration: Default::default(),
                ultra_models: Default::default(),
                disabled_acceleration_options: Default::default(),
                connection: "openai".into(),
                provider: "openai".into(),
                base_url: None,
                max_output_tokens: None,
                model_context: Default::default(),
                custom: None,
            },
        })
        .unwrap();

    let choices = model_choices_from_client(&mut client);
    assert!(choices.actions.values().any(|action| matches!(
        action,
        crate::models::ModelSelectionAction::Select { preference, .. }
            if preference == "openai/gpt-6-astra"
    )));
    assert_eq!(transport.calls(), 0);

    drop(client);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn set_model_sets_and_clears_model_reasoning_effort() {
    let (mut client, root, transport) = client_with_model_probe();
    let config = ProviderConfigDto {
        model_acceleration: Default::default(),
        ultra_models: Default::default(),
        disabled_acceleration_options: Default::default(),
        connection: "openai".into(),
        provider: "openai".into(),
        base_url: None,
        max_output_tokens: None,
        model_context: Default::default(),
        custom: None,
    };
    let revision = client.read_config().unwrap().revision;
    client
        .configure_provider(ProviderConfigureParams {
            command_id: CommandId::new("create-openai").unwrap(),
            expected_revision: revision,
            config,
        })
        .unwrap();
    let catalog = client.list_models().unwrap();

    // Specifying valid effort on a model that supports it
    let update =
        crate::models::set_model(&mut *client, "openai/gpt-6-astra high", &catalog).unwrap();
    let crate::models::ModelNotice::Command(notice) = update.notice else {
        panic!("model selection must produce a command notice");
    };
    crate::tui_assert_snapshot!(&*notice, @"Model: openai/gpt-6-astra (high)");
    assert_eq!(
        update.summary.model_reasoning_effort(),
        Some(ReasoningEffort::High)
    );
    let read = client.read_config().unwrap();
    assert_eq!(read.model_reasoning_effort, Some(ReasoningEffort::High));

    // An unlisted model can be selected manually; support is checked when it runs.
    let update =
        crate::models::set_model(&mut *client, "openai/gpt-unlisted high", &catalog).unwrap();
    assert_eq!(
        update.summary.model_reasoning_effort(),
        Some(ReasoningEffort::High)
    );

    // Invalid effort fails
    let err =
        crate::models::set_model(&mut *client, "openai/gpt-6-astra super", &catalog).unwrap_err();
    assert!(err.to_string().contains("unknown reasoning effort"));

    // Omitting effort restores the previous choice. An explicit reset follows the catalog again.
    let update = crate::models::set_model(&mut *client, "openai/gpt-6-astra", &catalog).unwrap();
    assert_eq!(
        update.summary.model_reasoning_effort(),
        Some(ReasoningEffort::High)
    );
    let update =
        crate::models::set_model(&mut *client, "openai/gpt-6-astra default", &catalog).unwrap();
    let crate::models::ModelNotice::Command(notice) = update.notice else {
        panic!("model selection must produce a command notice");
    };
    assert_eq!(&*notice, "Model: openai/gpt-6-astra (medium)");
    assert_eq!(
        update.summary.model_reasoning_effort(),
        Some(ReasoningEffort::Medium)
    );
    let read = client.read_config().unwrap();
    assert_eq!(read.model_reasoning_effort, None);

    // Clear unsets model and effort
    let update = crate::models::set_model(&mut *client, "clear", &catalog).unwrap();
    let crate::models::ModelNotice::Command(notice) = update.notice else {
        panic!("model selection must produce a command notice");
    };
    assert_eq!(&*notice, "Model: not configured");
    assert_eq!(update.summary.model(), None);
    assert_eq!(update.summary.model_reasoning_effort(), None);

    // Clear with extra argument fails
    let err = crate::models::set_model(&mut *client, "clear now", &catalog).unwrap_err();
    assert!(
        err.to_string()
            .contains("does not accept additional arguments")
    );

    assert_eq!(transport.calls(), 0);
    drop(client);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn cd_moves_the_active_session_to_a_new_working_directory() {
    let _test_guard = dispatch_test_guard();
    let state_root = std::env::temp_dir().join(format!(
        "ash-tui-cd-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let dir = state_root.join("dir");
    let next_dir = state_root.join("next_dir");
    fs::create_dir_all(&dir).unwrap();
    fs::create_dir_all(&next_dir).unwrap();
    let mut client = start_in_process_client(
        crate::test_support::in_process_options(
            &state_root,
            ClientInfo {
                name: "ash-tui-cd-test".into(),
                version: "1".into(),
            },
        )
        .with_capabilities(crate::client_capabilities())
        .with_dir_root(&dir)
        .with_model_operation_client(Arc::new(OfflineOperationClient::default())),
    )
    .unwrap();
    let mut conversation = ActiveConversation::start(&mut client, "cd test".into()).unwrap();
    // Simulate a client whose display root cannot be resolved on its filesystem.
    let mut app = App::for_dir(&dir.join("client-display-only"));

    execute(
        &mut conversation,
        &mut client,
        invocation(TuiSlashCommandAction::Cd, "../next_dir"),
        &mut app,
    );
    assert_eq!(
        app.startup_context().workspace,
        next_dir.canonicalize().unwrap()
    );
    assert_eq!(
        app.welcome().directory(),
        next_dir.canonicalize().unwrap().display().to_string()
    );
    let _ = fs::remove_dir_all(state_root);
}

fn execute<T>(
    conversation: &mut ActiveConversation,
    client: &mut AppServerClient<T>,
    invocation: SlashCommandInvocation,
    app: &mut App,
) where
    T: JsonRpcTransport,
{
    match execute_product_command(
        Some(conversation.clone()),
        client,
        &app.startup_context().workspace,
        invocation,
    ) {
        Ok(output) => {
            *conversation = output
                .conversation
                .expect("an existing conversation remains selected");
            for event in output.events {
                app.update(event);
            }
            if let Some(change) = output.conversation_change {
                match read_thread(client, conversation.session_id(), conversation.thread_id()) {
                    Ok(snapshot) => apply_conversation_change(app, change, snapshot),
                    Err(error) => {
                        app.update(crate::thread::Event::FailureReported(error.to_string()))
                    }
                }
            }
        }
        Err(error) => app.update(crate::thread::Event::FailureReported(error)),
    }
}

fn apply_conversation_change(app: &mut App, change: ConversationChange, snapshot: Thread) {
    if matches!(change.transcript, ConversationTranscript::Clear) {
        app.update(crate::thread::Event::TranscriptCleared);
    }
    app.update(crate::thread::Event::TranscriptSnapshotReceived(
        ash_app_server_protocol::protocol::transcript::ThreadTranscriptSnapshot::from_thread(
            &snapshot,
        ),
    ));
    app.update(crate::thread::Event::ProductNotice(change.notice));
}

#[test]
fn model_options_save_without_changing_selected_model_and_refresh_context_budget() {
    let (mut client, root, model) = client_with_model_probe();
    let config = client.read_config().unwrap();
    client
        .configure_provider(ProviderConfigureParams {
            command_id: CommandId::new("model-options-provider").unwrap(),
            expected_revision: config.revision,
            config: ProviderConfigDto {
                model_acceleration: Default::default(),
                ultra_models: Default::default(),
                disabled_acceleration_options: Default::default(),
                connection: "openai".into(),
                provider: "openai".into(),
                custom: None,
                base_url: Some("https://example.test/v1".into()),
                max_output_tokens: Some(8192),
                model_context: Default::default(),
            },
        })
        .unwrap();
    client
        .set_provider_api_key(ash_app_server_client::ProviderApiKeySetRequest::new(
            "openai".into(),
            "test-api-key".into(),
        ))
        .unwrap();
    let catalog = client.list_models().unwrap();
    crate::models::execute(
        &mut *client,
        ModelCommand::SetModel {
            preference: "openai/gpt-6-astra high".into(),
        },
        &catalog,
    )
    .unwrap();
    let before = client.read_config().unwrap();
    let mut catalog = catalog;
    for option in [
        crate::models::ModelOption::Acceleration(Some("priority".into())),
        crate::models::ModelOption::LongContext(false),
        crate::models::ModelOption::LongContext(true),
        crate::models::ModelOption::Acceleration(None),
    ] {
        let config = client.read_config().unwrap();
        let update = crate::models::execute(
            &mut *client,
            ModelCommand::Configure {
                preference: "openai/gpt-6-astra".into(),
                revision: config.revision,
                option: option.clone(),
            },
            &catalog,
        )
        .unwrap();
        assert_eq!(update.config.model, before.model);
        assert_eq!(
            update.config.model_reasoning_effort,
            before.model_reasoning_effort
        );
        assert!(update.picker.is_some());
        catalog = update.catalog.unwrap();
        let entry = catalog
            .models
            .iter()
            .find(|entry| entry.model.model.as_str() == "gpt-6-astra")
            .unwrap();
        assert_eq!(entry.maximum_context_window, Some(872_000));
        if option == crate::models::ModelOption::LongContext(false) {
            assert_eq!(entry.context_window, Some(272_000));
            assert!(update.summary.context_capacity().unwrap() < 272_000);
        }
        if option == crate::models::ModelOption::LongContext(true) {
            assert_eq!(entry.context_window, Some(872_000));
        }
    }
    let after = client.read_config().unwrap();
    assert!(after.providers["openai"].model_acceleration.is_empty());
    assert_eq!(
        after.providers["openai"].model_context["gpt-6-astra"].long_context,
        Some(true)
    );
    let other_model = crate::models::execute(
        &mut *client,
        ModelCommand::Configure {
            preference: "openai/gpt-6-sol".into(),
            revision: after.revision,
            option: crate::models::ModelOption::Acceleration(Some("priority".into())),
        },
        &catalog,
    )
    .unwrap();
    assert_eq!(other_model.config.model, before.model);
    assert_eq!(
        other_model.config.providers["openai"].model_acceleration,
        std::collections::BTreeMap::from([("gpt-6-sol".into(), "priority".into())])
    );
    let stale = crate::models::execute(
        &mut *client,
        ModelCommand::Configure {
            preference: "openai/gpt-6-astra".into(),
            revision: before.revision,
            option: crate::models::ModelOption::Acceleration(Some("priority".into())),
        },
        &catalog,
    );
    assert!(stale.is_err());
    assert_eq!(model.calls(), 0);
    drop(client);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn model_options_save_for_other_providers_and_refresh_their_context_budgets() {
    let (mut client, root, model) = client_with_model_probe();
    let before = client.read_config().unwrap();
    for (provider, id, fast, context) in [
        ("anthropic", "claude-opus-5-5", true, false),
        ("google", "gemini-3.8-flash", true, false),
        ("xai", "grok-4.7", true, false),
        ("kimi", "kimi-k3", false, false),
        ("deepseek", "deepseek-v4-pro", false, false),
        ("bigmodel", "glm-5.3", false, false),
        ("meta", "muse-spark-1.3", false, false),
    ] {
        let connection = provider;
        let config = client.read_config().unwrap();
        client
            .configure_provider(ProviderConfigureParams {
                command_id: crate::client::new_command_id("other-model-options"),
                expected_revision: config.revision,
                config: ProviderConfigDto {
                    model_acceleration: Default::default(),
                    ultra_models: Default::default(),
                    disabled_acceleration_options: Default::default(),
                    connection: connection.into(),
                    provider: provider.into(),
                    custom: None,
                    base_url: Some("https://example.test/v1".into()),
                    max_output_tokens: Some(8192),
                    model_context: Default::default(),
                },
            })
            .unwrap();
        client
            .set_provider_api_key(ash_app_server_client::ProviderApiKeySetRequest::new(
                connection.into(),
                "test-api-key".into(),
            ))
            .unwrap();
        let mut catalog = client.list_models().unwrap();
        let maximum = catalog
            .models
            .iter()
            .find(|entry| {
                entry.model.provider.as_str() == provider && entry.model.model.as_str() == id
            })
            .unwrap()
            .maximum_context_window;
        let entry = catalog
            .models
            .iter()
            .find(|entry| {
                entry.model.provider.as_str() == provider && entry.model.model.as_str() == id
            })
            .unwrap();
        assert_eq!(entry.long_context, None);
        assert_eq!(entry.context_window, maximum);
        let revision = client.read_config().unwrap().revision;
        assert!(
            crate::models::execute(
                &mut *client,
                ModelCommand::Configure {
                    preference: format!("{provider}/{id}"),
                    revision,
                    option: crate::models::ModelOption::LongContext(true),
                },
                &catalog
            )
            .is_err()
        );
        assert_eq!(client.read_config().unwrap().revision, revision);
        let options = [
            fast.then(|| {
                crate::models::ModelOption::Acceleration(
                    catalog
                        .models
                        .iter()
                        .find(|entry| entry.model.model.as_str() == id)
                        .unwrap()
                        .acceleration_options
                        .first()
                        .map(|option| option.id.clone()),
                )
            }),
            context.then_some(crate::models::ModelOption::LongContext(false)),
            context.then_some(crate::models::ModelOption::LongContext(true)),
            fast.then_some(crate::models::ModelOption::Acceleration(None)),
        ];
        for option in options.into_iter().flatten() {
            let config = client.read_config().unwrap();
            let update = crate::models::execute(
                &mut *client,
                ModelCommand::Configure {
                    preference: format!("{provider}/{id}"),
                    revision: config.revision,
                    option: option.clone(),
                },
                &catalog,
            )
            .unwrap();
            assert_eq!(update.config.model, before.model);
            assert_eq!(
                update.config.model_reasoning_effort,
                before.model_reasoning_effort
            );
            assert!(update.picker.is_some());
            let provider_config = &update.config.providers[provider];
            if let crate::models::ModelOption::Acceleration(selected) = &option {
                assert_eq!(
                    provider_config.model_acceleration.get(id),
                    selected.as_ref()
                );
            }
            catalog = update.catalog.unwrap();
            let entry = catalog
                .models
                .iter()
                .find(|entry| {
                    entry.model.provider.as_str() == provider && entry.model.model.as_str() == id
                })
                .unwrap();
            assert_eq!(entry.maximum_context_window, maximum);
            if matches!(
                option,
                crate::models::ModelOption::LongContext(false)
                    | crate::models::ModelOption::LongContext(true)
            ) {
                let window = if option == crate::models::ModelOption::LongContext(false) {
                    272_000
                } else {
                    maximum.unwrap()
                };
                assert_eq!(
                    provider_config.model_context[id].long_context,
                    Some(option == crate::models::ModelOption::LongContext(true))
                );
                assert_eq!(entry.context_window, Some(window));
                assert!(entry.available_context_window.unwrap() < window);
            }
        }
    }
    assert_eq!(model.calls(), 0);
    drop(client);
    fs::remove_dir_all(root).unwrap();
}
