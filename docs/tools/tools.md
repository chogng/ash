# 工具系统

从工具定义到实际执行，Ash 依次检查宿主注册、本轮选择、模型请求和操作授权。**能从目录导出一项工具，不代表当前 Agent 能调用它。**

本文说明 Ash 的运行机制和契约。新增或评审工具时使用 [Agent 工具开发 Skill](../../.agents/skills/agent-tool-development/SKILL.md)。[当前工具表](tool-catalog.md)列出已有定义和启用条件，[工具规格](../agent-tools-spec.md)说明参数与校验，[预期工具表](tool-plan.md)列出拟新增和修改的工具及目标分组。

## 1. 从定义到结果

| 问题                        | 检查位置                                                              | 能确认的事实                                             |
| --------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| 产品有哪些内置定义？        | [目录导出](../../crates/app-server/src/server/tool_catalog_export.rs) | 包含条件启用的工具和示例环境，便于审阅名称、说明与参数。 |
| 当前实例注册了什么？        | [开发者工具目录](#174-查看工具目录与范围诊断)                         | 当前注册表的来源、集合、暴露方式和授权方。               |
| 这个 Agent 在本轮能选什么？ | [范围解析](#74-范围解析)                                              | 本轮允许名单、禁用项与 Agent 能力上限共同限制可用工具。  |
| 模型现在能调用什么？        | [模型目录快照](#72-模型目录快照)                                      | 本次请求实际包含的定义，以及模型响应使用的绑定。         |
| 这次操作能否执行？          | [准备与审批](#8-准备与执行)                                           | 具体目标、参数、授权、沙箱和连接是否仍然有效。           |

以 `computer_use_observe` 为例。其他平台也能导出它的定义。Windows x64 上还需具备桌面组件来源并启用可执行工具。即使注册成功，显式选择 `code` 时，当前组合也不包含 `core.computer-use`。工具进入本轮后，观察操作仍需发起连接具备桌面能力，并且用户已在本轮选定窗口。

## 2. 一次调用经过哪些组件

```text
领域服务或执行器 → ToolSource → ToolRegistrySnapshot
                                     ↓
                      模型目录快照（定义和绑定来自同一代）
                                     ↓
模型返回 ToolCall → Core 记录调用 → ToolScheduler 准备和审批
                                     ↓
                          ToolRouter 按绑定分派
                          ├─ ToolService
                          └─ ToolExecutorRuntime → ToolExecutor
                                     ↓
                         Core 提交结果并清理调用
```

[App Server 装配](../../crates/app-server/src/tool_composition.rs)把工具来源组合成 `ToolGeneration`，其中包含路由、策略和供客户端读取的目录。Core 在[模型请求](../../crates/core/src/model_tool_catalog.rs)和[工具调度](../../crates/core/src/turn/tool_scheduler.rs)两个阶段使用同一份调用绑定。图中省略了审批等待、取消和恢复分支，详见[生命周期](#73-安全点与排空)。

同一来源可以有多种操作。GitHub 查询将各项操作实现为独立执行器，共用 Provider。Computer Use 的四项操作直接路由给同一个有状态服务。两条路径共享目录、调用身份和 Core 调度。

## 3. 三层工具契约

| 层                                        | 负责的内容                                                                                                                                                                                  | 生命周期                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| [协议](../protocol.md)                    | `ash-protocol` 定义模型工具、调用与结果、来源和交互。[`ash-tool-call-id`](../../crates/tool-call-id/src/lib.rs) 定义 `ToolCallId`，由 `ash-protocol` 与 `ash-code-mode-protocol` 共同导出。 | 跨进程传递，调用与结果可写入历史。 |
| [宿主契约](../../crates/tools/src/lib.rs) | `ash-tools` 提供定义、Schema、绑定、注册表、执行器接口、结果类型及来源转换。                                                                                                                | 注册表快照与进程内调用。           |
| [执行编排](../core.md)                    | `ash-core` 定义 [`ToolService` 端口](../../crates/core/src/services.rs)，负责调度、审批等待、取消、重试、结果顺序和恢复。                                                                   | Thread、Turn 和单次操作。          |

App Server 负责把三层接起来。来源运行时实际访问文件、进程、客户端或外部服务。`ash-tools` 不读取实时配置、凭据、Thread 存储或 MCP 连接。模型供应商的 HTTP 数据结构留在 [`ash-api`](../models/model-api.md)。

## 4. 工具来源与执行位置

### 4.1 工具如何进入注册表

| 来源                 | 装配方式                                                                                    | 例子                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 本地目录             | 同一来源共享策略。`with_service` 注册实际服务，`with_executor` 绑定执行器、环境和审核逻辑。 | [本地工具组合](../../crates/app-server/src/local_tools.rs)和 [`LocalToolSuite`](../../crates/app-server/src/local_tools/suite.rs)      |
| 产品宿主             | `ToolSource::host` 绑定服务和策略。同一注册表内各宿主策略的版本标识必须唯一。               | [浏览器](../../crates/app-server/src/browser_tool.rs)、[Computer Use](../../crates/app-server/src/server/computer_use/mod.rs)          |
| 应用操作             | `ToolSource::application` 接入 `AppToolService`，`AppToolsHost` 将操作转发给所属服务。      | [工作台、任务与会话](../../crates/ext/app-tools/src/tools/catalog_contract.rs)                                                         |
| 执行环境             | `ToolSource::environment` 绑定当前可用的环境。                                              | [环境读写与命令](../../crates/app-server/src/execution_environments.rs)                                                                |
| 扩展                 | `ToolSource::extension` 汇集只读贡献和显式声明所需能力的执行器。                            | [扩展装配](../../crates/app-server/src/extension_tools.rs)、[GitHub 查询](../../crates/app-server/src/github_extension/agent_tools.rs) |
| MCP 与客户端动态工具 | 使用各自的适配器，保留原始来源与执行目标。                                                  | [MCP](#10-mcp-工具转换)、[动态工具](#11-动态工具)                                                                                      |

### 4.2 宿主、产品与能力归属

Workbench 持有编辑器、文档模型和界面对象。Agent Window 提供会话交互。共享服务持有业务状态。App Server 按运行环境创建目录快照，多个窗口无需共享一张全局可变表。Code、Cowork、Design 描述产品组合，无法指定任意执行进程。

- **环境与授权目录**决定文件和命令的实际执行位置。
- **本轮选定的 IDE**承接 `open_in_ash` 等操作的文档展示与审阅。
- **发起窗口与连接**承接窗口选择、侧栏、导航和 Tasks 等交互。原连接失效时，调用不能静默改投另一窗口。

应用工具在[目录中声明](../../crates/ext/app-tools/src/tools/catalog_contract.rs)业务身份，由 [`AppToolService`](../../crates/ext/app-tools/src/tool.rs) 解析操作。具体业务仍归领域服务，扩展职责见[共享核心与两类扩展](../editor-extensions.md#00-共享核心与两类扩展)和 [Agent 扩展](../../crates/docs/extensions.md)。

### 4.3 本地文件、命令和搜索

| 工具                              | 运行边界                                                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shell-command`、`shell-session`  | 短命令使用独立执行器，长任务由会话服务管理进程和 PTY。宿主根据目录授权决定工作目录，已有进程还要核对 Session 与 Thread。详见[命令执行](../../crates/shell-command/README.md)。                                |
| `read_file`、`write_file`、`edit` | [按需读取](../agent-tools-spec.md#文件读写与搜索)按单次输出和扫描量设限，只记录本轮版本和续读位置。覆盖或编辑已有文件时核对版本并获取完整快照，文件系统层负责[条件写入](../../crates/file-system/README.md)。 |
| `apply_patch`                     | [执行器](../../crates/apply-patch/src/lib.rs)预检所有修改，移动时同时检查源和目标。单文件原子写入不保证多文件事务。部分提交后失败时，返回包含已完成路径的 `OutcomeUncertain`。                                |
| `grep`、`glob`                    | `grep` [搜索文件内容](../search.md#内容搜索)，`glob` [枚举文件路径](../search.md#文件路径搜索)。                                                                                                              |

[`textDocument/read`](../../crates/app-server-protocol/src/protocol/text_document.rs) 的 `range` 模式只查询已打开的模型。返回 `unloaded` 时，[App Server](../../crates/app-server/src/local_tools/suite.rs) 按当前目录授权读取磁盘。编辑前的 `checked` 模式携带原模型版本，磁盘分页传 `version: null`，要求通过该次回调的授权加载文件。来源或版本不符时返回 `conflict`。省略 `mode` 的调用仍获取完整快照，编辑器继续负责撤销和保存。

通用命令工具可执行 Git、构建和测试，Workbench 的 Git 界面通过独立的领域接口工作。命令执行器的环境必须与调用上下文一致。[操作审核](../guardian.md)批准免[沙箱](../sandboxing.md)执行后，所选工作目录保持不变。

命令工具使用的[只读 `rg`](../../crates/shell-command/README.md#只读-rg-配置档案)在宿主启动时选定可执行文件。模型直接调用的 `grep` 使用公共搜索服务，索引更新规则见[写入何时可见](../search.md#写入何时可见)。

## 5. 身份、来源与绑定

同一个名字可以在不同时间指向不同的服务。比如 MCP 服务器重连后，即使名称和参数未变，连接代次也可能改变。审批中的调用不能因此转到新连接。

| 身份                                                           | 用途                                                                       | 保存位置             |
| -------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------- |
| `ToolName`                                                     | 模型使用的名称，在同一注册表中唯一。                                       | 定义与调用记录       |
| `ToolCallId`                                                   | 将一次调用与其结果配对。同名同参的两次调用仍有各自的 ID。                  | 模型调用、交互与历史 |
| [`ToolBinding`](../../crates/tools/src/binding.rs)             | 关联注册表代次、绑定 ID、名称、定义摘要、来源链和宿主路由键。              | 进程内快照           |
| [`ToolCallBinding`](../../crates/protocol/src/tool_binding.rs) | 记录可选的注册表实例标识、代次、定义摘要、来源链、调用方和可选的展示信息。 | 持久化的工具调用     |
| `ToolOperationId`                                              | 标识交给执行器的操作，关联进程内执行与结果。                               | 执行上下文和调用链   |

`source_chain` 可以同时保留分发和执行来源。例如 Plugin 贡献的 MCP 工具可以追溯到插件版本、包摘要与贡献 ID，以及服务器、精确远端名、目录代次和连接代次。路由键和连接句柄留在宿主内。

[绑定校验](../../crates/app-server/src/tool_composition/router.rs)比较执行来源，`activity` 仅用于界面展示。可热更新的注册表另查实例标识，避免进程重启后代次碰巧相同。恢复时无法证明绑定一致，就拒绝改派。已经开始且结果无法确认的操作按结果未知处理。

## 6. 定义、暴露与工具集

### 6.1 两种工具定义

`ash-protocol::ToolDefinition` 面向模型请求，包含名称、说明、参数和严格模式标志。[`ash-tools::ToolDefinition`](../../crates/tools/src/definition.rs) 还描述调用格式、输出 Schema 和加载方式。两者经[协议适配器](../../crates/tools/src/protocol_adapter.rs)转换。

共享类型支持 `Function` 和 `Freeform`。当前 App Server 的普通工具装配只接受函数工具，自由格式定义在转换时会返回错误。

### 6.2 说明和参数

内置说明由所属 crate 的 `build.rs` 指向 `tools.yaml`。[`ash-tool-catalog`](../../crates/tool-catalog/src/lib.rs) 校验名称、集合与 `input_schema` 引用，并生成说明。参数字段、类型和运行条件由原生定义提供。导出方法见[内置工具说明维护](tool-catalog.md#内置工具说明维护)。

[`ToolSchema`](../../crates/tools/src/schema.rs) 限制序列化大小、深度与节点数，拒绝 `$ref`，检查 `properties` 和 `required` 的一致性。`ToolInputSchema` 额外要求根类型是对象。定义通过校验后，调用参数仍需满足具体操作的约束。例如 Computer Use 的 `set_value` 要求提供文本，其他动作拒绝非空值。

[OpenAI 请求编码器](../../crates/ash-api/src/requests/openai_tools.rs)在发送前检查严格模式下的每一层对象。对象必须拒绝额外字段，所有声明字段都必须列入 `required`。`call_mcp_tool` 需要透传目标参数，`web_search` 允许省略查询筛选项和响应长度。两者均关闭严格模式，仍由各自的服务校验输入。

### 6.3 定义摘要

定义摘要覆盖名称、说明、调用格式、输入与输出 Schema、严格模式和加载方式。工具名相同而参数约束不同，摘要也会改变。来源链、注册表代次和调用方独立参与绑定校验。策略审核使用的动作摘要另行描述这一次操作。

### 6.4 暴露范围

以下行为以工具已经通过本轮范围和运行条件检查为前提。

| [`ToolExposure`](../../crates/tools/src/execution.rs) | 普通模型请求                           | Code Mode 嵌套目录       |
| ----------------------------------------------------- | -------------------------------------- | ------------------------ |
| `Direct`                                              | 初始可见                               | 可进入                   |
| `Deferred`                                            | 搜索命中并通过复核后，在后续请求中加载 | 激活后可进入后续执行单元 |
| `DirectModelOnly`                                     | 直接可见                               | 排除                     |
| `Hidden`                                              | 不展示，也不参与工具搜索               | 排除                     |

`ToolLoading` 描述定义的加载方式。`Direct` 和 `DirectModelOnly` 要求 `Eager`，`Deferred` 要求同名的延迟加载方式。隐藏路由可供已绑定的应用入口内部使用。

### 6.5 来源、集合与范围

`sourceGroups` 按来源汇总，`toolSets` 按业务能力组织。两者都不能证明操作已获准。比如 `environment` 支持读取、写入和执行，允许这个工具名仍需按实际动作审核。更多例子见[复合工具的操作边界](tool-catalog.md#复合工具的操作边界)。

### 6.6 产品组合

[`ToolProductProfile`](../../crates/protocol/src/turn/tool_profile.rs) 声明可选产品组合。`ToolScope` 表达调用方的选择。`ToolProfileSnapshot` 记录接纳 Turn 时的范围和禁用项。显式选择 `code` 与省略范围的含义不同。

### 6.7 当前实现与迁移边界

[当前产品组合](../../crates/app-server/src/tool_composition.rs)使用带前缀的集合 ID。实际成员由已注册的服务或执行器声明。例如文件和搜索工具的归属见 [`LocalToolSuite::tool_set`](../../crates/app-server/src/local_tools/suite.rs)，Tasks 的归属见 [App Tools 领域映射](../../crates/ext/app-tools/src/tools/catalog_contract.rs)。

| 当前运行时                             | 对选择的影响                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `core.execution`                       | 同时包括命令、环境与工作台 Tasks。只需要任务状态时可以指定精确工具名。                                                               |
| `core.github`                          | 已列入 `code`。内置 GitHub 读写工具按需加载。Issue 角色的 `core.github.issues` 包含其中七个工具，也可接入单独授权的官方 GitHub MCP。 |
| `core.computer-use`、`app.artifacts`   | 当前未列入 `code`。即使宿主已注册，显式指定该 Profile 也会排除它们。                                                                 |
| `request_permissions`、`remote_task_*` | 当前没有对应的独立集合，显式指定 `code` 时不会因填写精确名称而越过组合限制。                                                         |

[目标 ToolSet](tool-plan.md#目标-toolset) 中的 `files`、`tasks` 等无前缀名称属于规划。当前协议不会自动将它们映射成 `core.files`、`core.execution`。现有 `tool_set()` 为每个工具至多返回一个集合，分类字段仍参与筛选。迁移规则见[产品组合规划](#18-产品组合规划)。

## 7. 注册表与快照

### 7.1 注册表输入

各来源提交原生定义、暴露方式、搜索元数据、来源链和执行路由。[`ToolRegistryBuilder`](../../crates/tools/src/registry.rs) 拒绝重名，保留 `tool_search` 给宿主专用入口。构建时按名称排序，搜索入口放在末尾。快照保存条目、名称索引和搜索索引。运行时服务、执行器和策略由 App Server 持有。

[目录运行时](../../crates/app-server/src/server/environment_runtime.rs)根据可用的本地、桌面、应用、扩展、环境、动态和 MCP 来源重新组合。替换时先构建下一代，再发布。注册表可以换代而可见目录保持不变，此时无需通知客户端。Code Mode 控制入口由 Core 另行加入模型请求。

### 7.2 模型目录快照

一次模型请求同时捕获可见定义和解析响应的绑定函数。即使模型生成响应期间目录已刷新，返回的调用仍使用原快照。后续请求可读取新目录，但不能借刷新扩大本轮已冻结的允许名单。

例如某次调用选中了服务 A，审批期间同名工具改由 B 提供。原调用保留 A 对应的注册表和策略，后续请求才可能选中 B。原目标失去权限或断开连接时，调用仍需按原目标的状态处理。

### 7.3 安全点与排空

[可热更新的工具服务](../../crates/app-server/src/tool_composition/reloadable.rs)分别跟踪调用和服务。一次调用需要保留完整的注册表版本，跨调用资源只需要保留实际参与本轮的服务实例。

| 时点           | 保留与释放                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 绑定或准备     | 按 `ThreadId`、`TurnId`、`ToolCallId` 记录工具名、注册表版本和路由。审批等待期间保留原绑定。                                           |
| 提交单次结果   | `finish_call` 移除该调用的绑定，通知原路由释放准备状态。旧注册表可在最后一个引用释放后回收。                                           |
| 正常完成或中断 | `finish_turn` 先取出本轮状态，在锁外清理未完成调用，再通知参与过的服务。按实例去重，即使多个名称或不同代次复用同一服务，也只通知一次。 |
| 同名服务被替换 | A 与 B 是不同实例。如果两者都参与了本轮，两者都需要结束通知。即使 A 的调用已全部完成，也不能遗漏 A。                                   |

[固定路由](../../crates/app-server/src/tool_composition/router.rs)在装配时按服务实例去重。它将清理通知转发给各注册实例，接收方按调用或轮次查找自己的状态。热更新路径有调用记录，因此可以直接定位原路由。

#### Computer Use 的窗口授权

四个操作共用一份[名称和参数定义](../../crates/app-server/src/server/computer_use/spec.rs)。解析与[授权策略](../../crates/app-server/src/server/computer_use/policy.rs)按这套映射精确匹配。[注册入口](../../crates/app-server/src/server/computer_use/mod.rs)仅在 Windows x64 选择内置或按需安装的提供程序。导出定义、注册服务和检查参数都无需启动桌面进程。

1. `computer_use_select_window` 启动提供程序，通过发起连接请求用户选择窗口。[运行时](../../crates/app-server/src/server/computer_use/runtime.rs)按 Thread 和 Turn 保存已绑定的提供程序。
2. `computer_use_observe` 返回观察编号和元素列表。`computer_use_act` 使用最新的观察编号和元素 ID，操作后需重新观察。单次结果提交后，窗口授权仍然有效。
3. `computer_use_release`、重新选择窗口或本轮结束会撤销旧授权。即使模型没有显式调用释放工具，正常结束和中断也有清理路径。

### 7.4 范围解析

[Turn 输入](../../crates/app-server-protocol/src/protocol/turn.rs)中的 `toolSelection` 可以带 `scope` 和 `disabled`。App Server 在[接纳请求](../../crates/app-server/src/server/request_processors/agent.rs)时解析选择，Core 用[本轮快照](../../crates/protocol/src/turn/tool_profile.rs)限制后续发现与执行。Steering 不能改变已接纳的选择。

| 输入                   | 当前行为                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| 省略 `scope`           | 沿用宿主目录，未指定 `code`，也没有由该字段引入的正向名单。会话、角色、MCP 排除和禁用项仍可收窄范围。 |
| `scope: {}`            | 明确允许零个工具。                                                                                    |
| 只指定 `profile`       | 使用该产品组合中已注册的集合成员。`code` 已就绪，`cowork` 和 `design` 仍为规划状态，选择时返回错误。  |
| 指定 `sets` 或 `tools` | 对集合成员和精确名称取并集。若同时指定 Profile，再与其成员取交集。未知名称、集合或 Profile 会报错。   |
| 指定 `categories`      | 对已选成员进一步筛选。仅填写分类不会获得工具。                                                        |
| 指定 `disabled`        | 禁用项优先，也限制搜索、嵌套调用与委派。                                                              |

[路由的范围解析](../../crates/app-server/src/tool_composition/router.rs)对非空选择按需补入 `tool_search` 和 MCP 桥接入口。Core 在启用 Code Mode 时加入 `exec`、`wait`，非空允许名单对这两个名称有专门处理，禁用项仍生效。入口可见不授予任何额外目标。

[执行事实](../../crates/core/src/tool_execution_facts.rs)还区分 Agent 自身可调用范围和可委派范围。[子 Agent 创建](../../crates/core/src/multi_agent/coordinator.rs)受父级委派上限约束。`remote_task_send` 创建的是目标机器上的独立任务，使用目标机器自己的权限，见[远程任务](tool-catalog.md#远程独立任务)。

### 7.5 当前协议示例

以下每段 JSON 都是一个输入项。名称需要已注册，示例仅说明选择规则。

**只读文件并搜索**时，选择精确名称可以避免同时引入文件写入工具。

```json
{
  "type": "toolSelection",
  "disabled": [],
  "scope": {
    "profile": "code",
    "tools": ["read_file", "grep", "glob"]
  }
}
```

**选择当前 Code 组合**时，省略具体成员。

```json
{ "type": "toolSelection", "disabled": [], "scope": { "profile": "code" } }
```

**明确关闭工具**时，传入空范围。

```json
{ "type": "toolSelection", "disabled": [], "scope": {} }
```

**只查看工作台任务**时，按名称选择列表、状态和输出，避免同时引入 Shell 和任务启动工具。

```json
{ "type": "toolSelection", "disabled": [], "scope": { "profile": "code", "tools": ["tasks_list", "tasks_status", "tasks_output"] } }
```

## 8. 准备与执行

模型返回的 `ToolCall` 携带调用 ID、名称和参数。Core 将调用和来源绑定写入 Thread，随后按调用类型进入调度。只有走独立执行器的路径才需要构造 `ToolInvocation`。

| 阶段 | 共享服务路径                                                                                     | 独立执行器路径                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 准备 | `ToolService::prepare` 或 `prepare_with_facts` 生成审核请求。                                    | [`ToolExecutorReviewer`](../../crates/app-server/src/tool_composition/executor.rs) 生成审核请求和执行载荷，存在执行身份时按调用保存准备状态。 |
| 审核 | [策略路由](../../crates/app-server/src/tool_composition/policy.rs)根据来源和策略版本选择授权方。 | 使用同一审核流程，执行前核对准备记录、绑定和获批的操作。                                                                                      |
| 执行 | 调用服务的执行入口，按需提供执行事实、输出流与交互通道。                                         | `ToolExecutorRuntime` 构造 [`ToolInvocation`](../../crates/tools/src/execution.rs)，交给 `ToolExecutor::execute`。                            |
| 结果 | 返回 `ToolExecutionOutput`，由 Core 提交。                                                       | 适配器将 `ToolExecutionOutcome` 映射到 `ToolExecutionOutput`，由 Core 提交。                                                                  |

准备阶段可解析参数、读取审核证据和确定资源范围。请求中的写入、进程启动或外部操作要等授权后执行。执行器收到的上下文包括选定环境、取消信号和运行权限，还可携带目录授权、工作目录、沙箱范围、网络策略及会话身份。凭据和资源授权由宿主或所属 Provider 提供。

[普通调度器](../../crates/core/src/turn/tool_scheduler.rs)按队列逐个执行本轮调用。[Code Mode](../../crates/core/src/turn/code_mode/) 通过宿主分发嵌套调用。不同轮次可能同时访问同一资源，资源所属服务负责处理冲突。取消请求不保证已发生的副作用可撤销。

## 9. 输出与结果

### 9.1 执行是否有可信终态

[执行器契约](../../crates/tools/src/execution.rs)把业务成功与执行状态分开。

| `ToolExecutionOutcome` | 语义                               | 处理方式                                                            |
| ---------------------- | ---------------------------------- | ------------------------------------------------------------------- |
| `Returned`             | 有可信结果，业务上可以成功或失败。 | 保留 `ToolOutputStatus`、内容和结果确认要求。                       |
| `NotStarted`           | 能证明操作尚未开始。               | 适配器返回失败信息，不将它解释为已经产生的副作用。                  |
| `SandboxDenied`        | 平台执行后端识别出沙箱拒绝。       | 只有能证明操作尚未开始并标记 `SafeToRetry` 的拒绝才可进入升级审核。 |
| `OutcomeUncertain`     | 操作可能已经发生，无法确认结果。   | 适配为 `OutcomeUnknown`，保留不确定性，避免自动重放。               |

[Core 执行逻辑](../../crates/core/src/turn/tool_execution.rs)区分首次执行和升级重试。需要用户决定时，先保存拒绝事实和审批绑定。批准后在重试前提交升级标记。恢复时若已有标记却缺少可信结果，不能再次执行。`MayHaveSideEffects` 也不能自动重放。

### 9.2 模型可见的内容

[`ToolOutput`](../../crates/tools/src/output.rs) 保存成功或错误状态、内容和可选的结果确认原因。内容支持文本、图片、音频和 `Artifact`。不同来源和模型支持的具体内容类型可能更少。

- 执行审批决定是否可以做这件事。结果确认决定已经产生的内容能否交给模型。要求确认时，[执行器适配器](../../crates/app-server/src/tool_composition/executor.rs)暂缓交付，拒绝分享不会撤销已执行的动作。
- `truncate_text` 只在文本超出预算时合并文本并截断，保留其他内容。[`ash-utils-output-truncation`](../../crates/utils/output-truncation/src/lib.rs)统一处理 UTF-8 边界和截断提示。字节上限与近似 token 预算分开计算。
- Core 用 `ToolCallId` 配对调用和结果。供应商适配器负责编码，不能改变工具的业务成功或失败语义。

## 10. MCP 工具转换

[客户端运行时](../mcp.md)维护连接、协议版本、目录和远端名称。[`ash-tools`](../../crates/tools/src/mcp.rs) 将 `McpToolProjection` 转换成函数定义，缺失或为 `null` 的输入 `properties` 补为空对象。[`ash-mcp-extension`](../../crates/ext/mcp/src/composition.rs) 将来源、策略和服务接入 App Server。

[暴露策略](../../crates/app-server/src/tool_composition/mcp_exposure.rs)按聚合后的 MCP 定义计算。最多 15 个工具且序列化 JSON 按每 4 字节约一个 token 估算不超过 5,000 时直接加载。任一条件超限时，普通 MCP 定义整组延迟加载。仅供 MCP App 内部使用的额外路由保持隐藏。

| 入口            | 作用                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------ |
| `tool_search`   | 从所有可发现的延迟工具中搜索。通过复核的结果可在后续模型请求中直接调用。                   |
| `search_tools`  | MCP 兼容搜索，按来源和本轮范围筛选，使用词法索引，最多返回五项。                           |
| `call_mcp_tool` | 根据目录和定义摘要转调具体目标。目录或连接变更后需要重新确认目标。目标仍受范围与策略限制。 |

[MCP 输出转换](../../crates/ash-mcp/src/output.rs)保留文本、音频、图片和资源等内容。`structuredContent` 转为结构化 `Artifact`，`outputSchema` 描述这一部分。`isError` 决定业务错误状态。发送后失去连接且无法确认执行结果时，按不确定结果处理。远端的 `readOnlyHint` 不能单独授权重试。

## 11. 动态工具

[定义适配器](../../crates/tools/src/dynamic.rs)将客户端提供的 `DynamicToolSpec` 转为宿主定义。App Server 通过 [`DynamicToolService`](../../crates/app-server/src/dynamic_tools.rs) 注册和审核，实际执行由客户端通过交互完成。

1. Core 记录调用，在获准后创建 `DynamicToolCall` 交互。工具调用 ID、交互请求 ID 与 JSON-RPC 请求 ID 各自独立。
2. App Server 将请求交给匹配的客户端。响应必须对应原调用，服务核对名称、参数、定义摘要与调用 ID，再将文本或图片转换为结果。
3. 交付后客户端断开且操作可能已启动时，保留断连与未知结果，拒绝迟到响应。不能把同名工具的新连接当作原接收方。

目录更新由装配层发布下一代。进行中的调用不能改写自身绑定。

## 12. 工具搜索

### 12.1 选择候选

`tool_search` 只检索已注册、允许发现的延迟定义。存在延迟工具时，App Server 才注册这个入口。范围过滤也作用于嵌入检索的输入。搜索不会安装插件、建立连接或授予调用权限。

### 12.2 索引与排序

[本地索引](../../crates/tools/src/registry/search.rs)属于当前快照。查询默认返回 8 项，最多 32 项。自然语言查询使用 BM25，优先匹配精确工具名和名称子串。正则查询在本地运行，工具名匹配优先。

[混合搜索](../../crates/app-server/src/tool_composition/search/embedding.rs)由 `toolSearch.mode` 启用，用 `toolSearch.embeddingModel` 指定嵌入模型。向量和 BM25 的结果通过倒数排名融合（RRF）合并。向量只在当前注册表快照内缓存。取消信号传递给查询和文档的嵌入请求。

通过 `toolSearch/configure` 启用 `hybridEmbedding` 时，服务先用不含工具元数据的固定请求检查模型。检查失败不提交配置。已保存的混合配置在启动时不可用，`config/read` 会报告不可用状态，自然语言搜索明确失败。用户切回 `lexical` 后才恢复纯词法搜索。正则和 MCP 兼容搜索仍可独立工作。

### 12.3 搜索后的加载

Core 提交搜索结果。[激活逻辑](../../crates/app-server/src/tool_composition/search.rs)检查搜索结果与原调用的代次是否一致，再在当前快照复核名称、延迟暴露、定义摘要和来源。来源和定义未变时，匹配可以跨目录刷新沿用。没有来源摘要的旧结果只能在原代次生效。

通过复核的工具进入后续模型请求和后续 Code Mode 执行单元。已经发出的请求和正在运行的单元继续使用原快照。MCP 连接代次、定义或来源变化后，旧结果不能授权新目标。

## 13. Plugin 与 Connector 发现

[发现快照](../../crates/tools/src/discovery.rs)描述可安装、可启用或可连接的候选。客户端按自身能力过滤，选择后生成带代次和候选身份的请求。候选本身没有执行绑定。

[Plugin](../plugins.md) 管理包验证、安装、激活与授权。[Connector](../connectors.md) 管理连接状态和认证。只有来源实际就绪并经宿主装配后，工具才可能进入新的注册表。安装成功不能证明对应的 MCP 服务器已就绪。这里的候选发现和[工具搜索](#12-工具搜索)使用不同的数据。

## 14. Code Mode

### 14.1 模型入口与嵌套目录

[Core](../../crates/core/src/turn/code_mode/broker.rs) 按本轮模式构造模型入口。

| 模式           | 模型侧入口                                           |
| -------------- | ---------------------------------------------------- |
| `Direct`       | 普通工具目录。                                       |
| `CodeMode`     | 普通工具加 `exec`、`wait`。                          |
| `CodeModeOnly` | 模型只看到控制入口，普通工具仍可按资格进入嵌套目录。 |

[宿主投影](../../crates/tools/src/code_mode.rs)从快照中选择符合条件的函数定义，规范化 JavaScript 名称并拒绝冲突。映射保留原绑定与定义摘要。[执行单元的目录](../../crates/core/src/turn/code_mode/tool_projection.rs)还要满足本轮范围和当前加载状态。`exec` 和 `wait` 只接受模型直接调用。

### 14.2 调用身份与结果

JavaScript 使用 `tools` 调用已投影的目标。[嵌套调用](../../crates/core/src/turn/code_mode/nested.rs)保留父调用 ID、执行单元 ID 和运行时调用 ID。Core 为子调用生成独立的 `ToolCallId`，再经普通调度器处理权限、交互、取消、结果提交和清理。代码运行时无法直接访问宿主执行器、文件系统、网络或进程。

嵌套调用与结果写入历史。模型从外层 `exec` 或 `wait` 接收显式输出，避免重复注入内部记录。[结果转换](../../crates/core/src/turn/code_mode/response.rs)保留普通字符串，纯文本错误使调用失败。有结构化内容时返回 `{text, content, isError}`。一次让出执行权不会结束所有嵌套操作。

### 14.3 进程与会话

[`ash-code-mode-host`](../../crates/code-mode/README.md) 在独立进程运行 V8。后端按需启动并复用 Host，通过 [stdio 协议](../../crates/code-mode-protocol/src/lib.rs)传递请求、响应、事件和工具回调。协议版本与容量上限由该模块维护。

每个执行单元固定自己的工具目录。单次观察的 `maxOutputTokens` 限制返回的文本，执行预算和会话存储另行限制。Turn 结束时清理该轮执行，线程会话可以保留已确认的共享值。Host 退出后，后续新执行可以导入最后确认的快照，但不能恢复旧执行单元或重放结果不明的工具调用。

## 15. 图片精度与资源

[图片精度决策](../../crates/tools/src/image_detail.rs)记录请求值、生效值和原因。未指定精度时保留供应商默认值。显式 `Auto` 与未指定分开处理。来源限制可下调精度。模型不支持 `Original` 时，该请求回退到供应商默认值。模型请求边界还要核对最终支持的精度。

图片精度只决定模型如何读取已获准的图片。远端地址由[附件接入层](../../crates/attachments/src/lib.rs)处理。解码、字节和像素限制、格式、元数据、缩放及缓存由 [`ash-utils-image`](../../crates/utils/image/README.md) 负责。文本截断不等于图片资源限额，日志也不能包含完整数据 URL 或图片字节。

## 16. 供应商适配器

[`ash-api`](../models/model-api.md) 将已选中的函数定义、内容和有效图片精度编码为供应商请求，再把响应转换成共享协议值。供应商适配器不重新查询宿主目录，不根据供应商名称改变目标绑定，也不能为了通过参数校验而静默放宽约束。

供应商的调用 ID、宿主的路由键、服务连接和界面交互分别有自己的生命周期。跨协议传递时以经过校验的 `ToolCallId` 配对结果，保留原始调用来源。传输格式差异不改变工具授权、重试和恢复规则。

## 17. 安全、错误与诊断

### 17.1 信任边界

工具说明、Schema、MCP 注记、插件元数据、动态结果和模型参数都可能来自外部。宿主依据可信来源、实际目标和所需能力选择策略。界面显示“读取”、工具归到某集合、插件已签名或模型能看到工具，都不能直接证明操作可执行。

### 17.2 错误归属

[共享层错误](../../crates/tools/src/error.rs)描述身份、定义、Schema、适配、注册和检索失败。外部服务与执行器报告操作是否已经开始、是否有可信结果。Core 负责恢复和轮次决策，App Server 负责 RPC 映射。对外错误保留可操作的原因，避免泄露凭据、完整调用参数、资源内容或原始协议帧。

A model may request multiple calls in one response when its profile enables
`parallel_tool_calls`. The ordinary scheduler executes them in committed order.

An ordinary tool failure returns an error result to the model. The
[scheduler](../../crates/core/src/turn/tool_scheduler.rs) checks for repeated
failures before taking more work. Core [rebuilds the streak](../../crates/core/src/tool_failure_streak.rs)
from committed calls and results in result order within the Turn. A success,
a different tool or a different digest of canonical arguments resets the count.
The third consecutive failure adds a reminder to change approach. The fifth
fails the Turn with `toolRepetition` at the next scheduling check, even after
a restart. Policy denials have a separate interruption rule.

### 17.3 工具缺失或调用被拒绝

| 现象                 | 先核对什么                                                         |
| -------------------- | ------------------------------------------------------------------ |
| 能导出，实际目录没有 | 平台条件、组件来源、宿主能力、连接和注册表刷新。                   |
| 已注册，模型看不到   | 产品组合、精确名单、角色上限、禁用项、加载方式和 Code Mode。       |
| 搜索命中后不可用     | 原搜索调用的代次、当前定义摘要、来源和连接是否变化。               |
| 已批准，执行仍失败   | 原绑定、审批对应的参数、工作目录、连接、用户选定的资源和撤权状态。 |
| 已提交结果，资源仍在 | 区分调用级资源与跨调用资源，检查旧服务是否收到了本轮结束通知。     |

### 17.4 查看工具目录与范围诊断

在 IDE 打开 **设置 → 聊天 → 工具**，在 Agent Window 打开 **设置 → 工具 → 工具目录**。内置工具按用途分组，扩展和 MCP 工具按提供方分组。可按工具名、来源或类别搜索，展开条目查看完整说明和访问要求。Agent Window 跟随当前会话的执行主机。隐藏工具仅供查看。

组开关旁显示已选择数和可选总数。搜索时，组开关只更改匹配项。设置页将关闭的工具 ID 保存在用户设置 `chat.tools.disabled` 中，对所有窗口新发送的消息生效。聊天中的“配置工具”可进一步限制当前对话。已选择的工具仍受功能开关、会话范围和权限限制。

在命令面板运行 **开发者：查看 Agent 工具目录**（Developer: Show Agent Tool Catalog）。[命令](../../src/ash/workbench/contrib/preferences/browser/preferencesActions.ts) ID 为 `workbench.action.chat.showToolCatalog`。每次运行都会刷新并打开一个新的只读 JSON 快照，旧快照保留原内容。

快照包含 `profiles`、`categories` 和 `toolSets`。工具集的 `kind` 区分来源分组和能力集合。目录包含被禁用的工具，不能据此判断某轮实际可用的权限。

`agent/tools/read` 按发起请求的窗口连接筛选宿主工具，并同步筛选来源分组和工具集。例如，模型评测和绑定画布编辑需要 Agent Window 的应用宿主。传入 Session ID 时还会应用对应的 MCP 排除规则。`agent/capabilities/read` 提供沙箱等能力诊断。定位特定轮次的问题，还需查看该轮快照、请求定义与实际审批记录。

## 18. 产品组合规划

**本节属于规划。** 当前可用字段和示例见[范围解析](#74-范围解析)。现有 Profile 只有一份 `sets`，指定 Profile 后，这份集合既提供缺省成员又限制显式选择。它还无法分别表达产品上限、默认值和可选项。

### 默认启用与可选组合

目标方案由可信的 Session 或 Agent 上下文确定产品上限。产品分别声明默认和可选集合。没有显式选择时使用默认集合。有显式选择时，只对所选集合和精确名称取并集，再与上限取交集。空范围保持为空，更换输入 Profile 不能扩大上限。所有固定入口都应归入业务集合，包括发现和运行控制工具。名单冻结后不能再补入被排除的入口。

下表列出 [目标 ToolSet](tool-plan.md#目标-toolset) 中需要单独决定启用条件的集合。默认选中只影响候选范围，工具还要经过注册、加载和操作审核。

| 目标集合                                                | Code 默认选择         | 条件与边界                                                                                                    |
| ------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `tasks`                                                 | 选中                  | 发起连接须提供有效工作区与 Tasks 能力。与 `execution` 独立选择，单选一组不带入另一组。                        |
| `permissions`                                           | 交互式会话选中        | 策略允许，且 Desktop、TUI 等宿主有可用的权限响应通道。无人值守且无法询问时不提供，也不自动同意。              |
| `remote_tasks`                                          | 关闭                  | 用户或可信任务配置显式启用，需要任务投递服务、目的地、连接与对应授权。SSH 连接和 Agent 协作不会自动启用投递。 |
| `memory`、`history`、`notes`、`consultation`、`waiting` | 分别选中              | 可独立排除。各自检查用户同意、Thread 授权、顾问配置与成本、等待时限和取消条件。                               |
| `tool_discovery`                                        | 选中                  | 统一管理 `tool_search`、`search_tools` 和 `call_mcp_tool`。只选发现入口不能获得任何目标工具。                 |
| `code_mode`                                             | 启用 Code Mode 时选中 | 同时管理 `exec`、`wait`，嵌套工具仍独立选择。若 `CodeModeOnly` 缺少必要入口，应报告配置冲突。                 |

只选择文件和搜索工具时，如需请求更多目录权限，还要选择 `permissions`。获准访问新目录也不能扩大本轮工具名单。只查看远程任务时，可以选择 `remote_task_targets`、`remote_task_list`、`remote_task_read`，排除 `remote_task_send`。实际跨机器投递仍需用户指示和操作授权。

### 成员迁移与外部来源

| 迁移对象   | 目标行为                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 集合与成员 | 按[目标集合](tool-plan.md#目标-toolset)迁移。对尚未确定归属的成员显式决定范围，避免无意扩大或缩小既有选择。                                               |
| 旧分类     | 移除分类筛选和目录分类列。将已保存的分类限制转成不扩大范围的精确选择，无法保留限制时明确报错。                                                            |
| 成员复用   | 同一工具只注册一次。多个集合引用时按精确名称去重，取消一组不移除其他已选组仍引用的成员。精确禁用项优先。                                                  |
| 操作边界   | Agent 自身和委派上限分别生效。需要只读时，复合工具仍要限制实际动作。                                                                                      |
| 外部贡献   | 产品按具体 Provider 或 MCP 连接身份声明接纳规则，明确是否接纳将来新增的工具。自报标签、连接成功和搜索命中不能替代[来源授权](../plugins.md#101-两层授权)。 |
| 生效时间   | 默认和可选组合调整在新 Turn 生效。撤权和连接失效仍影响当前操作。Cowork 与 Design 接入能力时分别声明组合，不能自动继承 Code。                              |

## 19. 验证范围

The [October 2026 comparison](../research/tools/CODEX_CURSOR_ASH_VSCODE_TOOL_COMPARISON_2026-10-01.md)
records the tool sets used in that study. Use the [live catalog](tool-catalog.md)
to check the definitions exported by Ash.

| 依据                                                                                                                                            | 可以验证什么                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [装配与热更新测试](../../crates/app-server/src/tool_composition_tests.rs)                                                                       | 请求期间换代、旧绑定保留、审批与重试、跨代服务清理。                                                        |
| [执行器测试](../../crates/app-server/src/tool_composition/executor_tests.rs)与[结果确认测试](../../crates/core/src/turn/result_review_tests.rs) | 执行上下文、输出约束、确认前暂存，以及恢复后避免重复执行。                                                  |
| [Computer Use 测试](../../crates/app-server/src/server/computer_use/tests.rs)                                                                   | 不启动提供程序即可检查定义、名称解析、参数和策略。窗口选择、观察与撤权的完整流程仍需 Windows x64 实机验证。 |
| [检索评测](../../crates/tools/src/registry_search_eval_tests.rs)                                                                                | 本地词法排序、干扰项和受控语义排名的合并。具体嵌入模型的召回质量需要单独测量。                              |

已有受控评测记录中，BM25 在 20 项和 160 项目录上的首位命中率分别为 95% 和 91%，前三位命中率均为 100%。在 10 个中文与同义查询上，纯词法首位命中率为 0%，加入受控语义排序后为 100%。这些数字只描述该组样例。

以下情况需要单独核实。

- [Hosted search](../../crates/model-provider-info/docs/model-template.md#26-hosted-web-search) takes priority. Otherwise the single `web_search` function uses the [connection’s search service](../../crates/model-provider-info/docs/model-template.md#27-standalone-provider-web-search) or a fallback supplied by the [host](../../crates/app-server/src/local.rs).
- The [host web tools](../../crates/app-server/src/web_read.rs) remain available without a search backend or browser window. [Routing tests](../../crates/app-server/src/web_read_tests.rs) cover network decisions, redirects and turn-local [snapshots](../../crates/ext/web-search/src/read/snapshot.rs). [Research tests](../../crates/app-server/src/web_read/research_tests.rs) cover separately approved thumbnails and PDF screenshots.
- The [PDF worker](../../crates/pdf-worker/src/text_layer.rs) handles a specific TeX extraction error. If a Latin Computer Modern font emits Han characters and shares a Unicode map with a Chinese font, a temporary copy lets PDFium use the embedded Latin encoding for text and character positions. Rendering and edits always use the original document.
- [Citation checks](../../crates/ext/web-search/src/verification.rs) use successful results bound to trusted web tools in the current turn. After a paper or image search, the host first points out a requested PDF or license page that still needs a read. The [research instructions](../../crates/ext/web-search/src/verification/research.md) guide the final answer, including text-only limitations when images are unavailable. Normal turns run these local checks without a separate model review.
- In native Chat, choose **Add context → Deep search** to research one message. The selected option can be removed before sending. It asks the model to read primary sources, compare independent evidence and cite findings. A Deep search message queues its own turn during an active reply. Ordinary messages sent during Deep search also queue separately unless the user explicitly steers the running turn, replies to a question or wakes a sleeping task. The optional `deepSearch` field of `toolSelection` is frozen on admission. It does not change provider selection, tool access or network approval. For a factual citation that points to an unread search result, Deep search first requests the page through the regular approval path. Only this mode requests a [semantic review](../../crates/ext/web-search/src/verification/audit.rs) after the local checks pass.
- The verifier uses the same model with [separate instructions](../../crates/ext/web-search/src/verification/audit.md), no tools and no conversation history. The input pairs claims with excerpts from their cited pages. Inline links constrain the evidence for the accompanying claim. List items can share an endnote and still receive separate verdicts. A link label that states a result is a claim. A page label alone identifies a location. The text budget favors matching terms and measurements on long pages. Image references resolve only to images already supplied by the specified tool call. For a cited Commons page, the Wikipedia index can also establish which article returned that file. The index cannot establish its license, authorship or appearance.
- The model classifies each claim as supported, contradicted, insufficiently supported or nonfactual. The host checks coverage, duplicate IDs and passage ownership. It also checks the cited file license and flags conflicting percentages, allowing rounding and checking nearby passages from the same page. These checks cannot prove which subject a value belongs to. For a contradiction, the writer receives the disputed text and original passages. The reviewer's paraphrase can lose precision, so it stays out of the rewrite. For a gap, the reviewer can identify what evidence is missing. A missing literal match can lead to another read of the same snapshot without a keyword filter. The model can still miss a change in scope or reject a valid translation. Agreement with a cited passage cannot establish the reliability of the source.
- [Turn tests](../../crates/app-server/src/web_read/verification_tests.rs) cover retries across approvals, source isolation, usage accounting and withholding a rejected draft. Reviews and revisions count toward usage and diagnostics. Each review allows one retry for a transient provider failure or an invalid response. Only a format retry adds instructions. Missing evidence can prompt a focused read with normal approval. For example, a mismatched image citation can prompt a read of the file page for an actual preview. A disputed claim can lead to a revised answer and another check. During correction the model can receive a short draft with verified links as untrusted data. This lets it edit a disputed fact while preserving citations and disclosures. Three correction attempts are shared across the turn. Unresolved drafts stay out of the chat stream and transcript.
- The [opt-in research test](../../crates/app-server/src/web_read/live_tests.rs) runs a real model with the three research tools. It uses a fresh thread, a small public host allowlist, the test profile's PDF worker and matching PDFium runtime. It matches the paper and image index results to the attachments, page reads and cited URLs. The fixture also checks the figure color or a text-only disclosure, and the license of the known file. Review the remaining claims separately. With `--nocapture`, the opt-in test prints rejected drafts and feedback so a correction can be distinguished from a first-pass success or a withheld answer. For example, run `ASH_WEB_LIVE_MODEL=gpt-6-luna just test ash-app-server-runtime --lib -- --ignored --exact web_read::tests::live::live_research_with_bound_model --nocapture` with a signed-in account. For a local Chat Completions server set `ASH_WEB_LIVE_LOCAL_PORT` and use its model ID. Set `ASH_WEB_LIVE_TEXT_ONLY=1` to restrict the test model's declared inputs to text for comparison. Select `ASH_WEB_LIVE_CASE=resnet`, `yolo` or `gpt3` for additional papers. The default is `attention`. Use `ccl` for a separate Chinese PDF and HTML cross-check at ACL Anthology. That case reads two specified URLs without using either index. To exercise another wording or language for an additional arXiv paper, pass a public test prompt in `ASH_WEB_LIVE_QUERY`. The assertions still require the selected paper and facts. The test uses ordinary search by default. Set `ASH_WEB_LIVE_DEEP_SEARCH=1` to send the same turn option as Chat. Set `ASH_WEB_LIVE_EVIDENCE=1` only for public fixtures to log the exact passages and allowed IDs for the review.
- `list_available_plugins_to_install`、`request_plugin_install` 属于规划中的发现入口。共享发现请求类型无法证明 Agent 已可调用它们。
- 动态工具原连接断开后的持久化重启恢复，以及图片数据 URL 的字节、像素、MIME 限制和跨供应商编码，都需要独立的端到端验证。
