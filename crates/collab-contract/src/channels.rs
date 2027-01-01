//! Durable human collaboration spaces. Membership covers the entire channel tree.
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ChannelRole {
    Owner,
    Editor,
    Viewer,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Channel {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub parent_id: Option<String>,
    pub name: String,
    /// Absent for channels shared with the entire space.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub member_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub bots: Option<Vec<String>>,
    /// A direct conversation has two fixed participants. A sole remaining member can still read its history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub direct: Option<bool>,
    /// Reader-specific summary. Populated after access filtering, never stored in the space.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub latest: Option<ChannelMessage>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelMember {
    pub id: String,
    pub name: String,
    pub role: ChannelRole,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelSnapshot {
    pub id: String,
    pub name: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub member_id: String,
    pub channels: Vec<Channel>,
    pub members: Vec<ChannelMember>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChannelChange {
    Create {
        name: String,
        #[serde(default)]
        parent_id: Option<String>,
    },
    StartDirect {
        member_id: String,
    },
    StartDiscussion {
        name: String,
        member_ids: Vec<String>,
        bots: Vec<String>,
    },
    SetParticipants {
        channel_id: String,
        member_ids: Option<Vec<String>>,
        bots: Vec<String>,
    },
    Rename {
        channel_id: String,
        name: String,
    },
    Remove {
        channel_id: String,
    },
    SetRole {
        member_id: String,
        role: ChannelRole,
    },
    RemoveMember {
        member_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelEditParams {
    pub space_id: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub change: ChannelChange,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelInviteParams {
    pub space_id: String,
    #[ts(type = "number")]
    pub revision: u64,
    pub name: String,
    pub role: ChannelRole,
}

// Credentials intentionally omit Debug. They are returned only for explicit invitation or backup requests.
#[derive(Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelInvitation {
    pub server_url: String,
    pub credential: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelConnection {
    pub server_url: String,
    pub snapshot: ChannelSnapshot,
}

#[derive(Deserialize, JsonSchema, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChannelConnectParams {
    Join {
        server_url: String,
        credential: String,
    },
    Create {
        server_url: String,
        administrator: String,
        name: String,
        member_name: String,
    },
}

/// Remote bootstrap input: the client retains the owner credential to recover a lost response.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelCreate {
    pub name: String,
    pub member_name: String,
    pub credential: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelInvite {
    pub params: ChannelInviteParams,
    pub credential: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelResourceParams {
    pub space_id: String,
    pub channel_id: String,
}

/// A member-scoped resource credential. Never put it in a URL or a persisted editor input.
#[derive(Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelResourceAccess {
    pub server_url: String,
    pub resource_id: String,
    pub credential: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelMessagesParams {
    pub server_url: String,
    pub space_id: String,
    pub channel_id: String,
    pub member_id: String,
    pub action: ChannelMessageAction,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChannelMessageAction {
    Latest,
    Before {
        #[ts(type = "number")]
        sequence: u64,
    },
    After {
        #[ts(type = "number")]
        sequence: u64,
    },
    Send {
        request_id: String,
        text: String,
        bot: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelMessage {
    #[ts(type = "number")]
    pub sequence: u64,
    pub member_id: String,
    pub author: String,
    pub bot: Option<String>,
    pub text: String,
    #[ts(type = "number")]
    pub timestamp: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelMessagePage {
    pub messages: Vec<ChannelMessage>,
    pub has_more: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingPermission {
    Transcription,
    Minutes,
    Questions,
    Sharing,
}

/// Room policy survives individual meetings and host changes.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingPermissions {
    pub revision: u32,
    pub transcription: bool,
    pub minutes: bool,
    pub questions: bool,
    pub sharing: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingPurpose {
    Minutes,
    Question,
    ShareMinutes,
    ShareAnswer,
}

/// Meeting controls target a meeting ID. Policy changes target the room revision.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum MeetingAction {
    SetPermission {
        permission: MeetingPermission,
        enabled: bool,
        expected_revision: u32,
    },
    Read {
        meeting_id: Option<String>,
        #[ts(type = "number")]
        after: u64,
    },
    Start {
        operation_id: String,
        title: String,
    },
    Consent {
        meeting_id: String,
        accept: bool,
    },
    HostCandidates {
        meeting_id: String,
    },
    TransferHost {
        meeting_id: String,
        member_id: String,
        host_revision: u32,
    },
    TakeOver {
        meeting_id: String,
        host_revision: u32,
    },
    Pause {
        meeting_id: String,
    },
    Resume {
        meeting_id: String,
    },
    Stop {
        meeting_id: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingState {
    Waiting,
    Starting,
    Recording,
    Paused,
    Ended,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingParams {
    pub resource_id: String,
    pub action: MeetingAction,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingHistoryParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub purpose: Option<MeetingPurpose>,
    pub space_id: String,
    pub channel_id: String,
    pub server_url: String,
    pub meeting_id: Option<String>,
    #[ts(type = "number")]
    pub after: u64,
    #[ts(type = "number")]
    pub before: u64,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingSegment {
    #[ts(type = "number")]
    pub sequence: u64,
    pub member_id: String,
    pub speaker: String,
    #[ts(type = "number")]
    pub start_ms: u64,
    #[ts(type = "number")]
    pub end_ms: u64,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingInfo {
    pub id: String,
    #[ts(type = "number")]
    pub ordinal: u64,
    pub title: String,
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub host_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub host_revision: Option<u32>,
    #[ts(type = "number")]
    pub started_at: u64,
    #[ts(type = "number")]
    pub ended_at: u64,
    pub state: MeetingState,
    pub confirmed: bool,
    pub can_manage: bool,
    pub pending: u32,
    pub can_read: bool,
    pub failure: bool,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingPage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub permissions: Option<MeetingPermissions>,
    pub meetings: Vec<MeetingInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub host_candidates: Option<Vec<ChannelMember>>,
    pub segments: Vec<MeetingSegment>,
    pub has_more: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub minutes: Option<MeetingMinutes>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub gaps: Option<Vec<MeetingGap>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reader_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub assignments: Option<Vec<MeetingAssignment>>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingQuestionParams {
    pub server_url: String,
    pub space_id: String,
    pub channel_id: String,
    pub meeting_id: String,
    pub member_id: String,
    pub operation_id: String,
    pub question: String,
    #[ts(type = "number")]
    pub from_sequence: u64,
    #[ts(type = "number")]
    pub through_sequence: u64,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingAnswer {
    pub items: Vec<MeetingNote>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingAssignments {
    pub assignments: Vec<MeetingAssignment>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingAssignment {
    pub version: u32,
    pub item_index: u32,
    pub member_id: String,
    pub claim_id: String,
    pub started: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingAssignmentChange {
    Claim,
    Release,
    Start,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingAssignmentParams {
    pub server_url: String,
    pub space_id: String,
    pub channel_id: String,
    pub meeting_id: String,
    pub member_id: String,
    pub version: u32,
    pub item_index: u32,
    pub claim_id: String,
    pub change: MeetingAssignmentChange,
    pub operation_id: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingGap {
    #[ts(type = "number")]
    pub start_ms: u64,
    #[ts(type = "number")]
    pub end_ms: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingNoteKind {
    Summary,
    Decision,
    Action,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingNote {
    pub kind: MeetingNoteKind,
    pub text: String,
    #[ts(type = "number[]")]
    pub sources: Vec<u64>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingMinutes {
    pub version: u32,
    #[ts(type = "number")]
    pub created_at: u64,
    #[ts(type = "number")]
    pub from_sequence: u64,
    #[ts(type = "number")]
    pub through_sequence: u64,
    pub items: Vec<MeetingNote>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingMinutesLanguage {
    #[default]
    Auto,
    #[serde(rename = "zh-CN")]
    SimplifiedChinese,
    #[serde(rename = "en")]
    English,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum MeetingMinutesTemplate {
    #[default]
    Standard,
    Summary,
    Actions,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingMinutesOptions {
    pub language: MeetingMinutesLanguage,
    pub template: MeetingMinutesTemplate,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MeetingSummaryParams {
    pub server_url: String,
    pub space_id: String,
    pub channel_id: String,
    pub meeting_id: String,
    pub operation_id: String,
    pub expected_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub options: Option<MeetingMinutesOptions>,
    #[ts(type = "number")]
    pub from_sequence: u64,
    #[ts(type = "number")]
    pub through_sequence: u64,
}
