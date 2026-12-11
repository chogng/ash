# Slash Commands 与 Slash Launcher 架构

> 本文拥有 Slash Commands 的跨产品语义、运行时边界与当前接入状态。Rust 实现细节由
> [`ash-slash-commands` README](../crates/slash-commands/README.md) 拥有；通用斜杠启动面板
> （Slash Launcher）的实现契约由
> [`ash-slash-launcher` README](../crates/slash-launcher/README.md) 拥有；App Server wire snapshot
> 由 [`app-server-api.md`](app-server-api.md) 拥有。Slash Command 与
> Instructions/Skills/Agents artifact 的关系由
> [`agent-customizations.md`](agent-customizations.md) 统一定义。

## 共享命令与入口扩展

本节覆盖 TUI、独立 IDE 和 Agents Window Code。每个入口组合一份可执行目录。App Server 发布任务和 Code 命令，客户端按输入框能力选择可用的服务端命令，再加入本地绑定。

| 命令                                                                                                                                                                                                                                                                                                                                                           | 可用入口                                          | 定义与执行                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `/ask`、`/plan`、`/debug`、`/swarm`                                                                                                                                                                                                                                                                                                                            | TUI、IDE、Agents Window Code                      | `TaskSlashCommand` 提供共享定义，App Server 解析任务请求                                                                     |
| `/side <question>`                                                                                                                                                                                                                                                                                                                                             | TUI、IDE、Agents Window Code、支持旁支的 Ash Chat | 从来源轮次创建独立旁支，终端切换到旁支，桌面并排打开                                                                         |
| `/btw <question>`                                                                                                                                                                                                                                                                                                                                              | TUI、IDE、Agents Window Code、支持旁支的 Ash Chat | 在当前对话中显示顺问，顺问使用独立上下文                                                                                     |
| `/review [focus]`                                                                                                                                                                                                                                                                                                                                              | Agents Window Code                                | 审查当前工作目录中的改动，结果返回当前对话。通过「在新会话中运行代码审查」显式创建审查会话                                   |
| `/advisor`、`/compact`、`/init`、`/team`、`/develop`                                                                                                                                                                                                                                                                                                           | TUI、IDE、Agents Window Code                      | App Server 目录，客户端使用对应的执行绑定                                                                                    |
| `/extensions`、`/lsp` 、`/permission`、`/plugins`、`/skills`                                                                                                                                                                                                                                                                                                   | TUI、IDE、Agents Window Code                      | `ProductSlashCommand` 提供共享定义，各端打开自己的控件。桌面 `/extensions` 保留手输兼容                                      |
| `/guardian`                                                                                                                                                                                                                                                                                                                                                    | IDE、Agents Window Code                           | `ProductSlashCommand` 提供定义，打开项目审核资料管理                                                                         |
| `/new`、`/config`、`/recap`                                                                                                                                                                                                                                                                                                                                    | TUI、IDE、Agents Window Code                      | 客户端绑定。`/config` 在 TUI 显示配置，在桌面打开聊天设置。`/recap` 调用 App Server 生成回顾                                 |
| `/add-dir`、`/archive`、`/branch`、`/cd`、`/connectors`、`/dashboard`、`/desktop`、`/diff`、`/effort`、`/export`、`/fork`、`/help`、`/home`、`/hooks`、`/ide`、`/issue`、`/mcp`、`/memories`、`/model`、`/pr`、`/quit`、`/resume`、`/rewind`、`/shortcuts`、`/status`、`/statusline`、`/subagents`、`/theme`、`/usage`、`/voice`、`/debug-context`（调试构建） | TUI                                               | 终端按能力注册。`/ide` 切换 IDE 上下文，`/desktop` 打开桌面继续会话，`/diff` 查看当前对话变更，`/usage` 查看上下文和账户额度 |

IDE 的 Quick Chat 使用同一份桌面 Code 目录，普通问题默认以 `/ask` 提交。Agents Window 的 **Open IDE** 是窗口操作，Code 标题栏还可在 IDE 中打开当前会话。

输入 `/` 打开命令选择器。TUI 中，Tab 补全候选，Enter 执行完整命令。选中 `/statusline`、`/usage` 等无参数的面板命令时，Enter 直接打开面板。光标后的草稿已有正文时，确认候选只补全命令名并保留正文。桌面接受候选后，提交草稿才调用命令。对话与资源使用 `@`，Skill 使用 `$`。见[输入补全](chat.md#输入补全)。

| 用户看到或产品要做的事        | 正确抽象                 | 谁决定内容                |
| ----------------------------- | ------------------------ | ------------------------- |
| 输入 `/` 后出现快速选择面板   | Slash Launcher           | 产品选择并组合列表        |
| TUI 展示可执行 `/command`     | Slash Command list       | `ash-code` 的命令 adapter |
| TUI/Desktop 展示可调用 Skills | `$name` Skill selector   | 客户端的 Skill adapter    |
| 客户端展示对话或资源等上下文  | `@` context selector     | 对应上下文来源            |
| 提交命令或附加上下文          | 来源自己的 typed binding | 对应产品/领域 owner       |

App Server 在 `initialize.slashCommands` 发布服务端命令。TUI 的 `/` 补全、`/help` 和提交读取同一份合并目录。桌面的 `/` 补全、输入帮助和提交也读取各输入框的同一份目录。桌面继续从 App Server 获取 Skill 与文件候选。行布局、DOM、WGPU、Ratatui 绘制和平台输入事件留在各呈现层。

命令候选先按名称相关程度排序：完整名称、开头、连字符后的词首、连续片段、有序字符；然后按 description 的词首、连续片段、有序字符排序。`/cofig` 因而能找到 `/config`，`/settings` 也能找到描述中写有 settings 的命令。单字符仍只匹配名称开头，避免候选过多。候选检索忽略 ASCII 大小写；命中字符逐字加粗，未选中候选使用主题前景色，选中候选使用选中色。名称开头匹配可默认选中；词中、跳字和 description 命中只展示候选，需先用方向键或点击选择。每个命令只有一个名称。桌面使用 Sessions Manager 搜索和恢复会话，TUI 使用 `/resume`。只有补全为完整规范名称后才会执行。

## 顺问与旁支

- `/btw <问题>` 在当前对话中发起只读顺问。桌面在来源轮次下方显示可折叠的顺问块，终端在同一轮次下显示问答。两端可以继续同一轮次的顺问。
- `/side <问题>` 创建独立旁支。终端切换到旁支，桌面并排打开。后续问答保存在旁支的记录里。
- 两者都需要已有轮次，并在发起时固定一份来源历史。顺问随来源对话恢复，主线模型仅接收主线记录。将顺问回复带入主线时，桌面可用「引用到主对话」，终端可将回复复制到主输入框，发送后生效。

## Launcher 分层

`ash-slash-launcher` 只接受产品构造的 `SlashLauncherList`，并返回稳定的 `(list_id, item_id)` 选择。它不依赖 `ash-slash-commands`，但产品的 `/` 入口只传 Slash Command list：

- TUI、Desktop 和 app 都只传 Slash Command list；
- `$` Skill selector 和 `@` context selector 使用各自的 catalog、typed binding 与输入状态；
- 新命令列表通过产品 adapter 加入，不修改 Launcher 的领域模型。

选中项的业务 target、执行 handler、Skill 上下文注入和授权都留在列表来源。Launcher 不允许按展示
名称猜测业务对象，也不拥有 App Server protocol。

**当前状态**：通用 crate、列表组合、查询和选择状态已经实现；三种产品尚未迁移到该 crate。下面
表格描述的是迁移前的现有 Slash Command 接入，不能据此把 Skill projection 当作 Launcher 的长期
抽象。

| 现有 Surface  | Catalog 来源                            | Core/adapter                                                  | Renderer owner                                                              |
| ------------- | --------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| TUI           | built-ins + initialize snapshot         | 直接使用 `ash-slash-commands`                                 | Ratatui popup                                                               |
| Codex Rust UI | local `/model` + initialize snapshot    | 直接使用 `ash-slash-commands`；该端另拥有 model picker        | WGPU composer interaction rows                                              |
| Desktop Chat  | Workbench actions + initialize snapshot | canonical generated `SlashCommandDefinition` + action binding | Stanza completion widget；textarea/legacy editor runtime 可复用同一 catalog |

TUI 与 Desktop 的 Skill adapter 独立消费 `skills/list` metadata，并为 `$name` 候选绑定 exact pinned `SkillRef`；Skill 不再生成 command definition，也不参与 Slash Command 冲突检查。

## 所有权与执行

```text
App Server composition
  → initialize.slashCommands (immutable server snapshot)
  → client selects supported server commands and adds executable local commands
  → validated SlashCommandCatalog
  → input/query/matches/selection/completion
  → renderer projection
  → activation
      local  → client product command
      server → task message or command binding（`/plan` → task message，`/compact` → CompactContext）
```

`SlashCommandDefinition` 是三端共享的 Slash Command catalog entry model，不是被调用对象的领域
model。`origin`、Workbench `actionId` 和 TUI dispatcher identity 都是与 entry 分离的 client binding。Skill `SkillRef` 属于 `$` selector，不能包装成 Slash Command。Skill authority 继续拥有 enablement、compatibility 和 activation validation。

Server-advertised Slash Command 必须有真实执行语义，不能仅凭 origin 猜测统一分发。当前内置
`/compact` 由 Desktop 直接调用 `SessionRequest::CompactContext`，以独立 Turn 执行并把成功或失败留在
当前对话；它不会把 `/compact` 文本发给模型。其他 server prompt command 继续把 unchanged invocation
作为普通 `StartTurn.input`。当前 `/team` 与 `/develop` 也通过 `StartTurn.input` 传输，但 App Server 识别后交给持久工作流执行，控制命令不会作为普通提示词调用模型；当前 `/team` 管理的是一次协作任务，持久成员组织另见 [Agent Team](../crates/teams/README.md)。命令契约见 [Develop 当前命令](develop.md#当前可执行命令) 和 [Agent 树](core-multi-agent.md)。Local command 必须存在真实 client execution path，否则不能进入 catalog。

`/ask`、`/plan`、`/debug`、`/swarm` 通过普通消息和队列提交，保留附件。App Server 受理时解析任务命令，队列保存命令身份，Core 在 Turn 中冻结指令和权限约束。只读请求不能通过追加消息转为执行。见 [Agent 任务命令](../crates/task-command-templates/README.md)。
活跃回合中的 `/compact` 保留草稿，等回合结束后可重新提交。
Ash TUI 的 `/theme` 是设备本地设置。无参数时打开由 `theme` 拥有的固定 Ash Code
Theme picker，带 ID 时静默直接切换；Theme picker 不启用搜索，通用 `ListSelection` 则以显式
的上下焦点移动进入 SearchBox。其他 built-ins 属于 TUI coordination。任意 local/server 同名都拒绝
整份合并结果，不按客户端优先级静默覆盖。Skill 与命令使用不同前缀；同名 Skill 仍因来源歧义不进入无来源限定的 `$name` 候选，但不会覆盖或屏蔽 `/name` 命令。

## 参数模式与行内虚提示

命令定义通过 `argument_mode` 声明是否接受参数，通过 `argument_hint` 声明输入框光标后的参数占位虚提示（Ghost Text）。

### 1. 参数模式

| 模式 (`argument_mode`) | 含义         | 行为表现                                             |
| :--------------------- | :----------- | :--------------------------------------------------- |
| `none`                 | 不接受参数   | 命令后若输入额外参数，整行不作为该命令执行           |
| `required`             | 必须提供参数 | 提交时若缺少参数则提示错误或拒绝执行                 |
| `optional`             | 参数可选     | 无参数时触发默认行为或打开选择面板，有参数时直接应用 |

### 2. 占位虚提示与内置命令规范

`SlashCommandDefinition` 的 `argument_hint`（Rust `Option<String>`，TypeScript `argumentHint?: string`）定义参数占位符。占位符遵循统一规范，使用尖括号包裹小写描述（如 `<path>`）：

| 命令          | 模式       | 虚提示 (`argument_hint`)            | 说明                                                                                                 |
| :------------ | :--------- | :---------------------------------- | :--------------------------------------------------------------------------------------------------- |
| `/cd`         | `required` | `<path>`                            | 切换工作目录                                                                                         |
| `/add-dir`    | `required` | `<path>`                            | 添加工作区目录                                                                                       |
| `/export`     | `required` | `<path>`                            | 导出当前对话内容                                                                                     |
| `/model`      | `optional` | `<model> [effort]`                  | 切换模型与思考量级别（如 `openai/o3-mini high` 或 `clear`），无参数打开选择器                        |
| `/theme`      | `optional` | `<theme>`                           | 切换主题，带参数直接设置，无参数打开选择器                                                           |
| `/permission` | `optional` | `<manual\|auto\|bypassPermissions>` | 选择下一轮权限，无参数打开菜单；替代 `/policy`                                                       |
| `/guardian`   | `optional` | `[setup]`                           | 在 IDE 和 Agents Window Code 打开项目审核资料管理；`/guardian setup` 使用同一入口                    |
| `/resume`     | `required` | `<session-id>`                      | 恢复指定会话                                                                                         |
| `/rewind`     | `required` | `<checkpoint>`                      | 回退到指定检查点                                                                                     |
| `/branch`     | `optional` | `<name>`                            | 从当前节点复制分支并立即切换；不启动模型                                                             |
| `/fork`       | `optional` | `<prompt>`                          | 复制当前对话到独立 session，留在当前会话；有 prompt 时后台执行，无 prompt 时等待输入；结果不自动回传 |
| `/new`        | `optional` | `<prompt>`                          | 新建会话，可选初始提示语                                                                             |
| `/compact`    | `optional` | 无                                  | 压缩上下文，由服务端声明                                                                             |
| `/help`       | `none`     | 无                                  | 显示帮助信息，不接受参数                                                                             |

### 3. 虚提示交互生命周期

- **激活条件**：输入完整合法命令后键入空格，参数文本尚为空（或仅包含空白），且光标位于末尾。
- **隐藏条件**：光标离开末尾（如回退编辑命令名），或用户开始键入非空白参数字符时，虚提示立即消失。
- **呈现规范**：输入框在光标后以置灰弱化样式（如 `context.muted()`）绘制虚提示；光标保持在实际输入的空格处，不移动物理光标，实际输入文本也不包含占位符内容。

## Extensions 与领域管理入口

产品分类见 [Extensions 的产品层级](editor-extensions.md#extensions-的产品层级)。IDE 和 Agent Window 从侧边栏打开 Extensions，在 Marketplace 搜索和安装，在 Installed Extensions 管理已安装内容；Ash Code TUI 保留终端命令入口。命令只打开对应功能；安装状态由
[`Core Plugins`](../crates/docs/core-plugins.md#一个包入口多个领域消费方) 统一持有。

| 入口                       | 用户操作                                                                                    | 安装相关操作                               |
| -------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Extensions / `/extensions` | Desktop 使用侧边栏；TUI 使用 `/extensions` 搜索所有来源、查看包内容与版本、安装、更新、卸载 | 使用同一个 Core Plugins 服务               |
| `/skills`                  | 查看可用 Skill、启用/停用、查看诊断；通过 `$name` 调用                                      | 在 TUI 中用 `/extensions` 搜索可安装 Skill |
| `/lsp`                     | 查看当前语言与服务器、配置启用状态和路径、检查运行故障                                      | “查找服务器”打开 Extensions 的语言筛选     |
| `/plugins`                 | Ash Code 管理已安装插件的启停；IDE 和 Agent Window 打开 Installed Extensions                | 包更新和卸载由 Extensions 提供             |
| MCP、Connector 领域        | 管连接、认证、工具与运行状态；当前不新增 Desktop slash command                              | Extensions 提供对应 capability 筛选        |

- package 是版本和卸载单位；一个 Plugin 包携带的 Skill、MCP 等能力不分别安装，也不重复登记。
- 领域页面可直接提供安装按钮，但必须调用同一个包管理服务，并明确显示实际安装的整个包。
- 包搜索支持 package family 和 capability 筛选；领域入口按 capability 查询，包含 Plugin bundle 中的能力。
  `/lsp` 按当前编辑器语言 ID 查询明确的 executable 路由。
- 搜索命中语言包不代表其中每种语言都有 LSP；服务器路由必须来自已验证 catalog 的明确声明。
- 安装、更新和卸载通知使领域重新读取状态；进程、文档、认证、启用设置仍归各领域管理。

Web/Electron Chat 与 Ash Code 共用 `ProductSlashCommand` 的命令定义；Rust 直接读取，TypeScript 由协议生成器生成 `PRODUCT_SLASH_COMMANDS`。名称、描述、参数模式和占位提示只在共享契约中声明，各端绑定自身面板，不加入服务端会话命令。Desktop 的 `/extensions` 仅保留手动输入兼容，不进入聊天补全候选；`/plugins` 仍可发现和调用。
手动输入 `/extensions [query]` 仍打开并搜索包；Web/Electron 的 `/lsp [language-id]` 打开设置的“编辑器 → 语言服务器”并设置查找语言，日志与运行故障通过 Output 和状态栏查看，Ash Code 保留终端服务器面板；`/plugins` 与 `/skills` 不接受参数。
页面提供 Tab/方向键导航、Alt+F1 帮助与独立 accessibility verbosity 设置。安装前展示完整包的版本和能力；
已安装列表按安装记录 ID 管理，同包多版本不会混用；目录不可用时仍可读取本地安装列表并卸载。
Skill 启用和 LSP 配置使用后端配置 revision；遇到冲突保留输入并提示刷新，不自动覆盖。
Ash Code 同时注册 `/extensions [query]`、`/plugins`、`/lsp [language-id]`，命令直接打开终端面板。
Ash Code 的 Skills、Extensions、MCP、Hooks、Plugins 共用扩展面板的五个页签，领域命令进入对应页签。停用项在标题后显示红色 `[disable]`，不再用 All / On / Off 筛选。Plugins 以准确版本、摘要和 revision 启停已安装插件。Extensions 按包身份中的来源分组；Enter 和左右键展开收起来源，来源内用原分类名称作为行标题，包详情仍用左右键展开收起。
`/` 聚焦搜索，`i` 打开安装审阅，`u` 打开卸载确认，`r` 刷新 Extensions 或 Plugins。Tab/Shift+Tab、方向键和 Esc 沿用 Config 面板的焦点与返回规则；安装前仍审阅整个包，已安装版本按具体安装记录更新和卸载。
`/lsp` 的 Available、Configured、Directories 页签显示可用服务器、配置和会话目录；输入语言 ID 后进入
Extensions 精确路由搜索。可用表示已启用且程序可解析，不表示进程已启动。
Ash Code 的 `/skills` 只管理已发现的技能，安装技能从 `/extensions` 进入。`/mcp`、`/connectors`、`/lsp` 的获取入口进入同一个 Extensions；语言服务器配置统一由 `/lsp` 管理，Config 不再重复提供页签。
分类不对应独立来源：Ash 发行配置已包含 `ash` Extensions，只有接入另一个独立目录才需要增加来源与信任根。
终端在显示边界翻译共享命令描述和参数提示；面板动态文案使用翻译模板，包名、语言 ID、路径、权限标识和第三方描述保持原文。
终端使用共享列表的 Tab/方向键、搜索与鼠标路径；请求期间可按 Esc 关闭，迟到结果不会重开面板。

## Config 边界

`initialize.slashCommands` 不进入通用 config，也不由 slash command view 读取 config。它是 connection
初始化时冻结的 server capability snapshot。`skills/changed` 只使客户端重建独立 `$` selector catalog，不修改 Slash Command catalog 或 server snapshot。

## 当前限制

Rust surfaces 直接共享 `ash-slash-commands` 的 headless state。Desktop 直接消费同一个 generated
`SlashCommandDefinition` model，并由 Stanza Editor 的通用 completion/session state 投影交互；TypeScript
只保留运行时 catalog binding。Rust crate 与 Desktop adapter 共同执行
`crates/slash-commands/fixtures/conformance.json`，确保名称校验、大小写、候选排序和参数规则一致。

## 修改影响

新增 wire 字段先修改 `ash-app-server-protocol` 并重新生成 TypeScript/schema。修改名称、参数、匹配或
输入规则必须同时更新 crate tests、跨运行时 fixture、TUI/Rust UI adapter tests 和 Desktop tests。
纯视觉变化只修改对应 renderer，不得把 host-specific state 反推到 catalog 或 protocol。

## 在桌面与终端间继续会话

- 本机 Code 会话可从桌面命令面板选择「在终端继续」。Ash 使用已安装的 CLI，在该会话的工作目录运行 `ash resume SESSION_ID THREAD_ID`。
- 在终端输入 `/desktop`，可在关联的 Ash 窗口打开原会话。两端保持打开并实时显示同一个任务的输出。等待审批或输入时，按 F8 可发起同一操作。如果正在编辑待输入的答案，先完成编辑或按 Esc 退出编辑。桌面确认接管后处理原任务的审批和待输入。终端可在接管成功后手动退出。终端仍承载的任务继续由终端处理。
- 主对话和 `/side` 旁支各自保留原来的会话身份。`/btw` 问答随来源轮次一起恢复。
