//! Reviews the authority to dispatch a desktop operation. Window selection stays in the broker.

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionReviewPhase;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ToolCall;
use core_api::ActionPolicyService;
use core_api::CoreError;
use serde_json::json;

use super::spec::Tool;

const REVISION: &str = "desktop-computer-use-window-grant-v1";

fn capability() -> CapabilitySet {
    CapabilitySet::new([Capability::new(
        CapabilityKind::UserInterface,
        "selected-windows-desktop-window",
    )])
}

pub(super) fn review(call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
    let canonical = serde_json::to_vec(&json!([call.name, call.arguments]))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
    Ok(ActionReviewRequest::new(
        ResolvedAction::new(
            ActionDigest::from_canonical_bytes(canonical),
            ActionKind::SystemOperation,
            "operate the selected Windows app window",
            capability(),
        ),
        ActionProvenance::new(ActionSource::BuiltInTool, call.name.to_string()),
        SandboxCompatibility::NotApplicable {
            reason: "the Windows provider binds an exact window before access".into(),
        },
        ActionPolicyRevision::new(REVISION),
    ))
}

pub(super) struct ComputerUsePolicy;

impl ActionPolicyService for ComputerUsePolicy {
    fn revision(&self) -> String {
        REVISION.into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            let name = request.provenance().source_id();
            if request.action_policy_revision().as_str() != REVISION
                || request.provenance().source() != &ActionSource::BuiltInTool
                || Tool::from_name(name).is_none()
                || request.action().kind() != &ActionKind::SystemOperation
                || request.action().required_capabilities() != &capability()
                || !matches!(request.phase(), ActionReviewPhase::Initial)
                || !matches!(
                    request.sandbox(),
                    SandboxCompatibility::NotApplicable { .. }
                )
            {
                return Err(CoreError::Policy(
                    "Computer Use action does not match its registered authority".into(),
                ));
            }
            // Authority to dispatch is distinct from the user-selected window grant. The provider
            // cannot observe or modify any UI until the originating client answers the selection.
            Ok(ExecutionDecision::RunUnsandboxed {
                grant_id: GrantId::new(format!("ash-computer-use:{name}")),
            })
        })
    }
}
