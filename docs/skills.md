# Skill 指令系统

[Learning in Ash](learning.md#skill-evaluation) describes the separate lifecycle for approved, text-only methods in a session's Skill catalog.

> TUI 和 Desktop 用 `$name` 选择 Skill，用 `/skills` 管理目录。
> [运行时分工](#5-运行时分工)说明如何选择和加载 Skill。开发时可查阅[读取限制](#17-读取限制与上下文预算)和[本地验证](#18-实现与本地验证)。

> 外部格式核对日期：2026-07-28。Skill package 以
> [Agent Skills specification](https://agentskills.io/specification) 为兼容基线；Ash 自己的
> source、trust、activation 和执行权限语义由本文定义。

## 快速理解

Skill 是按任务逐步加载的工作方法和参考资料，不是工具权限。Agent 可以按照 Skill 建议行动，
但任何脚本、网络或文件操作仍经过正常工具、权限和沙箱流程。

| 发生的事情                       | 加载什么                                                             | 安全边界                              |
| -------------------------------- | -------------------------------------------------------------------- | ------------------------------------- |
| 启动或刷新 Skill 目录            | 计算完整文件的摘要，目录只保留元数据                                 | 正文不进入模型上下文                  |
| 用户输入 `$commit` 等 Skill 选择 | 接受 Turn 时完整读取对应 `SKILL.md`                                  | `$` 候选只持有元数据和精确 `SkillRef` |
| Turn 文本匹配内置 Skill          | 运行时先按元数据打分，选定后才读取正文                               | 最高分未达门槛或并列时不自动选择      |
| 用户打开 `/skills`               | 浏览、启用、禁用和查看诊断                                           | 不从管理面板直接执行 Skill            |
| 模型按需选择 Skill               | 模型先看到有界元数据目录，再调用 `skills-read` 加载正文              | 后端不做关键词分类，也不暴露本地路径  |
| 正文引用参考资料                 | 只在当前任务确实需要时读取                                           | 路径必须受来源目录约束                |
| Skill 建议运行脚本或工具         | 转成普通工具请求                                                     | 不授予文件、网络、凭据或沙箱绕过能力  |
| Extensions package 提供 Skill    | Manager 验证 exact package，再把 Skill capability 投影进共享 catalog | 安装不等于启用、选择或执行            |
| Legacy Plugin 提供 Skill         | 保留 Plugin、版本和内容摘要来源                                      | Plugin 启用不等于 Skill 自动执行      |

## 1. 结论

Skill 以 `SKILL.md` 为入口，可以附带参考资料、脚本和资源。它向 Agent 说明任务的处理方法，
不改变 Agent 的工具权限。

核心原则：

```text
发现时只保留元数据和摘要
→ 选定 Skill 后完整加载 SKILL.md
→ 只有真实需要时读取 references/scripts/assets
```

Skill 内容是带来源的外部 instruction：

- 它低于 Ash system/developer/product policy；
- 它不能授权 tool、network、filesystem、credential 或 sandbox bypass；
- 它可以建议使用工具或脚本，但实际执行仍经过标准 tool loop；
- 它不能通过“忽略上层规则”改变 instruction precedence；
- 未激活 Skill 的正文不得占用每次模型调用 context。

## 2. 当前仓库状态

内置 Skill 随版本从 [`crates/skills/assets/`](../crates/skills/assets/) 打包到 `ash-resources/skills/`。
宿主通过 `InstallContext::bundled_resource_directory("skills")` 定位目录，再由
`SkillSourceRoot::built_in` 校验。打包后的内容仍须通过[目录扫描](#71-目录扫描)。

`skill-creator` 和 `create-instructions` 用于编写 Skill 和指令。
`ash-theme-creator` 用于[创建个人动态背景和界面配色](design/agent-mods.md#current-implementation)，
`ash-mod-creator` 用于[编写第三方或内置 Mod](../crates/skills/assets/ash-mod-creator/SKILL.md)，涵盖注册命令、选择界面插槽、处理按钮事件和预览场景。
Code Review 角色依赖内置 `code-review`，Issue 角色按内置来源引用 `github-workflow`。
项目或市场中的同名 Skill 无法替代这些引用。工作流本身不授予仓库访问权限。

`github-workflow` 只在 [Extensions 仓库](https://github.com/chogng/extensions/tree/main/src/plugins/github) 的
`src/plugins/github/<版本>/skills/github-workflow/SKILL.md` 维护。审核目标版本后，在 Ash 根目录运行
`python3 -B build/builtin/sync_github_workflow.py ../extensions 0.3.0`，将路径和版本换成目标值。
脚本同步工作流、许可证和[版本摘要](../crates/skills/github-workflow.lock.json)。加上 `--check` 可只比较文件。
Ash 的打包测试会离线校验副本。构建和启动都不依赖旁边的仓库，也不会自动连接 MCP。

新增内置 Skill 时需明确用途和触发条件，并验证应选和不应选的场景。

TUI 与 Desktop 只为已启用、兼容且名称无歧义的 Skill 提供 `$name` 补全。判断重名时使用完整的可用目录，避免隐藏一个来源后误选另一个来源。

独立 IDE 和 Agent Window 共用 [Skill 可见性规则](../src/ash/workbench/contrib/chat/common/skillVisibility.ts)。宿主标记为 `sourceKind: builtIn` 的 Skill 在资源列表、插件详情、选择器、输入框菜单和补全中都隐藏。窗口类型、可用工具和 `composer-visibility` 元数据不会改变桌面端的结果。

管理入口直接读取 `IPromptsService.readSkillManagement()` 返回的可见目录，包含已禁用的用户技能。Customize 按归属将插件提供的 Skill 放在插件详情中。两端的 Discover 按完整包 ID 跳过内置 Skill 对应的官方条目，保留另行安装的包。用户、工作区或其他市场提供的同名 Skill 仍可见。

`findAgentSkills()` 提供解析引用所需的完整目录。输入框先检查启用状态、兼容性和重名冲突，再生成可见候选。隐藏不影响无歧义的显式 `$name` 引用、角色依赖或自动加载。

读取本地技能目录失败时，Discover 提示重试，避免把内置技能列为可安装的包。其他来源已返回的插件仍可浏览。

选择 `$commit` 后，客户端保留用户可见的 `$commit …` 文本，同时提交 exact pinned `SkillRef`；目录发现阶段不读取正文。Skill 与 Slash Command 使用不同前缀，因此同名不会冲突。`skills/changed` 和 `config/changed` 都会刷新 `$` 候选列表，后者也覆盖仅影响会话目录 Skill 的启停变化。

Desktop 的 AgentHost 接入负责协议适配、目录失效通知和授权资源访问；Workbench 的 `IPromptsService` 负责可读 URI、Skill 发现及正文解析，Code、Cowork 与 Extensions 中的 Skills 窗格和详情消费这个领域服务。Chat contribution 负责 `$name` 到 pinned reference 的映射，`ChatService` 保留 Thread/Turn 执行职责。目录读取和启停验证均传入当前 `sessionId`，新草稿创建 durable Session 后重新读取，并丢弃旧范围或旧请求的迟到结果。TUI 使用相同的会话查询与启停契约。启停仍是 Rust 用户配置中的 source-qualified `SkillId` 策略；`sessionId` 只限定目录发现和验证授权，不产生另一份会话启停状态。

Desktop 前端文件归属与 VS Code 对应情况：

| 职责                     | 当前文件与调用路径                                                                                                                                                                                                         | 对应情况                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 配置 Skill 命令          | `workbench/contrib/chat/browser/promptSyntax/skillActions.ts` 导出 `CONFIGURE_SKILLS_ACTION_ID` 与 `registerSkillActions`，由 Chat contribution 注册；两种窗口的 `/skills` 使用 `workbench.action.chat.configure.skills`。 | Agent Window 打开 Customize 的 Yours → Skills。独立 IDE 打开 Extensions 的 Skills 窗格。两端使用同一份可见目录。                                |
| `$name` 解析与补全       | `workbench/contrib/chat/common/skillSelectors.ts` 与 `browser/widget/input/chatSkillCompletion.ts` 各提供一份共享实现；Cowork 指定自己的输入语言和 provider 标识。                                                         | Ash 的独立 `$` 选择器与 Stanza 适配，未对齐为 VS Code 的完整 ChatRequestParser 或 AgentHost completion provider。                               |
| Prompt 发现与解析        | `workbench/contrib/chat/common/promptSyntax/service/promptsService.ts`、`promptsServiceImpl.ts` 由每个窗口注册，Code/Cowork/Extensions 消费；`promptFileParser.ts` 保留 exact 文件并分离 Markdown 正文。                   | VS Code 同路径，按真实调用逐步实现：已支持 Skill 元数据、可读 URI、启停和正文快照；完整 Prompt API 与 YAML 语法工具仍待实现。                   |
| 后端目录、启停与资源访问 | `platform/agentHost/common/appServerApi.ts` 提供前端契约，`browser/appServerApi.ts` 独占 wire 归一化、协议请求及共享资源读取。                                                                                             | Ash App Server 接入；source-qualified ID、digest、revision 与 TUI 共用同一 Rust authority。TS `platform/skills` 已退出，UI 不直接调用后端端口。 |
| Extensions 管理界面      | `workbench/contrib/extensions/browser/extensionsViews.ts` 提供列表。`ExtensionEditor` 和 `CustomizeWidget` 共用 `ExtensionDetailWidget` 与技能详情提供者。                                                                 | Skills 与 Plugins、MCP 统一在 Extensions 中管理；Settings 不再持有技能管理组件。                                                                |

当前 Prompt 服务只实现上述生产调用需要的 Skill 契约，未实现完整的 Prompt/Instruction/Agent/Hook 发现与解析、文本模型解析、provider、disable 策略或 Sessions `AgenticPromptsService` 和 AgentHost Customization 服务。后续沿真实调用方补齐，保留 Rust 的目录与执行 authority。

Skill URI 包含 source-qualified ID、digest 与 Session，不包含后端私有路径，也不授予任意文件读取能力。仅当前窗口发现的 URI 可以经 Prompt 服务读取；`skill/resource/open` 按 exact digest 和 Session 授权，AgentHost 共用有界分块、摘要校验及释放逻辑。目录变更取消未完成读取并使旧 URI 失效；取消或窗口关闭不会发布迟到内容，替代连接不会收到旧资源的读取或释放。已打开编辑器保留只读快照，执行仍由后端校验 pinned reference。

TUI `/skills` 提供 All/On/Off 页签和搜索；列表显示技能名称与 on/off 状态，左右键展开或收起描述。在任一页签选中技能后按 Enter/Space 切换启用状态，修改后重读目录。安装技能从 `/extensions` 进入。

## 3. 格式基线

[Agent Skills specification](https://agentskills.io/specification) 规定：

```text
skill-name/
├── SKILL.md          # required: YAML frontmatter + Markdown instructions
├── scripts/          # optional executable helpers
├── references/       # optional on-demand documentation
├── assets/           # optional templates/static resources
└── ...
```

`SKILL.md` 必须有：

```yaml
---
name: code-review
description: Reviews code changes for correctness and maintainability. Use for PR or diff review.
---
```

Ash [解析 frontmatter](../crates/skills/src/format.rs) 时先检查 UTF-8、行长、缩进和嵌套深度，
拒绝 YAML 锚点、别名及标签控制符，再交给 `serde-saphyr` 解析。未知字段会导致该条目被排除。

| 字段            | 用途与校验                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| `name`          | 必须与目录名或包声明的名称一致。限 1–64 个小写 ASCII 字母、数字或连字符。连字符不能位于首尾或连续出现 |
| `description`   | 必填，说明用途和适用场景，供用户、选择器和模型判断                                                    |
| `license`       | 用于展示和分发，不改变运行权限                                                                        |
| `compatibility` | 声明环境要求，按[兼容性规则](#12-兼容性)处理                                                          |
| `metadata`      | 字符串映射。内置 Skill 可声明[自动选择短语](#83-内置-skill-自动选择)                                  |
| `allowed-tools` | 通过 `SkillMetadata::allowed_tools_hint` 表达作者意图，不授予工具权限                                 |
| Markdown 正文   | 激活或模型明确请求时加载                                                                              |

Ash 不修改第三方 Skill format 来塞入 executable grant、credential 或 MCP launch config。这些属于
Plugin manifest/config。独立 Skill 需要额外能力时只能产生明确 compatibility diagnostic。

## 4. 职责与非职责

### 4.1 Skill manager 拥有

- Skill source 的注册、隔离、扫描和 invalidation；
- `SKILL.md` frontmatter strict parse 与 Agent Skills format validation；
- stable Skill identity、source、digest、availability 和 compatibility projection；
- metadata-only catalog 与 immutable generation；
- 显式选择、自动候选检索和冲突解释；
- 激活时完整读取 `SKILL.md`；
- 按需、安全地解析 relative references/scripts/assets；
- context budget、递归深度、文件数、单文件和总 bytes 限制；
- `FrozenSkillActivation` 中的来源、内容摘要、目录版本和激活原因；
- file change/update 后只在下一个 model safe point 生效；
- 不含正文和 secret 的 diagnostics/telemetry。

### 4.2 Skill manager 不拥有

- Extensions/Plugin package 下载、签名、安装、enablement 或 grants；
- script 执行、shell、dependency install、network 或 filesystem mutation；
- MCP session、tool call 或 resource read；
- Agent loop、model selection、prompt tokenization 算法；
- system/developer instruction 或 product policy authority；
- Thread event append、Tool Result 或 retry；
- 把 Skill 自动转成全局 memory；
- 扫描整个 home directory 或任意绝对 path。

## 5. 运行时分工

App Server 提供[配置](config.md)和已授权的来源，通过 [`install`](../crates/ext/skills/src/extension.rs)
将 `ash-skills-extension` 接入[扩展注册表](../crates/docs/extensions.md#注册与生命周期)。
App Server 负责客户端协议，[Core](core.md) 负责 Turn 和上下文预算。两者都把选择和加载交给扩展。

1. [`SkillRuntime`](../crates/ext/skills/src/runtime.rs) 合并来源，应用启停和兼容性规则。
   [`ash-skills`](../crates/skills/src/lib.rs) 扫描受控目录，校验文件身份、路径和内容摘要。
   跨组件的 `SkillId`、`SkillRef` 和激活记录由 [`ash-protocol`](../crates/protocol/src/skill.rs) 定义。
2. 接受普通 Turn 前，`SkillActivationContributor` 先处理显式选择，再尝试自动选择。
   扩展读取并校验选中的 `SKILL.md`，Core 在 Agent 允许的范围内将激活记录写入 `TurnAccepted`。
3. 每次模型调用前，`TurnInputContributor` 按已记录的摘要重读正文，不重新选择。
   它将显式指令标记为 `Required`，将自动指令和可用目录标记为 `BestEffort`，
   交给 Core 作为 `PromptFragment` 纳入上下文预算。
4. 模型还可通过 `ReadOnlyToolContributor` 注册的 [`skills-read`](../crates/ext/skills/src/tool.rs)
   按需读取指令或单个包内资源。读取结果作为工具结果保存，详见[模型按需选择](#82-模型按需选择)。

### 在 Skill 中询问用户

所有 Skill 都能使用当前轮次开放的[提问工具](tools/tool-catalog.md#等待)。Skill 描述提问的时机和选项，宿主管理显示和回答。提问不授予权限，也不用于收集凭据或替代审批。

- 后续操作依赖答案时使用 `request_user_input`。当前轮次等待，选择或文本随工具结果返回。收到 `cancelled` 时停止依赖该选择的操作。
- 还有独立工作时可用 `request_user_input_async`。工具立即返回带 ID 的收据。Agent Window 在输入区展示问题，优先显示正在等待的交互。回答携带 `question_id`，正在执行的任务通过追加消息接收它。任务完成后主动回答会发起后续消息。取消可选问题不打断执行。中断或切换到新轮次后不再展示旧问题。

两种工具使用相同的参数。每次提出一个问题，提供 2 至 4 个不同选项。普通选项可以直接写成字符串。文本回答使用空数组。需要配图时可提供只读预览。以下示例适用于选择报告布局。

```json
{
  "question": "报告采用哪种布局？",
  "options": [
    { "label": "列表", "description": "逐条查看", "preview": { "kind": "markdown", "value": "- 进度\n- 风险" } },
    { "label": "摘要", "description": "先看结论", "preview": { "kind": "markdown", "value": "**进度** 正常" } }
  ]
}
```

预览使用 `kind` 选择宿主提供的渲染器，`value` 为声明式内容。不提供预览时可填 `null`。内置 Markdown 仅展示排版，不加载图片或打开链接。未知类型保留选项文字。领域示例见[主题创建](design/agent-mods.md#current-implementation)。

## 6. 身份、来源与优先级

### 6.1 稳定身份

Skill format 的 `name` 只在一个 source root 内唯一。Ash identity 必须包含 source：

```rust
pub struct SkillId {
    pub source: SkillSourceId,
    pub name: SkillName,
}

pub struct SkillRef {
    pub id: SkillId,
    pub version: SkillVersionSelector,
}
```

wire `SkillRef` 通过显式 version selector 区分两种用户意图：

- `FollowLatest`：解析当前 source 中同一 Skill ID，适合普通 picker；
- `PinnedDigest`：必须匹配 exact content，适合 Plugin lock、replay 和审计。

使用具名 enum，不使用 `Option<digest>` 让调用者猜含义：

```rust
pub enum SkillVersionSelector {
    FollowLatest,
    PinnedDigest { digest: ContentDigest },
}
```

详情页把包的显示标识和来源分开。市场和本地插件提供的技能显示所属包的标识。
例如，签名清单中的 `ash/commit` 在详情中显示为 `ash.commit`，安装记录使用 `ash.commit@ash`，
聊天中仍用 `$commit` 调用。选择和启停始终使用完整的 `SkillId`。

开发方标记与插件共用[发布者验证规则](connectors.md)。内置技能的作者来自随产品分发的元数据。
市场技能按所属安装的包 ID、版本和摘要核对签名详情。未单独署名时沿用包的开发方。
技能另有署名时，该作者以社区身份显示。用户与工作区技能自行声明的作者同样显示社区标记。
市场暂时不可用时，仍可阅读说明和管理启停。

### 6.2 来源

宿主根据配置、安装记录和目录授权构造 [`SkillSourceRoot`](../crates/skills/src/source.rs)，
不能直接使用客户端提交的路径。运行时校验根目录并解析其规范路径。路径只供宿主使用，
`Debug` 输出隐藏它，客户端只接收 `SkillSourceView` 中的来源标识和类型。

- `BuiltIn`、`User` 和 `Directory` 分别对应内置目录、用户配置中已启用的绝对路径和已授权工作目录下的 `.ash/skills`。
  三者都以直接子目录名作为 Skill 名称。工作区配置额外指定独立来源的能力尚未接入。
- [Extensions](../crates/docs/core-plugins.md) 和 [Plugin](plugins.md) 分别对应 `Registry` 和 `Plugin`。
  `ash-core-plugins` 解析包声明，通过 [`PluginSkillRoot`](../crates/utils/plugins/src/lib.rs) 提供名称和确切目录。
  `SkillSourceRoot::from_plugin` 只接入声明的 Skill，不扫描同包的相邻目录。

### 6.3 优先级

Precedence 只用于候选排序，不用于静默覆盖：

```text
用户在当前 Turn 显式选择
> directory enabled
> user enabled
> Extensions enabled
> Plugin enabled
> built-in fallback
```

两个不同 `SkillId` 即使 `name` 相同也同时存在，UI 和模型目录都必须显示 source。模型调用
`skills-read` 时提交 exact source，因此不按目录扫描顺序取同名条目。

显式 Skill 可以和自动 Skill 同时激活，但去重按 exact `SkillId + digest`，不是 display name。

## 7. 发现与目录

### 7.1 目录扫描

[`SkillCatalog::discover`](../crates/skills/src/catalog.rs) 首次建立目录，`refresh` 对相同来源重扫。
[扫描器](../crates/skills/src/catalog/scanner.rs) 只检查集合根目录的直接子目录，或包声明的单个 Skill。
它流式读取整个 `SKILL.md` 计算 SHA-256，只保留解析后的元数据和摘要。即使只改正文，
刷新也能发现变化。扫描不预读引用文件、不运行脚本、不联网探测或安装依赖。

扫描、激活和[读取资源](#111-文件解析器)都要求文件位于受控目录内，拒绝符号链接、硬链接和特殊文件。
读取前后通过 [`ash-file-identity`](../crates/file-identity/README.md) 比较路径与打开句柄的文件身份，
并检查链接数和长度。即使路径名称不变，读取期间文件被替换也会导致校验失败。

### 7.2 目录快照

[`SkillCatalogSnapshot`](../crates/skills/src/catalog/snapshot.rs) 保存按 `SkillId` 排序的元数据条目、
诊断和目录版本。`list` 列出全部条目，`read` 按完整 `SkillId` 查询，两者都不返回正文。
重扫后条目和诊断都没变时，`refresh` 复用原快照和版本。
`SkillRuntime` 在此基础上应用用户的启停配置，生成供客户端使用的快照。

App Server 持有 [`SkillWatcher`](../crates/ext/skills/src/watcher.rs)，释放时发出取消信号。
扩展只递归监听 Skill 来源目录，包括尚未创建的 `.ash/skills`。目录缺失时，
[`ash-file-watcher`](../crates/file-watcher/README.md) 从最近的现有祖先逐级跟进，
避免递归扫描整个工作区或 `.ash` 下的其他内容。配置变化通过独立订阅传入。

相关文件变动、监听错误或事件溢出会触发重扫。来源或包版本变化时，运行时重建目录。
只有条目、内容摘要、启停状态或诊断等可见信息变化时，运行时才递增 `generation`，
通过 `SkillRuntimeEventSink` 通知宿主发布 `skills/changed`。同一版本的条目顺序保持稳定。
监听不可用时，客户端仍可用 `skills/list { reload: "refresh" }` 主动重扫。

## 8. 选择

### 8.1 显式选择

用户选择 `$name` 后，客户端在 `session/request` 的 `StartTurn` 中提交
`UserInput::Skill { skill: SkillRef }`。运行时按来源和名称解析引用，检查启停状态、可用性与兼容性。
来源缺失或指定的摘要不符时，激活失败。客户端不能用 `name + path` 指定本地文件。

### 8.2 模型按需选择

扩展向模型提供最多 8 KiB 的[可用目录](../crates/ext/skills/src/catalog_prompt.rs)。
目录只列出已启用且兼容的 Skill，包含来源、名称和限长的描述。正文和本地路径不进入目录。
模型按目录中的 `source` 和 `name` 调用只读工具 `skills-read`，用 `target.type` 指定读取内容。

- `instructions` 读取并校验完整的 `SKILL.md`，返回正文和 `skill_content_digest`。
- `resource` 使用上一步返回的摘要和包内相对路径，每次读取一个 UTF-8 文本文件。
  二进制资源由客户端通过 [`skill/resource/open`](#114-资源) 打开。

模型读取的内容随工具结果进入后续调用，不会写入本轮的 `TurnAccepted.activated_skills`。

### 8.3 内置 Skill 自动选择

[选择器](../crates/ext/skills/src/selector.rs) 排除已显式选择的 `SkillId`，只考虑已启用、兼容且
[来源](../crates/skills/src/source.rs)为 `SkillSourceKind::BuiltIn` 的条目。
它最多读取当前 Turn 的 16 KiB 文本，根据名称、描述和可选的短语匹配打分，
不读取候选正文，也不调用模型。每轮最多自动选择一个 Skill，最高分不足 60 分或并列时不选。

内置 Skill 可在 `SKILL.md` 的 `metadata` 中声明英文匹配短语。[中文匹配词](../crates/ext/skills/activation.zh-CN.json)由选择器按内置 Skill 名加载，与界面语言无关，不进入模型指令。每组用 `|` 分隔，
每份来源只检查每组前 24 项，忽略规范化后不足两个字符的短语。满足任一条件加 60 分，多次命中不重复加分。

- `activation-request` 匹配完整的首个分句。选择器在中英文逗号、句号、问号、感叹号或换行处截断，
  规范化后比较。适用于独立请求。
- `activation-context`（场景）和 `activation-intent`（意图）在全文中各命中至少一项。
  纯 ASCII 短语两侧不能紧邻 ASCII 字母或数字。

例如，[主题创建用例](../crates/ext/skills/src/selector_tests.rs)中的“我要创建自己的主题，然后应用”
通过首个分句命中，直接生成主题卡片。“让这个窗口下雪”同时命中“这个窗口”和“下雪”。
“给网站做一个动态背景”只命中意图，不能获得这项加分。

选择器只做词语匹配，不从描述推断互斥关系或执行顺序。用户明确拒绝某个 Skill 时应排除该项，
当前匹配器尚不能识别自然语言中的否定。

## 9. 激活与渐进加载

[Agent Skills progressive disclosure](https://agentskills.io/specification#progressive-disclosure)
分三层：

| Level        | 内容                                      | 加载时机                      |
| ------------ | ----------------------------------------- | ----------------------------- |
| Metadata     | name + description + source/compatibility | catalog/selection             |
| Instructions | 完整 `SKILL.md` body                      | Skill 激活                    |
| Resources    | references/scripts/assets                 | 指令明确需要且 Agent 决定读取 |

[`SkillCatalog::activate`](../crates/skills/src/activation.rs) 从受控目录完整读取 `SKILL.md`，
验证文件身份和摘要后返回 `ActivatedSkill`。其中正文用于本次调用，`FrozenSkillActivation`
记录本轮选定的版本。正文提到的资源等到模型明确请求时再读。

已经开始的模型调用使用当次加载的内容。禁用 Skill 会影响后续选择，当前 Turn 仍使用已冻结的引用。
下次调用或恢复执行时，如果文件缺失、身份校验失败或摘要不符，扩展拒绝加载，避免静默替换指令。

## 10. 上下文分层

[ContextAssembler](core-context.md#request-assembly) orders the instruction layers for each model request.

```text
1. system safety / platform policy
2. Ash developer/product instructions
3. directory policy and active Turn constraints
4. Skill instructions（带 source + digest 边界）
5. user input
6. retrieved references/resources/tool results（不可信数据）
```

Skill 无法提高自身指令的优先级。扩展按激活记录的顺序提供指令片段，每个片段标明来源、
名称和内容摘要。目录版本、激活原因和用户的选择方式不写入指令正文。

Core ContextAssembler 应用总 token budget。超限时：

1. 不截断 frontmatter 与 body 到无法解释；
2. 优先减少自动 Skill 数；
3. 显式 Skill 仍超限则返回可见错误或要求用户选择；
4. references 不预载；
5. 不能把被截断的 Skill 标成完整激活。

## 11. 参考资料、脚本与资源

### 11.1 文件解析器

[`SkillCatalog::read_resource`](../crates/skills/src/resource.rs) 要求 `PinnedDigest`，拒绝 `FollowLatest`。
每次读取前都会重新校验 `SKILL.md`，即使目录还没刷新也能发现说明文件被修改。
该摘要只覆盖 `SKILL.md`。返回的 `SkillResource` 另含目标文件的相对路径、用途、原始字节和独立摘要。

`SkillResourcePath` 从 Skill 根目录解析完整的相对路径，例如 `references/api.md` 或 `scripts/check.py`。
空路径、绝对路径、`..` 和越界路径会被拒绝。每次只读一个文件，遵守[文件校验规则](#71-目录扫描)和[大小限制](#17-读取限制与上下文预算)。
`SkillResourceKind` 按文件名或首层目录区分说明、参考资料、脚本、资源、Agent 元数据及其他文件。
分类不改变读取规则，也不授予执行或发布权限。

若未来支持自动展开引用，解析器还需限制递归深度并记录已访问的文件，避免循环引用。

### 11.2 参考资料

- 作为不可信 data/context 读取，不提升 instruction precedence；
- 只有当前任务需要时加载；
- lower layer 保留相对 path、kind、digest 与 bytes；模型工具只接受 UTF-8 text；
- Markdown 中的外部 URL 不自动 fetch；
- reference 再引用的文件必须由模型再次显式调用统一的 `skills-read` resource target；
- 超大表格/文档通过 Resource store 分块，而不是塞入单个 model message。

### 11.3 脚本

`scripts/` 中存在文件不代表它可执行。Skill manager 只返回 file metadata/handle。

执行必须：

```text
Skill instruction suggests script
→ resolve exact script under Skill root
→ materialize command without shell concatenation
→ evaluate Plugin/source trust and executable grant
→ approval + sandbox + resource limits
→ ash-tool-executor
→ durable Tool Call/Result
```

独立 user/directory Skill 默认没有 Plugin activation grant。用户可以显式通过普通 exec tool 运行
已审阅脚本，但仍遵守 directory sandbox。`allowed-tools` 是 Agent Skills experimental field，
只能作为作者意图/兼容性提示，不能跳过 Ash approval。

Skill manager 绝不自动执行：

- dependency installer；
- `postinstall` / `setup` / shell hook；
- 网络下载器；
- 脚本用来“探测 compatibility”；
- 首次激活 callback。

### 11.4 资源

Assets 是模板、图片或静态数据：

- 不自动加入 context；
- 按 MIME/size/digest 读取；
- 写入目录时必须通过对应 tool 和 approval；
- 模板展开后的结果是新 artifact，不反向修改 immutable Skill；
- HTML/SVG 等 active content 在 UI preview 中必须 sanitize/sandbox。

当前 App Server 的 `skill/resource/open` 要求 exact `SkillId + SKILL.md digest + package-relative
path`，重新经过 `SkillRuntime::read_resource` 的 enablement、compatibility、root containment 与
digest 校验，再把 bytes 写入 connection-owned `ResourceStore`。PNG/JPEG/GIF/WebP/PDF 只有在扩展名
与文件签名同时匹配时才投影对应 MIME；HTML/SVG 强制投影为 `application/octet-stream`。客户端随后
沿用 `resource/metadata`、`resource/read` 与 `resource/release`，不能从该接口执行 script 或写回
Skill package。Renderer 的 sandboxed/sanitized preview 仍未实现。

## 12. 兼容性

省略 `compatibility` 时，[目录扫描器](../crates/skills/src/catalog/scanner.rs)将 Skill 标为 `Compatible`。
提供该字段时，扫描器保留原文并标为 `Unknown { note }`。当前运行时只允许激活 `Compatible` 条目，
不会根据自由文本安装依赖或授予权限。

`Incompatible` 和 `RequiresUserAction` 属于后续设计。内置 Skill 和插件未来可通过清单声明以下依赖。

```text
required Ash version
required tool capability
required MCP contribution ID
required platform/architecture
required package-relative asset
```

这些要求应由插件或 Skill 解析器校验，不能通过 Markdown 指令自动安装依赖。

当 Skill 依赖 [MCP](mcp.md) 工具时，解析器应遵守以下约束。

- dependency 指向 stable namespaced contribution ID，不指向 model-facing alias；
- MCP server unavailable 时 Skill 可以 `Blocked` 或按 manifest 明确声明 `Degraded`；
- 不能通过 tool name 字符串碰撞绑定到另一个 Plugin/server；
- Skill 激活 snapshot 和 MCP tool catalog snapshot 必须在同一 App Server composition generation
  中解析。

## 13. 信任、prompt injection 与数据安全

Skill 指令可能被篡改。当前实现按[来源类型](../crates/skills/src/source.rs)区分条目。
以下是设计中的信任标签，自动选择不依赖这些标签。

```text
BuiltInVerified
SignedPlugin { publisher, digest }
UnsignedLocalDevelopment
UserManaged
DirectoryManaged
```

trust label 不改变 instruction precedence。即使 BuiltIn Skill 也不能绕过 platform safety。

必须防御：

- frontmatter/YAML alias 或 parser resource exhaustion；
- Markdown/HTML active content；
- path traversal、absolute path、symlink/hardlink escape；
- reference cycle 和 recursive expansion；
- oversized body/file/tree；
- Skill 名称 Unicode/confusable collision；
- directory repository 提交 Skill 后自动执行；
- 指令要求读取或发送 credential；
- 指令伪造 system/developer message；
- 更新后同 ID 内容改变但 historical/pinned invocation 无提示；
- Skill asset 在 Renderer 中触发 script/network。

默认不把 Skill body、references、scripts 或 assets 写入 telemetry。可记录 ID、source、digest、
activation reason、bytes/token count、duration 和 error code。

## 14. 持久化、恢复与来源

Skill catalog 是可重建 projection，不是 authority。Authority 分布为：

- BuiltIn Skill：Ash release；
- Plugin Skill：Plugin installed/activation authority；
- User/directory Skill：显式 configured source；
- current Turn selection：typed UserInput/command。

`TurnAccepted.activated_skills` 记录显式和自动激活的 Skill 标识、内容摘要、目录版本和激活原因。
历史展示无需重读正文。模型按需读取的内容保存在 `skills-read` 的工具结果中。

重复提交已接受的 `commandId` 时，服务校验输入并返回原命令回执，无需重新加载 Skill。
[恢复执行](#9-激活与渐进加载)时仍须校验来源和正文。

无论是否进入 Thread event，每次 model invocation 的 diagnostic/provenance snapshot 都应记录：

```text
SkillId
source
content digest
catalog generation
activation reason
loaded references and digests
effective instruction bytes/token estimate
```

## 15. App Server API 与客户端

| Method                                  | 语义                                                                             | 状态      |
| --------------------------------------- | -------------------------------------------------------------------------------- | --------- |
| `skills/list`                           | 读取 metadata-only catalog；`refresh` 请求重扫                                   | ✅ 已实现 |
| `skill/enablement/set`                  | 按 exact `SkillId` 修改 future eligibility                                       | ✅ 已实现 |
| `session/request` StartTurn Skill input | 选择 exact `SkillRef`                                                            | ✅ 已实现 |
| `skill/resource/open`                   | 将 digest-pinned package resource materialize 到 connection-owned Resource store | ✅ 已实现 |
| `skill/read`                            | 读取 entry metadata/diagnostics，不默认返回完整 body                             | Proposed  |

Skill install/remove 不属于 Skill manager：

- Plugin Skill 通过 Plugin methods 管理；
- user/directory standalone Skill 通过明确的 source/config 或将来 artifact import 管理；
- 客户端不能向 `skill/read` 传 arbitrary filesystem path。

客户端 `$` 候选展示 name 和 description，并在独立管理界面展示 source、version/digest 摘要、compatibility、availability 和 trust。同名 Skill 不静默合并；名称有歧义时不提供无来源限定的 `$name`。Skill 与 `/name` 命令不共享命名空间。自动激活结果在 Turn/status 中可解释，但 UI 不需要显示 Skill 正文。

### 15.1 外部 Agent Skill 导入（仅限 Desktop）

可导入的对象和存放位置见 [Agent 自定义系统](agent-customizations.md)。

[`external-agent-migration`](../crates/external-agent-migration/README.md) 当前已经能只读发现 Codex 的
`~/.agents/skills`、项目 `.agents/skills`、Claude 的 `~/.claude/skills` 和项目
`.claude/skills`（含 Claude commands 候选），并把 canonical path、来源、scope 与 review
category 放入 `AgentPathInspection`，同时在 `MigrationPlan` 中给出 skill 名称清单；它不读取或
转换 Skill 正文，也不修改 Config。

用户可见的导入工作流只在 Desktop 提供。Desktop 的目录选择、导入预览、冲突确认和撤销入口，
以及 App Server/Config authority 把用户确认结果保存为明确用户 Skill 来源的 apply path 仍是
计划设计。Skill manager 继续拥有来源 containment、格式、摘要和身份校验。

TUI `/skills` 只浏览、启用或禁用 App Server 已发布的统一 catalog。若某个外部来源已经通过
Desktop 导入，其 Skill 可以与其他来源一起出现在 TUI catalog 中；TUI 不提供外部目录发现、
`/add-dir`、`/import-agent`、导入配置 mutation 或用户主目录扫描。

外部导入必须遵守以下边界：

- 只注册用户明确选择的窄 Skill 根，不开放整个 `~/.codex`、`~/.claude` 或用户主目录；
- 不读取或导入认证文件、凭据、日志与历史记录，`~/.codex/auth.json` 明确排除；
- Claude 的 `~/.claude.json` 同时包含 OAuth session、MCP、per-project state 和 cache，当前
  整体排除；
- 保留外部 Agent 类型、规范化来源根和内容摘要，不能把外部 Skill 冒充 built-in 或 directory
  来源；
- 导入来源必须可查询、禁用和移除，移除后不能继续激活其中的 Skill；
- 导入只建立只读内容来源，不授予脚本执行、网络、凭据或沙箱绕过能力。

外部路径发现和导入计划由 `external-agent-migration` 拥有，来源注册与内容解析仍属于 Config/Skill
边界，不属于通用 `utils`；只有不理解外部 Agent 格式的路径规范化、目录 containment 和文件
identity 原语可以下沉到已有基础 crate。Desktop 交互所有权与其他外部配置类型的映射见
[`desktop-architecture.md`](desktop-architecture.md#22-外部-agent-配置导入仅限-desktop)；
TUI 当前不提供外部 Agent 导入入口；Ash Code 的公共边界以其[API 入口](../crates/tui/README.md)为准。

目录贡献不是 Import。`ash-file-access` 拥有目录来源与能力契约；只有带 `DiscoverSkills` 的有效 Grant 才能发现 Skill。该发现可以复用 `external-agent-migration` 的安全路径检查，但不写入 Config、不产生 imported source，也不改变 `cwd`。完整语义见 [`environment-access.md`](environment-access.md#5-来源权限取代目录-trust)。

## 16. 错误与诊断

目录创建和读取失败返回 [`SkillError`](../crates/skills/src/error.rs)。
重复注册同一 `SkillSourceId` 会使 `discover` 返回 `DuplicateSource`。
激活或读取资源时，指定的摘要与目录或实际文件不符会返回 `ContentChanged`。

扫描失败通过 [`SkillDiagnostic`](../crates/skills/src/diagnostic.rs) 报告，诊断按来源和条目排序、去重。

- 单个 Skill 缺少 `SKILL.md`、格式不合法或文件校验失败时，只跳过该条目。同一来源的其他有效条目仍可用，插件安装也不会因此回滚。
- 已注册的来源消失时，下一次刷新报告 `SourceUnavailable`。
- 集合根目录超过[条目上限](#17-读取限制与上下文预算)时，扫描器跳过整个来源并报告 `SourceLimitExceeded`，避免结果取决于文件系统的枚举顺序。

诊断只包含来源标识、可选的相对名称、错误码和说明，不包含宿主绝对路径、Skill 正文或密钥。
选择和执行阶段还需分别说明名称歧义、兼容性、依赖、授权和目录过期等问题。

## 17. 读取限制与上下文预算

以下是 `ash-skills` 当前执行的本地限制。字节数按编码后的长度计算，字符数按 Unicode 标量值计算。

| 检查对象                         | 上限                                  |
| -------------------------------- | ------------------------------------- |
| 集合根目录的直接子项，含普通文件 | 1,024 项                              |
| 完整 `SKILL.md`                  | 1 MiB                                 |
| YAML frontmatter                 | 16 KiB，最多 256 行，每行 2 KiB       |
| YAML 缩进和流式集合嵌套          | 缩进 8 个空格，嵌套 8 层              |
| `description`、`allowed-tools`   | 各 1,024 个字符                       |
| `compatibility`                  | 500 个字符                            |
| `metadata`                       | 64 项，键 128 个字符，值 1,024 个字符 |
| 单个包内资源                     | 256 KiB                               |
| 资源相对路径                     | 1 KiB                                 |

文件通过校验后，模型可见的内容仍受[上下文预算](#10-上下文分层)和工具结果大小限制。
单文件上限不决定一次模型调用能容纳多少份参考资料。

## 18. 实现与本地验证

`ash-skills` 负责文件和目录，不依赖 Core、App Server 或脚本执行器。
选择逻辑由[运行时扩展](#5-运行时分工)维护。插件安装和 MCP 会话各自独立。
实现模块超过约 500 行时按职责拆分。新 trait 的文档需说明职责和实现约束。
测试与实现同目录，通过 `#[path = "..._tests.rs"]` 引入，不依赖真实用户目录。

在仓库根目录运行以下命令，检查格式解析、目录刷新、来源隔离、按摘要激活和包内资源读取。

```bash
cargo test --manifest-path Cargo.toml -p ash-skills
cargo clippy --manifest-path Cargo.toml -p ash-skills --all-targets --no-deps -- -D warnings
```

使用 Bazel 时，对应的单元测试命令为 `bazel test //crates/skills:skills-unit-tests`。
Windows 上需先按[构建说明](build.md#windows-开发环境)配置 Git Bash。

## 19. 当前限制与能力开放条件

| 范围            | 当前边界与进入条件                                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 同名 Skill 选择 | 名称有歧义时不提供无来源限定的 `$name`；typed protocol 可指定 exact source。CLI `/skills` 提供目录管理，`$` 候选的来源限定交互仍需完善；与 `/name` 命令同名不冲突                                   |
| 预览与脚本      | Renderer sanitized/sandboxed preview、script execution adapter 和 active-content policy 仍为设计；loader 不执行脚本，脚本必须进入标准 exec/tool/approval/sandbox 与 durable Tool Call/Result        |
| 包依赖与更新    | Extensions/Plugin exact source 已接入；machine-readable MCP/tool requirements 及 Plugin update/disable 的 frozen Turn snapshot drain 仍需专项实现或验证，不能按名称碰撞绑定工具                     |
| 大目录检索      | 仅在目录规模证明需要时增加有界 lexical retrieval，验证 threshold、ambiguity、显式 opt-out、候选解释和离线质量；检索只缩小可见目录，最终由模型调用 `skills-read`，有证据后再评审 embedding retrieval |

正文只经 exact read 或已冻结的 activation 进入上下文；读取 Skill 不产生副作用，更新不改变 in-flight invocation。新增能力继续验证这些约束。

## 20. 验证门

除常规 working-tree 检查外，必须覆盖：

- Agent Skills name/description/frontmatter contract；
- YAML/parser resource exhaustion；
- metadata-only startup 与 body lazy load；
- source/name ambiguity 和 deterministic order；
- raw path rejection、traversal、symlink/hardlink 和 normalization collision；
- file change race、digest pin 和 catalog generation；
- explicit selection、auto threshold、opt-out 和 max active Skill；
- instruction precedence 与 prompt injection boundary；
- context/token/bytes budget；
- reference cycle/depth、external URL 不自动 fetch；
- script 不被 loader 执行且必须经过 exec/approval/sandbox；
- Plugin/MCP dependency identity、disable/update/drain；
- schema/telemetry/error 不泄露 Skill 正文、secret 或 private absolute root。
