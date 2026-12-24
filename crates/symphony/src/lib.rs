//! Durable workflow scheduling. Core remains the sole conversation and execution owner.

pub mod project_catalog;
mod runtime;
mod store;
mod workflow;

pub use runtime::Executor;
pub use runtime::Runtime;
pub use runtime::now;
pub use store::BoardSnapshot;
pub use store::DispatchWorkspace;
pub use store::GitHubSubmission;
pub use store::IssueBatch;
pub use store::IssueFields;
pub use store::Job;
pub use store::Observation;
pub use store::PublishError;
pub use store::Review;
pub use store::Store;
pub use store::SyncCheckpoint;
pub use store::SyncError;
pub use store::SyncInput;
pub use store::retire_shared_project;
pub use workflow::Issue;
pub use workflow::Tracker;
pub use workflow::Workflow;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid workflow: {0}")]
    Invalid(String),
    #[error("workflow or session not found")]
    NotFound,
    #[error("workflow command conflicts with an earlier command")]
    Conflict,
    #[error("workflow storage: {0}")]
    Storage(#[from] sqlx::Error),
    #[error("workflow storage: {0}")]
    Open(String),
    #[error("workflow record: {0}")]
    Record(#[from] serde_json::Error),
    #[error("workflow storage lock poisoned")]
    LockPoisoned,
}
