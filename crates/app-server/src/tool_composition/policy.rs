use std::collections::BTreeMap;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_tools::TOOL_SEARCH_TOOL_NAME;
use core_api::ActionPolicyService;
use core_api::CoreError;

use super::mcp_exposure::MCP_SEARCH_TOOLS_NAME;
use super::mcp_exposure::decide_mcp_catalog_search;
use super::search::decide_tool_search;

pub(super) struct ToolPolicyRouter {
    pub(super) environment: Option<Arc<dyn ActionPolicyService>>,
    pub(super) dynamic: Option<Arc<dyn ActionPolicyService>>,
    pub(super) extension: Option<Arc<dyn ActionPolicyService>>,
    pub(super) host: BTreeMap<String, Arc<dyn ActionPolicyService>>,
    pub(super) application: Option<Arc<dyn ActionPolicyService>>,
    pub(super) local: Option<Arc<dyn ActionPolicyService>>,
    pub(super) mcp: Option<Arc<dyn ActionPolicyService>>,
    pub(super) search_enabled: bool,
}

impl ToolPolicyRouter {
    fn owner(
        &self,
        request: &ActionReviewRequest,
    ) -> Result<&Arc<dyn ActionPolicyService>, CoreError> {
        let revision = request.action_policy_revision().as_str();
        match request.provenance().source() {
            ActionSource::DynamicTool => self.dynamic.as_ref(),
            ActionSource::Plugin => self.extension.as_ref(),
            ActionSource::BuiltInTool
                if request.action_policy_revision().as_str() == "ash-app-tools-v1" =>
            {
                self.application.as_ref()
            }
            ActionSource::BuiltInTool
                if self.host.contains_key(revision)
                    || revision == crate::browser_tool::BROWSER_POLICY_REVISION =>
            {
                self.host.get(revision)
            }
            ActionSource::BuiltInTool if request.provenance().source_id() == "environment" => {
                self.environment.as_ref()
            }
            ActionSource::BuiltInTool => self.local.as_ref(),
            ActionSource::McpServer => self.mcp.as_ref(),
            // Configured hook commands retain user provenance and use the local process policy.
            ActionSource::User
                if ash_config::HookId::new(request.provenance().source_id()).is_ok() =>
            {
                self.local.as_ref()
            }
            _ => None,
        }
        .ok_or_else(|| {
            CoreError::Policy("no policy owns the prepared tool action provenance".into())
        })
    }

    fn policies(&self) -> impl Iterator<Item = &Arc<dyn ActionPolicyService>> {
        [&self.environment, &self.dynamic, &self.extension]
            .into_iter()
            .flatten()
            .chain(self.host.values())
            .chain(
                [&self.application, &self.local, &self.mcp]
                    .into_iter()
                    .flatten(),
            )
    }
}

impl ActionPolicyService for ToolPolicyRouter {
    fn check_approval_mode(&self, mode: ash_protocol::ApprovalMode) -> Result<(), CoreError> {
        for policy in self.policies() {
            policy.check_approval_mode(mode)?;
        }
        Ok(())
    }

    fn permission_context<'a>(
        &'a self,
        session: &'a ash_protocol::SessionId,
        thread: &'a ash_protocol::ThreadId,
    ) -> core_api::PolicyFuture<'a, Vec<ash_protocol::ReviewEvidence>> {
        Box::pin(async move {
            let mut evidence = Vec::new();
            for policy in self.policies() {
                evidence.extend(policy.permission_context(session, thread).await?);
            }
            Ok(evidence)
        })
    }

    fn revision_for(&self, provenance: &ActionProvenance) -> String {
        if ((provenance.source() == &ActionSource::User
            && ash_config::HookId::new(provenance.source_id()).is_ok())
            || (provenance.source() == &ActionSource::BuiltInTool
                && ash_protocol::BuiltinHook::ALL
                    .iter()
                    .any(|hook| hook.hook_id() == provenance.source_id())))
            && let Some(policy) = &self.local
        {
            return policy.revision_for(provenance);
        }
        self.revision()
    }

    fn revision(&self) -> String {
        format!(
            "composite-policy-v1:application={}:environment={}:dynamic={}:extension={}:host={}:local={}:mcp={}:tool-search={}",
            self.application
                .as_ref()
                .map_or_else(|| "none".into(), |policy| policy.revision()),
            self.environment
                .as_ref()
                .map_or_else(|| "none".into(), |policy| policy.revision()),
            self.dynamic
                .as_ref()
                .map_or_else(|| "none".into(), |policy| policy.revision()),
            self.extension
                .as_ref()
                .map_or_else(|| "none".into(), |policy| policy.revision()),
            // Browser ownership changes whenever a window connects or disconnects.
            // Track the built-in policy version independently of that availability.
            // The actual owner lookup still requires a live host for every action.
            self.host
                .keys()
                .map(String::as_str)
                .chain([crate::browser_tool::BROWSER_POLICY_REVISION])
                .collect::<std::collections::BTreeSet<_>>()
                .into_iter()
                .collect::<Vec<_>>()
                .join(","),
            self.local
                .as_ref()
                .map_or_else(|| "none".into(), |policy| policy.revision()),
            self.mcp
                .as_ref()
                .map_or_else(|| "none".into(), |policy| policy.revision()),
            if self.search_enabled {
                "enabled"
            } else {
                "disabled"
            }
        )
    }

    fn validate_execution_async<'a>(
        &'a self,
        context: &'a core_api::ActionPolicyContext<'_>,
        request: &'a ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ()> {
        Box::pin(async move {
            let source = request.provenance().source_id();
            if source == MCP_SEARCH_TOOLS_NAME
                || (self.search_enabled && source == TOOL_SEARCH_TOOL_NAME)
            {
                return Ok(());
            }
            self.owner(request)?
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
            if self.search_enabled && request.provenance().source_id() == TOOL_SEARCH_TOOL_NAME {
                return decide_tool_search(request, cancellation);
            }
            if request.provenance().source_id() == MCP_SEARCH_TOOLS_NAME {
                return decide_mcp_catalog_search(request, cancellation);
            }
            let policy = self.owner(request)?;
            policy.decide_async(context, request, cancellation).await
        })
    }
}
