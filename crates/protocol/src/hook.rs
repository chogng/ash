use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

/// Compatibility contract for a Claude PreToolUse command.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClaudePreToolUseHook {
    #[schemars(range(min = 1, max = 600))]
    pub timeout_seconds: u32,
}

/// A fixed, sandboxed action. Recipe identifiers never confer built-in privileges.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum HookRecipe {
    Lint,
    Format,
    LogFailure,
    Verify,
    SaveProgress,
    SessionSummary,
    PrepareWorktree,
    Notify,
}

impl HookRecipe {
    pub const fn event(self) -> HookEvent {
        match self {
            Self::Lint => HookEvent::PreToolUse,
            Self::Format => HookEvent::PostToolUse,
            Self::LogFailure => HookEvent::PostToolUseFailure,
            Self::Verify => HookEvent::Stop,
            Self::SaveProgress => HookEvent::PreCompact,
            Self::SessionSummary => HookEvent::SessionEnd,
            Self::PrepareWorktree => HookEvent::WorktreeCreate,
            Self::Notify => HookEvent::TaskCompleted,
        }
    }
}

/// Explicit interpreter selection for supervised tools, independent of shell PATH.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ToolRuntime {
    Node,
    Python,
}

impl ToolRuntime {
    /// Python uses its packaged standard library, ignoring user site and startup variables.
    pub fn launch_arguments(self, args: &[String]) -> Vec<String> {
        let mut result = match self {
            Self::Node => Vec::new(),
            Self::Python => vec!["-I".into(), "-B".into()],
        };
        result.extend_from_slice(args);
        result
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Node => "node",
            Self::Python => "python",
        }
    }
}

/// Identity of a product-owned global Hook. Only its enablement is user-configurable.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS,
)]
#[serde(rename_all = "camelCase")]
pub enum BuiltinHook {
    GitStatusOnSessionStart,
    GitWorktreeCheckOnStop,
    GitIndexCheckOnStop,
}

impl BuiltinHook {
    pub const ALL: [Self; 3] = [
        Self::GitStatusOnSessionStart,
        Self::GitWorktreeCheckOnStop,
        Self::GitIndexCheckOnStop,
    ];

    pub const fn hook_id(self) -> &'static str {
        match self {
            Self::GitStatusOnSessionStart => "builtin:hook:git-status-on-session-start",
            Self::GitWorktreeCheckOnStop => "builtin:hook:git-worktree-check-on-stop",
            Self::GitIndexCheckOnStop => "builtin:hook:git-index-check-on-stop",
        }
    }

    pub const fn event(self) -> HookEvent {
        match self {
            Self::GitStatusOnSessionStart => HookEvent::SessionStart,
            Self::GitWorktreeCheckOnStop | Self::GitIndexCheckOnStop => HookEvent::Stop,
        }
    }
}

/// Executed Hook state retained in the owning Thread's history.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HookRunStatus {
    Running,
    Continued,
    Denied { reason: String },
    Failed { message: String },
    Cancelled { reason: String },
}

/// One invocation; identity is stable across live delivery and history replay.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HookRunRecord {
    pub run_id: String,
    pub hook_id: String,
    pub event: HookEvent,
    pub status: HookRunStatus,
    #[ts(type = "number")]
    pub started_at_unix_ms: u64,
    #[ts(type = "number")]
    pub duration_ms: u64,
    pub turn_id: Option<crate::TurnId>,
    pub tool_call_id: Option<crate::ToolCallId>,
    pub tool_name: Option<String>,
}

/// Safe-point event that may request a Hook execution.
#[derive(
    Clone, Copy, Debug, Deserialize, Eq, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS,
)]
#[serde(rename_all = "camelCase")]
pub enum HookEvent {
    PreToolUse,          // 工具：执行前
    PostToolUse,         // 工具：执行成功后
    PostToolUseFailure,  // 工具：执行失败后
    PostToolBatch,       // 工具：一批调用完成后
    PermissionDenied,    // 权限：调用被拒绝后
    Notification,        // 消息：请求已送达客户端时
    UserPromptSubmit,    // 对话：用户提交提示词时
    UserPromptExpansion, // 对话：用户输入的命令展开为提示词时
    SessionStart,        // 会话：新会话开始时
    Stop,                // 对话：助手正常完成回复后
    StopFailure,         // 对话：因错误结束回复时
    SubagentStart,       // 多代理：子代理启动时
    SubagentStop,        // 多代理：子代理产生结果后
    PreCompact,          // 上下文：压缩前
    PostCompact,         // 上下文：压缩后
    PreModelSwitch,      // 模型：请求切换前
    PostModelSwitch,     // 模型：切换完成后
    SessionEnd,          // 会话：会话结束时
    PermissionRequest,   // 权限：向用户请求授权时
    Setup,               // 项目：执行初始化设置时
    TeammateIdle,        // 多代理：队友空闲时
    TaskCreated,         // 计划：新增步骤时
    TaskCompleted,       // 计划：步骤完成时
    Elicitation,         // MCP：服务端请求用户输入时
    ElicitationResult,   // MCP：用户完成输入后
    ConfigChange,        // 配置：会话期间配置变化时
    InstructionsLoaded,  // 指令：加载指令文件时
    WorktreeCreate,      // 工作区：创建隔离工作树时
    WorktreeRemove,      // 工作区：移除隔离工作树时
    CwdChanged,          // 工作区：工作目录变化后
    FileChanged,         // 文件：受监视文件变化时
    DirectoryAdded,      // 工作区：新增工作目录后
    MessageDisplay,      // 消息：助手文本推送给客户端时
    /// Retained for declarations written before the expanded event catalog.
    BeforeTool,
    /// Retained for declarations written before the expanded event catalog.
    AfterTool,
    /// Retained for declarations written before the expanded event catalog.
    TurnCompleted,
}

impl HookEvent {
    pub const ALL: [Self; 33] = [
        Self::PreToolUse,
        Self::PostToolUse,
        Self::PostToolUseFailure,
        Self::PostToolBatch,
        Self::PermissionDenied,
        Self::Notification,
        Self::UserPromptSubmit,
        Self::UserPromptExpansion,
        Self::SessionStart,
        Self::Stop,
        Self::StopFailure,
        Self::SubagentStart,
        Self::SubagentStop,
        Self::PreCompact,
        Self::PostCompact,
        Self::PreModelSwitch,
        Self::PostModelSwitch,
        Self::SessionEnd,
        Self::PermissionRequest,
        Self::Setup,
        Self::TeammateIdle,
        Self::TaskCreated,
        Self::TaskCompleted,
        Self::Elicitation,
        Self::ElicitationResult,
        Self::ConfigChange,
        Self::InstructionsLoaded,
        Self::WorktreeCreate,
        Self::WorktreeRemove,
        Self::CwdChanged,
        Self::FileChanged,
        Self::DirectoryAdded,
        Self::MessageDisplay,
    ];

    pub fn accepts_tool_matcher(self) -> bool {
        matches!(
            self,
            Self::PreToolUse
                | Self::PostToolUse
                | Self::PostToolUseFailure
                | Self::PermissionDenied
                | Self::PermissionRequest
                | Self::BeforeTool
                | Self::AfterTool
        )
    }
}

#[cfg(test)]
#[path = "hook_tests.rs"]
mod tests;
