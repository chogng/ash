use crate::NetworkDecision;
use crate::NetworkDecisionSource;
use crate::NetworkPolicyDecision;
use crate::NetworkRequest;
use std::io;
use std::sync::mpsc::SyncSender;
use std::time::SystemTime;

/// One final policy result. It never contains a request path, headers or a host error string.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NetworkPolicyAuditEvent {
    pub timestamp: SystemTime,
    pub request: NetworkRequest,
    pub source: NetworkDecisionSource,
    pub decision: NetworkDecision,
}

/// Best-effort delivery. Enforcement never waits on a full or disconnected audit channel.
pub type NetworkPolicyAuditObserver = SyncSender<NetworkPolicyAuditEvent>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BlockReason {
    Denied,
    NotAllowed,
    NotAllowedLocal,
    MethodNotAllowed,
    MitmRequired,
    PolicyDenied,
    UnixSocketUnsupported,
    UpstreamRestricted,
}

impl BlockReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Denied => "denied",
            Self::NotAllowed => "not_allowed",
            Self::NotAllowedLocal => "not_allowed_local",
            Self::MethodNotAllowed => "method_not_allowed",
            Self::MitmRequired => "mitm_required",
            Self::PolicyDenied => "policy_denied",
            Self::UnixSocketUnsupported => "unix_socket_unsupported",
            Self::UpstreamRestricted => "upstream_restricted",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Block {
    pub(crate) reason: BlockReason,
    pub(crate) decision: NetworkPolicyDecision,
    pub(crate) source: NetworkDecisionSource,
}

impl From<BlockReason> for Block {
    fn from(reason: BlockReason) -> Self {
        let source = match reason {
            BlockReason::Denied | BlockReason::NotAllowed | BlockReason::NotAllowedLocal => {
                NetworkDecisionSource::BaselinePolicy
            }
            BlockReason::MethodNotAllowed | BlockReason::MitmRequired => {
                NetworkDecisionSource::ModeGuard
            }
            BlockReason::UnixSocketUnsupported | BlockReason::UpstreamRestricted => {
                NetworkDecisionSource::ProxyState
            }
            BlockReason::PolicyDenied => NetworkDecisionSource::Decider,
        };
        Self {
            reason,
            source,
            decision: NetworkPolicyDecision::Deny,
        }
    }
}

#[derive(Debug)]
pub(crate) enum ConnectError {
    Blocked(Block),
    Upstream(io::Error),
}

impl From<io::Error> for ConnectError {
    fn from(error: io::Error) -> Self {
        Self::Upstream(error)
    }
}

impl From<Block> for ConnectError {
    fn from(block: Block) -> Self {
        Self::Blocked(block)
    }
}
