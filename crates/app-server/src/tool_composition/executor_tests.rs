use std::future;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationSource;
use ash_core::ToolAuthorization;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;
use ash_protocol::ProcessExecutionOutput;
use ash_protocol::ProcessExitStatus;
use ash_protocol::SandboxDenialOutput;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolOutputStream;
use ash_protocol::TurnId;
use ash_tools::EnvironmentId;
use ash_tools::ToolBinding;
use ash_tools::ToolBindingId;
use ash_tools::ToolContent;
use ash_tools::ToolDefinition;
use ash_tools::ToolExecutionFuture;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolInputSchema;
use ash_tools::ToolLoading;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputSchema;
use ash_tools::ToolPayload;
use ash_tools::ToolRegistryGeneration;
use ash_tools::ToolRuntimeKey;
use ash_tools::ToolSchemaMode;
use core_api::CoreError;

use super::PreparedToolExecution;
use super::ToolExecutorReviewer;
use super::ToolExecutorRuntime;

#[cfg(unix)]
pub(crate) fn prepared_shell_parts(
    prepared: PreparedToolExecution,
) -> (
    ash_shell_command::ShellCommandRequest,
    Vec<ash_file_access::Authorization>,
) {
    (
        ash_shell_command::ShellCommandRequest::from_arguments(&prepared.payload).unwrap(),
        prepared.dir_authorizations,
    )
}

#[cfg(unix)]
impl ToolExecutorRuntime {
    pub(crate) async fn execute_test_call(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let definition = self.executor().definition();
        let binding = ToolBinding::new(
            ToolRegistryGeneration::new(1),
            ToolBindingId::new("local-test").unwrap(),
            definition.name().clone(),
            definition.digest(),
            ToolRuntimeKey::new("local-test").unwrap(),
        );
        let prepared = self
            .reviewer
            .prepare_with_facts(call, &ash_core::ToolExecutionFacts::test_turn())
            .await?;
        let review = prepared.review.clone();
        let scope = ash_action_policy::ToolCallScope {
            thread_id: ash_protocol::ThreadId::new("local-thread").unwrap(),
            turn_id: TurnId::new("local-turn").unwrap(),
            call_id: call.id.clone(),
        };
        self.store_prepared(scope.clone(), prepared);
        self.execute_for_turn(
            &binding,
            call,
            authorization,
            &CancellationSource::new().token(),
            &ash_protocol::SessionId::new("local-session").unwrap(),
            &scope.thread_id,
            &scope.turn_id,
            Some((review.action().digest(), review.file_write())),
            None,
            &mut RecordingSink::default(),
        )
        .await
    }
}

struct RecordingExecutor {
    definition: ToolDefinition,
    saw_frozen_binding: Arc<AtomicBool>,
    content: Vec<ToolContent>,
}

/// Exercises the production reviewer and executor adapter without launching a host process.
pub(crate) async fn assert_managed_sandbox_execution(
    definition: ToolDefinition,
    reviewer: Arc<dyn ToolExecutorReviewer>,
) {
    struct CeilingExecutor(ToolDefinition, Arc<AtomicBool>);
    impl ToolExecutor for CeilingExecutor {
        fn definition(&self) -> ToolDefinition {
            self.0.clone()
        }

        fn execute(&self, invocation: ash_tools::ToolInvocation) -> ToolExecutionFuture<'_> {
            let context = invocation.context();
            let ash_tools::ToolRuntimeAuthority::Sandboxed(policy) = context.authority() else {
                panic!("administrator ceiling was bypassed at the executor boundary");
            };
            assert_eq!(
                policy.file_system(),
                ash_sandboxing::FileSystemAccess::ReadOnly
            );
            assert_eq!(policy.network(), ash_sandboxing::NetworkAccess::Denied);
            let scope = context.sandbox_scope().unwrap();
            assert!(scope.policy_ceiling().is_some());
            assert_eq!(scope.host_read(), ash_sandboxing::HostReadScope::Minimal);
            assert!(
                scope
                    .grants()
                    .iter()
                    .all(|grant| grant.access() == ash_sandboxing::SandboxDirAccess::ReadOnly)
            );
            self.1.store(true, Ordering::SeqCst);
            Box::pin(future::ready(ToolExecutionOutcome::SandboxDenied(
                SandboxDenialOutput::safe_to_retry(
                    "fixture sandbox unavailable",
                    ProcessExecutionOutput::from_captured_streams(
                        ProcessExitStatus::Terminated,
                        "",
                        "",
                    ),
                ),
            )))
        }
    }
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(1),
        ToolBindingId::new("managed-shell").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("managed-shell").unwrap(),
    );
    let observed = Arc::new(AtomicBool::new(false));
    let runtime = ToolExecutorRuntime::new(
        Arc::new(CeilingExecutor(definition.clone(), observed.clone())),
        EnvironmentId::local(),
        reviewer,
    );
    for (index, authorization) in [
        ToolAuthorization::Sandboxed(ash_sandboxing::SandboxPolicy::new(
            ash_sandboxing::FileSystemAccess::FullAccess,
            ash_sandboxing::NetworkAccess::Allowed,
        )),
        ToolAuthorization::UnsandboxedGrant {
            grant_id: GrantId::new("approved-shell"),
        },
    ]
    .into_iter()
    .enumerate()
    {
        observed.store(false, Ordering::SeqCst);
        let call = ToolCall {
            id: ToolCallId::new(format!("managed-shell-{index}")).unwrap(),
            name: definition.name().clone(),
            arguments: serde_json::json!({"program":std::env::current_exe().unwrap(), "arguments":[], "working_directory":"."}),
        };
        let scope = prepare_test_call(&runtime, &call, "managed-thread", "managed-turn").await;
        let output = runtime
            .execute_for_turn(
                &binding,
                &call,
                &authorization,
                &CancellationSource::new().token(),
                &ash_protocol::SessionId::new("managed-session").unwrap(),
                &ash_protocol::ThreadId::new("managed-thread").unwrap(),
                &TurnId::new("managed-turn").unwrap(),
                None,
                None,
                &mut RecordingSink::default(),
            )
            .await
            .unwrap();
        assert!(observed.load(Ordering::SeqCst));
        if matches!(authorization, ToolAuthorization::Sandboxed(_)) {
            assert!(matches!(output, ToolExecutionOutput::SandboxDenied(_)));
            assert!(runtime.prepared.lock().unwrap().contains_key(&scope));
        } else {
            assert!(
                matches!(output, ToolExecutionOutput::Failure(reason) if reason == "fixture sandbox unavailable")
            );
            assert!(!runtime.prepared.lock().unwrap().contains_key(&scope));
        }
    }
}

impl ToolExecutor for RecordingExecutor {
    fn definition(&self) -> ToolDefinition {
        self.definition.clone()
    }

    fn execute(&self, invocation: ash_tools::ToolInvocation) -> ToolExecutionFuture<'_> {
        self.saw_frozen_binding.store(
            invocation.binding().id().as_str() == "binding-7"
                && invocation.binding().registry_generation() == ToolRegistryGeneration::new(7)
                && invocation.context().environment_id().as_str() == "env-7"
                && invocation.context().session_id().map(|id| id.as_str()) == Some("session-7")
                && invocation.context().thread_id().map(|id| id.as_str()) == Some("thread-7"),
            Ordering::SeqCst,
        );
        Box::pin(future::ready(ToolExecutionOutcome::Returned(
            ToolOutput::success(self.content.clone()),
        )))
    }
}

struct UnusedReviewer;

async fn prepare_test_call(
    runtime: &ToolExecutorRuntime,
    call: &ToolCall,
    thread_id: &str,
    turn_id: &str,
) -> ash_action_policy::ToolCallScope {
    let scope = ash_action_policy::ToolCallScope {
        thread_id: ash_protocol::ThreadId::new(thread_id).unwrap(),
        turn_id: TurnId::new(turn_id).unwrap(),
        call_id: call.id.clone(),
    };
    runtime.store_prepared(
        scope.clone(),
        runtime
            .reviewer
            .prepare_with_facts(call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap(),
    );
    scope
}

impl ToolExecutorReviewer for UnusedReviewer {
    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, PreparedToolExecution> {
        Box::pin(async move {
            Ok(PreparedToolExecution::new(
                ActionReviewRequest::new(
                    ResolvedAction::new(
                        ActionDigest::from_canonical_bytes(b"executor-test"),
                        ActionKind::SystemOperation,
                        "executor test",
                        CapabilitySet::new([]),
                    ),
                    ActionProvenance::new(ActionSource::BuiltInTool, "executor-test"),
                    SandboxCompatibility::NotApplicable {
                        reason: "test".into(),
                    },
                    ActionPolicyRevision::new("test"),
                ),
                ToolPayload::FunctionArguments(call.arguments.clone()),
            ))
        })
    }
}

struct DirPermitReviewer(ash_file_access::Authorization);

impl ToolExecutorReviewer for DirPermitReviewer {
    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, PreparedToolExecution> {
        Box::pin(async move {
            UnusedReviewer
                .prepare_with_facts(call, &ash_core::ToolExecutionFacts::test_turn())
                .await
                .map(|prepared| prepared.with_dir_authorization(self.0.clone()))
        })
    }
}

#[derive(Default)]
struct RecordingSink {
    values: Vec<(ToolOutputStream, String)>,
}

#[test]
fn tool_result_review_reaches_core_with_exact_model_payload() {
    let output = ToolOutput::success(vec![ToolContent::Text("private result".into())])
        .require_result_confirmation("Review captured result")
        .unwrap();
    let mut sink = RecordingSink { values: Vec::new() };
    let output = super::returned_output(output, &mut sink).unwrap();
    let ToolExecutionOutput::NeedsResultConfirmation(review) = output else {
        panic!("result must remain withheld");
    };
    assert_eq!(review.reason, "Review captured result");
    assert_eq!(
        review.content,
        vec![ash_protocol::ContentPart::Text("private result".into())]
    );
    assert!(!review.is_error);
    assert!(sink.values.is_empty());
}

impl ToolOutputSink for RecordingSink {
    fn emit(&mut self, stream: ToolOutputStream, text: String) -> Result<(), CoreError> {
        self.values.push((stream, text));
        Ok(())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn composed_executor_keeps_its_output_schema_in_the_durable_binding() {
    use ash_core::StartToolTurnRequest;
    use ash_core::ThreadController;
    use ash_core::TurnExecutor;
    use ash_protocol::ThreadItem;
    use ash_protocol::TurnStatus;
    use core_api::ActionPolicyService;
    use std::time::Duration;
    use std::time::Instant;

    struct SchemaExecutor(ToolDefinition);

    impl ToolExecutor for SchemaExecutor {
        fn definition(&self) -> ToolDefinition {
            self.0.clone()
        }

        fn execute(&self, invocation: ash_tools::ToolInvocation) -> ToolExecutionFuture<'_> {
            let output = if invocation.binding().definition_digest() == &self.0.digest() {
                ToolOutput::success(vec![ToolContent::Text("schema executor result".into())])
            } else {
                ToolOutput::error(vec![ToolContent::Text(
                    "executor definition did not match its binding".into(),
                )])
            };
            Box::pin(future::ready(ToolExecutionOutcome::Returned(output)))
        }
    }

    struct TestPolicy;

    impl ActionPolicyService for TestPolicy {
        fn revision(&self) -> String {
            "test".into()
        }

        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ActionReviewRequest,
            _: &'a ash_async_utils::CancellationToken,
        ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
            Box::pin(async move {
                Ok(ash_action_policy::ExecutionDecision::RunUnsandboxed {
                    grant_id: GrantId::new("test"),
                })
            })
        }
    }

    struct UnusedModel;

    impl core_api::ModelService for UnusedModel {
        fn execute_async<'a>(
            &'a self,
            _: core_api::ModelSelection<'a>,
            _: &'a ash_protocol::ModelRequest,
            _: &'a ash_async_utils::CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { panic!("a host-resolved tool turn does not invoke a model") })
        }
    }

    let name = ToolName::new("schema_executor").unwrap();
    let definition = ToolDefinition::function(
        name.clone(),
        "Executor with a structured output contract",
        ToolInputSchema::parse(serde_json::json!({"type": "object"})).unwrap(),
        ToolOutputSchema::Schema(
            ash_tools::ToolSchema::parse(serde_json::json!({"type": "string"})).unwrap(),
        ),
        ToolSchemaMode::ProviderDefault,
        ToolLoading::Eager,
    )
    .unwrap();
    let port = crate::tool_composition::ToolSource::local(
        Arc::new(ash_core::NoTools),
        Arc::new(TestPolicy),
    )
    .unwrap()
    .with_executor(
        Arc::new(SchemaExecutor(definition.clone())),
        EnvironmentId::local(),
        Arc::new(UnusedReviewer),
    );
    let combined = crate::tool_composition::compose_test_tools(vec![port])
        .unwrap()
        .unwrap();
    let call = ToolCall {
        id: ToolCallId::new("schema-call").unwrap(),
        name,
        arguments: serde_json::json!({}),
    };
    let binding = combined
        .tools
        .bind_call(&call, ash_protocol::ToolCallCaller::Direct)
        .unwrap()
        .unwrap();
    assert_eq!(binding.definition_digest, definition.digest().as_str());

    let threads = Arc::new(ThreadController::with_store(Arc::new(
        ash_core::InMemoryThreadStore::default(),
    )));
    let thread_id = ash_protocol::ThreadId::new("schema-thread").unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("schema-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: ash_protocol::SessionId::new("schema-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "Schema executor".into(),
        })
        .await
        .unwrap();
    let executor = TurnExecutor::new(
        threads.clone(),
        Arc::new(UnusedModel),
        combined.tools,
        combined.policy,
    );
    let turn = threads
        .start_tool_turn(
            &thread_id,
            StartToolTurnRequest {
                command_id: ash_protocol::CommandId::new("schema-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                policy_revision: executor.policy_revision(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                call,
                binding,
            },
        )
        .await
        .unwrap();
    executor.start(&thread_id, &turn.turn_id).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let snapshot = loop {
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        if matches!(
            snapshot.turns[0].status,
            TurnStatus::Completed | TurnStatus::Failed
        ) {
            break snapshot;
        }
        assert!(
            Instant::now() < deadline,
            "tool turn did not finish: {snapshot:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult { text, is_error: false, .. } if text == "schema executor result"
    )));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn executor_runtime_preserves_registry_binding_environment_and_output() {
    let definition = ToolDefinition::function(
        ToolName::new("executor-tool").unwrap(),
        "executor tool",
        ToolInputSchema::parse(serde_json::json!({
            "type": "object",
            "properties": {},
            "additionalProperties": false
        }))
        .unwrap(),
        ToolOutputSchema::Unspecified,
        ToolSchemaMode::ProviderDefault,
        ToolLoading::Eager,
    )
    .unwrap();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(7),
        ToolBindingId::new("binding-7").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("executor:7").unwrap(),
    );
    let observed = Arc::new(AtomicBool::new(false));
    let runtime = ToolExecutorRuntime::new(
        Arc::new(RecordingExecutor {
            definition,
            saw_frozen_binding: Arc::clone(&observed),
            content: vec![ToolContent::Text("executor-result".into())],
        }),
        EnvironmentId::new("env-7").unwrap(),
        Arc::new(UnusedReviewer),
    );
    let call = ToolCall {
        id: ToolCallId::new("call-7").unwrap(),
        name: ToolName::new("executor-tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    let mut sink = RecordingSink::default();
    prepare_test_call(&runtime, &call, "thread-7", "turn-7").await;

    let output = runtime
        .execute_for_turn(
            &binding,
            &call,
            &ToolAuthorization::UnsandboxedGrant {
                grant_id: GrantId::new("test"),
            },
            &CancellationSource::new().token(),
            &ash_protocol::SessionId::new("session-7").unwrap(),
            &ash_protocol::ThreadId::new("thread-7").unwrap(),
            &TurnId::new("turn-7").unwrap(),
            None,
            None,
            &mut sink,
        )
        .await
        .unwrap();

    assert!(observed.load(Ordering::SeqCst));
    assert!(matches!(
        output,
        ToolExecutionOutput::SuccessContent(content)
            if content == vec![ash_protocol::ContentPart::Text("executor-result".into())]
    ));
    assert_eq!(
        sink.values,
        vec![(ToolOutputStream::Stdout, "executor-result".into())]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn executor_runtime_rechecks_and_retires_a_revoked_dir_authorization() {
    let definition = ToolDefinition::function(
        ToolName::new("guarded-executor").unwrap(),
        "guarded executor",
        ToolInputSchema::parse(serde_json::json!({"type": "object"})).unwrap(),
        ToolOutputSchema::Unspecified,
        ToolSchemaMode::ProviderDefault,
        ToolLoading::Eager,
    )
    .unwrap();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(7),
        ToolBindingId::new("binding-7").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("executor:9").unwrap(),
    );
    let dir = tempfile::tempdir().unwrap();
    let authorization = Grant::for_environment(
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands]),
    );
    let guard = authorization
        .authorize(Permission::ExecuteCommands)
        .unwrap();
    let executed = Arc::new(AtomicBool::new(false));
    let runtime = ToolExecutorRuntime::new(
        Arc::new(RecordingExecutor {
            definition,
            saw_frozen_binding: Arc::clone(&executed),
            content: Vec::new(),
        }),
        EnvironmentId::new("env-7").unwrap(),
        Arc::new(DirPermitReviewer(guard)),
    );
    let call = ToolCall {
        id: ToolCallId::new("call-9").unwrap(),
        name: ToolName::new("guarded-executor").unwrap(),
        arguments: serde_json::json!({}),
    };
    prepare_test_call(&runtime, &call, "thread-9", "turn-9").await;
    authorization.revoke();

    let result = runtime
        .execute_for_turn(
            &binding,
            &call,
            &ToolAuthorization::UnsandboxedGrant {
                grant_id: GrantId::new("test"),
            },
            &CancellationSource::new().token(),
            &ash_protocol::SessionId::new("session-9").unwrap(),
            &ash_protocol::ThreadId::new("thread-9").unwrap(),
            &TurnId::new("turn-9").unwrap(),
            None,
            None,
            &mut RecordingSink::default(),
        )
        .await;

    assert!(matches!(result, Err(CoreError::Execution(_))));
    assert!(!executed.load(Ordering::SeqCst));
    assert!(
        runtime
            .prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn executor_runtime_preserves_original_image_detail_until_model_capability_gate() {
    let definition = ToolDefinition::function(
        ToolName::new("image-tool").unwrap(),
        "image tool",
        ToolInputSchema::parse(serde_json::json!({"type": "object"})).unwrap(),
        ToolOutputSchema::Unspecified,
        ToolSchemaMode::ProviderDefault,
        ToolLoading::Eager,
    )
    .unwrap();
    let binding = ToolBinding::new(
        ToolRegistryGeneration::new(8),
        ToolBindingId::new("binding-8").unwrap(),
        definition.name().clone(),
        definition.digest(),
        ToolRuntimeKey::new("executor:8").unwrap(),
    );
    let runtime = ToolExecutorRuntime::new(
        Arc::new(RecordingExecutor {
            definition,
            saw_frozen_binding: Arc::new(AtomicBool::new(false)),
            content: vec![ToolContent::Image {
                url: "data:image/png;base64,AA==".into(),
                detail: ash_tools::ImageDetail::Original,
            }],
        }),
        EnvironmentId::new("env-7").unwrap(),
        Arc::new(UnusedReviewer),
    );
    let call = ToolCall {
        id: ToolCallId::new("call-8").unwrap(),
        name: ToolName::new("image-tool").unwrap(),
        arguments: serde_json::json!({}),
    };
    prepare_test_call(&runtime, &call, "thread-8", "turn-8").await;

    let output = runtime
        .execute_for_turn(
            &binding,
            &call,
            &ToolAuthorization::UnsandboxedGrant {
                grant_id: GrantId::new("test"),
            },
            &CancellationSource::new().token(),
            &ash_protocol::SessionId::new("session-8").unwrap(),
            &ash_protocol::ThreadId::new("thread-8").unwrap(),
            &TurnId::new("turn-8").unwrap(),
            None,
            None,
            &mut RecordingSink::default(),
        )
        .await
        .unwrap();

    assert!(matches!(
        output,
        ToolExecutionOutput::SuccessContent(content)
            if content == vec![ash_protocol::ContentPart::ImageUrl {
                url: "data:image/png;base64,AA==".into(),
                detail: ash_protocol::ImageDetail::Original,
            }]
    ));
}

#[test]
fn executor_output_adapter_truncates_text_before_protocol_and_streaming() {
    let mut sink = RecordingSink::default();
    let output = super::returned_output_with_policy(
        ToolOutput::success(vec![ToolContent::Text("executor output ".repeat(32))]),
        &mut sink,
        ash_tools::ToolOutputTruncationPolicy::Bytes(128),
    )
    .expect("tool output should adapt");

    let text = match output {
        ToolExecutionOutput::SuccessContent(content) => match &content[..] {
            [ash_protocol::ContentPart::Text(text)] => text.clone(),
            other => panic!("unexpected content: {other:?}"),
        },
        other => panic!("unexpected output: {other:?}"),
    };
    assert!(text.len() <= 128);
    assert!(text.contains("Warning: truncated output"));
    assert_eq!(sink.values, vec![(ToolOutputStream::Stdout, text.clone())]);
}
