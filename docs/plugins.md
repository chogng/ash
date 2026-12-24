# Plugin 包与来源授权

本页中的 Plugin 是既有包格式、来源授权和集成 bundle 的技术概念；产品 Plugins 表达功能扩展，包管理仍只有一个 authority，所属产品分类见 [Extensions 的产品层级](editor-extensions.md#extensions-的产品层级)。

> 物理位置：`crates/utils/plugins/`、`crates/plugin/`、`crates/plugin-materialization/`、`crates/core-plugins/`
> Rust crate：`ash_utils_plugins`、`ash_plugin`、`ash_plugin_materialization`、`ash_core_plugins`
> 当前状态：`ash-utils-plugins` 拥有共享身份、目录发现、技能根描述、贡献命名与提及语法；
> `ash-plugin` 定义清单、路径与包身份。
> `ash-plugin-materialization` 读取清单、校验包内容并管理本地与远端包的不可变文件。
> `ash-core-plugins` 负责安装记录、授权、激活、租约与远端 registry 接入。
> [`crates/connectors`](../crates/connectors) 负责应用注册、工具归属和权限校验。
> `crates/ext/connectors` 负责服务目录、连接状态持久化和通用认证流程。
> App Server 已能从注入的 activation 自动接线 Connector 与 MCP，通用 OAuth
> PKCE/device 状态机、App Server control plane、Desktop/TUI 产品入口与 GitHub providers 已实现；
> PL4 的可执行 Editor Extension 本地安装/授权声明已实现，Host runtime 不由本 crate 拥有
> crate 实现契约：[`ash-plugin`](../crates/plugin/README.md)、[`ash-plugin-materialization`](../crates/plugin-materialization/README.md)、[`ash-core-plugins`](../crates/core-plugins/README.md)
> 跨 package family 的 Extensions source、共享验证与领域投影：[`core-plugins.md`](../crates/docs/core-plugins.md)
> Connector account/lifecycle：[`connectors.md`](connectors.md)
> MCP runtime：[`mcp.md`](mcp.md)
> Skill runtime：[`skills.md`](skills.md)
> Config authority 与 runtime snapshot 接入：[`config.md`](config.md)
> 两类扩展、共享核心与客户端的目标边界和当前实现：[`editor-extensions.md`](editor-extensions.md)
> 可执行 Host runtime 实现：[`crates/external-ext/README.md`](../crates/external-ext/README.md)

## 快速理解

Plugin 是可同时携带多种 capability 的集成 bundle。`ash-plugin` 定义并校验清单，`ash-plugin-materialization` 校验并存储包内容。
`ash-core-plugins` 聚合内置 Ash catalog 与其他来源，统一拥有安装、更新、启用、授权和 activation。
所有包通过 Extensions 获取和管理。目标远端来源使用 Ash 开放扩展源协议；官方和第三方 Ash 源共用 adapter，领域服务只消费经验证的 capability。产品来源使用 Ash；Open VSX 下载、VSIX 解析和运行入口已删除，历史包只保留退休识别和卸载。

目标有两类可执行扩展：TS/JS 作者使用 `@ash/sdk` / `ash.*`，Desktop 复用 Electron、后端使用独立 Rust/V8 宿主；Rust 能力包使用 Rust SDK 运行自己的独立程序。两者共享外部扩展接入语义，App 和 TUI 按需消费。Plugin 是可携带扩展的分发 bundle，不是外部扩展运行的必要条件；目标 `external-ext` 运行层通过产品侧来源 adapter 接入，不直接依赖 `core-plugins`。现有包管理演进为统一 Extensions 安装 authority；Plugin 保留多能力 bundle 职责，包状态和来源授权不复制到运行层。确定的命名与根目录 SDK 布局见[扩展接入边界](editor-extensions.md#共享接入与语言适配的-crate-边界)。
下文的 `editorExtensions[]` 和 Host RPC v1 是既有契约。Rust SDK 与产品 launcher 已被独立认证试点复用；通用第三方安装和系统隔离仍未完成，不能把一个独立程序声明当作完整运行支持。
职责与安全要求见 [`确定的产品方向`](editor-extensions.md#0-确定的产品方向)。

Open VSX 来源与 VSIX 运行实现不再存在，旧 `openVsx` 产品配置明确拒绝。历史安装的只读 marker 和旧作者 API metadata decoder 保留原身份，允许停用和卸载，不能恢复执行或重新授权。自有 `.ashx` 包的统一清单与工具仍待实现，不因文档确定后缀就变成已支持格式；迁移顺序见 [Ash 自有生态与旧来源退休](editor-extensions.md#05-ash-自有生态与旧来源退休)。

| 用户动作                      | 系统发生什么                                                          | 不会自动发生什么                                   |
| ----------------------------- | --------------------------------------------------------------------- | -------------------------------------------------- |
| 安装 Extensions Plugin bundle | 来源验证签名，存储层核对内容摘要，Manager 提交安装记录                | 不自动启用或授权任一 capability                    |
| 各领域启用 capability         | Skill/MCP/Connector/Editor Extension consumer 分别应用自己的 policy   | 不存在 bundle 级隐式全开                           |
| 启用 local Plugin             | 允许 contribution 参与解析                                            | 不连接 Connector、不启动 MCP、不执行脚本           |
| 批准请求的能力                | 记录精确的进程、网络、目录或凭据授权                                  | 不批准未来每一次工具调用                           |
| 激活贡献                      | 生成带来源和 generation 的不可变快照                                  | 不把 live manager 注入 Agent                       |
| 更新或回滚                    | 并存校验后的版本并原子切换                                            | 不原地修改已安装包                                 |
| 卸载                          | 撤销后续激活并清理可回收内容                                          | 不删除其他领域拥有的秘密或历史                     |
| 打开正式打包的 Ash            | 从产品内固定的 root 刷新官方 HTTPS Extensions                         | 不信任服务器提供的新 root，不自动安装或启用 Plugin |
| 浏览 Extensions               | 读取已签名 manifest、能力、权限与包统计；离线时可使用仍有效的目录缓存 | 不预下载所有 Plugin ZIP                            |
| 安装远端 Plugin               | 重新检查 TUF 与撤销状态，只下载所选 exact ZIP，再校验内容摘要         | 不因已浏览或已下载而自动启用、授权                 |

## 1. 结论

在 Agent 窗口的“自定义 → 添加 → 导入插件或技能”中，拖入或选择一个离线包即可安装。
支持不超过 64 MiB 的 ZIP 文件，扩展名可以是 `.zip` 或 `.plugin`。App Server 在临时目录中校验包，安装成功后打开详情。

- 根目录含 `plugin.json` 的包按本地插件处理。清单无效时终止安装。启用和权限批准需要单独操作。
- 清单随产品分发的离线包（例如 Docs 0.6.0 离线预览包）由扩展管理器安装。App Server 按解压后的文件路径与内容计算包摘要，匹配编译进宿主的 [离线发布清单](../resources/product-services/offline-plugins.json)。只有完全匹配才能使用其中的身份和能力。改名或重新压缩不会改变包身份。未知或修改过的内容不会获得授权。
- Docs 离线预览包自带 Python 依赖。宿主仍需提供受管 Node.js 和 Python 3.13。实时访问需要在当前窗口单独授权。

文件夹可直接拖入，也可点击拖放区选择。Ash 根据根目录中的 `plugin.json` 或 `SKILL.md` 识别插件或个人技能。
插件内的子目录可以包含技能。根目录同时有两种清单或缺少清单时，导入停止。
只有其他平台的插件清单时，Ash 不会将其作为本地插件安装。可单独导入其中符合要求的技能文件夹。
本地文件夹无需打开工作区。插件文件夹会排除 `.git`，在内存中打包后按离线包安装。

插件详情的“更多操作”按来源处理更新、导出和卸载。

- 本地插件可用同一标识符的更高版本离线包更新。新版本初始停用，需重新授权。导出的 ZIP 可以重新上传，不包含授权或运行状态。
- 市场插件通过原来源更新。导出时核对已安装文件的摘要，ZIP 只包含包文件。市场的签名目录和授权不随包导出。没有本地清单的 ZIP 须与产品收录的离线包完全匹配才能重新安装。
- 内置插件的更新优先检查已安装的配套市场包，否则检查 Ash 更新。内置部分随 Ash 分发，无法单独导出或卸载。

Agent 窗口的导入页提供“从 Git 仓库安装插件”，命令面板提供“从 Git 仓库安装扩展”。
未打开工作区文件夹时，App 提示先打开文件夹。用户填写仓库 URL、可选分支／标签／完整提交 ID，
以及仓库内的包目录；包目录默认为根目录，必须包含 `plugin.json`。
App 在捕获的工作区文件夹中临时检出，通过文件服务建立排除 `.git` 元数据的包快照，
再调用现有本地安装契约；安装不隐含启用或权限授权。成功后清理临时检出与快照，
失败或取消时保留已下载的检出以便检查，快照在退出流程时清理。安装请求发出后不承诺回滚。

此来源编排属于 App 的插件管理服务；`platform/git` 的 `ILocalGitService` 通过已有 renderer
连接调用 Rust 通用 `git/cloneTo` 与 `git/cloneTo/cancel`。Rust 只执行 Git 操作，不拥有插件来源、
更新策略或第二份安装状态。该入口不依赖 SCM 扩展，也不向 TUI 增加插件仓库工作流。

Plugin 的定义与产品生命周期分别由两个 crate 拥有，来源不会建立第二套生命周期：

| 来源                                       | Package lifecycle owner | Capability activation owner                                    |
| ------------------------------------------ | ----------------------- | -------------------------------------------------------------- |
| Built-in / remote Extensions Plugin bundle | `ash-core-plugins`      | Skill/MCP/Connector/Theme/Language/Editor Extension 各领域     |
| Agent Plugins 1.1.0                        | `ash-core-plugins`      | App Server 交给各领域；enable/grant 后形成 activation snapshot |

所有来源都可以提供 Skill、Connector、MCP、可执行 Editor Extension 或静态资源。目标 Rust 能力扩展由 Ash 来源 adapter 或产品预装包接入，同样复用 Manager 的精确包安装与租约，不新建一套安装、启用或授权 authority。
`ash-core-plugins` 先形成统一 installed Plugin 与 activation，再按 capability 交给各领域。

Plugin 不是：

- 第三方 Rust dynamic library 或稳定 in-process ABI；
- 一段安装后自动获得系统权限的代码；
- Skill、MCP server、tool 或 connector 的同义词；
- Thread/Turn 执行状态或 durable transcript；
- secret container；
- 允许扩展绕过 approval、sandbox、credential 和 network policy 的信任标记。

当前已实现的包分发与领域接入如下；Editor Extension 支持显式 JS 入口及独立 RPC 程序：

```mermaid
flowchart TD
    Definitions["ash-plugin definitions"] --> Files["ash-plugin-materialization verified packages"]
    Files --> P["ash-core-plugins installed and active set"]
    M["Built-in / Extensions / local sources"] --> P
    P --> S["Skill capability → Skill runtime"]
    P --> C["Connector"]
    P --> R["MCP server"]
    P --> E["Editor extension"]
    P --> D["DeclarativeExtensionContribution → static package.json catalog"]
    P --> A["StaticAssetContribution → Resource consumer"]
    C -. "references exact MCP" .-> R
    C -->|"connected"| B["Ready MCP binding"]
    R -->|"standalone activation"| T["Tool Registry / Core"]
    E --> H["ash-external-ext supervisor"]
    D --> X["ash-external-ext::packages immutable snapshot"]
    B --> R
```

`ash-plugin` 只表达 bundle；来源聚合、package lifecycle 与 activation 属于 `ash-core-plugins`。
Skill、Connector、MCP 和 Resource consumer 分别拥有自己的运行时语义；
它们不是 bundle/compatibility authority 内部的 live 子对象。Plugin、Connector 与 MCP 的 canonical 关系由
[`connectors.md`](connectors.md) 维护。

静态 Editor Extension 保持另一套内容边界：它读取自己的 `package.json` 和声明式
language/TextMate/snippet/theme/debugger 资源。Plugin v1 现在可用 `declarativeExtensions[]` 指向包内
静态 Extension 目录；只有 effective exact Plugin package 会被 App Server 投影到 `ash-external-ext::packages`。
这共享 install/enable/grant/revocation lifecycle，但不合并两种 manifest，也不把静态内容变成可执行
runtime。其 canonical 文档是 [`editor-extensions.md`](editor-extensions.md)。

Ash 专有配置提供显式 `editorExtensions[]`：新 TS/JS 包使用 `runtime: javascript` 和 `api: ash`，通过 `@ash/sdk` 接入选定宿主。包根 `package.json` 暂时仍是扩展清单；本次不并设第二份身份或权限清单。旧 `api: vscode` 及缺省 API 只可解码为退休 metadata，安装、启用和授权均拒绝；历史 Ash API 授权不自动恢复，新契约须重新授予精确执行授权。
`runtime: hostRpc` 指向自己实现共享协议的独立程序；它不是新的 Rust 能力扩展 API 或生产支持承诺。
compatibility authority 只验证并授权声明，
`ash-external-ext` supervisor 才拥有逐扩展进程隔离、RPC、crash recovery 和 provider
lifecycle。静态 `package.json` catalog 不会被隐式转换成该 executable declaration。

`declarativeExtensions[]` 是另一条显式 bridge：每项只有 manifest-local ID 和 package-relative
directory，目录必须包含 regular `package.json`。它不需要 `process` permission；安装只存储 bytes，
enable + grant 后才进入静态 catalog，disable、grant revoke、package revoke、update 或 uninstall 会使
下一次 catalog refresh 移除旧 exact package。Workbench 监听 Plugin activation generation 并自动刷新。
独立可执行扩展的生产执行还必须由产品注入能够实施 sandbox、memory/CPU/process hard limits 和 process-tree
termination 的 platform launcher；没有该 launcher 时 Host capability 必须为 false，不能用
`TrustedDevelopmentLauncher` 降级。Node 扩展按其精确包执行授权契约运行，不声称拥有受限 V8 的系统沙箱。Host RPC v1 是 `@ash/sdk` 宿主 adapter 与 Rust SDK 共用的后端扩展契约；作者 API 的适配由执行宿主负责。

安装、启用、授权和调用是四个不同动作：

1. **Install**：包进入本地 content store；
2. **Enable**：某个 user/directory profile 允许其贡献参与解析；
3. **Grant**：允许所需 process/network/root/credential capability；
4. **Invoke**：Agent 的某次 tool/script 操作仍经过 runtime approval 与 sandbox。

任何一个动作都不能隐含下一个动作。

## 2. 当前仓库审计

`ash-utils-plugins` 提供共享身份与目录发现。`ash-plugin` 校验 Agent Plugins 清单、内部包版本与包内相对路径。`ash-plugin-materialization` 创建稳定快照、计算摘要并按内容存储包。`ash-core-plugins` 管理来源、持久化安装状态和激活版本。

User/Directory TOML 与 App Server 已能表达 exact legacy Plugin request 和 desired enablement。
Package store 安全保存既有 local-development immutable object，
并把 exact installed package 解析为 generation-bound activation snapshot；App Server 可据此自动构造
Skill source、Connector catalog、durable authority 和 package-rooted MCP provider。Plugin authority
分别持久化 installed/enabled/granted/effective refs 和 command receipts，并驱动 live activation 切换；
App Server 通过 `extensions/*` 统一提供远端来源、搜索、精确版本安装、更新、卸载和租约。
`plugin/*` 继续提供本地兼容 Plugin 的启用、授权和领域管理。Workbench、Sessions 的用户入口与 TUI 命令接入见 [Extensions 与领域管理入口](slash-commands.md#extensions-与领域管理入口)。

已有可复用边界：

- `ash-config` 提供 ordinary config authority、typed patch 和 `CommandId` replay；
- 各 credential domain 是生命周期 owner，`ash-secrets` 是 opaque secret persistence owner；
- `ash-sandboxing`、`ash-tool-executor` 和 host capability 是已分离的本地进程执行权限边界；
  产品层 `ash-exec` 只运行完整的无界面 Agent Turn；
- App Server 是本地 runtime 的 composition root；
- Resource store 可承载大块只读内容，但不是 Plugin package authority；
- `ash-protocol` 已固定“共享纯语义进入 protocol，I/O 和 policy 留在执行层”的规则。

因此第一版不应从“动态加载代码”开始，而应先完成一个 declarative package：

```text
Plugin v1 contributions = Skills + Connectors + MCP server declarations
                        + executable Editor Extension declarations + static assets
```

第三方 UI、native library、hooks、model provider adapter 和任意 App Server method registration
不在 v1。

## 3. 职责与非职责

### 3.1 公共契约与 `ash-plugin`

`ash-utils-plugins` 统一拥有 Plugin／source／package ID 的构造和序列化校验、
`plugin.json` marker 与清单位置、直接子目录发现、精确 `PluginSkillRoot` 描述、稳定 Skill source ID、
Connector 与 MCP 共用的插件 MCP 路由名，以及纯文本 `$`／`@` 提及符号。
它不持有安装、授权或 activation 状态。`ash-core-plugins` 从有效包生成描述；Skills 验证并消费描述，
App Server 不再解析插件技能声明或自行拼接其身份。

`ash-plugin` 拥有：

- Plugin package layout 和 manifest schema；
- 包版本与共享 Plugin 身份的引用；
- contribution 声明、compatibility 和 conflict validation；
- executable Editor Extension 的 exact program、Host RPC v1、activation trigger 与 capability ceiling 声明；
- 包摘要与安装引用的类型和序列化校验。

`ash-plugin-materialization` 读取本地清单并校验贡献路径，创建稳定快照，解压通过来源验证的 ZIP，
复核摘要和文件统计，将临时目录原子移入内容寻址的存储。

### 3.2 `ash-core-plugins` 拥有

- built-in、Extensions 与 local Plugin 来源聚合；
- 安装记录的原子提交、并行版本更新和卸载；
- installed/enabled/granted/effective authority 与 typed command replay；
- immutable `PluginActivationSnapshot`、generation 与 invocation lease；
- enabled Plugin 向 Skill/Connector/MCP runtime 的 normalized contribution；
- 不含秘密的 audit record 和 health state。

### 3.3 插件层的职责边界

以下工作由各领域或宿主负责。

- Skill 的自动选择、prompt layering 或 context budget；
- MCP JSON-RPC、process supervision、Connector connection/OAuth 或 tools/resources/prompts catalog；
- Editor Extension Host RPC transport、process supervision、crash recovery 或 provider registry；
- script、binary 或 MCP tool 的实际执行；
- API token、OAuth token、cookie 或 private key；
- OS sandbox、network enforcement 或 per-call approval 的最终实现；
- Thread reducer、Tool Call/Result commit 或 Agent retry；
- Extensions publisher、签名发布和远端 catalog 存储；
- 第三方 UI iframe、Renderer code execution 或 Electron preload extension；
- 任意 native ABI、WASM ABI 或 provider adapter ABI。

## 4. 目标依赖与组合

```text
                      ash-utils-plugins
           shared identity / discovery / contribution naming
                              ▲
                              │
                         ash-plugin
                     manifest / identity
                              ▲
                              │
                 ash-plugin-materialization
             snapshots / archives / immutable files
                              ▲
                              │
                     ash-core-plugins
         sources / resolver / authority / activation
                 ▲                         ▲
                 │ package source          │ trust verifier
                 │                         │
          filesystem/registry        signature service
                 \                         /
                  \                       /
                   App Server composition
                         │          │          │
             SkillContribution  ConnectorContribution  McpServerContribution
                         │          │          │
                         ▼          ▼          ▼
                    ash-skills  ext/connectors   ash-mcp
```

具体规则：

- `ash-plugin` 不依赖 store、Extensions、Skill、Connector 或 MCP runtime；
- `ash-core-plugins` 依赖 `ash-plugin-materialization` 和 `ash-plugin`，存储层只依赖下层契约；
- `ash-core-plugins` 只输出 normalized descriptor 和 immutable root handle；
- App Server 将 Skill contribution 注册到 Skill source，将 Connector contribution 交给 Connector adapter，
  并将独立或 ready-bound MCP contribution 解析为 `McpServerDefinition`；
- contribution consumer 必须再次执行自己领域的校验，不能因为 package 已验证就跳过 schema、
  content 或 runtime policy；
- Plugin state 不进入 SessionStore/ThreadStore；
- App Server protocol 只暴露稳定 Plugin view 和 command DTO，不暴露内部 filesystem path、
  lock、transaction journal 或 signature library type。

## 5. 本地插件格式

### 5.1 [Agent Plugins 1.1.0](https://agent-plugins.org/specification)

文件夹、ZIP、Git 和新版市场包使用同一套包结构。根目录的 `plugin.json` 必须声明 `$schema` 和 `name`。
只接受 1.1.0 的固定 schema 标识，加载时不访问网络。`displayName` 可选，缺省时使用 `name`。以下示例无需 Ash 专有配置。

```text
code-review/
├── plugin.json
├── skills/
│   └── code-review/
│       ├── SKILL.md
│       └── references/
└── mcp.json
```

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "code-review",
  "displayName": "Code Review",
  "version": "1.2.0",
  "description": "Review changes and suggest tests.",
  "author": { "name": "Acme" }
}
```

Ash 自动发现 `skills/<名称>/SKILL.md`。技能目录名使用小写字母、数字和单连字符，最多 64 字节。
只提供技能的包可省略 `mcp.json`。独立技能仍以根目录的 `SKILL.md` 标识。

可选的 `mcp.json` 可以包含多个服务。当前支持服务名符合上述命名规则、通过 HTTPS 连接且不带自定义请求头的 Streamable HTTP 服务。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "review": { "type": "streamable-http", "url": "https://api.example.com/mcp" }
  }
}
```

每个支持的端点会生成相应主机的网络权限请求。安装不会自动授权或启用。
本地 stdio 服务按包内的实际 `command` 路径申请进程权限。多个服务共用同一文件时只申请一次。缺失文件、越界路径、SSE 和自定义请求头会被跳过，其余服务和技能仍可加载。旧版未识别的进程请求需要用户重新批准。
包内至少要有一项 Ash 支持的能力。包路径必须相对于包根目录，拒绝绝对路径、空路径段、`..` 和符号链接。

#### 本地 MCP 的运行边界

Ash 在启动第三方 stdio 进程前检查安装或激活授权，并在服务发现前建立沙箱。包、受管解释器和私有依赖只读。插件可写自己的 `PLUGIN_DATA` 和进程临时目录。工作区不会随服务启动挂载。`HOME` 和系统临时变量指向进程临时目录，持久数据应写入 `PLUGIN_DATA`。

默认禁止联网。包内脚本需要访问外部 API 时，在 Ash 扩展中显式申请精确主机名。获批后，脚本通过 `HTTPS_PROXY` 使用 HTTP CONNECT 访问这些主机的 443 端口。远程 MCP 地址生成的请求只供对应的远程连接使用。代理禁止 IP 字面量、私有地址和未授权目标。沙箱不支持所需策略时，该服务启动失败。代理地址由宿主分配。Linux 网络命名空间内的代理可能使用网关地址，客户端应读取完整的 `HTTPS_PROXY`。

安装授权只允许启动服务。每次工具调用还要检查当前工具权限。停用插件或撤销启动授权后，宿主会清理进程树和代理。用户直接配置的 MCP 命令及宿主验证并明确授权的产品服务保留原启动方式。远程 HTTP 服务的进程由远端管理。

Windows 离线 MCP 选用 AppContainer 时，所有受管 Node 服务共用[两阶段启动流程](sandboxing.md#windows-候选评估)。这项支持不授予插件访问桌面应用的权限。

#### Windows 桌面应用权限

本地文档连接器可为单个离线受管 Node 服务申请桌面访问。插件在该服务的 `mcp.json` 条目中声明 `extensions["io.github.chogng.ash"].desktopAccess`。同一包内的其他服务不会继承权限。

```json
{
  "application": "Example.Application",
  "modules": ["operations.cjs"]
}
```

`application` 是宿主核定的应用标识，`modules` 是同目录的 CommonJS 依赖。宿主只将入口、这些模块和 `./ash-desktop.cjs` 放进启动目录。服务不能附加脚本、启动参数、环境变量、工作目录或网络权限。缺少新协议声明的旧版不能连接桌面。

[应用策略](../crates/core-plugins/src/desktop-grants.json)将带来源的包名和服务绑定到一个应用和一套原生接口。策略不包含版本、包摘要或适配器代码摘要。普通版本和沙箱内适配器可独立更新。市场仍然验证每个版本的签名和整包摘要。安装替换后旧连接失效。新增受信任应用或扩大原生接口需要修改并审核宿主。

在 Windows 客户端的「设置 → 电脑操控 → 文档访问」或插件页授权。每个应用默认关闭，仅对当前窗口的本地聊天生效。设置页读取安装记录，并向宿主核对已有授权。打开开关时显示目标应用和可访问的数据，确认后才建立授权。实时文档权限和通用电脑操控、磁盘文件权限分别管理。

[文档控制服务](../src/ash/sessions/contrib/documentControl/browser/documentControlService.ts)为每次授权生成独立的随机标识。[宿主](../crates/ext/mcp/src/document_control.rs)将它与应用、已安装软件包和服务实例关联。插件只能获得自己的文档句柄。宿主在调用插件绑定前和返回后都检查授权。关闭开关时先一次性撤销本窗口在该应用上的所有聊天绑定，再清理文档进程。运行时替换后旧绑定失效。已执行的编辑由用户在应用中撤销。

同一聊天可以并行绑定多个已授权应用。各插件遵循[文档提供程序协议](../sdk/typescript/README.md#local-document-providers)，共用[原生文档会话](../crates/windows-desktop/src/document.rs)。`document_status` 只查询指定名称或完整路径。首次读取固定唯一匹配的文档，切换窗口不改变目标。每次写入前重新核对快照，写入后需要重新读取。保存由 Office 管理。

| 应用                                                      | 实时服务          | 读取和编辑范围                                                                                                                                                    |
| --------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Word](../crates/windows-desktop/src/word.rs)             | `word-live`       | `read_document` 读取正文和审阅信息。                                                                                                                              |
| [Excel](../crates/windows-desktop/src/excel.rs)           | `excel-live`      | `read_range` 读取可见工作表中最多 1,024 个单元格，默认读取首张可见表的 `A1:H16`。写入区域必须在快照内。自动化可能清空撤销记录。                                   |
| [PowerPoint](../crates/windows-desktop/src/powerpoint.rs) | `powerpoint-live` | `read_presentation` 读取最多 300 页、512 个顶层对象，包含隐藏页。对象编辑使用页码和 `shapeId`。`add_image` 在指定区域内等比居中嵌入 PNG，回读包含图片编号和位置。 |

Windows 的[真实读写测试](../scripts/test-office-live.ps1)使用未保存的临时工作簿和演示文稿。测试宿主由 `just test ash-arg0 --test mcp_child` 构建。Windows PowerShell 5.1 在仓库根目录运行脚本，传入 `-Application Excel` 或 `-Application PowerPoint`、`-Server`（对应插件的 `server` 目录）、`-Node` 和 `-McpHost`（上一步输出的测试程序路径）。Excel 测试只使用新建的独立实例，PowerPoint 已运行时测试停止。

每个聊天单独绑定会话，工具审批仍然生效。[调用记录](../crates/ext/mcp/src/desktop_calls.rs)只认宿主发出的工具请求。查询安装状态不能打开窗口。调用结束或取消后，请求号失效。停用或卸载后不能继续调用。

插件适配器始终运行在无网络、禁止创建子进程的 AppContainer 和独立桌面中。适配器从 `input` 接收 MCP 消息，用 `probe()` 检查应用注册状态，用 `open()` 申请文档连接。[宿主](../crates/ext/mcp/src/desktop.rs)仅转发已批准调用的工具名和原始参数，并从适配器接收快照标识。插件无法选择可执行文件、窗口句柄、COM 成员或脚本。

宿主在交互桌面上做[应用身份检查](../crates/windows-desktop/src/identity.rs)，核对当前会话、机器注册路径、签名、签名证书的完整 X.500 发布者名称、产品和原始文件名。进程不唯一、身份不符或没有可验证的原生视图时拒绝访问。宿主只从已核验的视图取得原生对象，通过[本地 COM 封送](../crates/windows-desktop/src/automation.rs)将引用写入新进程的私有管道。桥接程序确认接收后，宿主释放封送数据，再开放工具请求。每次操作前宿主重新检查进程和窗口归属。插件收不到对象引用，也不能提供封送数据。

[原生桥接程序](../crates/windows-desktop/src/process.rs)使用宿主的可执行文件。Windows 在创建进程时施加低完整性受限令牌、独立的零附加能力 AppContainer、私有桌面和[单进程 Job](../crates/windows-desktop/src/window.rs)。桥接程序只继承两条通信管道和空设备，无权使用交互桌面窗口、剪贴板或全局原子表。启动检查或握手失败时终止连接，不降级到普通用户进程。宿主不授予工作区、插件目录或用户临时目录的文件权限。

PowerPoint 实时插图只接收 Base64 编码的 PNG，解码后最多 90 KiB，每边最多 4096 像素。[宿主](../crates/windows-desktop/src/picture.rs)校验图片后生成临时文件，锁定内容，将路径通过私有管道发给桥接程序。PowerPoint 读取文件并嵌入图片。原生调用返回或连接关闭时，宿主释放文件锁并删除文件。插件不能指定或获取临时路径。

[Windows 容器](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)仍可访问系统向容器开放的资源和部分 COM 服务。[COM 访问检查](https://learn.microsoft.com/en-us/windows/win32/com/com-security-defaults)也取决于服务端策略。单应用授权依赖宿主验证和固定操作接口。桥接程序不按名称激活应用，不接受任意 COM 调用，也不加载插件代码。目标应用本身保留原有权限。

#### 宿主配置

以下设置由 App Server 或执行服务的启动环境提供。修改后需重启对应服务。插件清单和插件进程的 `env` 无法改变宿主策略。

- 64 位 Windows 优先使用 PSEC。缺少 PSEC 时，离线单进程 stdio 服务可使用[非提权 AppContainer 沙箱](sandboxing.md#windows-候选评估)，仅对服务授权目录临时修改 ACL。需要联网的服务默认要求严格隔离。PSEC 无法仅开放指定的代理端口时，受控网络启动失败。管理员部署与当前版本匹配的 Windows 沙箱账户、执行程序和防火墙规则后，可在 App Server 设置 `ASH_MCP_WINDOWS_ACCOUNT=1`，允许使用账户后端及受限范围的 ACL 修改。该后端需要目录遍历授权，使用受限令牌、独立能力 SID 和 Job Object。安装缺失或隔离准备失败时，不会直接启动插件。
- MCP 默认不限制 CPU、内存、磁盘占用或目录项数。宿主不扫描插件数据目录。通信大小限制、工具调用超时和进程树回收仍然生效。
- 管理员可同时设置 `ASH_MCP_CPU_PERCENT`（1 至 100）和 `ASH_MCP_MEMORY_BYTES`（正整数），为每个隔离服务进程树设置原生上限。Linux 还需将 `ASH_MCP_CGROUP_ROOT` 指向已委派并启用 CPU 和内存控制器的 cgroup v2 子树。仅设置该目录不会启用配额。Windows 本地服务需显式启用账户后端，由 Job Object 执行上限。配置不完整或后端无法执行上限时，服务启动失败。

#### 资源保护

每个执行宿主共用一个采样器，覆盖本机 stdio MCP、Shell 和通过进程执行器启动的 Agent 子进程。每 5 秒检查一次内存压力。macOS 读取系统内存压力等级，无法取得该信号时跳过本次判断。其他平台使用可用内存低于物理内存 5% 作为压力信号。正常时不遍历进程树。

压力持续期间，宿主单独检查每个进程。macOS 使用进程的物理内存占用量（physical footprint），Linux 统计匿名驻留内存和已换出的内存，Windows 统计专用提交内存。阈值为物理内存的两倍，最低 32 GiB。同一进程在 60 秒内连续两次采样达到阈值时，宿主只停止符合条件且占用最大的进程所属的命令树。压力解除、进程退出或身份变化会清除计数。

保护默认静默运行。执行端确认停止 Shell 命令后，Chat 或 Code 在对应对话中显示内存用量和“仅本会话允许”。选择后，该执行端允许本会话正在执行和后续启动的 Shell 命令使用更多内存。已停止的命令需要手动请求重试。切换工作目录或窗口不会重置授权。宿主在内存中保留本会话最近 32 次停止记录，删除会话或重启 App Server 会清除这些记录和授权。

会话授权不改变共享 MCP 服务、独立执行服务、其他会话、磁盘警告、沙箱和管理员上限。

启动宿主时设置 `ASH_RESOURCE_PROTECTION=warn`，可让该宿主会话仅记录内存警告。该选项不会改变沙箱权限、管理员上限或远端宿主的策略。宿主每分钟检查临时目录和已登记数据目录所在卷的可用空间。空间不足时记录警告，远端优先回收闲置包。进程专属临时目录随进程回收，`PLUGIN_DATA` 中的持久数据保留。

#### 远程执行包内 stdio 服务

宿主可通过 `ASH_MCP_EXECUTORS='{"marketplace:ash.review@ash:mcp:review":"review-host"}'` 将完整的 MCP 服务 ID 映射到已注册的远程执行环境 ID。只写清单内的服务短名会导致配置校验失败。App Server 和执行端都需要执行协议 v8。执行端必须配置为只读，可使用空目录。宿主通过已鉴权的连接同步整个插件包，部署前需确认执行端可信。

宿主计算包内路径、目录、文件内容和可执行标志的 SHA-256 摘要。执行端缺少该摘要时，宿主才分块传输归档。执行端在私有临时目录解包，整包校验通过后才发布缓存。每次启动前再次校验，只向服务开放该版本的只读包。插件更新会生成新摘要，旧进程仍使用原版本。缓存按执行环境实例隔离，实例关闭时释放。

只支持独立插件的包内可执行入口，工作目录必须是包根目录。参数不能包含本地包路径、数据路径或绝对路径。远程服务使用执行端的 `PLUGIN_ROOT` 和最小环境，禁止联网，不挂载本地数据、工作区或凭据。额外环境变量、托管解释器和连接器绑定不支持远程执行。资源保护由执行端负责。

审批绑定执行环境及其实例。远端不可用、摘要不符或通信中断时，宿主不会改用本机执行。关闭会话会请求终止远端进程，执行端在超过 30 秒未收到读取请求时回收进程，单次会话最长 12 小时。

### 5.2 Ash 专有配置

编辑器扩展、额外网络权限、工作区访问权限、凭据槽和窗口目标写入 `extensions["io.github.chogng.ash"]`。
例如，下面的包申请运行 bin/review-server。安装后需要单独批准权限。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "local-review",
  "version": "1.2.0",
  "displayName": "Acme Review",
  "extensions": {
    "io.github.chogng.ash": {
      "id": "acme/local-review",
      "uiTargets": ["agents"],
      "compatibility": { "ash": ">=0.1.0" }
    }
  }
}
```

对应的 `mcp.json` 如下。`command` 以 `./` 开头，默认工作目录为包根目录。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "review": {
      "type": "stdio",
      "command": "./bin/review-server",
      "args": ["--config", "${PLUGIN_ROOT}/config.json"],
      "env": { "CACHE_DIR": "${PLUGIN_DATA}/cache" },
      "cwd": "${PLUGIN_DATA}"
    }
  }
}
```

`PLUGIN_ROOT` 是解析后的包根目录，`PLUGIN_DATA` 是当前安装实例的可写目录，更新时保留。Ash 启动 stdio 服务前创建数据目录，并为子进程设置这两个环境变量。`args`、`env` 的值和 `cwd` 中的 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}` 只展开一遍，其他占位符保持原文。`command` 和变量名不展开。
`cwd` 必须以 `./` 或这两个路径变量之一为根，解析后不得越界。`env` 随包公开，不能声明这两个保留变量，也不能保存密钥。宿主只传递必要的系统环境变量，凭据由宿主单独管理。

市场根据插件名登记发布者，使用签名目录提供发布信息。需要额外的市场元数据时使用 `extensions["io.github.chogng.extensions"]`。单独上传 ZIP 不会取得市场发布身份。

未知的顶层字段会记录警告并忽略。其他客户端的命名空间不会参与授权。
Ash 专有字段严格校验，不能重复声明自动发现的技能或将 `mcp.json` 用作单个服务的定义文件。
清单只声明凭据槽，不保存凭据值。带有 Ash 专有配置的示例见 [Inspect](../examples/extensions/inspect/plugin.json) 和 [Connected Chat](../examples/extensions/connected-chat/plugin.json)。

`editorExtensions[]` 是 strict typed control-plane declaration：ID 与 entrypoint 各自唯一；entrypoint
必须是包内 regular file。`runtime` 必须显式声明为 `javascript` 或 `hostRpc`，不根据文件名猜测。
`hostRpc` 要求完全相同路径的 `process` permission。新 JavaScript 入口显式使用 `api: ash` / `@ash/sdk`；旧作者 API 仅用于退休 metadata 读取，不再是运行模式或包模板。入口接受
`.js`、`.mjs` 或 `.cjs`，实际模块格式按所选运行时支持范围验证。标准扩展的
`package.json` 位于插件包根，入口仍由 `entrypoint` 指定；安装不会自动启用或授权执行。
标准 manifest 的命令标题和激活事件用于首次调用前的发现，实际回调由对应 Node Host 激活，
该包的静态声明同时进入既有 Extension catalog，problem matcher 等贡献与脚本共享 enable/grant
和撤销生命周期，无需再声明一个独立启用的 `declarativeExtensions` 载体。一个插件包只有一个
标准包根 manifest，因此只允许一个 JavaScript 标准入口。
声明式 `declarativeExtensions` 仍只加载资源。`api` 不适用于 `hostRpc`。
JS v1 允许 command、sourceControl、languageProvider、statusBar、taskProvider、debugAdapter、customTextEditor 和 remoteAuthorityResolver ceiling；
读取工作区还需要 `directory: read` 与当前目录读授权。`runtimeApiVersion` 仅接受数值 `1`；activation event 和 capability ceiling 都必须 non-empty、unique、bounded。v1 triggers 是
`startup`、`onCommand`、`onLanguage`、`onDemand`、`onDebugType`、`onTaskType` 和
`onTestProfile`。除 `startup` 外，trigger 不得请求 ceiling 中未声明的 capability。

`workspaceContains` 当前故意不在 schema 中：安全实现必须由 Workspace authority 提供 bounded scanner
与 ignore/trust 语义，不能让扩展程序自行扫描工作区，也不能让 Host 静默忽略一个看似有效的 trigger。

exact `process` permission 只给 supervisor 一条 package-relative launch ceiling；provider invocation
仍走已经启动的 RPC session，不会每次重新直接执行 entrypoint。regular-file/containment 校验不承诺该
artifact 在当前 OS、CPU 或 ABI 上可运行，也不检查 Unix executable bit、Windows PE/扩展名或代码签名。
当前 v1 没有 per-platform artifact selector；supervisor 必须在 activation 时检查 launchability 并对不兼容
artifact fail closed。

### 5.3 身份

通用插件标识采用 `name@source`，规则见 [Core Plugins](../crates/docs/core-plugins.md#插件标识与-provider)。
本地 `PluginPackageId` 默认使用 `agent/<name>`。名称中含点号时使用 `agent-dot/<名称的 SHA-256>`，避免与连字符名称冲突。
Ash 专有配置可指定 `id`，格式为 `publisher/name`。同一标识和版本不能对应不同内容。
省略版本时使用 `0.0.0`。非 SemVer 版本以原文摘要作为 `0.0.0` 的构建元数据，原值保存在 `agent-plugins/version`。
display name 可本地化且可变化，不能充当 identity。

```rust
pub struct PluginPackageId(String);
pub struct PluginVersion(String);
pub struct PluginPackageDigest(String);

pub struct InstalledPluginRef {
    pub id: PluginPackageId,
    pub version: PluginVersion,
    pub digest: PluginPackageDigest,
}
```

Plugin contribution identity 是：

```text
(PluginPackageId, contribution kind, manifest-local contribution ID)
```

升级时即使 path 改变，只要 manifest-local ID 不变，用户 grant 和配置才能被有控制地重新评估。

## 6. 包来源、来源与信任

Package source 使用显式 enum：

```text
BuiltIn
LocalDevelopment { canonicalPath }
Registry { registryId, package, version, digest }
Archive { sourceUri, digest }
```

v1 至少支持 BuiltIn 和显式 LocalDevelopment；remote registry 必须在下载、签名和更新 threat
model 完成后再启用。

每个 installed record 保存：

- exact Plugin ID/version/digest；
- manifest digest；
- source type 与 origin；
- install timestamp；
- signature verification result 与 signer identity（若有）；
- Ash version/manifest schema compatibility；
- requested permissions 和 granted permission revision；
- package quarantine/blocked reason；
- previous active version，供原子 rollback。

信任规则：

- BuiltIn 由 Ash release trust 继承，但仍经过 manifest/content validation；
- extensions/registry package 必须 digest-pinned；生产 channel 还应验证受信 publisher 签名；
- LocalDevelopment 可以 unsigned，但 UI、status 和 audit 必须显著标记；
- signature 只证明来源/完整性，不证明 Skill 指令安全、MCP tool 无副作用或没有漏洞；
- publisher/release 被撤销后禁止新 activation，并停止或隔离受影响 runtime；
- trust store、revocation feed 和 signing key rotation 属于独立安全 policy，不能硬编码在 manifest。

## 7. Install store 与事务

### 7.1 内容寻址的不可变存储

本地插件按内容摘要存储，安装记录由同一配置目录下的 authority 管理。

```text
plugin-store/
├── objects/<sha256>/...
├── staging/<operation-id>/...
└── authority.json 或 typed database
```

runtime 永远从 immutable object root 读取。不能原地修改 active package，也不能让 update 覆盖旧 version 目录；local-development source 的后续变化只影响下一次成功安装，不改变已经激活的 generation。

本地安装先读取清单，选定插件 ID 和版本。每次复制都使用新目录，并核对已打开句柄的文件身份。
复制结束后重新校验源目录和临时副本的清单、贡献路径与摘要。ID 或版本变更时安装失败。
如果只有内容变化，最多尝试三次。副本稳定后，同步文件并原子移入 `objects/`，再提交安装记录。

远端 Extensions 包使用[签名仓库与 artifact 存储](../crates/docs/core-plugins.md#安全和失败语义)。
来源先通过 TUF 验证 ZIP。有独立签名时，`ash-plugin-archive-verification` 在解压前核对压缩包摘要和签名。
存储层再核对解包后的摘要和文件统计。内容不符时直接失败。

任何一步失败都不改变 active snapshot。staging cleanup 可恢复且不得把 broad root 当删除目标；update 只有在新 object、authority record 和新 generation 都准备完成后才原子切换，旧 generation 在 invocation lease 排空前继续读取旧 object。

卸载本地插件时，authority 在持锁期间再次确认摘要已无引用，将对象原子移入独立的清理目录，再释放锁并删除文件。
下次打开时清理中断留下的目录。同一摘要可在清理期间重新安装。

### 7.2 权威与投影

Plugin authority 至少保存：

- installed exact package refs；
- per-profile desired enablement/version pin；
- grants 和 credential slot bindings；
- typed command receipts；
- active snapshot generation；
- rollback target。

package directory 是 immutable content，authority record 决定“已安装/已启用”；UI cache、搜索索引和
health 是可重建 projection。

不得只靠扫描目录推断 enablement，也不得只靠 config 中一个 path 宣布包已验证。

## 8. 状态模型

不要用一个巨型 enum 表达所有正交状态。至少拆分：

```text
InstallState
  NotInstalled / Staged / Installed / Quarantined

Enablement
  Disabled / Enabled

ActivationState
  Inactive / Resolving / Active / Blocked / Broken

RuntimeHealth
  Unknown / Healthy / Degraded / Unavailable
```

例子：

- Installed + Disabled + Inactive：包存在但不参与解析；
- Installed + Enabled + Blocked：缺 grant 或 Ash version 不兼容；
- Installed + Enabled + Active + Degraded：Skill 可用，但某个 MCP server 当前认证失败；
- Quarantined：任何 contribution 都不能激活。

health 不改变 package authority，MCP crash 也不能让 Plugin 变成“未安装”。

## 9. 范围、优先级与冲突

Activation profile 至少区分：

```text
BuiltIn
User
Dir { dirId }
```

Directory 声明可以请求某 Plugin/version，但不能静默下载、启用或授予权限。首次加入目录
时必须展示 package origin、digest、permissions 和 credential slots。

解析规则：

- exact `PluginPackageId` 在一个 profile resolution 中只能有一个 active version；
- directory pin 可以覆盖 user 的版本选择，但必须产生可见的 `VersionPinOverride`；
- 两个不同 Plugin 的 contribution 同名不能按 source priority 静默覆盖；
- Skill/Connector/MCP consumer 使用 namespaced identity；
- manifest-local duplicate ID 使整个 package validation 失败；
- incompatible/blocked Plugin 不提供部分“看起来能用”的 contribution，除非 manifest 明确声明
  独立 optional contribution group，且 resolver 能原子判断。

第一版不支持 Plugin 依赖其他 Plugin。长期若加入依赖，必须使用 lock snapshot、cycle detection、
exact resolved versions 和冲突解释；不能在启动时执行隐式 package-manager install。

## 10. 权限与凭据

### 10.1 两层授权

Plugin grant 与 action approval 分开：

```text
Activation grant
  允许启动哪个 executable、连接哪些 host、暴露哪些 roots、绑定哪个 CredentialRef

Invocation approval
  允许本次 materialized tool/script 操作及其具体参数
```

Grant 只限定最大能力，不能预先批准任意未来 side effect。MCP tool annotation 和 Skill
`allowed-tools` 也不能扩大 grant。

### 10.2 权限类型

目标使用 tagged values，例如：

```text
ProcessLaunch { packageRelativeExecutable }
Directory { access: Read, rootSelector }
Directory { access: Write, rootSelector }
NetworkConnect { scheme, hostPattern, portPolicy }
CredentialUse { slot }
HostCapability { capabilityKind }
```

以下声明 v1 拒绝：

- unrestricted filesystem；
- arbitrary shell；
- 任意 host/port 网络 wildcard；
- 读取所有 process env；
- Electron/Renderer/Node raw access；
- 注册任意 App Server method；
- 把 credential 注入日志、argv 或 manifest placeholder 后回写。

Secret materialization 在启动/请求的最后时刻由 credential adapter 完成。legacy Plugin authority 只看到
slot → `CredentialRef` binding 和 revision。

### MCP 文件工具

产品信任的签名插件可以在 `plugin.json` 的 `extensions["io.github.chogng.ash"].metadata["ash/file-tools"]` 中按服务 ID 声明文件工具。每个服务声明 `version: 1`、共享运行库 ID `runtime` 和按原始工具名映射到 `read` 或 `write` 的 `tools`。服务必须使用本地托管 stdio，声明目录读取权限，写入工具还需目录写入权限。MCP 返回的工具提示不能授予文件权限。未声明的工具、缺少运行库或缺少宿主文件服务时，工具不会作为普通 MCP 调用开放。

[宿主](../crates/app-server/src/tool_composition/file_tools.rs) 按会话和目录授权审查原始 `path`，读取最多 64 MiB 的已保存内容。读取可指定 `expected_sha256`，写入必须提供当前摘要并单次确认。宿主通过 `ASH_FILE_RUNTIME` 提供共享运行库入口。调用 `tools/call` 时，宿主将 `path` 替换为临时目录中的 `input`，并在 `_meta["ash/file"]` 中传递 `version: 1` 和 `output`。只读调用的 `output` 为 `null`，写入调用指向临时目录中的 `output` 文件。插件负责处理内容并返回标准 MCP 结果。宿主只在调用成功且授权、审批目标和文件版本仍有效时提交该输出，随后清理临时目录。

### Office 文件预览

Word、Excel 和 PowerPoint 插件分别提供 `mcp_ash_word_render_page`、`mcp_ash_excel_render_page` 和 `mcp_ash_powerpoint_render_page`。三个服务均声明只读文件工具，使用受管 Node 包内的 Office 转换器和宿主的 `pdfium`。无需安装 PDF 插件或启动桌面 Office。

调用方传入已保存文件的 `path`、读取或写入结果的 `expected_sha256`、从 1 开始的 PDF 页码 `page` 和 `size`（`thumbnail` 或 `full`）。宿主审核原路径并提供快照。每次调用在临时目录内重新转换，返回源文件摘要、实际页码、总页数、图片尺寸和 PNG。打印区域、分页和隐藏幻灯片都会影响页码。预览不包含未保存的编辑。

交付 PDF 时，使用[受管命令](design/agent-tool-runtimes.md) `ash:office` 导出到新路径。预览生成的 PDF 只在本次调用中可用。

写入工具传入 `source_files` 数组时，`path` 指向新文件。每项包含原始路径 `path` 和 `expected_sha256`。宿主分别检查目录授权，将源文件与目标绑定到同一次审批，按顺序提供 `input-0`、`input-1` 等快照。最多 32 个输入，合计不超过 64 MiB。空数组用于无源文件的生成操作。此时 `_meta["ash/file"].version` 为 2，传给插件的 `path` 与 `output` 均指向临时输出。提交前重新校验所有输入，只允许创建新文件。省略 `source_files` 时沿用原有的单文件契约。

### PDF Agent 插件

`ash.pdf@ash` 的 Node 服务使用共享 PDFium 读取已保存页面和编辑批注。只读工具 `ocr` 按物理页识别简体中文、英文和中英混排扫描件。插件独立管理 Tesseract WebAssembly 引擎和语言模型，识别在本机完成，不改写原文件。0.2.0 的 `pdf-files` 服务在插件独立的 Python 3.13 环境中提取文本表格、合并、拆分、旋转和生成 PDF。表格提取使用只读快照。其余新增操作都使用新建文件契约。每次拆分输出一个文件，页码从 1 开始，顺序由调用方指定。

预览扩展独立管理未保存的草稿。禁用或卸载 Agent 插件会撤销相应工具的调用权，预览和共享 PDFium 运行库仍可使用。

## 11. 贡献激活

Resolver 输出 immutable snapshot：

```rust
pub struct PluginActivationSnapshot {
    pub profile: PluginProfileId,
    pub generation: u64,
    pub plugins: Vec<ResolvedPlugin>,
    pub skills: Vec<ResolvedSkillContribution>,
    pub mcp_servers: Vec<ResolvedMcpServerContribution>,
    pub diagnostics: Vec<PluginDiagnostic>,
}
```

只有 consumer-visible resolution 变化才递增 generation。snapshot 中的所有 package root、path、
version、digest、grant 和 credential binding revision 都已冻结。

激活顺序：

```text
load authority
→ resolve exact packages
→ validate compatibility and grants
→ produce new snapshot off to the side
→ Skill manager validates/indexes new skill source
→ MCP manager validates definitions and prepares sessions
→ atomically publish generation
→ retire previous generation after references drain
```

如果 Skill 或 MCP consumer 校验失败，默认不发布半个 Plugin generation。optional contribution
只有在 manifest schema 明确表达隔离边界后才能独立降级。

Agent/Turn 使用自己开始时捕获的 activation/catalog snapshot。Plugin update 不改变已开始的 model
invocation；新版本只在下一个 safe point 生效。

### 11.1 Agent Window 的插件视图

Agent Window 在 Chat 模式下为已启用的插件注册独立视图和侧栏入口。用户可以在“自定义侧边栏”中固定、隐藏或调整入口顺序。Code 模式和 IDE 不注册视图。这个限制只控制界面，工具权限仍由插件和 MCP 的授权机制管理。

插件在 `plugin.json` 的 `extensions["io.github.chogng.ash"].supported_windows` 中包含 `agents`。本地包需要授权并启用，市场包需要来自已安装的插件，且该包声明了对应的 Skill。宿主按后端提供的来源和安装记录核对身份。工作区目录和用户自行编写的独立 Skill 无法注册入口。

插件在 `skills/<name>/SKILL.md` 的 frontmatter 中声明版本。

```yaml
metadata:
  ash-view: '2'
```

宿主按当前 Skill 的内容摘要读取同目录下的 `assets/view.json`。下面是一个最小任务示例。

```json
{
  "version": 2,
  "icon": "book",
  "blocks": [
    { "type": "heading", "text": { "en": "Explore the archive", "zh-CN": "查阅档案" } },
    { "type": "text", "text": "Search a public catalog." },
    { "type": "button", "label": "Start chat", "action": "chat.draft" },
    { "type": "taskGrid", "tasks": [
      { "label": "Find papers", "hint": "Enter a topic.", "query": "Topic", "prompt": "Find papers about this topic." }
    ] },
    { "type": "plugins", "related": [], "services": [] }
  ]
}
```

视图使用 [View](../sdk/typescript/index.d.ts) 数据契约。宿主按声明顺序渲染最多 16 个区块，共用目录页布局、按钮、搜索框、图标和窗口主题。标题和正文可以重复。按钮、任务网格和插件列表各最多一个，视图至少提供一个草稿操作。版本号须与 Skill 元数据匹配。旧版 `ash-workbench: '1'` 仍从 `assets/workbench.json` 读取固定布局。视图版本与插件清单版本相互独立，安装仍要求 Agent Plugins 1.1.0 清单。

- 每个插件最多一个视图。多个视图声明相同的 Skill 名称时，宿主隐藏相关入口，避免将草稿送到错误的插件。
- 标题和版本来自插件安装记录。`icon` 使用宿主已有图标，`badge` 可选。可本地化的文案接受字符串或包含 `en` 默认值的语言映射。
- `tags` 沿用设置的成熟度标签，最多 16 项，每项最多 32 个字符。`["preview"]` 在侧栏入口名称旁显示 `Beta`，`["experimental"]` 显示「实验性」。两者同时存在时优先显示「实验性」。正式发布后移除成熟度标签。标签不影响插件的启用状态。
- 视图描述最多 32,768 个字符，最多 12 项任务。`drawing` 可提供 96 × 80 坐标系内的 SVG 路径数据。宿主绘制图形，不加载插件的脚本、HTML 或外部资源。
- 任务可选一个 `query` 输入框或最多两个 `picks` 选择器。文件选择器示例为 `{"kind":"file","label":"Dataset","extensions":["csv","tsv"]}`，目录选择器使用 `{"kind":"folder","label":"Report"}`。取消任一步都不会创建草稿。
- “开始聊天”和任务卡片只生成包含 `$<name>` 的可编辑草稿。文件选择器写入本地路径。用户发送时，Chat 将选择器绑定到启用的 Skill 及其内容摘要。
- `services` 中的 `id` 和 `label` 显示本插件已声明的 MCP 服务状态。`related` 中的 `id`、`name` 和 `description` 关联市场插件，例如 `ash.docs@ash`。点击关联项打开插件管理或搜索，安装和授权仍需用户操作。

## 12. 更新、回滚与卸载

### 12.1 更新

```text
fetch exact candidate
→ stage and verify
→ diff permissions/contributions/credentials
→ require consent for any grant expansion
→ resolve candidate generation
→ publish atomically
→ drain previous generation
→ retain rollback object
```

相同 Plugin version 出现不同 digest 必须拒绝，不能当普通 update。permission expansion、new
credential slot、new executable 或 endpoint 变化都需要重新授权。

### 12.2 回滚

Rollback 是切换 authority 的 exact package ref，不重新下载，也不修改旧 object。若旧版本已被
revoked/quarantined，则不可 rollback。

### 12.3 Disable 与卸载

Disable：

- 阻止新 Turn 捕获 contribution；
- 停止/排空对应 MCP session；
- 保留 package、配置和可解释 diagnostics；
- 不删除 historical Thread 中的 tool/skill provenance。

Uninstall：

- 必须先 disable；
- active generation 和 in-flight runtime 引用归零后才移除 installed record；
- object 只有在无任何 version/profile/rollback 引用时才进入垃圾回收；
- credential value 不随 Plugin package 删除；只解除 slot binding，是否删除 secret 由 credential
  owner 决定；
- directory 中的声明保留为 unresolved request，不能静默重装。

## 13. Skill、Connector 与 MCP 的明确关系

| 行为                              | Legacy Plugin authority       | Skill manager | Connector / Auth                      | MCP runtime                    |
| --------------------------------- | ----------------------------- | ------------- | ------------------------------------- | ------------------------------ |
| 校验 package digest/path          | 负责                          | 不负责        | 不负责                                | 不负责                         |
| 解析 `SKILL.md`                   | 不负责                        | 负责          | 不负责                                | 不负责                         |
| 选择/加载 Skill                   | 不负责                        | 负责          | 不负责                                | 不负责                         |
| 管理外部账号连接状态              | 只声明 Connector              | 不负责        | Connector runtime 负责                | 不负责                         |
| OAuth/API-key 交互和 secret bytes | 只声明 credential slot        | 不负责        | Auth adapter 执行，Secrets owner 保存 | 只消费 materialized credential |
| 发布 ready runtime binding        | 只提供 declaration/provenance | 不负责        | connected generation 负责             | 只消费 binding                 |
| 解析 MCP JSON-RPC                 | 不负责                        | 不负责        | 不负责                                | 负责                           |
| 启动 MCP process/session          | 只声明/grant                  | 不负责        | 不启动                                | 负责                           |
| 执行 script/tool                  | 不负责                        | 不执行        | 不执行 Tool                           | MCP tool 只执行协议调用        |
| approval/sandbox                  | 只提供最大 grant              | 不扩大权限    | 连接成功不代表调用获批                | 服从 Agent/host policy         |

一个 Skill 可以指示 Agent 使用同 Plugin 的 MCP tool，但关联必须通过 stable contribution identity
解析。Skill 文本不能通过写一句“此工具已批准”跳过 grant 或 approval。

### 13.1 Connector 与 built-in 工具

`Connector` 是外部产品连接的 domain object，不是 package format。Plugin 可以贡献 Connector declaration
和它引用的 MCP declaration，但二者进入独立的 Connector/MCP runtime 后，identity 和 lifecycle 仍然不同。
Connector 当前通过 MCP binding 连接能力 runtime；未来只有出现真实的非 MCP consumer 后，才扩展其他
binding variant。

当前 v1 manifest 已允许 `contributions.connectors[]` 用 manifest-local ID 引用同包的一个
`mcpServers[]`。`connectors::ConnectorCatalog` 将声明转换为同一 crate 的
`connectors::ConnectorSnapshot`：disconnected entry 进入 discovery，只有认证 owner 通过合法
generation transition 发布 `ConnectorAccount` 后才输出 ready MCP server ID。当前 API-token adapter、
SQLite authority、exact activation 到 package-rooted MCP provider 的自动构造、独立 Plugin MCP、
Connector-bound MCP composition、通用 OAuth PKCE 状态机、Desktop browser callback 与 GitHub provider
已实现。Legacy Plugin enable/update 已能 live replacement，并通过 exact invocation lease 阻止旧 contribution
在 authority commit 后开始 dispatch。完整边界由 [`connectors.md`](connectors.md) 维护。

| 概念          | Identity/lifecycle                                      | 例子                           |
| ------------- | ------------------------------------------------------- | ------------------------------ |
| Plugin        | package ID + version + digest；install/update/uninstall | 一组 GitHub 扩展贡献           |
| Connector     | account/tenant + credential binding；connect/revoke     | 用户的某个 GitHub organization |
| MCP server    | server definition + connection generation               | GitHub MCP session             |
| Skill         | source + name + content digest；select/activate         | PR review workflow             |
| Built-in tool | Ash release 中的 compiled capability                    | 本地受控 command executor      |

卸载 legacy Plugin 只解除其 contribution 和 credential-slot binding；卸载 Extensions bundle 则由
Manager 撤销 installation，并等待 capability lease 排空。两者都不能擅自删除 auth domain 中可能被
其他 Connector 使用的 secret。反过来，revoke Connector credential 会让相关 MCP runtime 不可用，
但不会删除任何 package。

## 14. App Server API 与客户端

当前 App Server surface 与后续演进：

| 状态     | Method                                | Authority/effect                                    |
| -------- | ------------------------------------- | --------------------------------------------------- |
| ✅ 当前  | `plugin/list`                         | 读取 installed/enabled/granted/effective projection |
| ✅ 当前  | `plugin/enable` / `plugin/disable`    | exact-package CAS 修改 profile enablement           |
| ✅ 当前  | `plugin/grant` / `plugin/revokeGrant` | exact-package CAS 修改 explicit grants              |
| ✅ 当前  | `plugin/uninstall`                    | 仅在 disabled + revoked 后移除 authority reference  |
| 尚未完成 | operation read API                    | 长操作 progress/result                              |

已实现 Plugin mutation 使用 `CommandId + expectedRevision + exact package payload`。这些 mutation 不读取
Extensions catalog，也不接受 Renderer 提交宿主文件路径。远端信任、TUF、revocation、下载、artifact
和安装状态由 [`core-plugins.md`](../crates/docs/core-plugins.md) 定义的 ExtensionPackageManager 链路统一拥有。

正式 package 把只读配置和公开信任根放在
`ash-resources/product-services/{product-services.json,extensions-root.json}`。Desktop/server、
`ash code`/TUI 与 app 通过共享 App Server client + `ash-install-context` 边界发现该资源，默认注册 `https://chogng.github.io/extensions/` 的 `ash`
Extensions；`ASH_PRODUCT_SERVICES_PATH` 与 App Server 的 `--product-services PATH` 仍是产品宿主的
显式覆盖入口。远端 metadata、Plugin、用户配置和 Directory 都不能更换这份 root。发行源仓库仍为
private，Pages 只暴露经过 Extensions 自身独立 validator 和 TUF verifier 复核的 `metadata/` 与
`targets/` 静态产物。Extensions 不依赖 Ash 源码或发布状态；Ash 只是通过 pinned root 和 consumer
adapter 选择性消费它。
默认产品文件只启用官方源；第三方源只能由 host 在同一只读文件中追加，不能从 Plugin、自身远端 metadata
或普通用户设置提升为发行信任。

客户端必须展示：

- exact ID/version/digest/origin；
- signed/unsigned/revoked/quarantined 状态；
- requested 与 granted permissions diff；
- 贡献的 Skills、Connectors 和 MCP servers；
- credential slots 只显示绑定状态，不显示 secret；
- update 的 contribution/permission diff；
- blocked/broken 的稳定诊断。

CLI/TUI/Desktop 不直接扫描 Plugin 目录，不解析 manifest，也不自己启动 MCP server。

## 15. 安全

Legacy local package ingestion 必须防御以下问题；remote Extensions ingestion 的 TUF/archive 契约由
[`core-plugins.md`](../crates/docs/core-plugins.md) 单独拥有：

- archive path traversal、absolute path 和 drive/device path；
- symlink/hardlink escape；
- zip bomb、文件数/单文件/总大小/嵌套深度超限；
- duplicate normalized path 和 Unicode/path normalization collision；
- special file、socket、FIFO、device node；
- executable bit/平台 artifact 欺骗；
- manifest schema bomb、超长字符串和重复 contribution；
- TOCTOU：validation 后 object 必须不可变并按 digest 打开；
- malicious update 改写相同 version；
- unsigned local package 被 UI 伪装成 trusted registry package。

Runtime 还必须假定 package 内容含 prompt injection 或恶意程序。签名、安装和启用都不能替代
sandbox、data egress control 与 per-action approval。

## 16. 错误与诊断

至少区分：

```text
SourceUnavailable
PackageDigestMismatch
SignatureInvalid
PackageUnsafe
ManifestInvalid
CompatibilityMismatch
PermissionGrantRequired
CredentialBindingRequired
ContributionConflict
ContributionInvalid
ActivationFailed
PackageRevoked
PackageInUse
CommandConflict
```

错误中不包含 secret、完整 env 或敏感 file content。diagnostic 必须能回答：

- 哪个 exact package 被选择；
- 为什么某版本被 pin/阻止；
- 哪个 permission/credential 缺失；
- 哪个 contribution/path 冲突；
- 当前 active generation 与上一个 rollback generation；
- 哪个 MCP/Skill consumer 拒绝了 contribution。

## 17. 目标目录

插件契约、文件落盘和安装生命周期各有独立的 crate。

```text
crates/plugin/src/
├── lib.rs
├── identity.rs
├── path.rs
├── error.rs
└── manifest/
    ├── model.rs
    ├── validation.rs
    └── editor_extension.rs

crates/plugin-materialization/src/
├── lib.rs
├── manifest.rs
├── digest.rs
├── snapshot.rs
├── store.rs
├── plugin_bundle_archive.rs
├── remote_bundle.rs
└── artifact.rs

crates/core-plugins/src/
├── lib.rs
├── plugin_activation.rs
├── plugin_authority.rs
├── plugin_authority/persistence.rs
├── plugin_discovery.rs
├── manager.rs
├── extension_packages_store.rs
└── extension_packages_activation.rs
```

## 18. 能力边界与开放条件

包安装、授权、激活和来源职责由前文维护，不再按完成阶段重复列出。当前仍有以下限制：

- 远端签名来源支持 ZIP 解包。本地插件来源只接收目录。
- 未引用 object 的全局配额与垃圾回收尚未完成。
- 统一 UI 中跨 capability 的 permission/contribution diff 尚未完成。
- 可执行编辑器扩展只接纳严格声明、精确 process permission 和 capability ceiling；运行、隔离、RPC 与恢复由 `ash-external-ext` 拥有，支持范围见[扩展架构](editor-extensions.md)。不提供通用 Node/WASM loader 或 `workspaceContains` scanner。

声明式 hooks、WASM capability component、provider adapter 和静态 UI contribution 只有在具体需求具备独立 threat model 和 stable port 后才分别评审。禁止直接加入 dynamic library 或任意 Renderer JavaScript。

## 19. 验证门

除常规 Rust workspace 检查外，必须覆盖：

- manifest unknown field、invalid ID/version、duplicate contribution；
- Editor Extension runtime API、exact executable permission、activation/capability bound 与 entrypoint file type；
- path traversal、symlink/hardlink、normalization collision 和 archive bomb；
- declarative Extension 目录、`package.json` file type、source precedence 与 activation refresh；
- digest/signature/revocation；
- install 每个 durable boundary 的 crash recovery；
- enable/grant `CommandId` replay 和 payload conflict；
- directory/user pin conflict；
- permission/credential diff；
- activation prepare 失败、publish race、generation drain；
- update/rollback/uninstall 的 reference safety；
- disabled/quarantined package不能贡献 Skill 或启动 MCP；
- logs/schema/App Server response 不泄露 secret 或内部 writable path。
