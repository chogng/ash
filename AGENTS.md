# Ash Agent Instructions

## Repository ownership

| 路径 | 职责 |
| --- | --- |
| `src/` | Electron 桌面端和浏览器工作台 |
| `cli/` | `ash` 命令、管理操作和终端启动 |
| `crates/tui/` | `ash code` 的 Ratatui 界面、宿主终端与色彩能力检测 |
| `crates/`（除 TUI） | 共享后端领域与基础设施 |
| `crates/app-server-host/` | `ash-app-server` 可执行入口与产品装配 |
| `crates/app-server/` | 监听、服务注册、队列执行与自动化 |
| `crates/app-server-daemon/` | 守护进程生命周期与独立的 `ash-app-server --managed` 进程管理 |
| `crates/remote-connections/` | 本地 SSH 连接、传输与远端运行时安装 |
| `crates/remote-host/` | SSH 隧道的就绪、取消与恢复 |
| `remote-server/` | 远端运行时与独立分发 |
| `livekit-server/` | 可选的本地通话服务器分发声明 |
| `crates/arg0/` | 内部辅助进程分派 |

- Electron 和浏览器端直接使用共享 App Server，禁止执行、打包、导入或依赖 `cli/`、`ash-tui` 或 `ash app-server` 命令。仅用户明确要求时，可在集成终端启动独立安装的 CLI。
- `app-server` 运行时依赖 `app-server-daemon`，后者不得反向依赖前者。

## Common rules

- 可自主选择架构方案，优先保证稳定性、高内聚和低耦合。业务状态只通过所属模型或服务更新，不维护平行副本。
- 产品代码使用领域契约，生成的传输 DTO 留在适配层。TypeScript 前端服务的创建、注册和作用域遵循[依赖注入规范](.github/instructions/typescript-services.instructions.md#dependency-injection)。
- 不建占位模块或无调用方的公开 API。只导出其他模块或外部契约需要的符号。
- 在用户输入、配置、插件、持久化、进程、Worker、IPC、RPC 和网络边界校验输入。同进程内不重复校验已在边界规范化的有类型数据。
- 不得仅为减少行数拆分 Rust 文件。
- 注释说明契约、生命周期、复杂逻辑和设计原因，随行为更新，避免复述代码。
- 文案用直白、简洁的第三人称。`✅` 和 `❌` 仅用于二元判断。
- 修改产品文案时使用所属客户端的 NLS，包括无障碍文本。动态值参数化，同步翻译并验证至少一种非默认语言。命令 ID、协议字段、路径和用户内容不翻译。
- 图标使用 Ash 的 `Icon`，禁止引入 Codicons。图标维护统一按 [Ash 图标技能](.agents/skills/svg-icon-font/SKILL.md) 执行。用户要求的界面风格与适用 skill 冲突时，先向用户确认。

## Development workflow

- 在用户指定的工作区直接修改，保留无关改动，不用其他检出目录或远端分支替代。自托管验证使用 Ash 本身。
- 在授权范围内完成并验证工作。仅本轮确实无法完成且需要交接时，在根目录 `TODO.md` 记录进展、剩余步骤和具体阻塞。完成后移除对应条目，不登记可选建议。
- 本地提交和发布按[提交流程](.agents/skills/commit-pr/SKILL.md#local-commit)执行。

## Maintaining instructions

- 全仓规则放在 `AGENTS.md`，按范围适用的通用约束放在 `.github/instructions/`，专项流程放在对应 skill。每条规则和例外只维护一处，删除重复触发条件、文档索引和无约束的说明。
- Skill 仅在任务确需组合时引用其他 skill，禁止循环引用。普通文档可引用 skill，skill 不依赖普通文档提供执行规则。

## Learnings

- 产品文案中，Chat 里的聊天用 `chat`（聊天），Code 里的会话用 `session`（会话）。共享界面按操作对象选词，不用 `conversation`（对话）统称两者。
- 替换未发布的实现前，确认旧契约无外部消费者且无须保留持久数据。确认后同批切换调用方，删除退役接口、服务、配置和测试夹具，不为旧开发版本保留兼容层或迁移代码。
- 受管 Windows 会话的 `exec_command` 使用 `shell: "C:\\Windows\\System32\\cmd.exe"` 和 `login: false`。需要 PowerShell 时从该 shell 调用系统 Windows PowerShell。Node 子进程报 `EPERM` 时，用同一可执行文件分别验证 `stdio: 'inherit'` 和 `stdio: 'pipe'`，区分启动与管道 IPC 故障。

- 当前repo状态：开发中，无需保留任何旧兼容
