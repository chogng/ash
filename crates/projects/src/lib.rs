//! Owns the durable project catalog and session membership. App Server resolves
//! these records into context and authorized session members. Execution consumes
//! those results independently of the catalog. Folder references never grant access.

mod command;
mod coordinator;
mod error;
mod project;
mod reducer;
mod sqlite;
mod store;
mod workflow_steps;
mod workflows;
pub use workflow_steps::{
    WorkflowObservation, WorkflowPublication, WorkflowRepair, WorkflowRepairAttempt, WorkflowStep,
};

#[cfg(test)]
mod project_store_tests;

pub use command::ProjectCommand;
pub use command::ProjectCommandRequest;
pub use coordinator::ProjectCommandDisposition;
pub use coordinator::ProjectCommandResult;
pub use coordinator::ProjectCoordinator;
pub use error::ProjectError;
pub use project::PROJECT_SCHEMA_VERSION;
pub use project::Project;
pub use project::ProjectMaterial;
pub use project::ProjectRoot;
pub use project::ProjectScope;
pub use project::ProjectStatus;
pub use sqlite::SqliteProjectStore;
pub use store::ProjectCommit;
pub use store::ProjectStore;
pub use store::ProjectStoreError;
pub use store::ProjectStoreOutcome;
pub use workflows::WorkflowCatalog;
pub use workflows::WorkflowError;

#[cfg(test)]
#[path = "project_tests.rs"]
mod tests;

pub use workflows::WorkflowActivity;
