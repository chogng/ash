use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_protocol::ActionApprovalDecision;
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
use ash_web_search_extension::read;
use ash_web_search_extension::search;
use core_api::ActionPolicyService;
use core_api::CoreError;
use url::Url;

const REVISION: &str = "public-web-read-v3";

pub(super) fn approved(decision: ActionApprovalDecision) -> bool {
    matches!(
        decision,
        ActionApprovalDecision::ApproveOnce
            | ActionApprovalDecision::ApproveForSession
            | ActionApprovalDecision::ApproveAndSaveRule
    )
}

pub(super) fn review(call: &ToolCall, destination: Option<&Url>) -> ActionReviewRequest {
    let summary = destination.map(|url| {
        let origin = url.origin().ascii_serialization();
        match call.name.as_str() {
            search::IMAGES
                if matches!(
                    url.domain(),
                    Some("commons.wikimedia.org" | "en.wikipedia.org")
                ) =>
            {
                format!("Send the image search query to {origin} without credentials")
            }
            search::IMAGES => {
                format!("Download a search result thumbnail from {origin} without credentials")
            }
            search::LITERATURE => {
                format!("Send the literature search query to {origin} without credentials")
            }
            _ => format!("Read a public page from {origin} without credentials"),
        }
    });
    build(call, destination.zip(summary))
}

pub(super) fn keyword_review(call: &ToolCall, endpoint: &Url) -> ActionReviewRequest {
    build(
        call,
        Some((
            endpoint,
            format!(
                "No title matches. Search the same terms as keywords on {} without credentials",
                endpoint.origin().ascii_serialization()
            ),
        )),
    )
}

pub(super) fn dns_review(call: &ToolCall, endpoint: &Url, host: &str) -> ActionReviewRequest {
    build(
        call,
        Some((
            endpoint,
            format!(
                "System DNS returned reserved addresses. Send only the hostname {host} to Cloudflare DNS (1.1.1.1) to resolve its public IPv4 addresses."
            ),
        )),
    )
}

fn build(call: &ToolCall, destination: Option<(&Url, String)>) -> ActionReviewRequest {
    let canonical = serde_json::to_vec(&(
        &call.name,
        &call.arguments,
        destination
            .as_ref()
            .map(|(url, summary)| (url.as_str(), summary)),
    ))
    .expect("serializable web read");
    let digest = ActionDigest::from_canonical_bytes(canonical);
    let action = if let Some((url, summary)) = destination {
        let origin = url.origin().ascii_serialization();
        ResolvedAction::new(
            digest,
            ActionKind::NetworkRequest,
            summary,
            CapabilitySet::new([Capability::new(CapabilityKind::Network, origin)]),
        )
        .with_network_target(
            url.scheme(),
            url.host_str().expect("validated web URL"),
            url.port_or_known_default(),
        )
    } else {
        ResolvedAction::new(
            digest,
            ActionKind::SystemOperation,
            "Read an existing page snapshot from this turn",
            CapabilitySet::default(),
        )
    };
    ActionReviewRequest::new(
        action,
        ActionProvenance::new(ActionSource::BuiltInTool, call.name.as_str()),
        SandboxCompatibility::NotApplicable {
            reason: "The host confines web reads to approved public destinations or this turn's snapshots".into(),
        },
        ActionPolicyRevision::new(REVISION),
    )
}

pub(super) struct Policy;

impl ActionPolicyService for Policy {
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
                .map_err(|s| CoreError::Cancelled(s.to_string()))?;
            let invalid = || CoreError::Policy("Invalid public web authority".into());
            let name = request.provenance().source_id();
            if request.action_policy_revision().as_str() != REVISION
                || request.provenance().source() != &ActionSource::BuiltInTool
                || !matches!(name, read::NAME | search::LITERATURE | search::IMAGES)
                || !matches!(request.phase(), ActionReviewPhase::Initial)
                || !matches!(
                    request.sandbox(),
                    SandboxCompatibility::NotApplicable { .. }
                )
            {
                return Err(invalid());
            }
            let action = request.action();
            let capabilities = action.required_capabilities();
            match (action.kind(), action.network_target()) {
                (ActionKind::SystemOperation, None)
                    if name == read::NAME && capabilities.is_empty() =>
                {
                    Ok(ExecutionDecision::RunUnsandboxed {
                        grant_id: GrantId::new("web-read-turn-snapshot"),
                    })
                }
                (ActionKind::NetworkRequest, Some(_))
                    if capabilities.iter().count() == 1
                        && capabilities.iter().all(|c| {
                            c.kind() == &CapabilityKind::Network && !c.scope().is_empty()
                        }) =>
                {
                    Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                        action.digest().clone(),
                        capabilities.clone(),
                        action.summary(),
                    )))
                }
                _ => Err(invalid()),
            }
        })
    }
}
