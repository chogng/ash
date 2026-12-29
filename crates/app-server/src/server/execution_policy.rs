//! Common execution constraints applied before Core selects an approval mode.
//! Configuration remains authoritative in ConfigStore and the resolved environment snapshot.

use super::AppServer;
use super::environment_runtime::EnvironmentRuntime;
use super::environment_runtime::EnvironmentRuntimeConfig;
use super::session_execution_router::SessionExecutionRouter;
use crate::dir_grants::SessionApproval;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;
use ash_config::ConfigStore;
use ash_execpolicy::ExecPolicySnapshot;
use core_api::ActionPolicyService;
use core_api::CoreError;
use std::sync::Arc;
use std::sync::RwLock;
use std::sync::Weak;

impl AppServer {
    pub(super) fn shared_action_policy(
        &self,
        owner: Arc<dyn ActionPolicyService>,
    ) -> Arc<dyn ActionPolicyService> {
        Arc::new(SharedExecutionPolicy {
            owner,
            config: self.config.clone(),
            environment: Arc::clone(&self.environment_config),
            runtime: Some(PermissionContext {
                runtime: Arc::downgrade(&self.environment_runtime),
                router: SessionExecutionRouter::new(&self.threads),
            }),
        })
    }
}

struct SharedExecutionPolicy {
    owner: Arc<dyn ActionPolicyService>,
    config: Option<Arc<ConfigStore>>,
    environment: Arc<RwLock<EnvironmentRuntimeConfig>>,
    runtime: Option<PermissionContext>,
}

struct PermissionContext {
    // EnvironmentRuntime owns its executor policy; a strong reference here would retain the entire host.
    runtime: Weak<RwLock<EnvironmentRuntime>>,
    router: SessionExecutionRouter,
}

impl SharedExecutionPolicy {
    fn validate_limits(
        &self,
        request: &ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
    ) -> Result<(), CoreError> {
        if let Some(store) = &self.config
            && !self
                .environment
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .tools
                .matches_runtime_permissions(&store.committed_snapshot().values)
        {
            return Err(CoreError::Policy(
                "permission configuration is pending runtime reconciliation".into(),
            ));
        }
        if matches!(
            request.action().kind(),
            ash_protocol::ActionKind::LocalProcess(_)
        ) && request.provenance().source_id() != "environment"
            && let Some(store) = &self.config
            && !self
                .environment
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .tools
                .networking_matches(&store.committed_snapshot().values.exec_policy)
        {
            return Err(CoreError::Policy(
                "network permission policy is pending process runtime reconciliation".into(),
            ));
        }
        match ash_action_policy::decide_exec_policy(&self.rules()?, request)
            .map_err(|error| CoreError::Policy(error.to_string()))?
        {
            Some(ExecutionDecision::Block(reason)) => {
                return Err(CoreError::Policy(format!(
                    "execution is prohibited: {reason:?}"
                )));
            }
            Some(ExecutionDecision::RunSandboxed(_))
                if authority != ash_protocol::ToolExecutionAuthority::Sandboxed =>
            {
                return Err(CoreError::Policy(
                    "execution requires its configured sandbox".into(),
                ));
            }
            _ => {}
        }
        if matches!(
            authority,
            ash_protocol::ToolExecutionAuthority::ApprovedOnce { .. }
        ) && !self.approval_available(request)?
        {
            return Err(CoreError::Policy(
                "approval is no longer available for this operation".into(),
            ));
        }
        Ok(())
    }

    fn validate_checkout(
        &self,
        context: &core_api::ActionPolicyContext<'_>,
        request: &ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
    ) -> Result<(), CoreError> {
        match self.checkout_decision(context, request)? {
            Some(ExecutionDecision::Block(reason)) => {
                return Err(CoreError::Policy(format!(
                    "checkout policy prohibits execution: {reason:?}"
                )));
            }
            Some(ExecutionDecision::RunSandboxed(_))
                if authority != ash_protocol::ToolExecutionAuthority::Sandboxed =>
            {
                return Err(CoreError::Policy(
                    "checkout policy requires sandboxed execution".into(),
                ));
            }
            Some(ExecutionDecision::AskUser(_))
                if !matches!(
                    authority,
                    ash_protocol::ToolExecutionAuthority::ApprovedOnce { .. }
                        | ash_protocol::ToolExecutionAuthority::AutoReviewed { .. }
                        | ash_protocol::ToolExecutionAuthority::PermissionBypassed
                ) =>
            {
                return Err(CoreError::Policy(
                    "checkout policy requires approval".into(),
                ));
            }
            _ => {}
        }
        Ok(())
    }

    async fn decide_owned(
        &self,
        context: Option<&core_api::ActionPolicyContext<'_>>,
        request: &ActionReviewRequest,
        cancellation: &CancellationToken,
    ) -> Result<ExecutionDecision, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if request.action().kind() == &ash_protocol::ActionKind::NetworkRequest {
            let environment = self
                .environment
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let requirements = &environment
                .tools
                .requirements
                .as_ref()
                .map_err(|error| CoreError::Policy(error.to_string()))?
                .values;
            let profile = environment
                .tools
                .profile()
                .map_err(|error| CoreError::Policy(error.to_string()))?;
            if requirements.maximum_network == Some(ash_config::CommandNetworkAccess::Denied)
                || profile.scope == ash_config::PermissionProfileScope::AllOperations
                    && profile.network == ash_config::CommandNetworkAccess::Denied
            {
                return Ok(ExecutionDecision::Block(
                    ash_action_policy::BlockReason::DeterministicRule {
                        source: None,
                        reason: "network access exceeds the configured permission ceiling".into(),
                    },
                ));
            }
        }
        let shared = ash_action_policy::decide_exec_policy(&self.rules()?, request)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        if matches!(shared, Some(ExecutionDecision::Block(_))) {
            return Ok(shared.expect("matched deterministic block"));
        }
        // A domain validates its exact capabilities and resource bindings even when a user rule
        // permits execution. Its hard denial and requested revision cannot be bypassed here.
        // Extension authorities may be bound to this exact turn. Keep the initial
        // decision for other owners independent of their session grants.
        let owner_context = context
            .filter(|_| request.provenance().source() == &ash_protocol::ActionSource::Plugin);
        let owned = self
            .owner
            .decide_async(owner_context, request, cancellation)
            .await?;
        if matches!(
            owned,
            ExecutionDecision::Block(_) | ExecutionDecision::ReviseAction(_)
        ) {
            return Ok(owned);
        }
        let configured_shell_authority = request.shell().is_some_and(|shell| {
            matches!(shared, Some(ExecutionDecision::RunSandboxed(_)))
                || shell.allow_config_prefix
                    && matches!(shared, Some(ExecutionDecision::RunExecPolicyGranted(_)))
        });
        let mut decision = shared.unwrap_or(owned);
        if request.requires_manual_confirmation()
            && !configured_shell_authority
            && !matches!(decision, ExecutionDecision::AskUser(_))
        {
            decision = ExecutionDecision::AskUser(ApprovalRequest::new(
                request.action().digest().clone(),
                request.action().required_capabilities().clone(),
                "the action requires user approval",
            ));
        }
        if matches!(decision, ExecutionDecision::AskUser(_)) && !self.approval_available(request)? {
            return Ok(ExecutionDecision::Block(
                ash_action_policy::BlockReason::DeterministicRule {
                    source: None,
                    reason: "approval prompts are disabled for this operation".into(),
                },
            ));
        }
        Ok(decision)
    }

    fn checkout_decision(
        &self,
        context: &core_api::ActionPolicyContext<'_>,
        request: &ActionReviewRequest,
    ) -> Result<Option<ExecutionDecision>, CoreError> {
        let Some(runtime) = self
            .runtime
            .as_ref()
            .and_then(|context| context.runtime.upgrade())
        else {
            return Ok(None);
        };
        let (source, checkout) = {
            let runtime = runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            (
                runtime.selected_grant.as_ref().and_then(|grant| {
                    grant
                        .authorize(ash_file_access::Permission::LoadConfig)
                        .ok()
                }),
                runtime.dir_grants.thread_dir(context.thread),
            )
        };
        let (Some(source), Some(checkout)) = (source, checkout) else {
            return Ok(None);
        };
        if source.dir() == &checkout {
            return Ok(None);
        }
        source
            .ensure_active()
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let config = ash_config::DirConfigDocument::read_directory(&checkout)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        if config.exec_policy.rules.is_empty() {
            return Ok(None);
        }
        let rules = ash_config::compose_exec_policy(
            ash_execpolicy::ExecPolicyDefault::Continue,
            Vec::new(),
            &Default::default(),
            Some((&checkout.id(), &config.exec_policy)),
        )
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        ash_action_policy::decide_exec_policy(&rules, request)
            .map_err(|error| CoreError::Policy(error.to_string()))
    }

    fn exact_session_approval(&self, request: &ActionReviewRequest) -> SessionApproval {
        SessionApproval::ExactAction {
            provenance: request.provenance().clone(),
            digest: request.action().digest().clone(),
            capabilities: request.action().required_capabilities().clone(),
            policy_revision: self.revision(),
        }
    }

    fn file_session_approval(&self, request: &ActionReviewRequest) -> Option<SessionApproval> {
        if request.action().kind() != &ash_protocol::ActionKind::FileSystemMutation
            || request.provenance().source() != &ash_protocol::ActionSource::BuiltInTool
            || !matches!(
                request.provenance().source_id(),
                "write_file" | "edit" | "apply_patch"
            )
        {
            return None;
        }
        let write = request.file_write()?;
        let [path] = write.targets.as_slice() else {
            return None;
        };
        // The user must be able to see the exact path in the approval capabilities.
        if !path.is_absolute() || path.to_str().is_none() {
            return None;
        }
        Some(SessionApproval::FileWrite {
            directory_id: write.directory_id.clone(),
            path: path.clone(),
            policy_revision: self.revision(),
        })
    }

    fn command_prefix_approval(
        &self,
        shell: &ash_action_policy::ShellReview,
        prefix: &ash_execpolicy::ExecPolicyCommand,
        revision: &str,
    ) -> SessionApproval {
        SessionApproval::CommandPrefix {
            prefix: prefix.clone(),
            working_directory: shell.working_directory.clone(),
            scope: shell.scope.clone(),
            policy_revision: revision.to_owned(),
        }
    }

    fn approval_available(&self, request: &ActionReviewRequest) -> Result<bool, CoreError> {
        let environment = self
            .environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let user = self.config.as_ref().map(|store| store.committed_snapshot());
        let controls = user
            .as_ref()
            .map(|snapshot| &snapshot.values.permissions.approval_prompts)
            .unwrap_or_else(|| environment.tools.approval_controls());
        let managed = &environment
            .tools
            .requirements
            .as_ref()
            .map_err(|error| CoreError::Policy(error.to_string()))?
            .values;
        Ok(controls.allows(
            request.action().kind(),
            request.provenance().source(),
            request.phase(),
        ) && managed.approval_prompts.as_ref().is_none_or(|controls| {
            controls.allows(
                request.action().kind(),
                request.provenance().source(),
                request.phase(),
            )
        }))
    }

    fn rules(&self) -> Result<ExecPolicySnapshot, CoreError> {
        let user = self.config.as_ref().map(|store| store.committed_snapshot());
        self.environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .tools
            .common_policy_snapshot(user.as_ref().map(|snapshot| &snapshot.values.exec_policy))
            .map_err(|error| CoreError::Policy(error.to_string()))
    }
}

impl ActionPolicyService for SharedExecutionPolicy {
    fn revision(&self) -> String {
        let user = self.config.as_ref().map(|store| store.committed_snapshot());
        let permissions = self
            .environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .tools
            .permission_revision(user.as_ref().map(|snapshot| &snapshot.values));
        match self.rules() {
            Ok(rules) => format!(
                "{}:shared-rules={}:permissions={permissions}",
                self.owner.revision(),
                rules.revision()
            ),
            Err(error) => format!(
                "{}:invalid-shared-rules={error}:permissions={permissions}",
                self.owner.revision()
            ),
        }
    }

    fn revision_for(&self, provenance: &ash_protocol::ActionProvenance) -> String {
        self.owner.revision_for(provenance)
    }

    fn permission_context<'a>(
        &'a self,
        session: &'a ash_protocol::SessionId,
        thread: &'a ash_protocol::ThreadId,
    ) -> core_api::PolicyFuture<'a, Vec<ash_protocol::ReviewEvidence>> {
        Box::pin(async move {
            // Session routing can touch storage. Never hold either environment lock across it.
            let runtime = match self.runtime.as_ref() {
                Some(context) => match context.runtime.upgrade() {
                    Some(runtime) => {
                        Some((runtime, context.router.allows_workspace(session).await?))
                    }
                    None => None,
                },
                None => None,
            };
            let fact = {
                let environment = self
                    .environment
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let requirements = environment
                    .tools
                    .requirements
                    .as_ref()
                    .map_err(|error| CoreError::Policy(error.to_string()))?;
                let values = self
                    .config
                    .as_ref()
                    .map(|config| config.committed_snapshot().values);
                let profile = environment
                    .tools
                    .profile()
                    .and_then(|profile| requirements.values.constrain(profile))
                    .map_err(|error| CoreError::Policy(error.to_string()))?;
                let mut roots = Vec::new();
                let mut requested = Vec::new();
                if let Some((runtime, allows_workspace)) = runtime {
                    let runtime = runtime
                        .read()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    requested = runtime.dir_grants.requested_context(session, thread);
                    if allows_workspace {
                        for grant in runtime
                            .selected_grant
                            .iter()
                            .chain(runtime.dirs.values().map(|dir| &dir.grant))
                            .filter(|grant| grant.is_active())
                        {
                            roots.push(serde_json::json!({
                        "environment": grant.dir().env().as_str(), "path": grant.dir().canonical_path(),
                        "permissions": grant.permissions(), "source": format!("{:?}", grant.source()) }));
                        }
                    }
                    for entry in runtime.dir_grants.list(session).into_iter().take(32) {
                        roots.push(serde_json::json!({"environment": entry.dir().env().as_str(), "path": entry.dir().canonical_path(), "permissions": entry.permissions(), "source": "session"}));
                    }
                    if let Some(root) = runtime
                        .dir_grants
                        .thread_scope(thread, ash_file_access::Permission::ReadFiles)
                        .map_err(|error| CoreError::Policy(error.to_string()))?
                    {
                        roots.push(serde_json::json!({"environment": root.primary().dir().env().as_str(), "path": root.primary().dir().canonical_path(), "permissions": root.permissions(), "source": "thread"}));
                    }
                }
                let rules_revision = environment
                    .tools
                    .common_policy_snapshot(values.as_ref().map(|values| &values.exec_policy))
                    .map_err(|error| CoreError::Policy(error.to_string()))?
                    .revision()
                    .as_str()
                    .to_owned();
                let fact = serde_json::json!({"profile": profile.name, "fileSystem": profile.file_system,
            "hostRead": profile.host_read, "network": profile.network, "fileOperations": profile.file_operations, "scope": format!("{:?}", profile.scope),
            "pathRules": profile.paths.iter().take(64).collect::<Vec<_>>(), "omittedPathRules": profile.paths.len().saturating_sub(64),
            "directoryGrants": roots, "temporaryGrants": requested, "approvalPrompts": environment.tools.approval_controls(), "managedSource": requirements.source, "allowedApprovalModes": requirements.values.allowed_approval_modes,
            "executionRulesRevision": rules_revision});
                fact
            };
            let mut evidence = self.owner.permission_context(session, thread).await?;
            evidence.push(ash_protocol::ReviewEvidence::new(
                ash_protocol::ReviewEvidenceKind::EnvironmentFact,
                ash_protocol::ReviewEvidenceTrust::TrustedHost,
                "effective-permissions",
                fact.to_string(),
            ));
            Ok(evidence)
        })
    }

    fn check_approval_mode(&self, mode: ash_protocol::ApprovalMode) -> Result<(), CoreError> {
        self.environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .tools
            .requirements
            .as_ref()
            .map_err(|error| CoreError::Policy(error.to_string()))?
            .values
            .check_approval_mode(mode)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        self.owner.check_approval_mode(mode)
    }
    fn check_control_grant(
        &self,
        request: &ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
    ) -> Result<(), CoreError> {
        self.validate_limits(request, authority.clone())?;
        self.owner.check_control_grant(request, authority)
    }

    fn approval_decisions(
        &self,
        request: &ActionReviewRequest,
    ) -> Vec<ash_protocol::ActionApprovalDecision> {
        use ash_protocol::ActionApprovalDecision as Decision;
        let mut decisions = vec![Decision::Decline, Decision::ApproveOnce];
        if matches!(request.phase(), ash_protocol::ActionReviewPhase::Initial)
            && self.rules().is_ok_and(|rules| {
                ash_action_policy::decide_exec_policy(&rules, request)
                    .is_ok_and(|decision| decision.is_none())
            })
        {
            if self.runtime.is_some() && self.file_session_approval(request).is_some() {
                decisions.push(Decision::ApproveFileWriteForSession);
            }
            if self.runtime.is_some()
                && request
                    .shell()
                    .is_some_and(|shell| shell.session_prefixes.len() == 1)
            {
                decisions.push(Decision::ApproveCommandPrefixForSession);
            }
            if !request.requires_manual_confirmation() {
                decisions.push(Decision::ApproveForSession);
                if self.config.is_some()
                    && request.action().kind() != &ash_protocol::ActionKind::NetworkRequest
                {
                    decisions.push(Decision::ApproveAndSaveRule);
                }
            }
        }
        decisions
    }

    fn record_approval_async<'a>(
        &'a self,
        context: &'a core_api::ActionPolicyContext<'a>,
        request: &'a ActionReviewRequest,
        decision: ash_protocol::ActionApprovalDecision,
    ) -> core_api::PolicyFuture<'a, core_api::ApprovalRecordEffect> {
        Box::pin(async move {
            use ash_protocol::ActionApprovalDecision as Decision;
            if !self.approval_decisions(request).contains(&decision) {
                return Err(CoreError::Policy(
                    "approval decision is no longer available".into(),
                ));
            }
            match decision {
                Decision::ApproveForSession
                | Decision::ApproveFileWriteForSession
                | Decision::ApproveCommandPrefixForSession => {
                    let approval = match decision {
                        Decision::ApproveForSession => self.exact_session_approval(request),
                        Decision::ApproveFileWriteForSession => {
                            self.file_session_approval(request).ok_or_else(|| {
                                CoreError::Policy(
                                    "a file approval requires one reviewed target".into(),
                                )
                            })?
                        }
                        Decision::ApproveCommandPrefixForSession => {
                            let Some(shell) = request.shell() else {
                                return Err(CoreError::Policy(
                                    "command prefix requires shell review".into(),
                                ));
                            };
                            let [prefix] = shell.session_prefixes.as_slice() else {
                                return Err(CoreError::Policy(
                                    "command prefix requires one reviewed command".into(),
                                ));
                            };
                            self.command_prefix_approval(shell, prefix, &self.revision())
                        }
                        _ => unreachable!("matched a reusable approval decision"),
                    };
                    self.runtime
                        .as_ref()
                        .and_then(|context| context.runtime.upgrade())
                        .ok_or_else(|| {
                            CoreError::Policy("session permissions are unavailable".into())
                        })?
                        .read()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .dir_grants
                        .remember_approval(context.session.clone(), approval)
                        .map_err(CoreError::Policy)?;
                    Ok(core_api::ApprovalRecordEffect::Recorded)
                }
                Decision::ApproveAndSaveRule => {
                    let store = self.config.as_ref().ok_or_else(|| {
                        CoreError::Policy("permission rule persistence is unavailable".into())
                    })?;
                    let digest = request.action().digest().as_str();
                    let source = serde_json::to_value(request.provenance().source())
                        .map_err(|error| CoreError::Policy(error.to_string()))?;
                    let snapshot = store
                        .read_snapshot_async()
                        .await
                        .map_err(|error| CoreError::Policy(error.to_string()))?;
                    store
                        .apply_async(ash_config::ConfigCommandRequest {
                            command_id: ash_protocol::CommandId::new(format!(
                                "approve-rule:{}:{digest}:{}",
                                context.turn,
                                snapshot.revision.get()
                            ))
                            .map_err(|error| CoreError::Policy(error.to_string()))?,
                            expected_revision: snapshot.revision,
                            command: ash_config::UserConfigCommand::UpsertExecPolicyRule {
                                rule: ash_execpolicy::ExecPolicyRule::new(
                                    ash_execpolicy::ExecPolicyRuleId::new(format!(
                                        "approved-action:{digest}"
                                    )),
                                    ash_execpolicy::ExecPolicySelector::all([
                                        ash_execpolicy::ExecPolicySelector::ActionDigest {
                                            digest: digest.into(),
                                        },
                                        ash_execpolicy::ExecPolicySelector::source(
                                            source.as_str().map(str::to_owned),
                                            Some(request.provenance().source_id().into()),
                                        ),
                                    ]),
                                    ash_execpolicy::ExecPolicyEffect::AllowUnsandboxed,
                                ),
                            },
                        })
                        .await
                        .map_err(|error| {
                            CoreError::Policy(format!("cannot save approved action: {error:?}"))
                        })?;
                    Ok(core_api::ApprovalRecordEffect::PolicyChanged)
                }
                Decision::ApproveOnce | Decision::Decline => {
                    Ok(core_api::ApprovalRecordEffect::Recorded)
                }
            }
        })
    }

    fn validate_execution_async<'a>(
        &'a self,
        context: &'a core_api::ActionPolicyContext<'_>,
        request: &'a ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ()> {
        Box::pin(async move {
            core_api::run_sync_callback(|| {
                self.validate_checkout(context, request, authority.clone())?;
                self.validate_limits(request, authority.clone())
            })?;
            self.owner
                .validate_execution_async(context, request, authority, cancellation)
                .await
        })
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            let decision = self.decide_owned(context, request, cancellation).await?;
            let Some(context) = context else {
                return Ok(decision);
            };

            if matches!(
                decision,
                ExecutionDecision::Block(_) | ExecutionDecision::ReviseAction(_)
            ) {
                return Ok(decision);
            }
            match self.checkout_decision(context, request)? {
                Some(result @ ExecutionDecision::Block(_)) => return Ok(result),
                Some(result @ ExecutionDecision::AskUser(_)) => {
                    return if self.approval_available(request)? {
                        Ok(result)
                    } else {
                        Ok(ExecutionDecision::Block(
                            ash_action_policy::BlockReason::DeterministicRule {
                                source: None,
                                reason: "approval prompts are disabled for this operation".into(),
                            },
                        ))
                    };
                }
                Some(result @ ExecutionDecision::RunSandboxed(_))
                    if matches!(
                        decision,
                        ExecutionDecision::RunUnsandboxed { .. }
                            | ExecutionDecision::RunExecPolicyGranted(_)
                    ) =>
                {
                    return Ok(result);
                }
                _ => {}
            }
            if !matches!(decision, ExecutionDecision::AskUser(_)) {
                return Ok(decision);
            }
            if ash_action_policy::decide_exec_policy(&self.rules()?, request)
                .map_err(|error| CoreError::Policy(error.to_string()))?
                .is_some()
            {
                return Ok(decision);
            }
            if let Some(runtime) = self
                .runtime
                .as_ref()
                .and_then(|context| context.runtime.upgrade())
            {
                let exact = (!request.requires_manual_confirmation())
                    .then(|| self.exact_session_approval(request));
                let file = self.file_session_approval(request);
                let revision = self.revision();
                let runtime = runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let grants = &runtime.dir_grants;
                if matches!(request.phase(), ash_protocol::ActionReviewPhase::Initial)
                    && let ash_action_policy::SandboxCompatibility::Supported(sandbox) =
                        request.sandbox()
                    && let Some(shell) = request.shell()
                    && !shell.session_prefixes.is_empty()
                    && shell.session_prefixes.iter().all(|prefix| {
                        grants.has_approval(
                            context.session,
                            &self.command_prefix_approval(shell, prefix, &revision),
                        )
                    })
                {
                    return Ok(ExecutionDecision::RunSandboxed(*sandbox));
                }
                let exact =
                    exact.is_some_and(|approval| grants.has_approval(context.session, &approval));
                let file =
                    file.is_some_and(|approval| grants.has_approval(context.session, &approval));
                if exact || file {
                    return Ok(ExecutionDecision::RunUnsandboxed {
                        grant_id: ash_action_policy::GrantId::new(if file {
                            "approved-session-file-write"
                        } else {
                            "approved-session-action"
                        }),
                    });
                }
            }
            if let Some(target) = request.action().network_target()
                && request.action().kind() == &ash_protocol::ActionKind::NetworkRequest
                && matches!(
                    request.provenance().source_id(),
                    "shell-command" | "shell-session"
                )
                && let Some(runtime) = self
                    .runtime
                    .as_ref()
                    .and_then(|context| context.runtime.upgrade())
            {
                let environment = self
                    .environment
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let requirements = &environment
                    .tools
                    .requirements
                    .as_ref()
                    .map_err(|error| CoreError::Policy(error.to_string()))?
                    .values;
                let profile = environment
                    .tools
                    .profile()
                    .map_err(|error| CoreError::Policy(error.to_string()))?;
                if requirements.maximum_network == Some(ash_config::CommandNetworkAccess::Denied)
                    || profile.scope == ash_config::PermissionProfileScope::AllOperations
                        && profile.network == ash_config::CommandNetworkAccess::Denied
                {
                    return Ok(ExecutionDecision::Block(
                        ash_action_policy::BlockReason::DeterministicRule {
                            source: None,
                            reason: "network access exceeds the configured permission ceiling"
                                .into(),
                        },
                    ));
                }
                if runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .dir_grants
                    .requested_network(context.session, context.thread, context.turn, target.host())
                {
                    return Ok(ExecutionDecision::RunUnsandboxed {
                        grant_id: ash_action_policy::GrantId::new("requested-network-permission"),
                    });
                }
            }
            if request.requires_manual_confirmation() {
                return Ok(decision);
            }
            self.owner
                .decide_async(Some(context), request, cancellation)
                .await
        })
    }

    fn review_approval_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
        execution: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        self.owner
            .review_approval_async(request, cancellation, execution)
    }
}

#[cfg(test)]
#[path = "execution_policy_tests.rs"]
mod tests;
