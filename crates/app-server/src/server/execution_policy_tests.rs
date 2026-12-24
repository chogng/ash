use super::*;
use ash_action_policy::ApprovalRequest;
use ash_execpolicy::ExecPolicyEffect;
use ash_execpolicy::ExecPolicyRule;
use ash_execpolicy::ExecPolicyRuleId;
use ash_execpolicy::ExecPolicySelector;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;

struct DomainPolicy;
impl ActionPolicyService for DomainPolicy {
    fn revision(&self) -> String {
        "domain".into()
    }
    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                request.action().digest().clone(),
                CapabilitySet::new([]),
                "domain request",
            )))
        })
    }

    fn review_approval_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
        _: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        Box::pin(async move {
            assert!(!request.file_write().is_some_and(|write| write.protected));
            Ok(None)
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn checkout_rules_are_rechecked_before_execution() {
    let server = crate::tests::server().await;
    let source = tempfile::tempdir().unwrap();
    let checkout = tempfile::tempdir().unwrap();
    let checkout_config = checkout.path().join(".ash");
    std::fs::create_dir(&checkout_config).unwrap();
    let session = ash_protocol::SessionId::new("project-session").unwrap();
    let thread = ash_protocol::ThreadId::new("checkout-thread").unwrap();
    let turn = ash_protocol::TurnId::new("checkout-turn").unwrap();
    {
        let mut runtime = server.environment_runtime.write().unwrap();
        runtime.selected_grant = Some(ash_file_access::Grant::for_environment(
            ash_file_access::Dir::open_local(source.path()).unwrap(),
            ash_file_access::GrantSource::HostConfiguration,
            ash_file_access::Permissions::new([ash_file_access::Permission::LoadConfig]),
        ));
        runtime.dir_grants.bind_thread_dir(
            thread.clone(),
            ash_file_access::Dir::open_local(checkout.path()).unwrap(),
        );
    }
    let policy = server.shared_action_policy(Arc::new(DomainPolicy));
    let cancellation = ash_async_utils::CancellationSource::new().token();
    let context = core_api::ActionPolicyContext {
        session: &session,
        thread: &thread,
        turn: &turn,
    };
    let request = ActionReviewRequest::new(
        ash_action_policy::ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"proposed edit"),
            ActionKind::FileSystemMutation,
            "edit file",
            CapabilitySet::new([]),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "apply_patch"),
        ash_action_policy::SandboxCompatibility::NotApplicable {
            reason: "host file tool".into(),
        },
        ActionPolicyRevision::new("domain"),
    );
    assert!(matches!(
        policy
            .decide_async(Some(&context), &request, &cancellation)
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
    std::fs::write(
        checkout_config.join("config.toml"),
        r#"
[[execPolicy.rules]]
id = "checkout-protection"
selector = { kind = "any" }
effect = { kind = "deny", reason = "fixture protection" }
"#,
    )
    .unwrap();
    assert!(matches!(
        policy
            .decide_async(Some(&context), &request, &cancellation)
            .await,
        Ok(ExecutionDecision::Block(_))
    ));
    let authority = ash_protocol::ToolExecutionAuthority::ApprovedOnce {
        request_id: ash_protocol::RequestId::new("previous-approval").unwrap(),
    };
    assert!(
        policy
            .validate_execution_async(&context, &request, authority, &cancellation)
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protected_file_approval_is_manual_and_reusable_only_for_the_same_file_and_session() {
    use ash_protocol::ActionApprovalDecision;
    use ash_protocol::ApprovalMode;
    use ash_protocol::Capability;
    use ash_protocol::CapabilityKind;

    let server = crate::tests::server().await;
    let policy = server.shared_action_policy(Arc::new(DomainPolicy));
    let cancellation = ash_async_utils::CancellationSource::new().token();
    let directory = tempfile::tempdir().unwrap();
    let request = |name: &str, contents: &str, directory_id: &str| {
        let path = directory.path().join(name);
        ActionReviewRequest::new(
            ash_action_policy::ResolvedAction::new(
                ActionDigest::from_canonical_bytes(contents.as_bytes()),
                ActionKind::FileSystemMutation,
                "file write",
                CapabilitySet::new([Capability::new(
                    CapabilityKind::FileWrite,
                    path.to_string_lossy(),
                )]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, "write_file"),
            ash_action_policy::SandboxCompatibility::NotApplicable {
                reason: "host file tool".into(),
            },
            ActionPolicyRevision::new("domain"),
        )
        .with_file_write(ash_action_policy::FileWriteReview {
            directory_id: directory_id.into(),
            targets: vec![path],
            protected: true,
        })
    };
    let original = request("tasks.json", "original", "root");
    for mode in [ApprovalMode::Manual, ApprovalMode::Auto] {
        assert!(matches!(
            ash_core::decide_turn_action(
                policy.as_ref(),
                &policy.revision(),
                mode,
                &original,
                &cancellation
            )
            .await,
            Ok(ExecutionDecision::AskUser(_))
        ));
    }
    assert!(matches!(
        ash_core::decide_turn_action(
            policy.as_ref(),
            &policy.revision(),
            ApprovalMode::BypassPermissions,
            &original,
            &cancellation
        )
        .await,
        Ok(ExecutionDecision::RunWithPermissionBypass(_))
    ));
    assert_eq!(
        policy.approval_decisions(&original),
        [
            ActionApprovalDecision::Decline,
            ActionApprovalDecision::ApproveOnce,
            ActionApprovalDecision::ApproveFileWriteForSession,
        ]
    );

    let session = ash_protocol::SessionId::new("file-grant").unwrap();
    let thread = ash_protocol::ThreadId::new("file-thread").unwrap();
    let turn = ash_protocol::TurnId::new("file-turn").unwrap();
    let context = core_api::ActionPolicyContext {
        session: &session,
        thread: &thread,
        turn: &turn,
    };
    policy
        .record_approval_async(
            &context,
            &original,
            ActionApprovalDecision::ApproveFileWriteForSession,
        )
        .await
        .unwrap();
    let same_file = request("tasks.json", "changed contents", "root");
    assert!(matches!(
        policy
            .decide_async(Some(&context), &same_file, &cancellation)
            .await,
        Ok(ExecutionDecision::RunUnsandboxed { .. })
    ));
    for different in [
        request("settings.json", "original", "root"),
        request("tasks.json", "original", "replaced-root"),
    ] {
        assert!(matches!(
            policy
                .decide_async(Some(&context), &different, &cancellation)
                .await,
            Ok(ExecutionDecision::AskUser(_))
        ));
    }
    let other = core_api::ActionPolicyContext {
        session: &ash_protocol::SessionId::new("another-session").unwrap(),
        thread: &thread,
        turn: &turn,
    };
    assert!(matches!(
        policy
            .decide_async(Some(&other), &same_file, &cancellation)
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
    server
        .environment_runtime
        .read()
        .unwrap()
        .dir_grants
        .clear_session(&session);
    assert!(matches!(
        policy
            .decide_async(Some(&context), &same_file, &cancellation)
            .await,
        Ok(ExecutionDecision::AskUser(_))
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_source_and_approval_mode_obeys_shared_denials_and_managed_modes() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(ConfigStore::open(directory.path().join("config.db")).unwrap());
    store
        .apply(ash_config::ConfigCommandRequest {
            command_id: ash_protocol::CommandId::new("deny-all").unwrap(),
            expected_revision: ash_config::ConfigRevision::new(0),
            command: ash_config::UserConfigCommand::UpsertExecPolicyRule {
                rule: ExecPolicyRule::new(
                    ExecPolicyRuleId::new("deny-all"),
                    ExecPolicySelector::Any,
                    ExecPolicyEffect::Deny("user restriction".into()),
                ),
            },
        })
        .unwrap();
    let policy = SharedExecutionPolicy {
        owner: Arc::new(DomainPolicy),
        config: Some(store),
        runtime: None,
        environment: Arc::new(RwLock::new(EnvironmentRuntimeConfig::default())),
    };
    for source in [
        ActionSource::BuiltInTool,
        ActionSource::McpServer,
        ActionSource::Plugin,
    ] {
        let request = ActionReviewRequest::new(
            ash_action_policy::ResolvedAction::new(
                ActionDigest::from_canonical_bytes(b"same action"),
                ActionKind::SystemOperation,
                "action",
                CapabilitySet::new([]),
            ),
            ActionProvenance::new(source, "provider"),
            ash_action_policy::SandboxCompatibility::NotApplicable {
                reason: "host operation".into(),
            },
            ActionPolicyRevision::new("domain"),
        );
        for mode in ash_protocol::ApprovalMode::ALL {
            assert!(matches!(
                ash_core::decide_turn_action(
                    &policy,
                    &policy.revision(),
                    mode,
                    &request,
                    &ash_async_utils::CancellationSource::new().token()
                )
                .await,
                Ok(ExecutionDecision::Block(_))
            ));
        }
    }
    let mut environment = policy.environment.write().unwrap();
    environment.tools.requirements = Ok(ash_config::ManagedPermissions {
        source: std::path::PathBuf::from("/system/requirements.toml"),
        values: ash_config::PermissionRequirements {
            allowed_approval_modes: Some(vec![ash_protocol::ApprovalMode::Manual]),
            ..Default::default()
        },
    });
    drop(environment);
    assert!(
        policy
            .check_approval_mode(ash_protocol::ApprovalMode::BypassPermissions)
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_prompt_categories_are_hard_constraints_in_every_approval_mode() {
    let mut environment = EnvironmentRuntimeConfig::default();
    let mut config = ash_config::ResolvedConfig::default();
    config.permissions.approval_prompts = ash_config::ApprovalPromptControls {
        commands: false,
        file_mutations: false,
        sandbox_retries: false,
        network: false,
        mcp: false,
        permission_requests: false,
    };
    environment.tools = crate::local_tools::LocalToolConfig::from_resolved(&config);
    let policy = SharedExecutionPolicy {
        owner: Arc::new(DomainPolicy),
        config: None,
        runtime: None,
        environment: Arc::new(RwLock::new(environment)),
    };
    for (kind, source) in [
        (
            ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Direct),
            ActionSource::BuiltInTool,
        ),
        (ActionKind::FileSystemMutation, ActionSource::BuiltInTool),
        (ActionKind::NetworkRequest, ActionSource::BuiltInTool),
        (ActionKind::SystemOperation, ActionSource::McpServer),
    ] {
        let request = ActionReviewRequest::new(
            ash_action_policy::ResolvedAction::new(
                ActionDigest::from_canonical_bytes(b"requires prompt"),
                kind,
                "action",
                CapabilitySet::new([]),
            ),
            ActionProvenance::new(source, "provider"),
            ash_action_policy::SandboxCompatibility::NotApplicable {
                reason: "unsandboxed operation".into(),
            },
            ActionPolicyRevision::new("domain"),
        );
        for mode in ash_protocol::ApprovalMode::ALL {
            assert!(matches!(
                ash_core::decide_turn_action(
                    &policy,
                    &policy.revision(),
                    mode,
                    &request,
                    &ash_async_utils::CancellationSource::new().token()
                )
                .await,
                Ok(ExecutionDecision::Block(_))
            ));
        }
        assert!(
            policy
                .validate_execution_async(
                    &core_api::ActionPolicyContext {
                        session: &ash_protocol::SessionId::new("session").unwrap(),
                        thread: &ash_protocol::ThreadId::new("thread").unwrap(),
                        turn: &ash_protocol::TurnId::new("turn").unwrap()
                    },
                    &request,
                    ash_protocol::ToolExecutionAuthority::ApprovedOnce {
                        request_id: ash_protocol::RequestId::new("stale").unwrap()
                    },
                    &ash_async_utils::CancellationSource::new().token()
                )
                .await
                .is_err()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_network_rules_block_local_processes_until_the_runtime_enforces_managed_egress() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(ConfigStore::open(directory.path().join("config.db")).unwrap());
    let environment = Arc::new(RwLock::new(EnvironmentRuntimeConfig::default()));
    let policy = SharedExecutionPolicy {
        owner: Arc::new(DomainPolicy),
        config: Some(Arc::clone(&store)),
        runtime: None,
        environment: Arc::clone(&environment),
    };
    let request = ActionReviewRequest::new(
        ash_action_policy::ResolvedAction::new(
            ActionDigest::from_canonical_bytes(b"local process"),
            ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Direct),
            "command",
            CapabilitySet::new([]),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, "local"),
        ash_action_policy::SandboxCompatibility::NotApplicable {
            reason: "test fixture".into(),
        },
        ActionPolicyRevision::new("domain"),
    );
    let cancellation = ash_async_utils::CancellationSource::new();
    assert!(
        policy
            .validate_execution_async(
                &core_api::ActionPolicyContext {
                    session: &ash_protocol::SessionId::new("session").unwrap(),
                    thread: &ash_protocol::ThreadId::new("thread").unwrap(),
                    turn: &ash_protocol::TurnId::new("turn").unwrap()
                },
                &request,
                ash_protocol::ToolExecutionAuthority::Sandboxed,
                &cancellation.token()
            )
            .await
            .is_ok()
    );
    store
        .apply(ash_config::ConfigCommandRequest {
            command_id: ash_protocol::CommandId::new("require-network-approval").unwrap(),
            expected_revision: ash_config::ConfigRevision::new(0),
            command: ash_config::UserConfigCommand::UpsertExecPolicyRule {
                rule: ExecPolicyRule::new(
                    ExecPolicyRuleId::new("exact-target"),
                    ExecPolicySelector::Network {
                        protocol: None,
                        host: ash_execpolicy::HostMatcher::exact("example.test"),
                        port: None,
                    },
                    ExecPolicyEffect::RequireApproval,
                ),
            },
        })
        .unwrap();
    assert!(
        policy
            .validate_execution_async(
                &core_api::ActionPolicyContext {
                    session: &ash_protocol::SessionId::new("session").unwrap(),
                    thread: &ash_protocol::ThreadId::new("thread").unwrap(),
                    turn: &ash_protocol::TurnId::new("turn").unwrap()
                },
                &request,
                ash_protocol::ToolExecutionAuthority::Sandboxed,
                &cancellation.token()
            )
            .await
            .unwrap_err()
            .to_string()
            .contains("network permission policy is pending")
    );
    environment.write().unwrap().tools =
        crate::local_tools::LocalToolConfig::from_resolved(&store.committed_snapshot().values);
    assert!(
        policy
            .validate_execution_async(
                &core_api::ActionPolicyContext {
                    session: &ash_protocol::SessionId::new("session").unwrap(),
                    thread: &ash_protocol::ThreadId::new("thread").unwrap(),
                    turn: &ash_protocol::TurnId::new("turn").unwrap()
                },
                &request,
                ash_protocol::ToolExecutionAuthority::Sandboxed,
                &cancellation.token()
            )
            .await
            .is_ok()
    );
}
