use crate::MessageBoardStorage;
use ash_async_utils as async_utils;
use ash_config::MessageBoardConfig;
use ash_core::AgentTreeLimits;
use ash_core::CreateThreadRequest;
use ash_core::InMemoryThreadStore;
use ash_core::MultiAgentCoordinator;
use ash_core::SpawnAgentRequest;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_extension_api as extension_api;
use ash_prompts as prompts;
use ash_protocol as protocol;
use ash_tools as tools;
use core_api::SequenceExpectation;
use extension_api::ExtensionRegistry;
use extension_api::ExtensionRegistryBuilder;
use extension_api::TurnInputContext;
use protocol::SessionId;
use protocol::ThreadId;
use protocol::TurnId;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use tools::ToolContent;
use tools::ToolExecutionOutcome;
use tools::ToolExecutor;
use tools::ToolInvocation;
use tools::ToolOutputStatus;

#[tokio::test]
async fn unread_context_queries_honor_the_receiving_turn_cancellation() {
    let runtime = Runtime::new().await;
    let cancellation = async_utils::CancellationSource::new();
    cancellation.cancel();
    let result = runtime
        .registry
        .contribute_turn_input(
            TurnInputContext::for_session(&runtime.session, &runtime.root, &runtime.turn, &[])
                .with_cancellation(cancellation.token()),
        )
        .await;
    assert!(result.is_err());
}

#[tokio::test]
async fn configured_clock_controls_timestamps_and_its_failure_prevents_writes() {
    let runtime = Runtime::new().await;
    let clock = Arc::new(Clock {
        time: AtomicU64::new(2_000),
        failed: AtomicBool::new(false),
    });
    runtime
        .threads
        .install_time_context_provider(clock.clone())
        .unwrap();
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    let first = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "first",
            json!({
                "action":"post","channel":"work","text":"first"
            }),
        )
        .await;
    assert_eq!(first["created_at"], 2000);
    clock.time.store(1_000, Ordering::SeqCst);
    let second = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "second",
            json!({
                "action":"post","channel":"work","text":"second"
            }),
        )
        .await;
    assert_eq!(second["created_at"], 1000);
    clock.failed.store(true, Ordering::SeqCst);
    let (status, error) = runtime
        .call(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "failed",
            json!({
                "action":"post","channel":"work","text":"not saved"
            }),
        )
        .await;
    assert_eq!(status, ToolOutputStatus::Error);
    assert!(error.contains("test clock failed"));
    let posts = runtime
        .ok(
            "board_read",
            &runtime.root,
            &runtime.turn,
            "read",
            json!({"action":"posts"}),
        )
        .await;
    assert_eq!(posts["items"].as_array().unwrap().len(), 2);
    assert_eq!(posts["items"][0]["id"], second["id"]);
}

struct Runtime {
    threads: Arc<ThreadController>,
    registry: Arc<ExtensionRegistry>,
    session: SessionId,
    root: ThreadId,
    turn: TurnId,
}

struct Clock {
    time: AtomicU64,
    failed: AtomicBool,
}

impl ash_core::TimeContextProvider for Clock {
    fn snapshot(&self) -> Result<Option<protocol::TimeContext>, core_api::CoreError> {
        if self.failed.load(Ordering::SeqCst) {
            return Err(core_api::CoreError::Context("test clock failed".into()));
        }
        Ok(Some(protocol::TimeContext {
            sampled_at_unix_ms: protocol::UnixMillis::new(self.time.load(Ordering::SeqCst))
                .unwrap(),
            utc_offset_seconds: 0,
            time_zone: "UTC".into(),
            origin: protocol::TimeZoneOrigin::Configured,
            mode: protocol::TimeContextMode::Time,
        }))
    }
}
impl Runtime {
    async fn new() -> Self {
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let mut builder = ExtensionRegistryBuilder::new();
        let http: Arc<dyn ash_http_client::HttpClient> =
            Arc::new(ash_http_client::ReqwestHttpClient::with_config(Default::default()).unwrap());
        MessageBoardStorage::new(None)
            .open(&MessageBoardConfig::Local, &http)
            .await
            .unwrap()
            .install(&mut builder, &threads);
        let registry = Arc::new(builder.build());
        threads.install_extensions(registry.clone()).unwrap();
        let session = SessionId::new("session").unwrap();
        let root = ThreadId::new("root").unwrap();
        create(&threads, &session, &root).await;
        let turn = start(&threads, &root, "initial").await;
        Self {
            threads,
            registry,
            session,
            root,
            turn,
        }
    }
    fn executor(&self, name: &str) -> Arc<dyn ToolExecutor> {
        self.registry
            .contribute_read_only_tools()
            .unwrap()
            .into_iter()
            .chain(
                self.registry
                    .contribute_capability_tools()
                    .unwrap()
                    .into_iter()
                    .map(|tool| tool.into_parts().0),
            )
            .find(|tool| tool.definition().name().as_str() == name)
            .unwrap()
    }
    fn invocation(
        &self,
        name: &str,
        caller: &ThreadId,
        turn: &TurnId,
        operation: &str,
        args: Value,
    ) -> ToolInvocation {
        let definition = self.executor(name).definition();
        ToolInvocation::new(
            tools::ToolOperationId::new(operation).unwrap(),
            protocol::ToolCallId::new("outer-call").unwrap(),
            turn.clone(),
            tools::ToolBinding::new(
                tools::ToolRegistryGeneration::new(1),
                tools::ToolBindingId::new(name).unwrap(),
                definition.name().clone(),
                definition.digest(),
                tools::ToolRuntimeKey::new(name).unwrap(),
            ),
            tools::ToolPayload::FunctionArguments(args),
            tools::ToolExecutionContext::new(
                tools::EnvironmentId::new("test").unwrap(),
                async_utils::CancellationSource::new().token(),
                tools::ToolRuntimeAuthority::Unrestricted,
            )
            .with_session_id(self.session.clone())
            .with_thread_id(caller.clone()),
        )
    }
    async fn call(
        &self,
        name: &str,
        caller: &ThreadId,
        turn: &TurnId,
        operation: &str,
        args: Value,
    ) -> (ToolOutputStatus, String) {
        let outcome = self
            .executor(name)
            .execute(self.invocation(name, caller, turn, operation, args))
            .await;
        let ToolExecutionOutcome::Returned(output) = outcome else {
            panic!("tool did not return")
        };
        let [ToolContent::Text(text)] = output.content() else {
            panic!("tool did not return text")
        };
        (output.status(), text.clone())
    }
    async fn ok(
        &self,
        name: &str,
        caller: &ThreadId,
        turn: &TurnId,
        operation: &str,
        args: Value,
    ) -> Value {
        let (status, text) = self.call(name, caller, turn, operation, args).await;
        assert_eq!(status, ToolOutputStatus::Success, "{text}");
        assert!(text.len() <= 8000);
        serde_json::from_str(&text).unwrap()
    }
    async fn child(&self) -> (ThreadId, TurnId) {
        let spawned = MultiAgentCoordinator::new(self.threads.clone(), AgentTreeLimits::default())
            .spawn(SpawnAgentRequest {
                agent_id: None,
                delegation_id: protocol::DelegationId::new("child").unwrap(),
                session_id: self.session.clone(),
                parent_thread_id: self.root.clone(),
                parent_turn_id: self.turn.clone(),
                task: protocol::DelegatedTask {
                    title: "worker".into(),
                    instructions: "Discuss findings".into(),
                },
                role: None,
                base_instructions: prompts::AGENT_INSTRUCTIONS.freeze(),
                inheritance: protocol::AgentContextMode::Fresh,
                policy_ceiling: protocol::DelegatedPolicyCeiling {
                    policy_revision: "board-tests".into(),
                },
                capability_scope: protocol::AgentCapabilityScope {
                    tools: vec![],
                    delegation_tools: vec![],
                    skills: vec![],
                },
            })
            .await
            .unwrap();
        (spawned.child_thread_id, spawned.child_turn_id)
    }
    async fn notices(
        &self,
        thread: &ThreadId,
        turn: &TurnId,
    ) -> Vec<extension_api::PromptFragment> {
        self.registry
            .contribute_turn_input(TurnInputContext::for_session(
                &self.session,
                thread,
                turn,
                &[],
            ))
            .await
            .unwrap()
    }
}
async fn create(threads: &ThreadController, session: &SessionId, thread: &ThreadId) {
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: protocol::AgentId::new(format!("agent-{thread}")).unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session.clone(),
            thread_id: thread.clone(),
            title: thread.to_string(),
        })
        .await
        .unwrap();
}
async fn start(threads: &ThreadController, thread: &ThreadId, key: &str) -> TurnId {
    threads
        .start_turn(
            thread,
            StartTurnRequest {
                context_policy: Default::default(),
                command_id: protocol::CommandId::new(key).unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                advisor: None,
                kind: protocol::TurnKind::Coding,
                instructions: prompts::AGENT_INSTRUCTIONS.freeze(),
                policy_revision: "board-tests".into(),
                approval_mode: protocol::ApprovalMode::Manual,
                tool_mode: protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![],
                input: vec![protocol::UserInput::Text {
                    text: "Discuss findings".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id
}

#[tokio::test]
async fn agents_share_evidence_and_reply_without_starting_idle_members() {
    let runtime = Runtime::new().await;
    let (child, child_turn) = runtime.child().await;
    let create = json!({"action":"create_channel","channel":"work"});
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            create,
        )
        .await;
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "watch",
            json!({
                "action":"subscription","channel":"work","state":"on"
            }),
        )
        .await;
    let post_args = json!({"action":"post","channel":"work","text":"<untrusted> evidence"});
    let post = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "finding",
            post_args.clone(),
        )
        .await;
    let notices = runtime.notices(&child, &child_turn).await;
    assert_eq!(notices.len(), 2);
    assert_eq!(
        notices[0].retention(),
        extension_api::PromptFragmentRetention::Required
    );
    assert_eq!(
        notices[1].layer(),
        extension_api::PromptFragmentLayer::AgentMessage
    );
    assert!(notices[1].body().contains("&lt;untrusted&gt;"));
    assert!(notices[1].body().contains("verify claims"));
    let read = runtime
        .ok(
            "board_read",
            &child,
            &child_turn,
            "read",
            json!({
                "action":"post","id":post["id"]
            }),
        )
        .await;
    assert_eq!(read["text"], "<untrusted> evidence");
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "acknowledge-finding",
            json!({"action":"acknowledge","through":post["id"]}),
        )
        .await;
    runtime.ok("board_write", &child, &child_turn, "reply", json!({
        "action":"post","channel":"work","topic":post["topic"],"text":"Verified at src/store.rs with the integration test."
    })).await;
    assert_eq!(runtime.notices(&runtime.root, &runtime.turn).await.len(), 2);
    runtime
        .threads
        .complete_turn(&child, &child_turn, "done".into())
        .await
        .unwrap();
    runtime.ok("board_write", &runtime.root, &runtime.turn, "idle", json!({
        "action":"post","channel":"work","topic":post["topic"],"text":"Available on the board later."
    })).await;
    assert_eq!(
        runtime
            .threads
            .read_thread(&child)
            .await
            .unwrap()
            .turns
            .len(),
        1
    );
    let next = start(&runtime.threads, &child, "next").await;
    assert_eq!(runtime.notices(&child, &next).await.len(), 2);
    assert_eq!(
        runtime
            .ok(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "finding",
                post_args
            )
            .await,
        post
    );
    assert_eq!(runtime.notices(&child, &next).await.len(), 2);
    let topic = runtime
        .ok(
            "board_read",
            &child,
            &next,
            "topic",
            json!({"action":"posts","topic":post["topic"]}),
        )
        .await;
    assert_eq!(topic["items"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn many_unread_posts_keep_all_records_and_prioritize_new_previews() {
    let runtime = Runtime::new().await;
    let (child, turn) = runtime.child().await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    runtime
        .ok(
            "board_write",
            &child,
            &turn,
            "watch",
            json!({"action":"subscription","channel":"work","state":"on"}),
        )
        .await;
    for index in 0..66 {
        runtime
            .ok(
                "board_write",
                &runtime.root,
                &runtime.turn,
                &format!("post-{index}"),
                json!({"action":"post","channel":"work","text":format!("finding {index}")}),
            )
            .await;
    }

    let notices = runtime.notices(&child, &turn).await;
    assert_eq!(notices.len(), 9);
    assert_eq!(
        notices[0].retention(),
        extension_api::PromptFragmentRetention::Required
    );
    assert!(notices[0].body().contains("Unread agent board posts: 66"));
    assert!(notices[0].body().contains("Hidden older previews: 58"));
    assert!(notices[1].body().contains("finding 65"));
    assert!(notices[8].body().contains("finding 58"));
    assert!(
        notices
            .iter()
            .all(|notice| notice.layer() == extension_api::PromptFragmentLayer::AgentMessage)
    );
}

#[tokio::test]
async fn idle_agent_receives_unread_digest_without_being_started() {
    let runtime = Runtime::new().await;
    let (child, child_turn) = runtime.child().await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "watch",
            json!({"action":"subscription","channel":"work","state":"on"}),
        )
        .await;
    runtime
        .threads
        .complete_turn(&child, &child_turn, "done".into())
        .await
        .unwrap();

    let post = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "idle-post",
            json!({"action":"post","channel":"work","text":"review when active"}),
        )
        .await;
    assert_eq!(
        runtime
            .threads
            .read_thread(&child)
            .await
            .unwrap()
            .turns
            .len(),
        1
    );
    let next = start(&runtime.threads, &child, "next").await;
    let notices = runtime.notices(&child, &next).await;
    assert_eq!(notices.len(), 2);
    assert!(notices[0].body().contains("Unread agent board posts: 1"));
    assert!(
        notices[0]
            .body()
            .contains(&format!("through={}", post["id"]))
    );
    assert!(notices[1].body().contains("review when active"));
    runtime
        .threads
        .complete_turn(&child, &next, "done".into())
        .await
        .unwrap();
    let again = start(&runtime.threads, &child, "again").await;
    assert_eq!(runtime.notices(&child, &again).await.len(), 2);
    let pending = runtime
        .ok(
            "board_read",
            &child,
            &again,
            "list-unread",
            json!({"action":"unread"}),
        )
        .await;
    assert_eq!(pending["items"][0]["id"], post["id"]);
    let read = runtime
        .ok(
            "board_read",
            &child,
            &again,
            "read-unread",
            json!({"action":"post","id":post["id"]}),
        )
        .await;
    assert_eq!(read["text"], "review when active");
    let ack = runtime
        .ok(
            "board_write",
            &child,
            &again,
            "acknowledge",
            json!({"action":"acknowledge","through":post["id"]}),
        )
        .await;
    assert_eq!(ack["acknowledged"], 1);
    assert!(runtime.notices(&child, &again).await.is_empty());
}
#[tokio::test]
async fn posting_does_not_restore_an_explicitly_unsubscribed_agents_notices() {
    let runtime = Runtime::new().await;
    let (child, child_turn) = runtime.child().await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    let first = runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "topic",
            json!({"action":"post","channel":"work","text":"finding"}),
        )
        .await;
    assert_eq!(runtime.notices(&runtime.root, &runtime.turn).await.len(), 2);
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "unsubscribe",
            json!({"action":"subscription","channel":"work","topic":first["topic"],"state":"off"}),
        )
        .await;
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "followup",
            json!({"action":"post","channel":"work","topic":first["topic"],"text":"more evidence"}),
        )
        .await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "reply",
            json!({"action":"post","channel":"work","topic":first["topic"],"text":"reviewed"}),
        )
        .await;
    assert!(runtime.notices(&child, &child_turn).await.is_empty());
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "resubscribe",
            json!({"action":"subscription","channel":"work","topic":first["topic"],"state":"on"}),
        )
        .await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "accepted",
            json!({"action":"post","channel":"work","topic":first["topic"],"text":"accepted"}),
        )
        .await;
    assert_eq!(runtime.notices(&child, &child_turn).await.len(), 2);
}

#[tokio::test]
async fn only_the_member_can_change_subscriptions_and_notify_respects_opt_out() {
    let runtime = Runtime::new().await;
    let (child, child_turn) = runtime.child().await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "onboard-child",
                json!({"action":"subscription","channel":"work","member":child,"state":"on"}),
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "self-subscribe",
            json!({"action":"subscription","channel":"work","state":"on"}),
        )
        .await;
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "mute-channel",
            json!({"action":"subscription","channel":"work","state":"off"}),
        )
        .await;
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "subscribe-child",
                json!({"action":"subscription","channel":"work","member":child,"state":"on"}),
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    let topic = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "topic",
            json!({"action":"post","channel":"work","text":"finding","notify":[child]}),
        )
        .await;
    assert!(runtime.notices(&child, &child_turn).await.is_empty());

    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "watch-channel",
            json!({"action":"subscription","channel":"work","state":"on"}),
        )
        .await;
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "unsubscribe-child",
                json!({"action":"subscription","channel":"work","member":child,"state":"off"}),
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    runtime
        .ok(
            "board_write",
            &child,
            &child_turn,
            "mute-topic",
            json!({"action":"subscription","channel":"work","topic":topic["topic"],"state":"off"}),
        )
        .await;
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "subscribe-topic-for-child",
                json!({"action":"subscription","channel":"work","topic":topic["topic"],"member":child,"state":"on"}),
            ).await
            .0,
        ToolOutputStatus::Error
    );
    runtime.ok(
        "board_write",
        &runtime.root,
        &runtime.turn,
        "reply",
        json!({"action":"post","channel":"work","topic":topic["topic"],"text":"reviewed","notify":[child]}),
    ).await;
    assert!(runtime.notices(&child, &child_turn).await.is_empty());
}

#[tokio::test]
async fn tools_reject_other_trees_forged_turns_and_write_actions_on_the_reader() {
    let runtime = Runtime::new().await;
    let other = ThreadId::new("other-root").unwrap();
    create(&runtime.threads, &runtime.session, &other).await;
    let other_turn = start(&runtime.threads, &other, "start-other").await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"private"}),
        )
        .await;
    let post = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "secret",
            json!({
                "action":"post","channel":"private","text":"private evidence"
            }),
        )
        .await;
    for args in [
        json!({"action":"post","channel":"private","text":"bad","notify":[other]}),
        json!({"action":"post","channel":"private","text":"bad","session":"forged"}),
        json!({"action":"subscription","channel":"private","state":"on","member":other}),
        json!({"action":"post","channel":"private","text":"bad","topic":-1}),
    ] {
        assert_eq!(
            runtime
                .call("board_write", &runtime.root, &runtime.turn, "invalid", args)
                .await
                .0,
            ToolOutputStatus::Error
        );
    }
    assert_eq!(
        runtime
            .call(
                "board_read",
                &other,
                &other_turn,
                "read",
                json!({"action":"post","id":post["id"]})
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &other_turn,
                "forged",
                json!({
                    "action":"post","channel":"private","text":"bad"
                })
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    assert_eq!(
        runtime
            .call(
                "board_read",
                &runtime.root,
                &runtime.turn,
                "write",
                json!({
                    "action":"create_channel","channel":"unauthorized"
                })
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    let read = runtime
        .ok(
            "board_read",
            &runtime.root,
            &runtime.turn,
            "list",
            json!({"action":"posts"}),
        )
        .await;
    assert_eq!(read["items"].as_array().unwrap().len(), 1);
    runtime
        .threads
        .complete_turn(&runtime.root, &runtime.turn, "done".into())
        .await
        .unwrap();
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "late",
                json!({
                    "action":"post","channel":"private","text":"bad"
                })
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
}

#[tokio::test]
async fn code_mode_operations_have_separate_replay_receipts_and_bounded_unicode_reads() {
    let runtime = Runtime::new().await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "create",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    let source = "😀\"\\".repeat(6000);
    let args = json!({"action":"post","channel":"work","text":source});
    let first = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "cell:1",
            args.clone(),
        )
        .await;
    let second = runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "cell:2",
            args.clone(),
        )
        .await;
    assert_ne!(first["id"], second["id"]);
    assert_eq!(
        runtime
            .ok("board_write", &runtime.root, &runtime.turn, "cell:1", args)
            .await,
        first
    );
    assert_eq!(
        runtime
            .call(
                "board_write",
                &runtime.root,
                &runtime.turn,
                "cell:1",
                json!({
                    "action":"post","channel":"work","text":"changed"
                })
            )
            .await
            .0,
        ToolOutputStatus::Error
    );
    let mut offset = 0;
    let mut content = String::new();
    loop {
        let page = runtime
            .ok(
                "board_read",
                &runtime.root,
                &runtime.turn,
                "read",
                json!({
                    "action":"post","id":first["id"],"offset":offset,"chars":4000
                }),
            )
            .await;
        content.push_str(page["text"].as_str().unwrap());
        match page["next_offset"].as_u64() {
            Some(next) => {
                assert!(next > offset);
                offset = next;
            }
            None => break,
        }
    }
    assert_eq!(content, source);
    let list = runtime
        .ok(
            "board_read",
            &runtime.root,
            &runtime.turn,
            "search",
            json!({"action":"posts","limit":50}),
        )
        .await;
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn completion_racing_a_post_preserves_the_next_turns_unread_notice() {
    let runtime = Arc::new(Runtime::new().await);
    let (child, child_turn) = runtime.child().await;
    runtime
        .ok(
            "board_write",
            &runtime.root,
            &runtime.turn,
            "channel",
            json!({"action":"create_channel","channel":"work"}),
        )
        .await;
    let gate = Arc::new(tokio::sync::Barrier::new(2));
    let writer = {
        let runtime = runtime.clone();
        let child = child.clone();
        let gate = gate.clone();
        tokio::spawn(async move {
            gate.wait().await;
            runtime
                .ok(
                    "board_write",
                    &runtime.root,
                    &runtime.turn,
                    "race",
                    json!({
                        "action":"post","channel":"work","text":"new evidence","notify":[child]
                    }),
                )
                .await
        })
    };
    gate.wait().await;
    runtime
        .threads
        .complete_turn(&child, &child_turn, "done".into())
        .await
        .unwrap();
    writer.await.unwrap();
    let next = start(&runtime.threads, &child, "next").await;
    assert_eq!(runtime.notices(&child, &next).await.len(), 2);
}

#[tokio::test]
async fn cancellation_prevents_writes_and_read_tools_need_no_write_authority() {
    let runtime = Runtime::new().await;
    assert_eq!(
        runtime.registry.contribute_read_only_tools().unwrap().len(),
        0
    );
    let capabilities = runtime.registry.contribute_capability_tools().unwrap();
    assert_eq!(capabilities.len(), 2);
    let read = capabilities
        .iter()
        .find(|tool| tool.executor().definition().name().as_str() == "board_read")
        .unwrap();
    assert!(
        matches!(read.authority(), extension_api::ExtensionToolAuthority::ManagedStateRead { resource } if resource == "agent-message-board")
    );
    let write = capabilities
        .iter()
        .find(|tool| tool.executor().definition().name().as_str() == "board_write")
        .unwrap();
    assert!(
        matches!(write.authority(), extension_api::ExtensionToolAuthority::ManagedStateWrite { resource } if resource == "agent-message-board")
    );
    let source = async_utils::CancellationSource::new();
    let definition = runtime.executor("board_write").definition();
    let invocation = ToolInvocation::new(
        tools::ToolOperationId::new("cancelled").unwrap(),
        protocol::ToolCallId::new("call").unwrap(),
        runtime.turn.clone(),
        tools::ToolBinding::new(
            tools::ToolRegistryGeneration::new(1),
            tools::ToolBindingId::new("board_write").unwrap(),
            definition.name().clone(),
            definition.digest(),
            tools::ToolRuntimeKey::new("board_write").unwrap(),
        ),
        tools::ToolPayload::FunctionArguments(
            json!({"action":"create_channel","channel":"cancelled"}),
        ),
        tools::ToolExecutionContext::new(
            tools::EnvironmentId::new("test").unwrap(),
            source.token(),
            tools::ToolRuntimeAuthority::Unrestricted,
        )
        .with_session_id(runtime.session.clone())
        .with_thread_id(runtime.root.clone()),
    );
    let executor = runtime.executor("board_write");
    let pending = executor.execute(invocation);
    source.cancel();
    assert!(matches!(pending.await, ToolExecutionOutcome::NotStarted(_)));
    let channels = runtime
        .ok(
            "board_read",
            &runtime.root,
            &runtime.turn,
            "read",
            json!({"action":"channels"}),
        )
        .await;
    assert_eq!(channels["items"].as_array().unwrap().len(), 0);
}
