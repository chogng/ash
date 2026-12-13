---
name: agent-tool-development
description: 设计、新增、重构或评审 Ash 中供模型调用的 Agent 工具。适用于工具拆分、输入输出契约、ToolExecutor 与 ToolService 选型、注册与发现、审批、执行和资源释放。仅使用现有工具、配置 MCP 服务器或调整聊天界面时不适用。
---

# Ash Agent 工具开发

先用一次真实调用说明模型为何选择这个工具、能提供什么参数、工具会读取或改变什么、结果如何支持下一步判断。找一个执行位置和权限相近的现有工具，从模型看到的定义追到实际执行处。

## 选择操作边界和实现入口

同一动作的筛选条件、分页和输出选项通常作为参数。读写权限、授权对象或重试条件不同时，优先使用独立工具名，让调用方能只选择所需操作。先查所属领域是否已有接入方式。多个操作可以共享一个服务。

| 场景 | 接入方式 |
| --- | --- |
| 操作 Ash 工作台、项目或会话 | 查看[应用工具目录](../../../crates/ext/app-tools/src/tools/catalog_contract.rs)与 [`AppToolService`](../../../crates/ext/app-tools/src/tool.rs)。用 `AppToolOperation` 表达操作，由 [`AppToolsHost`](../../../crates/app-server/src/app_tools_host.rs) 转发给业务服务。 |
| 单次调用可独立执行 | 优先用 [`ToolExecutor`](../../../crates/tools/src/execution.rs)。本地工具通过 [`with_executor`](../../../crates/app-server/src/local_tools.rs) 绑定执行环境和审核逻辑。扩展通过[现有贡献接口](../../../crates/app-server/src/extension_tools.rs)声明只读或所需能力。 |
| 一组操作共享宿主交互、连接或轮内状态 | 复用所属领域的 [`ToolService`](../../../crates/core/src/services.rs)。本地服务通过 [`LocalToolComposition::with_service`](../../../crates/app-server/src/local_tools.rs) 直接注册，保留实际服务的调用和清理绑定。产品宿主通过 `ToolSource::host` 装配服务和策略。同一注册表内，各宿主策略的 `revision` 必须唯一。 |
| 工具由客户端或 MCP 服务器提供 | 沿用[动态工具](../../../crates/app-server/src/dynamic_tools.rs)或 [MCP 接入](../../../crates/app-server/src/tool_composition/mcp_exposure.rs)，保留来源和实际目标的绑定。 |

[GitHub 查询](../../../crates/app-server/src/github_extension/agent_tools.rs)为每个查询提供独立执行器，共享 Provider。[Computer Use](../../../crates/app-server/src/server/computer_use/runtime.rs)将选窗、观察、操作、释放拆成四个模型工具，共享同一份窗口授权。若每个操作各自保存窗口状态，观察工具就找不到刚选中的窗口。

## 定义模型契约

- MCP 工具由宿主生成 `mcp_{publisher}_{application}_{action}`。例如 `ash/docs` 的 `word` 服务声明 `read_document`，通常得到 `mcp_ash_word_read_document`。用 [MCP 工具目录](../../../crates/ash-mcp/src/catalog.rs) 验证名称归一化、重名和超过 64 字节的情况。按完整服务 ID 和原始工具名核对实际调用，禁止拆解模型名称来推断授权或路由。
- 名称稳定，每个工具的描述写明适用场景、必要前置条件和可见副作用。参数只承载模型能决定的内容。连接身份、工作目录授权和凭据由宿主提供。
- 固定工具族可用[操作枚举](../../../crates/app-server/src/server/computer_use/spec.rs)统一生成定义和精确查找。解析与策略复用同一身份，拒绝未知操作。单个简单工具可就地实现。
- 使用 [`ash-tool-catalog`](../../../crates/tool-catalog/src/lib.rs) 时，从所属 crate 的 `build.rs` 找到对应的 `tools.yaml`，对齐工具名、描述、`tool_set` 和 `input_schema` 引用。引用只标识 Schema，实际字段由原生定义提供。核对必填、可空、未知字段、取值范围和跨字段约束。
- 返回下一步需要的事实、稳定标识和明确的失败原因。大结果标明截断或提供续读方式。搜索摘录包含命中内容，标明续页与读取原文各自的偏移单位。区分未启动、执行失败和结果未知。有副作用的操作超时后，先查询实际状态再决定能否重试。

## 分开检查注册、可见性和授权

1. 通过 [`ToolSource`](../../../crates/app-server/src/tool_composition.rs) 接入 [`ToolRegistrySnapshot`](../../../crates/tools/src/registry.rs) 和 [`ToolRouter`](../../../crates/app-server/src/tool_composition/router.rs)。检查[初次装配和目录刷新](../../../crates/app-server/src/server/environment_runtime.rs)两条路径。可选能力的[目录导出](../../../crates/app-server/src/server/tool_catalog_export.rs)复用原生定义，不启动服务或下载资源。运行时按平台和宿主能力注册，依赖连接的操作在执行时核对来源。
2. 检查工具集、产品 profile 和本轮允许范围。`Direct` 默认可见，`Deferred` 经发现后加载，`DirectModelOnly` 排除在 [Code Mode](../../../crates/tools/src/code_mode.rs) 之外，`Hidden` 不进入模型目录。确认 `ToolExposure` 与 `ToolLoading` 匹配，检查 Code Mode 名称归一化后的冲突。
3. [准备阶段](../../../crates/app-server/src/tool_composition/executor.rs)确定待审核的操作、目标、参数和所需能力，不执行请求的副作用。[策略](../../../crates/app-server/src/tool_composition/policy.rs)按可信来源审核。搜索命中或桥接工具获准，仍需检查目标工具的权限。执行器只使用获批的参数和调用上下文提供的能力，遵守取消信号，由 Core 提交结果。

## 管理调用和轮次

- 每次调用按 `ThreadId`、`TurnId`、`ToolCallId` 隔离。审批等待、重试和热重载沿用[既有绑定](../../../crates/app-server/src/tool_composition/reloadable.rs)。原绑定失效时明确失败，禁止按名称改派给新服务。
- `finish_call` 释放单次调用的准备状态。`finish_turn` 处理未完成调用和跨调用资源。即使最后一次调用已经完成，参与本轮的旧服务仍需收到结束通知。同一实例注册多个名称时每轮只通知一次。
- 新增转发层时检查清理回调能否到达实际持有资源的服务。锁内取出状态，锁外执行清理。共享可变资源由所属服务用事务、版本检查或互斥保护。验证跨轮次的写入冲突和取消结果。

## 按改动选择验证

沿用[仓库测试规范](../../../.github/instructions/testing.instructions.md)，按风险扩展现有用例。修改 Rust 时按 [Rust 开发规范](../rust-development/SKILL.md)验证受影响包。

| 受影响的行为 | 可观察的结果 |
| --- | --- |
| 定义与发现 | 导出和注册使用相同的定义。修改参数或严格模式时，用[完整目录编码测试](../../../crates/app-server/src/local_tests.rs)验证 Responses 和 Chat Completions。模型在目标配置下收到预期工具，未启用的能力不可调用。合法参数可执行，非法参数被拒绝。 |
| 执行与权限 | 用受控模型响应触发实际路由，检查结果和副作用。审批被拒绝、来源伪造或目标越界时，受保护的操作没有发生。 |
| 状态与热重载 | 参考[组合测试](../../../crates/app-server/src/tool_composition_tests.rs)，确认同轮可复用状态，正常完成和中断都能释放。替换同名服务后旧实例仍能清理，重复通知不重复释放。涉及 Code Mode 时覆盖嵌套调用。 |
