# Ash architecture

Ash Desktop and Ash Code share a Rust backend. A client owns its interface and
connection. The App Server owns the versioned entry point for Session, Thread,
Turn and ThreadItem operations, including subscriptions. In-process clients
use the same contract.

## Products and hosts

| Entry                                   | Responsibility                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [Desktop and browser](frontend.md)      | Electron hosts the desktop UI. Browser development supports a connected backend or UI-only work. |
| [CLI](../cli/README.md)                 | `ash` opens the terminal interface. `ash app .` hands the directory to an installed desktop app. |
| [Ash Code TUI](../crates/tui/README.md) | Ratatui owns input, layout, drawing and terminal mode restoration.                               |
| [Rust backend](rust-architecture.md)    | Domain services handle authorization, execution, recovery and persistence.                       |

The [desktop connection](frontend-app-server-boundary.md) crosses the preload
bridge and Main process. Clients cannot use each other's in-memory state or
call private Core and Store APIs. The CLI shares the Cargo workspace with
the backend. [Packaging](build.md#共享包布局与发布) selects the executables
for each distribution. The backend stays independent of the CLI and TUI.

[PTY transport](../crates/utils/pty) owns process I/O. The desktop renderer
uses xterm for its terminal model. The [terminal crate](../crates/terminal/README.md)
implements ANSI/VT parsing, the grid and input encoding for terminal tests.

## 1. 后端进程与执行边界

App Server 是共享后端入口，负责连接、类型化请求、授权入口和跨领域协调。领域 crate 拥有业务规则、持久状态和资源生命周期；协议处理器只做转换与调用，不取得整个宿主的状态集合。目录、窗口和业务领域不作为启动新后端进程的依据。

| 边界     | 责任                                                           |
| -------- | -------------------------------------------------------------- |
| 领域服务 | 拥有状态、业务规则、事务与恢复                                 |
| 请求处理 | 参数校验、协议转换、取消身份、响应与通知顺序                   |
| 执行调度 | 网络异步等待，同步操作使用有界工作线程，冲突操作按真实资源排队 |
| 进程隔离 | 承担独立终止、资源回收、执行权限或故障隔离                     |

异步任务同样需要额度。容量计数覆盖已接纳请求的等待、执行与响应交付，并保留独立控制容量；有界传输队列不能代替执行容量约束。执行子进程通过任务和资源契约工作，不能复制 Thread、Turn 或审批状态，也不能在失联后自动重放修改。

当前 App Server 的 GitHub 远端请求已由独立处理器在共享异步执行器中运行；请求数量和保留输入字节具有进程与连接两层限制。其他同步领域仍使用有界工作线程。输出队列、通知、领域缓存、索引和后台任务尚未统一计入进程内存或执行额度，现有消息限制不表示 RSS 上限。重型计算没有因本次调整新增子进程；执行环境继续使用已有 exec-server 边界。具体额度、取消和验证入口见 [App Server](../crates/app-server/README.md#请求执行与容量)。

## 2. 一次请求如何穿过 Ash

下面是用于理解和审计的产品级流程，不是某个进程内部的函数调用图：

```mermaid
flowchart TD
    user["用户通过 Desktop、CLI、TUI 或其他客户端提出请求"] --> gate["App Server<br/>唯一外部门禁"]
    gate --> session["会话系统<br/>识别 Session、Thread 与 Turn"]
    session --> context["上下文系统<br/>选择、组织和压缩模型输入"]
    context --> model["模型系统<br/>解析供应商、模型与调用配置"]
    model --> agent["Agent 运行时<br/>消费模型输出并推进 Turn"]
    agent --> tools["工具系统<br/>发现、绑定和调度工具"]
    tools --> permission{"权限系统<br/>这次动作能否执行？"}
    permission -- "无需批准或已有授权" --> boundary["执行边界<br/>按批准能力选择执行方式"]
    permission -- "需要用户确认" --> approval["用户批准或拒绝"]
    approval -- "批准" --> boundary
    approval -- "拒绝" --> stopped["阻止动作并记录结果"]
    permission -- "策略阻止" --> stopped
    boundary --> isolation{"需要受限沙箱？"}
    isolation -- "是" --> sandbox["沙箱系统<br/>限制文件、网络与进程能力"]
    isolation -- "否，完全访问" --> executor["平台执行器"]
    sandbox --> executor
    executor --> result["工具结果"]
    result --> session

    config["配置系统<br/>产生各领域的有效快照"] -.-> context
    config -.-> model
    config -.-> tools
    config -.-> permission
    extension["扩展系统<br/>Plugin、Skill 与 MCP"] -.-> context
    extension -.-> tools
```

这张图表达三个不同层次：

- **产品流程**：用户请求从哪里进入，最终在哪里形成结果；
- **决定链**：模型选择、工具选择和动作授权分别由哪个系统决定；
- **执行链**：授权结果如何变成可被操作系统强制执行的能力边界。

其中任意一个箭头如果无法说明输入、输出、失败语义和责任归属，就是需要优先审计的架构接缝。

## 3. 系统边界

### 3.1 对话、上下文与运行时

| 系统                   | 回答的核心问题                                           | 应当拥有                                                             | 重点审计边界                                                                      | 权威文档                                                                                                                     |
| ---------------------- | -------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Project 与工作组织系统 | 哪些本地/远程根和 Session 需要长期组织在一起？           | Project metadata、长期根目录表以及对 Session 的弱关联                | Project、Workspace、Environment 和 Grant 是否被误建成同一对象                     | [`domain-model.md`](domain-model.md)                                                                                         |
| Agent Team 系统        | 哪些 Agent 身份作为成员跨任务协作？                      | Team 成员关系、协调者、讨论及任务关联                                | Team 是否复制 Session 执行状态或把角色定义当成成员身份                            | [Agent Team](teams.md)                                                                                                       |
| 会话系统               | 一次工作如何被识别、恢复和持续保存？                     | Session、Thread、Turn、事件顺序与持久化事务                          | Session、Thread、Store 与 rollout 是否存在重复权威                                | [`core.md`](core.md)、[`protocol.md`](protocol.md)                                                                           |
| 上下文系统             | 当前模型究竟能看到什么？                                 | 上下文选择、预算、压缩、恢复和每个 Thread 的上下文状态               | 持久事实、模型输入和 UI 展示状态是否混为一体                                      | [`core-context.md`](core-context.md)                                                                                         |
| Agent 运行时           | 模型输出如何推进一次 Turn？                              | Agent 生命周期、模型回合、工具回合、取消与同 Session Agent tree 协调 | 单 Agent 执行、子 Agent tree 和持久化是否混为一个协调器                           | [`agent-harness.md`](agent-harness.md)、[`core-multi-agent.md`](core-multi-agent.md)、[`agent-runtime.md`](agent-runtime.md) |
| Agent 自定义系统       | Agent 长期遵循什么、如何复用工作方法、使用哪种执行配置？ | Instructions、Skills、Agents、`.ash` 原生命名空间与外部导入边界      | Prompt/Task/Slash Command 是否被误建模为 artifact，外部格式是否污染原生 authority | [`agent-customizations.md`](agent-customizations.md)                                                                         |

### 3.2 能力、决策与执行

| 系统           | 回答的核心问题                       | 应当拥有                                       | 重点审计边界                                       | 权威文档                                                                                                                                                                  |
| -------------- | ------------------------------------ | ---------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型系统       | 最终使用哪个供应商、模型和调用配置？ | 模型目录、能力、配置解析和运行时选择           | 目录、配置、凭据、供应商适配、传输和重试是否分层   | [`models-manager.md`](models-manager.md)、[`model-provider.md`](model-provider.md)、[`model-provider-info.md`](../crates/model-provider-info/docs/model-provider-info.md) |
| 工具系统       | Agent 能看到和调用哪些能力？         | 工具定义、发现、绑定、参数验证、调用和结果契约 | 工具定义、调度、授权、执行与结果持久化是否互相越界 | [工具系统](tools/tools.md)                                                                                                                                                |
| 权限系统       | 某个具体动作能否执行？               | 授权规则、批准范围、批准有效期与最终授权决定   | 权限、Guardian、工具调度和沙箱是否都在做最终决定   | [`permissions.md`](permissions.md)、[`guardian.md`](guardian.md)                                                                                                          |
| 沙箱系统       | 已获准动作实际能触及什么？           | 文件、网络、进程能力和平台强制执行             | 策略选择、用户批准与操作系统强制执行是否分开       | [`sandboxing.md`](sandboxing.md)                                                                                                                                          |
| 配置系统       | 当前作用域下哪个值最终生效？         | 配置来源、优先级、作用域、合并和不可变领域快照 | 通用合并与各领域验证是否有清楚交接                 | [`config.md`](config.md)                                                                                                                                                  |
| 身份与秘密系统 | 用户如何登录，敏感凭据保存在哪里？   | 登录流程、账户状态和秘密的安全存取             | 身份、账户展示、供应商凭据和网络调用是否解耦       | [`login.md`](login.md)、[`secrets.md`](secrets.md)、[`subscriptions.md`](subscriptions.md)                                                                                |

### 3.3 扩展、接口与产品入口

外部扩展采用 `external-ext` 接入与监管、`external-js-ext` JS 执行和独立 `external-ext-protocol` 通信契约；作者 SDK 位于根 `sdk/typescript`（`@ash/sdk`）与 `sdk/rust`（`ash-external-ext-sdk`）。Plugin bundle 只是可选来源，扩展运行层不直接依赖 `core-plugins`；当前包安装 owner 保持原职责。Ash 作者 API 与现有消费者已统一使用自有契约，详细分工见[共享接入与语言适配](editor-extensions.md#共享接入与语言适配的-crate-边界)。

目标扩展有两类：TS/JS 作者使用 `@ash/sdk` / `ash.*`，Desktop 复用 Electron，共享后端由独立 Rust/V8 宿主执行；Rust 能力由独立 Rust 程序执行。共享后端保留 Rust + V8，Code Mode 服务 App、远程与 TUI，不依赖 Electron 或 Node。Ash 不再以 VS Code 扩展或 Node API 兼容为目标；旧作者兼容层、Open VSX 下载和 VSIX 运行入口已删除；历史metadata只用于停用和卸载，JS引擎与独立Node依赖的迁移另行验证。共享核心保留 Agent 权威状态、通用资源机制与最终权限裁决；具体服务商认证、API 和产品工作流由可选 Provider 拥有。App 与 TUI 按能力契约选择和消费扩展，App 默认预装的 GitHub 登录不成为 TUI 的启动依赖。跨客户端复用不要求把 Provider 实现放回核心。完整边界、GitHub 示例和实现缺口见 [扩展架构与编辑器接入](editor-extensions.md#0-确定的产品方向)。

| 系统              | 回答的核心问题                       | 应当拥有                                                                                                       | 重点审计边界                                                 | 权威文档                                                                                                                                                        |
| ----------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 外部扩展系统      | TS/JS 与 Rust 能力如何被激活和撤销？ | `external-ext` 接入与监管、语言适配、统一 Host RPC、Ash TS 与 Rust 作者 SDK；各来源通过产品侧 adapter 接入     | 来源安装与运行授权是否分开，SDK 是否独立于产品实现           | [`editor-extensions.md`](editor-extensions.md)                                                                                                                  |
| Plugin 与能力分发 | 集成 bundle 如何安装并交给各领域？   | Core Plugins 管理现有 Plugin package lifecycle；Plugin 定义 bundle，Connector 管账号，MCP 管协议，Skill 管指令 | 包状态是否唯一，来源是否侵入各领域运行实现                   | [`core-plugins.md`](../crates/docs/core-plugins.md)、[`plugins.md`](plugins.md)、[`connectors.md`](connectors.md)、[`skills.md`](skills.md)、[`mcp.md`](mcp.md) |
| App Server 与协议 | 产品入口如何调用同一套权威能力？     | 唯一外部进入/输出边界、对外方法、DTO、事件、订阅、版本和客户端契约                                             | 客户端是否绕过门禁，或协议层是否偷偷拥有产品决定或持久化规则 | [`app-server-api.md`](app-server-api.md)、[`app-server-client.md`](app-server-client.md)、[`protocol.md`](protocol.md)                                          |
| 产品界面          | 用户如何观察和控制这些系统？         | Desktop、CLI、TUI 的交互、呈现和平台适配                                                                       | 界面是否复制 Core 状态或在本地发明业务规则                   | [`desktop-architecture.md`](desktop-architecture.md)、[`ash-code`](../crates/tui/README.md)                                                                     |

系统名称不是按照 crate 数量划分的。一个系统可以由多个 crate 实现，一个 crate 也可能只是某个
系统的适配器。真正的边界由权威状态、最终决定、执行责任和失败语义决定。

## 4. 怎样判断边界是否清楚

审计每个系统时，必须能够连续回答下面的问题：

| 审计问题             | 清楚边界应当给出的答案                         |
| -------------------- | ---------------------------------------------- |
| 它为谁解决什么问题？ | 一个用户或调用方能够识别的问题                 |
| 它接收什么？         | 明确输入、信任级别和前置条件                   |
| 谁拥有权威状态？     | 唯一来源、作用范围和生命周期                   |
| 谁作最终决定？       | 一个可以命名的 owner，而不是“多个组件共同决定” |
| 谁执行或强制落实？   | 与作决定者区分开的执行责任                     |
| 谁保存结果？         | 持久化位置、恢复方式和失效条件                 |
| 失败意味着什么？     | 失败分类、是否重试、是否回滚和用户能看到什么   |
| 它明确不负责什么？   | 相邻系统拥有的责任和禁止依赖                   |

如果“作决定”“执行”和“保存”三个答案落在多个位置，且没有明确的协调关系，通常不是文档写得
不够详细，而是架构本身存在重复权威或责任泄漏。

## 5. 优先审计的三条流程

### 5.1 用户请求到工具结果

```text
请求 → Session/Thread → 上下文 → 模型 → Agent → 工具 → 权限 → 执行边界 → 结果 → 持久化
```

这条流程优先检查：

- Turn 的唯一协调者在哪里；
- 模型输出什么时候成为工具调用；
- 权限决定和风险建议是否分开；
- 沙箱是否只执行批准后的能力；
- 工具结果由谁排序、关联并持久化。

### 5.2 配置变化到运行时生效

```text
配置来源 → 作用域解析 → 合并 → 领域验证 → 不可变快照 → 运行时消费者
```

这条流程优先检查：

- 通用配置层是否知道了过多领域规则；
- 模型、工具、权限和扩展是否各自重新解析配置；
- 配置变化在什么安全点生效；
- 失败的配置是否会污染当前可用快照。

### 5.3 扩展安装到能力可用

```text
发现 → 安装 → 信任判断 → 激活 → 能力贡献 → Agent 可见 → 调用 → 撤销
```

这条流程优先检查：

- Plugin、Skill 和 MCP 是否共享清楚的身份与来源模型；
- 安装权限和运行时工具权限是否被混为一谈；
- 能力在配置变化或扩展移除后如何失效；
- 外部能力是否能绕过工具、权限或上下文边界。

## 6. 当前实现基础

当前已经具备用于继续审计和演进的基础，但“存在实现”不等于“边界已经验证清楚”。Agent 执行
面的组件边界、已实现行为与未完成设计由
[`agent-runtime.md`](agent-runtime.md#2-组件边界)
权威维护：

- **对话与持久化**：Session/Thread 归约器、Store、逻辑序列、写入租约、恢复事务和 rollout；
- **协议与接口**：Rust 权威类型、JSON Schema、TypeScript、模式哈希、App Server 分发与订阅；
- **工具与 MCP**：外部工具客户端、MCP Server、批准和持久化结果的纵向切片；
- **产品入口**：CLI/TUI 进程内客户端、Desktop JSONL 客户端和 Electron 可信 IPC；
- **产品资源**：统一图标来源、Desktop 注册表和 Rust 类型化目录；
- **领域基础**：配置、供应商注册表、秘密存储、资源发现和跨平台沙箱。

计划文档不能覆盖当前 API 或已经实现的领域边界。当前行为与计划发生冲突时，应先修正权威契约
和调用方，再更新文档；不能仅通过修改说明文字掩盖实现分歧。

## 7. 从系统进入实现

需要理解产品行为时，从本文和对应系统文档开始；需要修改代码时，再进入 crate README：

1. 在系统文档中确认用户行为、owner、状态和执行流程；
2. 沿文档链接找到承载责任的 crate；
3. 在 crate README 中确认公共接口、关键私有符号、失败语义和测试；
4. 用真实调用关系检查实现是否仍符合系统边界；
5. 如果实现无法映射回唯一系统，先记录并解决架构问题，不为现状补一个模糊名称。

文档职责、位置、写法与验证规则见 [文档写作规范](../.github/instructions/documentation.instructions.md)。领域身份、Core、协议和 Rust 对外层分别由 [`domain-model.md`](domain-model.md)、[`core.md`](core.md)、[`protocol.md`](protocol.md) 与 [`rust-architecture.md`](rust-architecture.md) 拥有。
