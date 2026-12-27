use super::*;
use crate::InMemoryThreadStore;
use crate::NoThreadWorktreeBinder;
use crate::SequenceExpectation;
use crate::StartThreadRequest;
use crate::StartTurnRequest;
use crate::thread_controller::CommitContextCheckpointRequest;
use ash_protocol::CommandId;
use ash_protocol::ContextSourceRange;
use ash_protocol::ItemId;
use ash_protocol::ThreadItem;
use ash_protocol::TurnId;
use ash_protocol::TurnStatus;
use ash_protocol::UserInput;
use ash_thread_store::ThreadStore;
use std::sync::Arc;

async fn fixture() -> (Arc<InMemoryThreadStore>, ThreadController, ThreadSnapshot) {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = ThreadController::with_store(store.clone());
    let root = threads
        .start_thread(
            &NoThreadWorktreeBinder,
            StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("root").unwrap(),
                title: "Root".into(),
            },
        )
        .await
        .unwrap();
    (store, threads, root)
}

#[tokio::test]
async fn side_chat_pins_running_context_without_transferring_or_interrupting_execution() {
    let (store, threads, root) = fixture().await;
    let active = turn(&threads, &root.thread_id, "side-source-running").await;
    let before = threads.read_thread(&root.thread_id).await.unwrap();
    let request = || core_api::CreateSideChatRequest {
        command_id: CommandId::new("side-running").unwrap(),
        source_thread_id: root.thread_id.clone(),
        source_turn_id: active.clone(),
        title: "Independent question".into(),
        presentation: Some(ash_protocol::SideChatPresentation::Inline),
        selection: Some("immutable selected text".into()),
    };
    let branch = threads
        .create_side_chat(&NoThreadWorktreeBinder, request())
        .await
        .unwrap();
    assert_eq!(threads.read_thread(&root.thread_id).await.unwrap(), before);
    assert_eq!(branch.session_id, root.session_id);
    assert_eq!(branch.agent_id, before.agent_id);
    assert!(
        branch
            .turns
            .iter()
            .all(|turn| !matches!(turn.status, TurnStatus::Running | TurnStatus::Created))
    );
    assert!(
        matches!(&branch.origin, ash_protocol::ThreadOrigin::SideChat { parent_thread_id, source_turn_id, selection, presentation: Some(ash_protocol::SideChatPresentation::Inline), .. }
        if parent_thread_id == &root.thread_id && source_turn_id == &active && selection.as_deref() == Some("immutable selected text"))
    );
    assert_eq!(
        threads
            .create_side_chat(&NoThreadWorktreeBinder, request())
            .await
            .unwrap(),
        branch
    );
    let restarted = ThreadController::with_store(store);
    assert_eq!(
        restarted.read_thread(&branch.thread_id).await.unwrap(),
        branch
    );
    assert_eq!(
        restarted
            .read_session_catalog(&root.session_id)
            .await
            .unwrap()
            .unwrap()
            .threads
            .into_iter()
            .find(|thread| thread.thread_id == branch.thread_id)
            .and_then(|thread| thread.origin),
        Some(branch.origin.clone())
    );
    turn(&restarted, &branch.thread_id, "independent-side-question").await;
    assert_eq!(
        restarted.read_thread(&root.thread_id).await.unwrap(),
        before
    );
}

#[tokio::test]
async fn side_chat_branches_at_an_earlier_turn_including_retained_cross_session_history() {
    let (_store, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "side-history-first").await;
    threads
        .complete_turn(&root.thread_id, &first, "first answer".into())
        .await
        .unwrap();
    let source = threads.read_thread(&root.thread_id).await.unwrap();
    threads
        .commit_context_checkpoint(
            &root.thread_id,
            CommitContextCheckpointRequest {
                source_thread_sequence: source.sequence,
                covered: ContextSourceRange {
                    start_sequence: 1,
                    end_sequence: *source.item_sequences.values().max().unwrap(),
                },
                referenced_items: source
                    .items
                    .iter()
                    .map(|item| item.item_id().clone())
                    .collect(),
                summary: "Source checkpoint details".into(),
                schema_revision: "v1".into(),
                prompt_revision: "v1".into(),
                context_policy_revision: "v1".into(),
                generator_model: None,
            },
        )
        .await
        .unwrap();
    let second = turn(&threads, &root.thread_id, "side-history-second").await;
    threads
        .complete_turn(&root.thread_id, &second, "later answer".into())
        .await
        .unwrap();
    let copied = threads
        .fork_session(
            &NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("side-history-session").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "Copied conversation".into(),
            },
        )
        .await
        .unwrap();
    let branch = threads
        .create_side_chat(
            &NoThreadWorktreeBinder,
            core_api::CreateSideChatRequest {
                command_id: CommandId::new("side-history-question").unwrap(),
                source_thread_id: copied.thread_id.clone(),
                source_turn_id: first.clone(),
                title: "Earlier turn question".into(),
                presentation: None,
                selection: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(branch.session_id, copied.session_id);
    assert!(branch.turns.iter().any(|turn| turn.turn_id == first));
    assert!(!branch.turns.iter().any(|turn| turn.turn_id == second));
    assert!(
        matches!(&branch.origin, ash_protocol::ThreadOrigin::SideChat { parent_thread_id, context_thread_id, .. }
        if parent_thread_id == &copied.thread_id && context_thread_id == &root.thread_id)
    );
    let local = turn(&threads, &branch.thread_id, "side question").await;
    let request = assemble_request(&threads, &branch.thread_id, &local).await;
    let input = serde_json::to_string(&request.input).unwrap();
    assert!(input.contains("This checkpoint summarizes the source conversation."));
    assert!(
        input.find("Source checkpoint details").unwrap()
            < input.find("<side_chat_history_boundary>").unwrap()
    );
}

#[tokio::test]
async fn history_cursor_undo_redo_survives_restart_and_new_requests_clear_redo() {
    let (store, threads, root) = fixture().await;
    for input in ["first", "second"] {
        let id = turn(&threads, &root.thread_id, input).await;
        threads
            .complete_turn(&root.thread_id, &id, format!("{input} answer"))
            .await
            .unwrap();
    }
    let original = threads.read_thread(&root.thread_id).await.unwrap();
    let request = |command: &str, direction, sequence| core_api::MoveThreadHistoryRequest {
        command_id: CommandId::new(command).unwrap(),
        thread_id: root.thread_id.clone(),
        direction,
        expected_sequence: sequence,
    };
    let undone = threads
        .move_thread_history(request(
            "undo-one",
            ash_protocol::HistoryDirection::Undo,
            original.sequence,
        ))
        .await
        .unwrap();
    assert_eq!(undone.thread_id, root.thread_id);
    assert_eq!(undone.turns.len(), 1);
    assert_eq!(undone.items.len(), 2);
    assert_eq!(
        threads
            .move_thread_history(request(
                "undo-one",
                ash_protocol::HistoryDirection::Undo,
                original.sequence
            ))
            .await
            .unwrap(),
        undone
    );
    assert!(
        threads
            .move_thread_history(request(
                "stale",
                ash_protocol::HistoryDirection::Undo,
                original.sequence
            ))
            .await
            .is_err()
    );
    let restarted = ThreadController::with_store(store.clone());
    assert_eq!(
        restarted.read_thread(&root.thread_id).await.unwrap(),
        undone
    );
    let state = restarted
        .thread_history_state(&root.thread_id)
        .await
        .unwrap();
    assert!(state.can_undo && state.can_redo);
    let empty = restarted
        .move_thread_history(request(
            "undo-two",
            ash_protocol::HistoryDirection::Undo,
            state.sequence,
        ))
        .await
        .unwrap();
    assert!(empty.turns.is_empty());
    assert!(
        !restarted
            .thread_history_state(&root.thread_id)
            .await
            .unwrap()
            .can_undo
    );
    let first = restarted
        .move_thread_history(request(
            "redo-one",
            ash_protocol::HistoryDirection::Redo,
            empty.sequence,
        ))
        .await
        .unwrap();
    let final_state = restarted
        .move_thread_history(request(
            "redo-two",
            ash_protocol::HistoryDirection::Redo,
            first.sequence,
        ))
        .await
        .unwrap();
    assert_eq!(final_state.items, original.items);
    assert_eq!(final_state.usage, original.usage);
    let undone = restarted
        .move_thread_history(request(
            "undo-again",
            ash_protocol::HistoryDirection::Undo,
            final_state.sequence,
        ))
        .await
        .unwrap();
    let branch = turn(&restarted, &root.thread_id, "new request").await;
    assert!(
        !restarted
            .thread_history_state(&root.thread_id)
            .await
            .unwrap()
            .can_redo
    );
    restarted
        .complete_turn(&root.thread_id, &branch, "new answer".into())
        .await
        .unwrap();
    let after_branch = restarted.read_thread(&root.thread_id).await.unwrap();
    assert_eq!(after_branch.turns.len(), undone.turns.len() + 1);
    assert!(
        after_branch
            .items
            .iter()
            .all(|item| !matches!(item, ThreadItem::UserMessage { text, .. } if text == "second"))
    );
    let reopened = ThreadController::with_store(store);
    assert_eq!(
        reopened.read_thread(&root.thread_id).await.unwrap(),
        after_branch
    );
}

#[tokio::test]
async fn running_turn_prevents_history_movement() {
    let (_, threads, root) = fixture().await;
    let id = turn(&threads, &root.thread_id, "running").await;
    let state = threads.thread_history_state(&root.thread_id).await.unwrap();
    assert!(!state.can_undo && !state.can_redo);
    assert!(
        threads
            .move_thread_history(core_api::MoveThreadHistoryRequest {
                command_id: CommandId::new("undo-running").unwrap(),
                thread_id: root.thread_id.clone(),
                expected_sequence: state.sequence,
                direction: ash_protocol::HistoryDirection::Undo,
            })
            .await
            .is_err()
    );
    assert_eq!(
        threads.read_thread(&root.thread_id).await.unwrap().turns[0].turn_id,
        id
    );
}

async fn turn(threads: &ThreadController, thread: &ThreadId, text: &str) -> TurnId {
    threads
        .start_turn(
            thread,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: CommandId::new(text).unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                kind: Default::default(),
                instructions: crate::test_turn_instructions(),
                policy_revision: "policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![],
                input: vec![UserInput::Text { text: text.into() }],
            },
        )
        .await
        .unwrap()
        .turn_id
}

async fn restore(
    threads: &ThreadController,
    source: &ThreadId,
    item: &ItemId,
    boundary: MessageBoundary,
    command: &str,
) -> ThreadSnapshot {
    threads
        .restore_message(
            &NoThreadWorktreeBinder,
            RestoreMessageRequest {
                history_only: false,
                command_id: CommandId::new(command).unwrap(),
                source_thread_id: source.clone(),
                item_id: item.clone(),
                boundary,
                title: command.into(),
            },
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn before_and_after_a_message_restore_exact_content_and_terminal_state() {
    let (store, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "first request").await;
    threads
        .complete_turn(&root.thread_id, &first, "first answer".into())
        .await
        .unwrap();
    let point = threads
        .read_thread(&root.thread_id)
        .await
        .unwrap()
        .items
        .last()
        .unwrap()
        .item_id()
        .clone();
    let second = turn(&threads, &root.thread_id, "future request").await;
    threads
        .complete_turn(&root.thread_id, &second, "future answer".into())
        .await
        .unwrap();
    let before = restore(
        &threads,
        &root.thread_id,
        &point,
        MessageBoundary::Before,
        "before",
    )
    .await;
    let after = restore(
        &threads,
        &root.thread_id,
        &point,
        MessageBoundary::After,
        "after",
    )
    .await;
    assert_eq!(before.items.len(), 1);
    assert_eq!(after.items.len(), 2);
    assert_eq!(after.turns.len(), 1);
    assert_eq!(after.turns[0].status, TurnStatus::Completed);
    assert_eq!(after.agent_id, root.agent_id);
    assert_eq!(store.load(&after.thread_id).await.unwrap().len(), 2);
    assert_eq!(
        restore(
            &threads,
            &root.thread_id,
            &point,
            MessageBoundary::After,
            "after"
        )
        .await,
        after
    );
    let restarted = ThreadController::with_store(store);
    assert_eq!(
        restarted.read_thread(&after.thread_id).await.unwrap(),
        after
    );
}

#[tokio::test]
async fn restoration_never_inherits_a_summary_containing_future_messages() {
    let (_, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "public request").await;
    threads
        .complete_turn(&root.thread_id, &first, "public answer".into())
        .await
        .unwrap();
    let point = threads
        .read_thread(&root.thread_id)
        .await
        .unwrap()
        .items
        .last()
        .unwrap()
        .item_id()
        .clone();
    let second = turn(&threads, &root.thread_id, "future secret").await;
    threads
        .complete_turn(&root.thread_id, &second, "secret answer".into())
        .await
        .unwrap();
    let source = threads.read_thread(&root.thread_id).await.unwrap();
    threads
        .commit_context_checkpoint(
            &root.thread_id,
            CommitContextCheckpointRequest {
                source_thread_sequence: source.sequence,
                covered: ContextSourceRange {
                    start_sequence: 1,
                    end_sequence: source.sequence,
                },
                referenced_items: source
                    .items
                    .iter()
                    .map(|item| item.item_id().clone())
                    .collect(),
                summary: "Summary includes future secret".into(),
                schema_revision: "v1".into(),
                prompt_revision: "v1".into(),
                context_policy_revision: "v1".into(),
                generator_model: None,
            },
        )
        .await
        .unwrap();
    let restored = restore(
        &threads,
        &root.thread_id,
        &point,
        MessageBoundary::After,
        "past",
    )
    .await;
    assert!(restored.context_checkpoints.is_empty());
    assert_eq!(restored.items.len(), 2);
    assert!(!format!("{:?}", restored.items).contains("secret"));
}

#[tokio::test]
async fn inherited_messages_remain_restorable_without_the_original_thread_rows() {
    let (store, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "source request").await;
    threads
        .complete_turn(&root.thread_id, &first, "source answer".into())
        .await
        .unwrap();
    let point = threads
        .read_thread(&root.thread_id)
        .await
        .unwrap()
        .items
        .last()
        .unwrap()
        .item_id()
        .clone();
    let branch = restore(
        &threads,
        &root.thread_id,
        &point,
        MessageBoundary::After,
        "branch",
    )
    .await;
    let nested = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("nested").unwrap(),
                source_thread_id: branch.thread_id.clone(),
                title: "nested".into(),
            },
        )
        .await
        .unwrap();
    {
        let mut state = store.0.lock().unwrap();
        state.threads.remove(&root.thread_id);
        state.catalog.remove(&root.thread_id);
    }
    let restarted = ThreadController::with_store(store);
    let restored = restore(
        &restarted,
        &nested.thread_id,
        &point,
        MessageBoundary::After,
        "again",
    )
    .await;
    assert_eq!(restored.items, branch.items);
    assert_eq!(restored.agent_id, branch.agent_id);
}

#[tokio::test]
async fn a_tool_call_at_the_branch_point_is_closed_without_replaying_it() {
    let (_, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "run a tool").await;
    let call = threads
        .record_tool_call(
            &root.thread_id,
            &first,
            crate::RecordToolCallRequest {
                tool_call_id: None,
                name: ash_protocol::ToolName::new("write_file").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .await
        .unwrap();
    let restored = restore(
        &threads,
        &root.thread_id,
        call.item.item_id(),
        MessageBoundary::After,
        "tool-boundary",
    )
    .await;
    assert!(
        matches!(restored.items.last(), Some(ThreadItem::ToolResult { tool_call_id, is_error: true, text, .. })
        if tool_call_id == &call.tool_call_id && text.contains("Interrupted"))
    );
    assert_eq!(restored.turns[0].status, TurnStatus::Interrupted);
    assert!(restored.started_tool_calls.is_empty());
    assert!(
        !threads
            .read_thread(&root.thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::ToolResult { .. }))
    );
}

#[tokio::test]
async fn one_shared_prefix_can_be_compacted_in_separate_message_ranges() {
    let (_, threads, root) = fixture().await;
    for text in ["first", "second"] {
        let id = turn(&threads, &root.thread_id, text).await;
        threads
            .complete_turn(&root.thread_id, &id, text.repeat(100))
            .await
            .unwrap();
    }
    let child = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("fork").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    for count in [2, 4] {
        let current = threads.read_thread(&child.thread_id).await.unwrap();
        threads
            .commit_context_checkpoint(
                &child.thread_id,
                CommitContextCheckpointRequest {
                    source_thread_sequence: current.sequence,
                    covered: ContextSourceRange {
                        start_sequence: 1,
                        end_sequence: 2,
                    },
                    referenced_items: current
                        .items
                        .iter()
                        .take(count)
                        .map(|item| item.item_id().clone())
                        .collect(),
                    summary: format!("{count} items"),
                    schema_revision: "v1".into(),
                    prompt_revision: "v1".into(),
                    context_policy_revision: "v1".into(),
                    generator_model: None,
                },
            )
            .await
            .unwrap();
    }
    let child = threads.read_thread(&child.thread_id).await.unwrap();
    assert_eq!(child.context_checkpoints[0].referenced_items.len(), 2);
    assert_eq!(child.context_checkpoints[1].referenced_items.len(), 4);
    assert!(
        threads
            .read_thread(&root.thread_id)
            .await
            .unwrap()
            .context_checkpoints
            .is_empty()
    );
}

#[tokio::test]
async fn fork_continuations_keep_identical_model_input_prefixes() {
    let (_, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "shared request").await;
    threads
        .complete_turn(&root.thread_id, &first, "shared answer".into())
        .await
        .unwrap();
    let fork = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("fork").unwrap(),
                source_thread_id: root.thread_id.clone(),
                title: "fork".into(),
            },
        )
        .await
        .unwrap();
    let mut requests = Vec::new();
    for (thread, text) in [
        (&root.thread_id, "parent continuation"),
        (&fork.thread_id, "fork continuation"),
    ] {
        let current = turn(&threads, thread, text).await;
        requests.push(assemble_request(&threads, thread, &current).await);
    }
    let [parent, fork] = requests.as_slice() else {
        unreachable!()
    };
    let boundary = parent.prompt_cache_prefix_end.unwrap() as usize;
    assert_eq!(parent.prompt_cache_prefix_end, fork.prompt_cache_prefix_end);
    assert_eq!(parent.instructions, fork.instructions);
    assert_eq!(
        serde_json::to_vec(&parent.input[..=boundary]).unwrap(),
        serde_json::to_vec(&fork.input[..=boundary]).unwrap()
    );
    assert_ne!(parent.input[boundary + 1..], fork.input[boundary + 1..]);
}

async fn assemble_request(
    threads: &ThreadController,
    thread: &ash_protocol::ThreadId,
    turn: &TurnId,
) -> ash_protocol::ModelRequest {
    let crate::context::ModelInvocationPreparation::Ready(invocation) = threads
        .prepare_model_invocation(
            thread,
            crate::thread_controller::PrepareModelInvocationRequest {
                turn_id: turn,
                harness_context: &crate::HarnessContext::default(),
                additional_instructions: vec![],
                evidence: vec![],
                tools: vec![].into(),
                budget: crate::ContextBudget::provider_managed(),
            },
        )
        .await
        .unwrap()
    else {
        panic!("context must fit");
    };
    crate::context::ContextAssembler::assemble(invocation.context()).unwrap()
}

#[tokio::test]
async fn in_memory_environment_ids_share_a_session_and_follow_its_fork() {
    let (_, threads, root) = fixture().await;
    let registered = [ash_environment_id::RegisteredEnvironmentId::new("worker").unwrap()];
    let ids = threads
        .environment_ids(&root.session_id, &registered)
        .await
        .unwrap();
    let branch = threads
        .fork_thread(
            &NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("environment-branch").unwrap(),
                source_thread_id: root.thread_id,
                title: "Branch".into(),
            },
        )
        .await
        .unwrap();
    assert_eq!(
        threads
            .environment_ids(&branch.session_id, &registered)
            .await
            .unwrap(),
        ids
    );
    let invalid_session = ash_protocol::SessionId::new(branch.thread_id.as_str()).unwrap();
    assert!(
        threads
            .environment_ids(&invalid_session, &registered)
            .await
            .is_err()
    );
    let fork = threads
        .fork_session(
            &NoThreadWorktreeBinder,
            crate::ForkThreadRequest {
                command_id: CommandId::new("environment-fork").unwrap(),
                source_thread_id: branch.thread_id,
                title: "Fork".into(),
            },
        )
        .await
        .unwrap();
    threads
        .delete_session_threads(&root.session_id)
        .await
        .unwrap();
    assert!(
        threads
            .environment_ids(&root.session_id, &registered)
            .await
            .is_err()
    );
    assert_eq!(
        threads
            .environment_ids(&fork.session_id, &registered)
            .await
            .unwrap(),
        ids
    );
}

#[tokio::test]
async fn fork_session_copies_history_and_keeps_future_turns_independent() {
    let (store, threads, root) = fixture().await;
    let first = turn(&threads, &root.thread_id, "original request").await;
    threads
        .complete_turn(&root.thread_id, &first, "original answer".into())
        .await
        .unwrap();
    let source = threads.read_thread(&root.thread_id).await.unwrap();
    let request = || crate::ForkThreadRequest {
        command_id: CommandId::new("independent").unwrap(),
        source_thread_id: root.thread_id.clone(),
        title: "Independent".into(),
    };
    let copied = threads
        .fork_session(&NoThreadWorktreeBinder, request())
        .await
        .unwrap();
    assert_ne!(copied.session_id, source.session_id);
    assert_eq!(copied.thread_id.as_str(), copied.session_id.as_str());
    assert_eq!(copied.items, source.items);
    assert_eq!(copied.agent_id, source.agent_id);
    assert_eq!(copied.parent_thread_id, None);
    assert_eq!(copied.forked_from_id.as_ref(), Some(&source.thread_id));
    assert_eq!(
        threads
            .fork_session(&NoThreadWorktreeBinder, request())
            .await
            .unwrap()
            .thread_id,
        copied.thread_id
    );
    let background = turn(&threads, &copied.thread_id, "background request").await;
    threads
        .complete_turn(&copied.thread_id, &background, "background answer".into())
        .await
        .unwrap();
    assert_eq!(
        threads.read_thread(&root.thread_id).await.unwrap().items,
        source.items
    );
    threads
        .delete_session_threads(&source.session_id)
        .await
        .unwrap();
    let restarted = ThreadController::with_store(store);
    assert_eq!(
        restarted
            .list_session_threads(&copied.session_id)
            .await
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        restarted
            .read_thread(&copied.thread_id)
            .await
            .unwrap()
            .turns
            .len(),
        2
    );
}

#[tokio::test]
async fn fork_cannot_import_into_an_unrelated_session_branch() {
    let (_, threads, root) = fixture().await;
    let result = threads
        .create_forked_thread(crate::CreateForkedThreadRequest {
            session_id: ash_protocol::SessionId::new("another-session").unwrap(),
            thread_id: ThreadId::new("unrelated-branch").unwrap(),
            title: "Invalid".into(),
            source_thread_id: root.thread_id,
            source_sequence: root.sequence,
        })
        .await;
    assert!(matches!(result, Err(CoreError::InvalidInput(_))));
}
