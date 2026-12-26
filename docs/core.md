# Ash Core

> 本文说明 `ash-core` 的长期职责。领域身份见 [`domain-model.md`](domain-model.md)，事件契约见 [`protocol.md`](protocol.md)。

## 1. 结论

`ash-core` 以 Thread 为恢复、顺序和执行边界。它没有 SessionCoordinator，也不维护独立 Session 状态：同一 `session_id` 下的 Thread 组成一棵会话树，需要树级操作时由 `ThreadController` 枚举和协调这些 Thread。

```text
App Server 请求处理
          │ core-api::AgentRuntime
          ▼
Core Runtime
  ├── 命令重试与执行投递
  ├── 交互恢复、取消与失败终态
  ├── ThreadController：校验、提交、归约 Thread 事件
  ├── MultiAgentCoordinator：协调子 Agent
  └── TurnExecutor：模型与工具执行
          │ core-api 宿主契约
          ▼
模型、工具、工作树与更新通知实现
```

## 2. 主要职责

| 组件                    | 负责                                                              | 不负责                           |
| ----------------------- | ----------------------------------------------------------------- | -------------------------------- |
| `Runtime`               | 对外完整操作、重试判断、执行投递、交互接续、失败终态              | 环境装配、连接授权、产品排队策略 |
| `ThreadController`      | Thread 创建、fork、rewind、Turn、Item、交互、目标、事件提交与恢复 | JSON-RPC、SQLite、产品导航状态   |
| Thread reducer          | 从有序 `ThreadEvent` 重建确定状态                                 | I/O、副作用、订阅发送            |
| `MultiAgentCoordinator` | 基于 Thread 拓扑 spawn、message、wait、cancel descendants         | Session event saga               |
| `TurnExecutor`          | 模型循环、工具调度、取消、失败收口                                | 持久层实现                       |
| Context 组件            | 输入选择、预算、压缩与 checkpoint                                 | Session 级共享可变历史           |

crate 的重点是能力与依赖隔离：Core 依赖 `ash-core-api` 中的宿主契约，不依赖 App Server、SQLite、TUI 或具体产品宿主。

## 3. Thread 与 Session tree

每个 Thread 快照至少包含：

```text
thread_id
session_id
parent_thread_id?
forked_from_id?
sequence
status
turns
```

`session_id` 只回答归属。树级 create、list、archive、stop 或 Agent descendant 操作由 Thread 数据计算，不建立第二份 membership log。

根 Thread 通常同时提供新的 `session_id`；创建同树分支时保留该 ID。需要开启新树的派生可以得到新的 `session_id`，因此 Core 永远读取显式字段。

## 4. 提交与恢复

一次状态改变遵循同一顺序：

1. 读取并恢复 Thread 快照；
2. 校验 `command_id`、`expected_sequence` 和当前状态；
3. 生成完整 `ThreadEventBatch`；
4. 由 `ThreadStore` complete-or-none 提交；
5. 只用已提交事件推进内存状态；
6. 发布已提交更新，再投递模型或工具执行；
7. 投递失败时写入失败终态并通知订阅者。

`Runtime` 返回操作回执，调用方不再单独启动或恢复执行器。重复请求读取已有受理结果，
不会再次投递；追加输入只有完成投递才返回成功回执。队列与自动化查询的是持久受理记录，
受理不代表执行成功。命令匹配、投递标记与失败判断都在 Core 内完成。

恢复只枚举 Thread 流并重放 reducer。Session tree 读取等价于按 `session_id` 分组恢复后的 Thread，不需要先恢复 Session。

## 5. Turn 执行上下文

Thread 可以保存默认执行参数，Turn 可以提供明确覆盖：

```text
effective context
├── EnvironmentRef
├── cwd
├── dirs
├── effective grants
├── model
├── approval mode
└── tool mode / tool profile
```

Environment 是执行位置；`cwd`、dirs 与 grants 是该位置内的有效工作范围。Core 不把它们包装成持久 Workspace 实体，也不把目录授权压成 trusted/untrusted。

创建 Turn 时，影响重放语义的选择必须冻结到 Turn 事实中。后续配置变化只能影响新的 Turn。

### 助手文本流

[流式解析器](../crates/utils/stream-parser/src/lib.rs) 跨分块保留 UTF-8 字符和标签状态。
结束时须调用 `finish`。已打开的隐藏段落保持隐藏，只有标签前缀的普通文本恢复显示。
普通消息在 `ThreadUpdate` 和最终正文中都去除 `<oai-mem-citation>`。
计划解析只识别独占一行的 `<proposed_plan>`，正式计划状态由 `update_plan` 更新。
改动后运行 `cargo test -p ash-utils-stream-parser` 及 Core 的流式测试。

## 6. 多 Agent

子 Agent 是新的 Thread，不是 Session 内的轻量消息对象。持久子 Thread 通常继承父 Thread 的 `session_id`，并分别记录 `parent_thread_id` 与 `forked_from_id`。

多 Agent 协调只通过 `ThreadController` 创建和操作 Thread。父子消息、等待状态和取消结果都落入相关 Thread 的事件流；不得引入 Session 级 planned/attached 事件补偿链。

## 7. 依赖边界

```text
App Server 请求处理 ──► core-api::AgentRuntime ◄── Core Runtime 实现
App Server 装配     ──► Core / Hooks / 其他能力实现
ash-core / ash-hooks ──► ash-core-api

ash-core / ash-core-api ──► ash-protocol / ash-thread-store
ash-core ─────────────────► ash-usage-store
ash-state ── implements ──► ash-thread-store / ash-usage-store
```

`ash-core-api` 定义 `AgentRuntime` 完整操作、`InteractionLifecycle` 超时处理和 `ThreadView`
只读结果。`SessionView` 从同一批 Thread 读数生成列表和 Agent 树。请求处理不读取 `ThreadSnapshot`、命令日志或投递标记，不单独调用执行器。
App Server 装配仍直接依赖 Core，选择环境并注入执行器；每次取得的 `Runtime` 使用同一份
Thread owner 和当前执行器，不创建第二份状态，也不增加进程或 RPC。

`ash-core-api` 还定义模型调用、Hooks、策略评估、浏览器操作、执行观察、写租约、工作树绑定、
消息 checkpoint 和 Thread 更新契约，以及跨接口使用的 `CoreError`。能力实现直接导入
`core_api`，Core 不提供旧路径转发。策略接口仅提供版本、权威决策与可选自动审查能力。Core 的 `decide_turn_action`
统一检查 Turn 冻结版本并应用批准模式。准备用户 Hook 时，`ActionPolicyService::revision_for`
取得动作来源的策略版本，普通 Turn 检查完整组合版本。准备与裁决之间若发生重载，版本不符时拒绝执行。能力实现不能覆盖这些执行规则。

详细诊断通过 `core-api::ExecutionDiagnostics` 可选观察模型和 Hook 边界，调用账目提交后提供真实回执。Core 不持有具体 Recorder，也不计算 Trace 关系图。App Server 组合 rollout-trace 的采集器和只读 `TraceReader`，后者经 `ThreadHistoryReader` 读取同一权威历史；观察失败不改变业务结果，Changes 的 fail-closed 观察边界继续独立。详见 [Trace 架构](../crates/rollout-trace/docs/trace.md)。
`turn_policy.rs` 中的 `TurnActionPolicy` 组合宿主策略、Code Mode 隔离控制策略和自动审查能力；
`approval_request.rs` 负责批准请求转换与绑定校验。`ActionPolicyEngine` 的调用和适配由使用它的实现方负责。

`ThreadController`、`TurnExecutor`、归约与恢复仍在 Core。`ToolService`、工具授权凭据及
执行事实继续留在 Core，避免为了拆 crate 而公开原本受限的授权构造方法。
`protocol` 定义领域值，`thread-store` 和 `usage-store` 分别定义会话历史和 Profile 用量的存储接口。
会话回放恢复上下文估算基数。Profile 用量按真实调用独立入账，归档和删除会话保留记录，清除用量也不会改动会话。
产品客户端通过 App Server 接入。接口定义见 [`ash-core-api`](../crates/core-api/src/lib.rs)。

`just dependencies` 检查契约 crate 的间接依赖，并检查 Agent 请求、会话、队列、自动化、
角色选择与交互计时模块的 Core 实现访问。装配和工具适配代码遵循各自职责。

新增能力时先判断它属于 Thread 行为、Turn 执行、环境访问还是产品组织。只有 Thread 行为进入 Core；Project 归类、窗口导航和编辑器 Workspace 由产品层拥有。
