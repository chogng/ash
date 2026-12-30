use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_core::ToolInteractionService;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use futures::FutureExt as _;
use network_proxy::NetworkDecision;
use network_proxy::NetworkDecisionFuture;
use network_proxy::NetworkPolicy;
use network_proxy::NetworkPolicyHandle;
use network_proxy::NetworkRequest;
use std::sync::Arc;

/// Binds the proxy's observed destination to the running Tool and Core's approval authority.
pub(crate) fn for_execution(
    parent: ActionReviewRequest,
    interactions: Arc<dyn ToolInteractionService>,
) -> NetworkPolicyHandle {
    NetworkPolicyHandle::new(ExecutionNetworkPolicy::new(parent, interactions))
}

pub(crate) struct ExecutionNetworkPolicy {
    parent: ActionReviewRequest,
    interactions: Arc<dyn ToolInteractionService>,
}

impl ExecutionNetworkPolicy {
    pub(crate) fn new(
        parent: ActionReviewRequest,
        interactions: Arc<dyn ToolInteractionService>,
    ) -> Self {
        Self {
            parent,
            interactions,
        }
    }

    fn decision(result: Result<ActionApprovalDecision, core_api::CoreError>) -> NetworkDecision {
        match result {
            Ok(
                ActionApprovalDecision::ApproveOnce
                | ActionApprovalDecision::ApproveForSession
                | ActionApprovalDecision::ApproveAndSaveRule,
            ) => NetworkDecision::Allow,
            Ok(
                ActionApprovalDecision::Decline
                | ActionApprovalDecision::ApproveFileWriteForSession
                | ActionApprovalDecision::ApproveCommandPrefixForSession,
            ) => NetworkDecision::Deny("network request denied by policy or user".into()),
            Err(error) => NetworkDecision::Deny(error.to_string()),
        }
    }

    fn review(&self, target: NetworkRequest) -> ActionReviewRequest {
        let canonical = serde_json::to_vec(&serde_json::json!({
            "parent": self.parent.action().digest().as_str(), "protocol": target.protocol().as_str(),
            "host": target.host(), "port": target.port(), "method": target.method(),
        }))
        .expect("network request contains serializable primitives");
        ActionReviewRequest::new(
            ResolvedAction::new(ActionDigest::from_canonical_bytes(canonical), ActionKind::NetworkRequest,
                format!("{} connection to {}", target.protocol().as_str(), target.authority()),
                CapabilitySet::new([Capability::new(CapabilityKind::Network,
                    format!("{}://{}", target.protocol().as_str(), target.authority()))]))
                .with_network_target(target.protocol().as_str(), target.host(), Some(target.port())),
            self.parent.provenance().clone(),
            SandboxCompatibility::NotApplicable { reason: "the host enforces this exact network request independently of process containment".into() },
            self.parent.action_policy_revision().clone(),
        )
    }
}

impl NetworkPolicy for ExecutionNetworkPolicy {
    fn decide(
        &self,
        target: NetworkRequest,
        cancellation: CancellationToken,
    ) -> NetworkDecisionFuture<'_> {
        self.decide_request(target, cancellation, true)
    }
}

impl ExecutionNetworkPolicy {
    pub(crate) fn decide_request(
        &self,
        target: NetworkRequest,
        cancellation: CancellationToken,
        interactive: bool,
    ) -> NetworkDecisionFuture<'_> {
        let review = self.review(target);
        Box::pin(async move {
            // Keep approval tied to this request. A panicking provider still fails closed.
            let approval = std::panic::AssertUnwindSafe(async {
                if interactive {
                    self.interactions
                        .approve_network_async(&review, &cancellation)
                        .await
                } else {
                    self.interactions
                        .check_network_async(&review, &cancellation)
                        .await
                }
            });
            match approval.catch_unwind().await {
                Ok(result) => Self::decision(result),
                Err(_) => NetworkDecision::Deny("network approval authority stopped".into()),
            }
        })
    }
}
