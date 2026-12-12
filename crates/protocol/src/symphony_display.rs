//! Shared defaults for the issue view of a Symphony project.

use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyLayout {
    List,
    Board,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyGrouping {
    None,
    Status,
    Assignee,
    Creator,
    Priority,
    Project,
    Milestone,
    Label,
    Workflow,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyOrdering {
    Priority,
    Status,
    Title,
    Assignee,
    Created,
    Updated,
    DueDate,
    Identifier,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum SymphonyDisplayProperty {
    Id,
    Status,
    Assignee,
    Creator,
    Priority,
    Project,
    DueDate,
    Milestone,
    Labels,
    Links,
    TimeInStatus,
    Created,
    Updated,
    PullRequests,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymphonyDisplayOptions {
    pub layout: SymphonyLayout,
    pub columns: SymphonyGrouping,
    pub rows: SymphonyGrouping,
    pub ordering: SymphonyOrdering,
    pub reverse_columns: bool,
    pub reverse_ordering: bool,
    pub completed_by_recency: bool,
    pub show_sub_issues: bool,
    pub show_empty_columns: bool,
    pub properties: Vec<SymphonyDisplayProperty>,
}
