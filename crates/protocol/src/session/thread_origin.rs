//! How a Thread entered a session, including roots, forks, and delegated children.

use crate::DelegationId;
use crate::ThreadId;
use crate::TurnId;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

/// Placement of a side question in clients that render its source conversation.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SideChatPresentation {
    SideBySide,
    Inline,
}

/// How a Thread entered a product Session.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ThreadOrigin {
    #[default]
    Root,
    /// A fresh execution replacing an archived branch while retaining its Agent identity.
    Replacement {
        source_thread_id: ThreadId,
        #[ts(type = "number")]
        source_sequence: u64,
    },
    Fork {
        parent_thread_id: ThreadId,
        #[ts(type = "number")]
        parent_sequence: u64,
    },
    /// A selected Team member uses the source context in a separate branch of the same Session.
    TeamMember {
        parent_thread_id: ThreadId,
        #[ts(type = "number")]
        parent_sequence: u64,
    },
    /// A separate Session and Agent using the same immutable source history and code checkpoint.
    Comparison {
        parent_thread_id: ThreadId,
        #[ts(type = "number")]
        parent_sequence: u64,
    },
    /// A user side question, with a visible source and an immutable inherited context.
    SideChat {
        parent_thread_id: ThreadId,
        #[ts(type = "number")]
        parent_sequence: u64,
        source_turn_id: TurnId,
        context_thread_id: ThreadId,
        #[ts(type = "number")]
        context_sequence: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        presentation: Option<SideChatPresentation>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        selection: Option<String>,
    },
    Rewind {
        parent_thread_id: ThreadId,
        before_turn_id: TurnId,
    },
    Message {
        parent_thread_id: ThreadId,
        #[ts(type = "number")]
        parent_sequence: u64,
        item_id: crate::ItemId,
        boundary: crate::MessageBoundary,
        workspace: crate::WorkspaceCheckpoint,
    },
    AgentSpawn {
        parent_thread_id: ThreadId,
        #[ts(type = "number")]
        parent_sequence: u64,
        delegation_id: DelegationId,
    },
}

impl ThreadOrigin {
    /// Source of a follow-up displayed in the parent transcript.
    pub fn inline_follow_up_source(&self) -> Option<(&ThreadId, &TurnId)> {
        match self {
            Self::SideChat {
                parent_thread_id,
                source_turn_id,
                presentation: Some(SideChatPresentation::Inline),
                ..
            } => Some((parent_thread_id, source_turn_id)),
            _ => None,
        }
    }

    pub fn is_root(&self) -> bool {
        matches!(self, Self::Root)
    }
}
