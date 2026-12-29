//! Read-only session snapshots and activity summaries derived from grouped Threads.
//! Sessions have no separate event stream or state reducer.

use crate::ModelUsageSummary;
use crate::SessionId;
use crate::ThreadId;
use crate::ThreadStatus;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use std::path::PathBuf;
use ts_rs::TS;

mod runtime;
mod status;
mod summary;
mod thread_origin;

pub use runtime::SessionRuntimeRequest;
pub use runtime::SessionRuntimeResult;

pub use status::SessionStatus;
pub use summary::SessionManagerActivity;
pub use summary::SessionManagerInfo;
pub use summary::SessionManagerStatus;
pub use summary::SessionReadyResult;
pub use thread_origin::{SideChatPresentation, ThreadOrigin};

/// A read-only view of Threads grouped by their shared `session_id`.
///
/// Session has no independent event stream, sequence, or mutable runtime state. Thread remains the
/// persistence, ordering, and execution boundary.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub session_id: SessionId,
    /// Access boundary, independent of the active workbench mode.
    pub access: SessionAccess,
    pub title: String,
    pub status: SessionStatus,
    /// How this Session was created, when it has a non-interactive source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<SessionSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub execution_target: Option<SessionExecutionTarget>,
    /// Current model selected on the Session root Thread; child and fork models are excluded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub model: Option<crate::ModelRef>,
    #[serde(default)]
    pub manager: SessionManagerInfo,
    pub threads: Vec<SessionThread>,
}

/// Cursor for descending Session catalog order. The identity resolves timestamp ties.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionCatalogCursor {
    #[ts(type = "number")]
    pub status_changed_at_unix_ms: u64,
    pub session_id: SessionId,
}

impl From<&Session> for SessionCatalogCursor {
    fn from(session: &Session) -> Self {
        Self {
            status_changed_at_unix_ms: session.manager.status_changed_at_unix_ms,
            session_id: session.session_id.clone(),
        }
    }
}

/// Profile sessions stay private to the profile. Workspace sessions are also available to workspace clients.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SessionAccess {
    Profile,
    Workspace,
}

/// Durable provenance for Sessions created outside the interactive workflow.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SessionSource {
    Automation,
}

impl SessionSource {
    /// Recovers provenance from the deterministic ID issued for automation-created Sessions.
    /// The exact namespace and digest length distinguish it from ordinary creation IDs.
    pub fn from_session_id(session_id: &SessionId) -> Option<Self> {
        Self::is_automation_creation_command(session_id.as_str().strip_prefix("thread:")?)
            .then_some(Self::Automation)
    }

    /// Whether a creation command occupies the namespace reserved for automation runs.
    pub fn is_automation_creation_command(command_id: &str) -> bool {
        command_id
            .strip_prefix("automation-session-sha256-")
            .is_some_and(|digest| {
                digest.len() == 64
                    && digest
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
            })
    }
}

/// The execution authority selected for a Session, independent of the editor's open Workspace.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionExecutionTarget {
    Local {
        root: PathBuf,
    },
    Ssh {
        host: String,
        root: String,
    },
    /// A product-admitted optional runtime owns provisioning; the gateway owns the route.
    Provider {
        provider_id: String,
        workspace: PathBuf,
        root: String,
    },
}

/// One Thread grouped into a Session tree by `session_id`.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThread {
    pub thread_id: ThreadId,
    pub title: String,
    /// Origin details for placing inline follow-ups and grouping revisions with their source.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub origin: Option<ThreadOrigin>,
    /// Latest saved conversation recap on this branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub recap: Option<String>,
    #[ts(type = "number")]
    pub created_at_unix_ms: u64,
    /// Latest Turn activity or Thread creation. Renaming, configuration and archive do not advance it.
    /// Absent only in older catalog rows, which Core repairs from durable history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable, type = "number")]
    pub last_activity_at_unix_ms: Option<u64>,
    /// Sum of durations for terminal Turns that started in this Thread.
    #[serde(default)]
    #[ts(type = "number")]
    pub completed_turn_duration_ms: u64,
    /// Start time of the current non-terminal Turn, when it has begun running.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable, type = "number")]
    pub active_turn_started_at_unix_ms: Option<u64>,
    /// Provider-reported token usage accumulated by this execution branch.
    #[serde(default)]
    pub usage: ModelUsageSummary,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub parent_thread_id: Option<ThreadId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub forked_from_id: Option<ThreadId>,
    pub status: ThreadStatus,
    /// Coarse management facts from the owning Thread catalog; absent in older stored metadata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub manager: Option<SessionManagerInfo>,
}
