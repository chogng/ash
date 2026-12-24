use super::Command;
use super::CommandRequest;
use super::prepare_command;
use crate::thread::composer::ChatInputItem;
use crate::thread::composer::ChatSubmission;
use ash_protocol::ApprovalMode;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;

#[test]
fn resume_request_preserves_the_selected_session_and_thread() {
    let thread_id = ThreadId::new("thread-2").unwrap();
    let request = prepare_command(
        ApprovalMode::Manual,
        Command::Resume {
            session_id: "session-1".into(),
            preferred_thread_id: Some(thread_id.clone()),
        },
    );

    assert!(matches!(
        request,
        CommandRequest::Resume {
            session_id,
            preferred_thread_id: Some(preferred_thread_id),
        } if session_id == "session-1" && preferred_thread_id == thread_id
    ));
}

#[test]
fn archive_request_preserves_all_selected_sessions() {
    let first = SessionId::new("session-1").unwrap();
    let second = SessionId::new("session-2").unwrap();
    let request = prepare_command(
        ApprovalMode::Manual,
        Command::Archive {
            session_ids: vec![first.clone(), second.clone()],
        },
    );

    assert!(matches!(
        request,
        CommandRequest::Archive { session_ids }
            if session_ids == vec![first, second]
    ));
}

#[test]
fn manager_request_preserves_submission_and_approval_mode() {
    let submission = ChatSubmission {
        command_id: crate::client::new_command_id("input"),
        display_text: "investigate the failure".into(),
        input: vec![ChatInputItem::Text("investigate the failure".into())],
    };
    let request = prepare_command(
        ApprovalMode::BypassPermissions,
        Command::CreateAndEnter {
            submission: submission.clone(),
        },
    );

    assert!(matches!(
        request,
        CommandRequest::CreateAndEnter {
            submission: prepared,
            approval_mode: ApprovalMode::BypassPermissions,
        } if prepared == submission
    ));
}

#[test]
fn switch_request_preserves_the_selected_thread() {
    let thread_id = ThreadId::new("thread-2").unwrap();
    let request = prepare_command(
        ApprovalMode::Manual,
        Command::SwitchThread {
            thread_id: thread_id.clone(),
        },
    );

    assert!(matches!(
        request,
        CommandRequest::SwitchThread { thread_id: prepared } if prepared == thread_id
    ));
}

#[test]
#[cfg(feature = "in-process-tests")]
fn inline_follow_up_reuses_the_branch_without_adding_context_to_the_source() {
    use ash_app_server_client::AppServerSession;
    use ash_app_server_client::ProviderApiKeySetRequest;
    use ash_app_server_protocol::protocol::common::ClientCapabilities;
    use ash_app_server_protocol::protocol::common::ClientInfo;
    use ash_app_server_protocol::protocol::config::ProviderConfigDto;
    use ash_app_server_protocol::protocol::config::ProviderConfigureParams;
    use ash_app_server_protocol::protocol::session::SessionReadParams;
    use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
    use ash_protocol::SideChatPresentation;
    use ash_protocol::TurnStatus;
    use std::sync::Arc;
    use std::time::Duration;
    use std::time::Instant;

    let _guard = crate::test_support::in_process_test_guard();
    let root = tempfile::tempdir().unwrap();
    let model = Arc::new(FollowUpModel::default());
    let mut session = AppServerSession::start_embedded(
        crate::test_support::in_process_options(
            root.path(),
            ClientInfo {
                name: "inline-follow-up-test".into(),
                version: "1".into(),
            },
        )
        .with_capabilities(ClientCapabilities {
            notifications: Some(true),
            ..ClientCapabilities::default()
        })
        .with_model_operation_client(model.clone())
        .without_built_in_skills(),
    )
    .unwrap();
    let events = session.take_events().unwrap();
    let mut client = session.client();
    let expected_revision = client.read_config().unwrap().revision;
    client
        .configure_provider(ProviderConfigureParams {
            command_id: crate::client::new_command_id("inline-test-provider"),
            expected_revision,
            config: ProviderConfigDto {
                model_acceleration: Default::default(),
                ultra_models: Default::default(),
                disabled_acceleration_options: Default::default(),
                connection: "openai".into(),
                custom: None,
                provider: "openai".into(),
                base_url: None,
                max_output_tokens: None,
                model_context: Default::default(),
            },
        })
        .unwrap();
    client
        .set_provider_api_key(ProviderApiKeySetRequest::new(
            "openai".into(),
            "test-api-key".into(),
        ))
        .unwrap();
    let catalog = client.list_models().unwrap();
    crate::models::set_model(&mut client, "openai/gpt-5.6", &catalog).unwrap();
    let source = super::ActiveConversation::start(&mut client, "source".into()).unwrap();
    let session_id = source.session_id().clone();
    let source_id = source.thread_id().clone();
    let (subscription, _, _) =
        super::ThreadSubscription::start(&mut client, &session_id, &source_id).unwrap();
    let scope = super::ThreadRequestScope::new(&session_id, &source_id, source.thread_sequence());
    let prompt = |text: &str| ChatSubmission {
        command_id: crate::client::new_command_id("inline-test"),
        display_text: text.into(),
        input: vec![ChatInputItem::Text(text.into())],
    };
    let wait = |client: &mut ash_app_server_client::AppServerRequestHandle,
                thread_id: &ThreadId,
                count: usize| {
        let deadline = Instant::now() + Duration::from_secs(12);
        loop {
            let thread = client
                .read_session_thread(SessionThreadReadParams {
                    session_id: session_id.clone(),
                    thread_id: thread_id.clone(),
                    history: None,
                })
                .unwrap()
                .thread;
            if thread.turns.len() == count
                && thread
                    .turns
                    .last()
                    .is_some_and(|turn| turn.status == TurnStatus::Completed)
            {
                break thread;
            }
            events
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap();
        }
    };
    let root_turn = crate::thread::submit_prompt(
        &mut client,
        scope.clone(),
        prompt("Origin marker"),
        ApprovalMode::Manual,
    )
    .unwrap();
    wait(&mut client, &source_id, 1);
    let current = super::Conversation {
        conversation: source,
        subscription,
    };
    let mut child_id = None;
    for (index, question) in ["Isolated question marker", "Continue the isolated question"]
        .into_iter()
        .enumerate()
    {
        let submission = prompt(question);
        let command = Command::SideChat {
            source_thread_id: source_id.clone(),
            source_turn_id: Some(root_turn.turn_id.clone()),
            submission: submission.clone(),
            presentation: SideChatPresentation::Inline,
        };
        let super::SessionCompletion::InlineQuestionSubmitted {
            scope: returned_scope,
            result,
        } = prepare_command(ApprovalMode::Manual, command).execute(
            client.clone(),
            Some(current.clone()),
            root.path(),
        )
        else {
            panic!("inline follow-up must not switch conversations");
        };
        result.unwrap();
        assert_eq!(returned_scope, scope);
        let catalog = client
            .read_session(SessionReadParams {
                session_id: session_id.clone(),
            })
            .unwrap()
            .session;
        assert_eq!(catalog.threads.len(), 2);
        let child = catalog
            .threads
            .iter()
            .find(|thread| thread.thread_id != source_id)
            .unwrap();
        assert_eq!(
            child
                .origin
                .as_ref()
                .and_then(|origin| origin.inline_follow_up_source()),
            Some((&source_id, &root_turn.turn_id))
        );
        assert_eq!(
            child_id.get_or_insert_with(|| child.thread_id.clone()),
            &child.thread_id
        );
        let snapshot = wait(&mut client, &child.thread_id, index + 2);
        assert_eq!(
            snapshot
                .turns
                .last()
                .unwrap()
                .instructions
                .as_ref()
                .unwrap()
                .task_command(),
            Some(ash_protocol::TaskExecution::Ask)
        );
        crate::sessions::inline_follow_up::submit(
            &mut client,
            &current.conversation,
            Some(root_turn.turn_id.clone()),
            submission,
            ApprovalMode::Manual,
        )
        .unwrap();
    }
    let projected = crate::sessions::inline_follow_up::read(&mut client, &scope).unwrap();
    assert_eq!(
        projected
            .into_iter()
            .map(|turn| turn.question)
            .collect::<Vec<_>>(),
        ["Isolated question marker", "Continue the isolated question"]
    );
    let root = wait(&mut client, &source_id, 1);
    crate::thread::submit_prompt(
        &mut client,
        super::ThreadRequestScope::new(&session_id, &source_id, root.sequence),
        prompt("Continue the main work"),
        ApprovalMode::Manual,
    )
    .unwrap();
    wait(&mut client, &source_id, 2);
    let requests = model.requests.lock().unwrap();
    assert!(requests[1].contains("Origin marker"));
    assert!(requests[2].contains("Isolated question marker"));
    assert!(!requests[3].contains("Isolated question marker"));
}

#[cfg(feature = "in-process-tests")]
#[derive(Default)]
struct FollowUpModel {
    requests: std::sync::Mutex<Vec<String>>,
}

#[cfg(feature = "in-process-tests")]
impl ash_client::OperationClient for FollowUpModel {
    fn execute_async<'a>(
        &'a self,
        request: &'a ash_client::ClientRequest,
        _: &'a ash_client::CancellationToken,
        sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            match sink {
                Some(sink) => {
                    self.requests
                        .lock()
                        .unwrap()
                        .push(String::from_utf8_lossy(request.body()).into_owned());
                    sink.emit(b"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"Fixture answer.\"}]}]}}\n\n")?;
                    Ok(ash_client::ClientResponse::new(200, Vec::new(), Vec::new()))
                }
                None => {
                    panic!("fixture expects streaming requests");
                }
            }
        })
    }
}

#[test]
#[cfg(feature = "in-process-tests")]
fn side_starts_a_turn_on_a_side_chat_in_the_same_session() {
    use ash_app_server_client::AppServerSession;
    use ash_app_server_protocol::protocol::common::ClientInfo;
    use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
    use ash_protocol::ThreadItem;
    use ash_protocol::ThreadOrigin;

    let _guard = crate::test_support::in_process_test_guard();
    let root = tempfile::tempdir().unwrap();
    let session = AppServerSession::start_embedded(
        crate::test_support::in_process_options(
            root.path(),
            ClientInfo {
                name: "side-chat-flow-test".into(),
                version: "1".into(),
            },
        )
        .with_model_operation_client(std::sync::Arc::new(OfflineModel)),
    )
    .unwrap();
    let mut client = session.client();
    let source = super::ActiveConversation::start(&mut client, "source".into()).unwrap();
    let session_id = source.session_id().clone();
    let source_id = source.thread_id().clone();
    let prompt = |text: &str| ChatSubmission {
        command_id: crate::client::new_command_id("test-input"),
        display_text: text.into(),
        input: vec![ChatInputItem::Text(text.into())],
    };
    let source_turn = crate::thread::submit_prompt(
        &mut client,
        super::ThreadRequestScope::new(&session_id, &source_id, source.thread_sequence()),
        prompt("Source conversation"),
        ApprovalMode::Manual,
    )
    .unwrap();
    let (subscription, _, _) =
        super::ThreadSubscription::start(&mut client, &session_id, &source_id).unwrap();
    let command = Command::SideChat {
        source_thread_id: source_id.clone(),
        source_turn_id: Some(source_turn.turn_id.clone()),
        submission: prompt("/ask Why is this value cached?"),
        presentation: ash_protocol::SideChatPresentation::SideBySide,
    };
    let result = prepare_command(ApprovalMode::Manual, command).execute(
        client.clone(),
        Some(super::Conversation {
            conversation: source,
            subscription,
        }),
        root.path(),
    );
    let super::SessionCompletion::ThreadChanged(result) = result else {
        panic!("expected conversation change");
    };
    let next = result.unwrap();
    assert_eq!(next.conversation.session_id(), &session_id);
    assert_ne!(next.conversation.thread_id(), &source_id);
    let recovered = super::ActiveConversation::recover(
        &mut client,
        crate::TuiRecoveryState::new(session_id.clone(), next.conversation.thread_id().clone()),
    )
    .unwrap();
    assert_eq!(recovered.thread_id(), next.conversation.thread_id());
    assert!(
        super::ActiveConversation::recover(
            &mut client,
            crate::TuiRecoveryState::new(
                session_id.clone(),
                ash_protocol::ThreadId::new("missing-side-chat").unwrap(),
            ),
        )
        .is_err()
    );
    let mut read = |thread_id| {
        client
            .read_session_thread(SessionThreadReadParams {
                session_id: session_id.clone(),
                thread_id,
                history: None,
            })
            .unwrap()
            .thread
    };
    let branch = read(next.conversation.thread_id().clone());
    assert!(
        matches!(branch.origin, ThreadOrigin::SideChat { parent_thread_id, source_turn_id, .. }
        if parent_thread_id == source_id && source_turn_id == source_turn.turn_id)
    );
    let side_turn = branch.turns.last().unwrap();
    assert_eq!(
        side_turn.instructions.as_ref().unwrap().task_command(),
        Some(ash_protocol::TaskExecution::Ask)
    );
    assert!(side_turn.items.iter().any(|item| matches!(item,
        ThreadItem::UserMessage { text, .. } if text == "/ask Why is this value cached?"
    )));
    let original = read(source_id);
    assert_eq!(original.turns.len(), 1);
    assert_eq!(original.turns[0].turn_id, source_turn.turn_id);
}

#[test]
#[cfg(feature = "in-process-tests")]
fn fork_command_preserves_selection_and_starts_only_when_prompted() {
    use super::ForkStatus;
    use super::SessionCompletion;
    use crate::app::App;
    use crate::app::AppCommand;
    use crate::keymap::KeyEvent;
    use ash_app_server_client::AppServerSession;
    use ash_app_server_protocol::protocol::common::ClientInfo;
    use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
    use crossterm::event::KeyCode;
    use crossterm::event::KeyModifiers;
    let _guard = crate::test_support::in_process_test_guard();
    let root = tempfile::tempdir().unwrap();
    let session = AppServerSession::start_embedded(
        crate::test_support::in_process_options(
            root.path(),
            ClientInfo {
                name: "fork-flow-test".into(),
                version: "1".into(),
            },
        )
        .with_model_operation_client(std::sync::Arc::new(OfflineModel)),
    )
    .unwrap();
    let mut client = session.client();
    let source = super::ActiveConversation::start(&mut client, "original".into()).unwrap();
    let (subscription, _, _) =
        super::ThreadSubscription::start(&mut client, source.session_id(), source.thread_id())
            .unwrap();
    let current = super::Conversation {
        conversation: source,
        subscription,
    };
    for (prompt, snapshot) in [
        ("", "fork_waiting_notice"),
        ("investigate independently", "fork_background_notice"),
    ] {
        let mut app = App::new();
        let command_text = if prompt.is_empty() {
            "/fork".to_owned()
        } else {
            format!("/fork {prompt}")
        };
        app.insert_text(&command_text);
        let Some(AppCommand::Sessions(command @ Command::Fork { .. })) =
            app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE))
        else {
            panic!("fork must use Session commands")
        };
        assert_eq!(
            command.command_line().as_deref(),
            Some(command_text.as_str())
        );
        let completion = prepare_command(ApprovalMode::BypassPermissions, command).execute(
            client.clone(),
            Some(current.clone()),
            std::path::Path::new("."),
        );
        let SessionCompletion::Forked {
            command,
            result: Ok(result),
        } = completion
        else {
            panic!("fork must return a structured completion")
        };
        let copied_id = result.session_id.clone();
        assert_ne!(&copied_id, current.conversation.session_id());
        assert!(matches!(
            (&result.status, prompt.is_empty()),
            (ForkStatus::Waiting, true) | (ForkStatus::Started, false)
        ));
        app.update(result.into_event(command));
        let messages = app.messages();
        let message = messages.last().unwrap();
        let text = format!("{}\n{}", message.text(), message.detail().unwrap())
            .replace(copied_id.as_str(), "SESSION");
        crate::tui_assert_snapshot!(snapshot, text);
        let copied =
            super::ActiveConversation::open(&mut client, copied_id.as_str(), None).unwrap();
        let thread = client
            .read_session_thread(SessionThreadReadParams {
                session_id: copied_id,
                thread_id: copied.thread_id().clone(),
                history: None,
            })
            .unwrap()
            .thread;
        if prompt.is_empty() {
            assert!(thread.turns.is_empty());
        } else {
            assert_eq!(thread.turns.len(), 1);
            assert_eq!(
                thread.turns[0].approval_mode,
                ApprovalMode::BypassPermissions
            );
            assert!(thread.turns[0].items.iter().any(|item| matches!(item, ash_protocol::ThreadItem::UserMessage { text, .. } if text == prompt)));
        }
        let original = client
            .read_session_thread(SessionThreadReadParams {
                session_id: current.conversation.session_id().clone(),
                thread_id: current.conversation.thread_id().clone(),
                history: None,
            })
            .unwrap()
            .thread;
        assert!(original.turns.is_empty());
    }
}

#[cfg(feature = "in-process-tests")]
struct OfflineModel;
#[cfg(feature = "in-process-tests")]
impl ash_client::OperationClient for OfflineModel {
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
            Err(ash_client::ClientError::Transport(
                "offline test model".into(),
            ))
        })
    }
}
