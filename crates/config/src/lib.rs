//! Durable user configuration authority and its resolved runtime snapshot.
//!
//! This crate owns ordinary, non-secret user configuration. It does not own credential values,
//! Plugin packages, MCP connections, or any live runtime state.

mod issues;
pub use issues::IssueConfig;
mod codebase;
mod message_board;
pub use message_board::MessageBoardCleanupConfig;
pub use message_board::MessageBoardConfig;
mod command;
mod commit_messages;
mod dir_config;
mod directory_grants;
mod document;
mod document_migration;
mod exec_policy;
mod git;
mod hooks;
mod language_servers;
mod mcp;
mod mutation;
mod permission_requirements;
mod permission_source;
mod permissions;
pub use permission_requirements::PermissionRequirements;
pub use permission_source::ManagedPermissions;
pub use permission_source::load_system_permission_requirements;
mod plugins;
pub use permissions::ApprovalPromptControls;
pub use permissions::HostReadAccess;
pub use permissions::PermissionProfileConfig;
pub use permissions::PermissionProfileScope;
pub use permissions::PermissionsConfig;
pub use permissions::ResolvedPermissionProfile;
mod resolution;
mod skills;
mod store;
mod store_file;
mod store_monitor;
mod store_schema;
mod tool_search;
mod worktrees;
pub use worktrees::WorktreePreferences;

pub use ash_file_access::DirId;
pub use ash_protocol::{ModelRef, SkillId, SkillName, SkillSourceId, ToolMode};
pub use codebase::{CodebaseAutomaticContext, CodebaseConfig, CodebaseModelSelection};
pub use command::{
    ConfigCommandDisposition, ConfigCommandError, ConfigCommandRequest, ConfigCommandResult,
    PreferencesUpdate, UserConfigCommand,
};
pub use commit_messages::{CommitMessageConfig, CommitMessageEgressGrant};
pub use dir_config::{
    DirAgentConfig, DirConfigDocument, DirConfigIntent, DirConfigRevision, DirConfigScope,
    DirConfigStore, DirMcpConfig, DirMcpServerConfig, DirSkillsConfig,
};
pub use directory_grants::DirectoryGrantsConfig;
pub use document::ActivityTitleConfig;
pub use document::ActivityTitleMode;
pub use document::ActivityTitleProvider;
pub use document::CommandFileAccess;
pub use document::CommandNetworkAccess;
pub use document::ExecutionConfig;
pub use document::TraceConfig;
pub use document::{
    AgentConfig, ApprovalReviewModelSelection, ConfigGeneration, ConfigRevision, GrepBackend,
    GrepConfig, HttpCompatibilityMode, NetworkConfig, ResolvedConfig, ResolvedConfigSnapshot,
    TaskModelSelection, UserConfigDocument,
};
pub use exec_policy::{DirExecPolicyConfig, UserExecPolicyConfig, compose_exec_policy};
pub use git::{GitAutoFetchMode, GitConfig};
pub use hooks::{
    HookAction, HookConfig, HookEnablement, HookEvent, HookId, HookMatcher, HooksConfig,
    PROJECT_HOOKS_PATH, ProjectHookDocument, read_project_hooks,
};
pub use language_servers::{
    LanguageServerConfig, LanguageServerId, LanguageServerModeConfig, LanguageServersConfig,
};
pub use mcp::{
    McpConfig, McpCredentialBinding, McpServerConfig, McpServerEnablement, McpServerId,
    McpTransportConfig,
};
pub use plugins::{
    DirPluginRequest, DirPluginRequestScope, DirPluginRequests, PluginPackageId, PluginRequest,
    PluginRequestEnablement, PluginVersion, PluginsConfig,
};
pub use resolution::{
    ConfigDiagnostic, ConfigDiagnosticCode, ConfigProvenance, ConfigValueSource, DirConfigInput,
    ScopedConfigSnapshot, resolve_scoped_config,
};
pub use skills::{SkillEnablement, SkillSourceConfig, SkillSourceEnablement, SkillsConfig};
pub use store::{ConfigChange, ConfigError, ConfigStore};
pub use tool_search::ToolSearchConfig;
pub use tool_search::ToolSearchModeConfig;

#[cfg(test)]
#[path = "config_tests.rs"]
mod tests;

/// Version emitted in the canonical on-disk TOML document.
pub const CONFIG_FILE_SCHEMA_VERSION: i64 = document_migration::CURRENT_FILE_SCHEMA_VERSION;
mod time_context;
pub use time_context::TimeContextConfig;
