//! App Server exposure of the shared collaboration room contract.
//!
//! Room DTOs are owned by `ash-collab-contract` so the process-local App
//! Server and the durable remote host use one transport-neutral vocabulary.

use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

pub use collaboration::RoomOpenParams;
pub use collaboration::RoomOpenResult;
pub use collaboration::RoomPresence;
pub use collaboration::RoomPresenceParams;
pub use collaboration::RoomPresenceReadParams;
pub use collaboration::RoomPresenceSnapshot;
pub use collaboration::RoomSnapshot;
pub use collaboration::RoomSubmitParams;
pub use collaboration::RoomSubmitResult;
pub use collaboration::RoomUpdate;

pub use collaboration::channels::*;

pub use collaboration::RoomStatus;
pub use collaboration::RoomStatusParams;

/// Summarization request for a local solo meeting transcript that is not stored on a collaboration server.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalMeetingSummaryParams {
    pub operation_id: String,
    pub expected_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub options: Option<MeetingMinutesOptions>,
    pub segments: Vec<MeetingSegment>,
}

/// Private question request for a local solo meeting transcript.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalMeetingQuestionParams {
    pub operation_id: String,
    pub question: String,
    pub segments: Vec<MeetingSegment>,
}
