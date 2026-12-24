# 扩展架构与编辑器接入

> 本文维护共享核心、TS/JS 扩展、Rust 扩展和客户端的职责边界，以及编辑器接入的当前实现。
> 目标有两类可执行扩展：TS/JS 包在 Desktop 复用 Electron 的运行能力，在共享后端由独立 Rust/V8 宿主执行；Rust 能力由独立 Rust 程序运行。
> TS/JS 作者使用 `@ash/sdk` 和 `ash.*`，不以兼容 VS Code 扩展或 Node API 为目标。两类扩展复用包管理、授权、注册与进程监管；下文区分当前实现、目标边界和验证范围，具体待办统一维护于根 [`TODO.md`](../TODO.md)。
> 静态包与资源实现见 [`crates/external-ext/src/packages/README.md`](../crates/external-ext/src/packages/README.md)，
> Workbench 接入见 [`src/ash/workbench/services/extensions/README.md`](../src/ash/workbench/services/extensions/README.md)。
> 进程监管与权限门禁继续复用
> [`crates/external-ext/README.md`](../crates/external-ext/README.md)；作者接口见
> [`TS 作者 SDK`](../sdk/typescript/README.md) 与 [`Rust 作者 SDK`](../sdk/rust/README.md)，JS 执行见 [`Rust V8 宿主`](../crates/external-js-ext/README.md)。
> Extensions 安装由 [`core-plugins.md`](../crates/docs/core-plugins.md) 维护，
> Plugin 来源授权由 [`plugins.md`](plugins.md) 维护。

## 公开 SDK 与本地开发

用户侧入口与分类见 [Extensions 的产品层级](#extensions-的产品层级)。第一方扩展当前同仓维护为独立包，是否分仓按独立发布和协作收益决定。

### SDK 能力开放原则

从现有扩展的实际需求出发，逐步开放完成该需求所需的最小 SDK 能力。未开放的接口记录为能力边界或待复核需求；不因上游存在同名 API、内部服务可调用或 TS/Rust 覆盖不同就排入实施队列。

新增能力先明确以下内容：

1. 具体扩展、用户场景和调用位置，以及现有 SDK 无法完成的行为。
2. 该行为能否由扩展自身实现；确需宿主支持时，复用哪个现有领域 owner、权限和生命周期。
3. 完成该场景所需的操作和数据。SDK 提供领域契约，内部存储格式、连接、通用 IPC 和最终授权机制留在宿主。
4. 真实扩展的验证入口，覆盖正常调用、权限拒绝、取消、释放及撤权后的旧实例隔离；持久化和多窗口按实际使用范围验证。

优先修复现有消费者的契约错误、权限或生命周期问题，再按实际阻碍决定新增能力的顺序。示例和测试用于验证已选契约，不能单独成为新增作者接口的理由；语言适配和平台扩展同样需要具体消费者。

### 当前开发入口

桌面版 IDE 内置 `ash.extension-development`。在受信任的本地文件夹中按 F1，运行“扩展: 创建 Ash 扩展”（`ash.extensionDevelopment.create`），选择模板并输入项目名。Ash 在新窗口打开项目，`extension/` 存放可安装的本地包，`.vscode/launch.json` 存放启动配置。

1. 运行“扩展: 检查 Ash 扩展清单”（`ash.extensionDevelopment.validate`）检查清单和入口文件。完整的包校验由 App Server 在加载时执行。
2. 按 F5 启动所选配置，或运行“扩展: 运行 Ash 扩展”（`ash.extensionDevelopment.run`）选择目标窗口。首次进入开发窗口时确认文件夹信任，再按提示检查包的权限和摘要。通用项目可以在同一份临时配置中同时打开 IDE 和智能体窗口。
3. 在原 IDE 中保存包内文件，查看调试控制台中的版本、摘要和错误。内容发生变化后，可执行扩展或请求权限的包需要重新确认授权。使用编译型语言时，先生成清单中的入口文件，可在启动配置中使用 `preLaunchTask`。如果新包校验失败，开发窗口继续使用上次加载的版本。
4. 调试示例命令时，打开 `extension/main.ts` 或 `extension/extension.js`，在 `console.log(message)` 所在行按 F9。到开发窗口按 F1，运行 `local.<项目名>.hello`。原 IDE 的“运行和调试”视图显示调用栈和局部变量。使用 F10 逐过程、F11 逐语句、Shift+F11 跳出、F5 继续，或 Shift+F5 停止。控制台显示插件的日志和异常。

### 在 IDE 聊天中开发扩展

在桌面 IDE 打开受信任的本地文件夹，输入 `$ash-extension-development` 并选择技能。例如“创建一个名为 word-count 的 Rust 智能体工具，检查清单并运行测试”。也可以在“扩展”中搜索 `ash.extension-development`，查看“功能”和“技能”。

| 工具                   | 行为                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `ash_extension_create` | 确认后在当前工作区根目录下创建新的项目子目录，返回目录和包 ID。保留当前对话，便于继续修改和检查。                     |
| `ash_extension_check`  | 检查工作区内项目的已保存清单、入口和构建文件，返回包 ID、版本、贡献类型、目标窗口和构建任务。此步骤不编译或执行代码。 |
| `ash_extension_run`    | 项目作为工作区根目录打开时，确认后向 IDE 请求启动 `agents`、`ide` 或 `both`。Rust 项目会执行工作区构建任务。          |

工具使用当前 IDE 的文件夹和会话授权。执行前请核对项目、任务和构建脚本。收到 `launchRequested` 后，在调试控制台核对加载结果。在开发窗口单独授予插件所需权限。审批被拒绝时不要重试同一操作。

### 用 Rust 开发智能体工具

在智能体窗口中增加本地计算或后台工具时，首选“Rust 智能体工具（推荐）”。只需在 IDE 聊天中使用时选“IDE 聊天用 Rust 工具”。要加编辑器命令和界面，选“Rust + TypeScript 工具与界面”。仅组织已有能力可用技能，连接现有 HTTPS 服务可用 MCP 服务器模板。这两种声明式项目都无需安装 Rust。

新项目自带[独立 Cargo 工作区](../examples/extensions/rust-tool/)、锁文件和构建任务。开发机需要支持 Rust 2024 edition 的工具链，首次构建需要下载依赖或已有本地缓存。F5 在受信任的项目中执行 Cargo 任务，构建脚本和依赖以当前用户权限运行。只在检查过源码和任务的项目中启动调试。

1. 在 `src/main.rs` 修改 `count_words`。按 F5 或运行“扩展: 运行 Ash 扩展”。`preLaunchTask` 执行 `cargo run -p xtask`，成功后才将程序替换到 `extension/bin/`。首次运行和程序内容改变时，需要在开发窗口授权执行该程序。
2. 在原 IDE 调试控制台核对 MCP 连接状态和工具名。在已配置模型的开发窗口中试用“请调用 count_words 统计 Hello from Ash 的词数”，预期返回 3。示例按空白分词，不读取文件。纯 Rust 工具通过标准输入输出接入本地 MCP，支持现有的工具目录、调用审批和停用机制，无需修改 Ash 源码。
3. 修改 Rust 后运行默认构建任务，开发窗口会检测新程序并更新包。只保存 `.rs` 文件不会编译。可以运行 `cargo test` 测试本地逻辑。项目的 `target/`、源文件和锁文件都在插件目录之外。当前平台的可执行文件和 `extension/mcp/tools.json`、清单中的进程权限必须匹配。跨平台交付须为目标系统构建相应程序并核对文件后缀。
4. 在 `text.split_whitespace()` 行按 F9，选择“调试 Rust 工具示例 (LLDB)”启动。此配置通过 CodeLLDB 单独调试相同的 Rust 函数，使用 `--sample` 输入，无需连接模型。可运行“LLDB：安装或重试调试器”或设置 `debug.lldb.codeLldbPath` 指向已安装的 CodeLLDB。此配置不会附加到正在运行的 MCP 进程。
5. 混合项目可选“同时启动两个窗口”。在开发 IDE 中运行 `local.<项目名>.countWords`，TypeScript 命令读取获准访问的已保存文件，并通过标准输入把内容传给同一个 Rust 程序。未打开文件时使用示例文本。此命令不需要模型。

### JavaScript 和 TypeScript 调试

纯 JavaScript 和 TypeScript 模板在项目根目录提供 `jsconfig.json` 或 `tsconfig.json`，通过 `types/ash-sdk.d.ts` 引用创建项目时随 Ash 提供的 SDK 声明。无需安装依赖或编译即可运行模板。TypeScript 模板用 `extension.js` 导出 `main.ts` 中的入口，只使用 Node 可擦除的类型语法。需要编译的项目可将清单入口和 `package.json` 的 `main` 指向生成的 JS 文件。让编译器把同名 `.js.map` 放在入口旁边，并把源文件保留在插件包内。

源码调试覆盖桌面版受管 Node 宿主内的 JavaScript 和 TypeScript。纯技能、MCP 远程服务、Rust 和 V8 不在此调试通道内。断点按行设置，不执行调试控制台输入的任意表达式。每次激活或调用可额外暂停最多 15 分钟。运行时间仍受原有超时约束，取消、撤权和关闭窗口仍会终止调用。

### 开发窗口和包的生命周期

同一 IDE 窗口对同一工作区、包路径和目标再次启动调试时，会复用开发窗口。每个会话有独立的控制台输出。停止最后一个会话或关闭发起调试的 IDE 窗口后，Ash 关闭开发实例并清理临时配置。

内置扩展负责创建和检查项目。工作台的 `contrib/debug` 注册调试适配器，`platform/debug` 传递会话事件，`WindowsMainService` 管理开发实例。`platform/extensions` 检查包路径和目标窗口，`workbench/services/extensions` 监听保存并请求加载。App Server 校验新包，核对原包摘要和安装记录版本后一次替换。相同摘要保留原有授权。

已有项目可直接打开含 `plugin.json` 的本地包目录并运行上述命令。自定义 F5 配置使用 `"type": "ashExtension"`、`"request": "launch"`、相对于工作区文件夹的 `"extensionPath": "."` 和 `"target": "agents"`、`"ide"` 或 `"both"`。开发窗口使用 [Agent Plugins 清单](plugins.md#5-本地插件格式) 中的 Ash 专有配置，市场包使用同一份根清单，并通过签名目录分发。

开发配置与日常配置的安装记录、授权和登录状态分开。项目文件仍在原工作目录，可执行扩展的 Node 进程具有当前用户权限。只运行可信任的代码。MCP 模板使用公开的 HTTPS 地址，凭据不应写入项目文件。

TS 作者入口是 [`@ash/sdk`](../sdk/typescript/README.md)，通过 `import * as ash from '@ash/sdk'` 使用自带类型的公共接口；普通扩展不需要 Rust 工具链。Node、可选 Rust/V8 与可信 Worker 已使用同一作者 API，现有领域能力与限制见[Ash TypeScript API 的实际范围](#06-ash-typescript-api-的实际范围)。命令调用内的 `ash.files.readTextFile` 经已有 Host RPC 的 `ReadWorkspaceFile` 进入 Rust 文件 owner，当前只在具备包级和目录读授权的本地 Plugin 部署开放，不返回未保存编辑器内容。扩展私有 Secrets 已经由受授权的 Node/V8 宿主接入已有 SecretStore；统一认证和完整文件 API 尚未开放。纯 TS 项目见 [`inspect`](../examples/extensions/inspect/README.md)；实际验证和未覆盖范围见[实现证据与验证](#10-实现证据与验证)。

已准入的 Rust Provider 使用 `sdk/rust` 的 Host RPC v1 接口。文档客户端的 `editor.client.v1` 请求、声明与边界校验已进入 `editor_client` 模块，Academy 是真实消费者。客户端通过有限的 `ash:editor/<module>.js` 命名空间导入宿主机制；编译器根据实际宿主导入生成可调用绑定清单，声明文件只提供类型。未知模块、私有值、命名空间及通配重新导出不能绕过构建边界。该入口只覆盖已准入的编辑器客户端；它不是普通 TS 扩展的 `@ash/sdk`，也不把 Workbench 私有服务暴露给扩展。

客户端可通过包内字符串字面量 `import('./module.js')` 延迟初始化转换器等重型模块。编译器将其内联为同一资源文件中的惰性初始化器，不增加运行时模块依赖。计算路径、包外动态导入、宿主命名空间动态导入和跳过打包的注释均被拒绝。

`pnpm extension:sdk` 可导出自包含 Rust SDK、协议、摘要构建 helper、客户端声明、编译工具及本机开发宿主，同时生成独立 Academy 项目。导出后的项目使用自身 Cargo／TypeScript 配置，构建无需访问 Ash checkout。当前为与同版宿主配套的开发 SDK；Host RPC 和客户端 API 均携带版本，破坏契约的变更须升级相应版本，不能靠包名认定兼容。

开发宿主复用 `ExtensionHostSupervisor`，显式 `--allow-local-code` 授予不经 OS 隔离的本地代码执行；提供声明调用、诊断、重载、摘要匹配及进程释放。它不写入已安装扩展来源，也不授予 Renderer 权限。正式包仍须注册表签名、可信来源准入和精确执行授权。完整命令、验证范围与限制见 [独立扩展开发](../sdk/docs/development.md)。

## 快速理解

通用 Code 编辑功能由客户端 `src/ash/editor` 内置。IDE 和 Agent Window Code 默认使用 Markdown 源码编辑，预览由内置 Markdown 扩展提供。Chat 正文使用流式 Markdown，Chat Docs 与 Code 的可视化 Markdown 视图共用 Workbench 的 Arkdown。Docs 的源码视图复用 CodeEditor，文本模型、保存和撤销保持同一 owner。旧 `.ash-doc` 复用 Academy 的格式转换器单向迁移为 Markdown，原文件保留。Academy 的论文编辑器与文献管理器独立安装，专业结构化模型与排版继续由 Academy 持有。Agent Window 随附 PDF 预览扩展。资源加载与 Provider 生命周期沿公开 SDK 和客户端桥。

Ash 的共享核心服务 App、TUI 与其他客户端，拥有 Agent 执行、权威状态、权限裁决和通用资源机制。服务商认证、托管平台 API 和特定产品工作流由可选扩展提供；实现需要 Rust、后台执行或跨窗口存活，都不能单独成为进入核心的理由。

TS/JS 扩展改用 Ash 自有契约：作者安装 `@ash/sdk`，通过 `ash.*` 调用获授权的客户端与 Rust 服务；运行时职责按第 0.1 节分配给 Electron、Rust 和 V8。Rust 扩展承接从核心拆出的可选后端能力，运行编译后的独立程序，不需要 Node、V8 或 JS 包装。App 和 TUI 经公开能力契约按需使用同一个 Provider；客户端只选择和呈现能力，不复制其业务状态。编辑器文档、未保存文本和撤销仍由 TS 编辑器服务拥有。

作者 API 已统一为 `@ash/sdk` / `ash.*`。Node、可选的受限 Rust/V8 与可信浏览器 Worker 使用同一个 `ash.js` 实现和私有 `host.mjs` 生命周期 owner；Rust 作者继续使用 `sdk/rust` 与既有 Host RPC。独立 GitHub 认证已复用 Rust SDK 与产品 launcher；通用第三方 Rust 包安装、隔离尚未完成，其他服务商是否迁移按其消费者需求决定。

现有安装、启用、精确授权、注册、取消、恢复和释放继续由原 owner 维护。普通 TS 示例通过 `ash.files.readTextFile` 调用真实 Rust 工作区文件服务；文档、配置、语言、Tasks/Debug、终端、Speech 和 SCM 的既有能力已经迁入 Ash API。公共声明只覆盖实际支持的操作和字段，宿主差异仍由执行位置和能力准入约束。

Open VSX 搜索、下载、旧编辑器来源的 VSIX 解析与运行入口已删除；产品配置中的旧 `openVsx` 字段明确拒绝。历史安装的只读 marker 与旧作者 API 的 metadata decoder 仅用于识别退休包、停用和卸载，不能下载、租用、激活或恢复授权，也不会把旧身份改写成 Ash 包。`.ashx` 的统一打包工具仍是独立工作。
现有 Host RPC v1 的细节在下文作为当前实现记录保留；可以复用其监管与取消机制，但窄编辑器契约不能代替 Rust 能力扩展的完整业务契约。

这里的声明式 `Extension` 是领域 consumer，不是独立 Extensions 或 package family；当前远端
Theme/Language package 通过 typed adapter 进入它；Theme 的 portable manifest 由 TS 主题 loader 解析为编辑器声明；后端只补齐包身份，
package 原始 bytes/digest 保持不变。通用 `asset` 不会被自动解释为编辑器扩展。

| 用户或产品场景                                         | 当前行为                                                                                                              | 明确不会发生                                                  |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 打开受支持的源码文件                                   | 使用内置声明式扩展提供的语言关联、配置、grammar 和 snippet                                                            | 不下载扩展，不执行 manifest 中的脚本                          |
| 打开 Markdown 预览                                     | 内置 Rust 扩展注册命令、语言和文本预览，客户端资源读取当前未保存文档                                                  | 不把 Markdown 渲染器放进工作台编辑器实现                      |
| 主机配置静态用户扩展目录                               | 扫描该目录的直接子包，非法包产生诊断                                                                                  | Workspace 或 Renderer 不能提交任意扩展根                      |
| Extensions Theme / Language                            | Manager 验证同一 package 后，将声明式 assets 投影进共享 Extension catalog                                             | 不建立 `extension-extensions`，不执行静态资源                 |
| 历史来源或旧作者 API 包                                | 保留原安装身份以便列出、停用和卸载                                                                                    | 不发现、下载、激活或恢复旧授权                                |
| Legacy Plugin 声明 `declarativeExtensions[]`           | 仅 effective exact package 的静态目录进入 catalog                                                                     | 本地兼容来源不成为远端 Extensions 旁路                        |
| 用户静态包与内置包使用同一扩展 ID                      | 内置包优先，用户包被报告为重复项                                                                                      | 可变用户文件不能静默替换产品资源                              |
| Plugin 声明 Editor Extension                           | 显式声明 `runtime: javascript` 或 `hostRpc`；校验入口、API 版本和能力；只有独立 RPC 程序需要 exact process permission | 安装或 manifest 校验本身不会启动进程                          |
| Extensions package 带可选 `ash/editor-extensions.json` | 产品 adapter 绑定同 package 的 exact executable；独立 admission 与 Manager lease 都通过后才进入 Host                  | sidecar 不成为通用 Extensions 必需 manifest；安装不自动 grant |
| 已授权可执行扩展启动                                   | Runtime core 创建受监督进程，完成版本握手和整批 registration validation；标准 Node 包继承开发环境                     | 不把扩展加载进 App Server，不传递产品内部认证变量             |
| 可执行扩展崩溃                                         | 清除旧 incarnation 注册，按有界预算重新握手和激活；超限进入 crash loop                                                | 不无限重启，不把旧请求重绑定到新进程                          |
| 调用超时或取消后没有 terminal response                 | 结果标为 unknown outcome，终止旧 incarnation 后恢复                                                                   | 不声称副作用没有发生                                          |
| Ash TS 扩展                                            | 通过 `@ash/sdk` 使用已实现的命令、语言、Tasks/Debug、配置和工作区等领域 API                                           | 不加载旧兼容模块或获得任意产品后端连接                        |
| 本地标准 JS 包                                         | 工作区相对路径安装；分别启用、授权后，由产品绑定的 Node 宿主执行                                                      | 不自动授权，也不放宽独立可执行扩展的限制                      |
| 生产平台不支持 V8 所需隔离                             | 受限 V8 包运行失败并报告 isolation unavailable；Node 包按单独的精确包执行授权运行                                     | 不把 Node 的用户级 IO 声称为 V8 系统沙箱                      |

当前声明式装载链已接入 App Server 与 Workbench。Legacy Plugin 与 Extensions executable source 都会
先规范化为 Host deployment，Host runtime 不解析任何 package manifest。App Server broker 以及
Workbench 的 Commands/Language/Tasks/task-backed Testing、数据通道和链接展示接入已实现。标准包由产品绑定的 Node 兼容宿主执行，Desktop 使用 Electron 的 Node 模式。受限 Rust/V8 实现保留测试与显式预编译打包入口，默认包省略该扩展宿主；Code Mode 的 Rust/V8 宿主继续随包提供。

可执行 fleet 与声明式 catalog 可以独立到达。终端贡献只用后端确认的 runtime ID 与包摘要绑定目录身份；目录晚到使早先投影拒绝时，运行中的已连接窗口通过原 list 刷新队列重试，即使 fleet generation 没有变化。目录更新不重启扩展进程，不放宽摘要或权限检查；Host 停止、断线或释放后不发起该重试。

V8 的第三方系统隔离在 macOS 与 64 位 Windows 实现；标准 Node 包需单独的精确包执行授权。独立可执行扩展仍要求整个进程的系统硬限制，目前产品 launcher 拒绝启动它们。
后续章节说明这些流程、所有权、信任与失败边界、完成度及演进。

Web 和 Electron 的工作台共用可信浏览器扩展入口：`build/builtin/extensions.ts` 将内置包及显式配置的
`ASH_WEB_EXTENSION_PATHS` 冻结为 Browser catalog 和资源快照。`platform/extensions/browser/extensionApi.ts`
提供目录与 `IExtensionResourceLoaderService` 资源契约；`workbench/services/extensions/browser/webWorkerExtensionHost.ts` 持有每个可执行包的 Worker，
`workbench/api/worker/extensionHostWorker.ts` 在 Worker 内导入 package 的单文件 ESM `browser` 入口。
可信浏览器 JS 示例与测试 fixture 使用 `@ash/sdk`。实际 Markdown 功能由下文的 Rust Provider 提供，不能把这条 Worker 路径当作 Markdown 的当前运行实现。
浏览器构建把私有 `host.mjs` 生命周期、唯一 `ash.js` 实现和作者模块编入同一快照；公共导出名从 SDK 入口读取，避免浏览器维护另一份 API 列表。
零起始 UTF-16 `line`/`character` 在适配边界转换成 Host RPC 坐标，文档与配置来自发起窗口。
浏览器 Worker 使用与后端相同的 registration、invocation、client operation 结构；断开后端时由窗口拥有生命周期，不伪造后端 incarnation。
标准入口为 `activate(context)` 与可选 `deactivate()`，资源释放归 `context.subscriptions`。各宿主只承诺已实现的 Ash API 和执行环境能力。
Worker 持有调用的取消信号；到达截止时间后终止 Worker 并撤销该 incarnation 的注册。
刷新、替换和关闭页面释放 Worker 与入口 Blob URL。Vite 监听开发包文件并重新生成快照、刷新页面。
依赖编译进入浏览器资源，后端内置包目录不复制 `node_modules`。
该路径仅执行内置或开发者显式指定的可信资源，不属于 Extensions 执行许可或生产第三方隔离路径。
Worker 无法访问 Workbench DOM，但仍是同源代码，不宣称具备生产 launcher 的 hard limits。

未连接后端的浏览器窗口仍加载 TS 打包的语言声明、语法资源和主题；Rust 扩展功能需要授权后端。
工作台组合入口同时持有浏览器 Worker 与 App Server 可执行扩展的注册快照；同一扩展 ID 只能由一个
运行宿主持有。`MainThreadExtensionApi` 把扩展命令和编辑器菜单接入工作台，
`MainThreadCustomEditors` 注册文本自定义编辑器。内置 `extensions/markdown-language-features`
通过 Rust Provider 提供路径和标题补全、定义、引用、标题与链接重命名、
工作区符号、链接、悬停、快速修复、链接诊断和引用高亮。
每次请求固定文档快照，打开的未保存文档先于磁盘内容；跨文件编辑附带原文，由编辑器批量编辑服务检查冲突。
Workspace edit 的 `entries` 按顺序执行：`kind: textDocument` 带 `resource`、`expectedText` 和 `edits`；
`kind: rename` 带 `source`、`target` 和 `existing`。链接路径重命名将文件改名和引用修改交给同一批量编辑事务，
预览确认后才执行，目标冲突与撤销由该服务处理。
文档扫描只使用发起客户端的文件服务可访问的工作区目录。
补全触发字符属于语言 Provider 注册契约。取消和扩展退出会终止对应请求。

`markdown-language-features` 提供只读 Markdown 预览、链接语义与语言功能。高亮、大纲、折叠和结构选择继续使用编辑器的 Tree-sitter，语法资源由 `markdown-basics` 提供。公式由按需激活的 `markdown-math` 处理，Arkdown、预览与 Chat 使用同一公式语法。

预览通过 `WebviewEditor` 读取共享文本模型的快照，使用源文档 URI 作为资源基址。隔离的资源通道按文件服务授权读取相对图片、样式与字体。打开或恢复预览标签时按需启动预览 Provider。窗口关闭、视图切换或扩展停用会取消相关请求。

Workbench 在启动时登记 Arkdown 的可视化编辑器，首次打开时才加载组件、样式与 Rust/WASM。`markdown.showRichEditor` 打开同一文件的独立标签，`markdown.reopenAsRichEditor` 替换当前标签。回到源码的命令由 Workbench 提供。可视化编辑沿用文件服务授权读取相对图片，并通过工作台打开文档链接。源码、预览与可视化视图使用同一个文本模型，保存和备份由 Workbench 的工作副本服务管理。Chat Docs 使用 Arkdown 并被动引用文本模型。IDE 和 Agent Window Code 打开 Markdown 源码时按需激活语言扩展。

### 已安装的第一方编辑器客户端

Academy 使用中立 `editor` 市场包，`editor/` 的标准扩展 manifest 和资源由包拥有，Rust executable 仍经公共 SDK／Host RPC 注册。Manager 的安装、来源校验、精确执行授权与租约保持唯一 owner。产品固定来源可用 `productRuntimePublishers` 选择可信发布者；此权限依据 pinned root 和已验证 publisher delegation，用户新增来源或包自报标识不能获得。

已安装的精确包获准后，App Server 才投影 `rendererClient`；Renderer 在校验同代资源、摘要、API 版本及当前准入后运行独立模块工厂。模块只取得有限宿主机制，Schema、codec 与视图语义留在包内；宿主拥有模型资源、dirty、历史与恢复。该路径在 Renderer 执行可信第一方代码，不作为任意第三方客户端隔离机制，也不扩大普通 Rust executable 的生产执行权限。构建、升级与客户端接入的设计边界见[Academy 设计 6.7](../extensions/academy/design.md#67-贡献装配与市场扩展)。

### 可选文献管理与 PDF 资源编辑器

Agent Window 默认启用随产品分发的 [`ash.pdf-preview`](../extensions/pdf-preview/package.json)。清单通过 `customEditors` 声明 `*.pdf` 和 `application/pdf`。Files、项目资料和 Chat 附件共用[资源编辑器](../extensions/pdf-preview/browser/editor.ts)。内置包 ID 和视图 ID 同时匹配时，宿主才注册编辑器。打开文档时按需加载阅读界面。停用后停止接收新预览，已打开的文档继续备份。启动时若扩展未启用，待启用后再恢复草稿。

阅读界面、批注、工作副本、备份恢复、滚动配置、样式和翻译均归扩展所有。扩展沿用 `sessions.editor.pdfPreview` 和原有草稿存储。项目资料通过工作副本服务检查关闭的草稿，移动或重命名前须先处理未保存的修改，删除资料时清理相应草稿。

[构建器](../build/builtin/extensions.ts)从仓库内声明了 `ashBuiltinEditor` 且仅面向 Agent Window 的内置包生成窗口入口列表，固定加载各包的 `browser/editor.ts`。这些入口通过[内置编辑器接口](../sdk/builtin-editor)使用 Workbench 服务，随产品编译。移除扩展目录后重新构建，窗口不再包含对应的入口、实现和文案。主进程仅允许扩展明确声明的 `writableProjectFileExtensions` 覆盖写入项目副本，且后缀必须匹配预览选择器。写入仍须校验原文件版本。外部安装包无法通过这一声明注入代码或获得写权限。

Rust PDF 领域通过独立 helper 使用原生 PDFium，提供文字、字符位置、页面图像和结构化批注；批注支持高亮、便签、更新、删除及标准 PDF 保存。TypeScript 工作副本拥有草稿、撤销历史、恢复数据和文件版本，native session 是可释放的派生快照。保存通过既有文件服务检查原文件版本。Agent 通过[可选的 PDF 插件](plugins.md#pdf-agent-插件)处理已保存的文件。预览扩展和 Agent 插件各自启停，共用 PDFium。

aspdf 工具栏单行时与窗口标题栏等高，预览较窄时工具组按需换行。左侧是页面导航、翻页和页码，中间是便签、高亮、绘制、擦除和文本框，右侧是页面适配、滚动模式和保存。只读 PDF 的批注与保存操作保持可见并显示为禁用。

支持 `pdfResource` v1 的 App Server 可通过 `pdf/openResource` 消费当前用户配置对应连接中已授权的文件快照。原稿字节留在后端，渲染器只持有文件版本和 PDF 文档句柄。会话目录及其他文件提供方继续使用分块上传。

`pdfRender` v1 提供带操作 ID 的只读 `pdf/renderPage`。支持 `pdfPageRaster` v1 时，页面预览通过 `rasterOnly` 只读取页面尺寸和像素，完整页面仍提供文字和批注。`pdf/cancelRender` 和 `pdf/close` 走控制队列。`pdfRenderRegion` v2 将页面渲染坐标的最长边上限扩至 262,144 像素，单块位图最长边为 2048 像素。常速滚动时按屏幕像素密度补绘新露出的图块，快速滚动时延后新请求，离开视口的请求会取消。滚轮缩放中优先重绘指针附近，继续放大时复用像素密度足够的图块，手势结束后补齐可见区域。批注和保存继续按文档版本串行。

独立 [`ash.pdf-viewer`](../extensions/pdf-viewer/README.md) 包已标记 deprecated，保留原有安装、授权、批注 sidecar 和手动选择入口。IDE 继续从扩展目录投影中排除该包，也不加载 aspdf 的窗口贡献。共享宿主只执行窗口传入的筛选，不拥有 PDF 产品策略。Academy 负责写作与文档编辑事务，文献检索由包含工具与 Skills 的 Plugin 提供，独立 [`ash.reference-manager`](../extensions/reference-manager/README.md) 已支持 RIS 导入、去重、文献库管理和稳定 ID 关联的引用插入／更新；BibTeX 和 CSL 样式不在首版范围。文献管理通过 Academy 的版本绑定 `academy.citations.v1` 提交一次可撤销文档事务，不能另存一份正文状态。Academy 的 PDF 导出不依赖 PDF 查看器。

旧 PDF 包使用已安装第一方客户端的相同签名、精确授权与资源校验链，经 `editor.resource.v1` 注册二进制资源 pane。`describe` 的 `version: 1`、`clientModule`、`clientDigest` 与 `editors` 字段沿用客户端声明；每个 editor 含 `editorId`、`displayName`、`selectors` 和 `contentType`，不含文本 `documentType`。声明必须匹配包 manifest 的 custom editor。模块通过 `getResourceEditor(editorId, createInstance)` 提供构造器，宿主经 DI 构造并传入 Provider 的终止信号。`createInstance` 是随 Provider 终止失效的窄构造回调，不提供服务查找、注册或容器访问；资源 pane 用它构造自己拥有的工作副本。资源 pane 负责观察信号、取消 I/O 和冻结已有视图；宿主负责撤销路由及按 pane 生命周期释放样式。Chat 附件通过通用 `resourceEditor` 能力提供只读预览，不依赖具体 PDF 类型。

PDF.js 和 Worker 随扩展客户端打包，JS／CSS 摘要覆盖其字节。打包器仅接受声明的 npm 依赖及限定的宿主机制，不允许依赖越出根目录或导入私有服务容器。原 PDF 文件不变，批注仍使用既有配套 JSON 格式；禁用时保留当前只读页面和未保存草稿，保存后的批注可在重新打开时恢复。具体安装、构建、键盘与验证范围见扩展 README。

### 浏览器 Worker 与后端宿主的生命周期

截图是内置 Workbench 功能，由 [`workbench/contrib/screenshotTool`](../src/ash/workbench/contrib/screenshotTool/README.md) 拥有截图编排、配置、代码图片、选区与标注界面。已有图片和代码图片在请求窗口内编辑；`platform/screenshot` 承载桌面选区和独立置顶窗口。`services/imageEditor` 管理外部 Provider，通过共享 Webview 承载扩展界面。Chat 持有附件目标与草稿取消，Native 层提供取屏和权限操作，剪贴板和文件服务负责输出。图片缩放由 `platform/imageResize` 实现，`workbench/services/imageResize` 按运行环境注册。区域截图、应用窗口截图和代码图片共用一份标注界面，不启动 Snapshot 扩展或 Worker。

普通 TS 扩展仍可通过 `@ash/sdk` 的 `window.registerImageEditorProvider`、`window.showImageEditor` 和既有 `image.editor.v1` capability 提供显式选择的图片编辑器。扩展只接收选区快照，不访问内部编辑器模型；注册、调用、撤销和隔离视图沿已有契约处理。内置截图不依赖扩展注册。

| 路径                                      | 启动与激活 owner                                | 当前机制                                                                                                                                                             |
| ----------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 内置 TS/JS `browser` 包                   | 窗口的 `WebWorkerExtensionHost`                 | 已接入首次使用入口的语言和图像 Provider 先公布休眠描述，匹配语言、图像能力或已声明命令首次请求时读取 browser 入口并创建 Worker。其他内置 browser 包由 reconcile 启动 |
| 后端标准 JS 包（Node 或 Rust/V8 JS 宿主） | App Server 的 JS 扩展发现、授权与宿主监管       | 启用并授权后可保持 `dormant`，按已支持的命令、语言、启动完成等事件激活；Rust/V8 仍执行 JS                                                                            |
| 独立 Rust capability Provider             | 共享运行时、来源授权与对应 supervisor           | 按 Provider 声明、scope 和能力需求启动/握手，按自身声明激活，不套用浏览器包的事件计划                                                                                |
| 共享 Git 后端                             | App Server 的目录级 `GitRuntime` / `GitService` | 由共享后端管理仓库、监听和状态；不依赖 `ash.git` Rust 扩展的启用或激活事件                                                                                           |

随安装包分发与启动时执行是独立的决定。普通文本打开、编辑和保存由工作台文本模型及共享文件服务负责。首文件恢复需要工作区授权、编辑器选择、保存相关配置和草稿恢复，普通窗格可并行恢复。扩展提供的语言和自定义编辑器声明仍通过已验证的目录注册，JSON 的诊断和补全在打开匹配语言后启动。Markdown 预览按请求打开。内置截图在工作台恢复前注册，桌面主进程和隔离编辑界面仍按首次请求加载。独立截图只在用户选择添加附件后向 Chat 交付图像。

浏览器 reconcile 是增量刷新：包版本、package/manifest digest、来源、执行位置/平台和窗口语言
不变时保留健康 Worker、激活代次、进行中的调用及 SCM provider。移除、禁用或身份变更先撤销旧
registration，再进行有界的 SDK 清理与替换；失败实例可重试。后端首次使用事件仍经过对应的
后端激活接口，这次发现/刷新不能顺带重启无关浏览器 Worker。旧实例的迟到结果不能更新替代实例。

Git 保留 `*` 表达尽早提供前端集成的意图。其 `activate()` 只等待必要的客户端能力信息，注册命令
和空 SCM contribution 后返回；首个后端状态读取和仓库发现继续在后台执行。`GitService` 收到工作区
与连接状态后自动发现仓库，立即执行的 Git 命令等待初始状态、复用进行中的发现，并等待相关
provider 的首次状态读取，避免仓库或状态尚未就绪时静默无操作。SCM、分支和文件装饰随状态
逐步更新。共享 Rust Git 的运行机制不因此改变。
这次优化减少 Git 激活的等待与无关重启。冷启动与大型仓库的改善以实际运行测量为准。

## 0. 确定的产品方向

### Extensions 的产品层级

Extensions（扩展）是 Ash 可选能力的统一管理和市场入口，覆盖 Code 和 Agent Window。默认直接显示已安装内容的三个分类，下方是 Recommended；不另设 Installed 或 Editor Extensions 窗格。

| 产品分类            | 职责                                              | 例子                                                   |
| ------------------- | ------------------------------------------------- | ------------------------------------------------------ |
| [Skills](skills.md) | 告诉 Agent 如何完成工作                           | 代码审查、论文分析                                     |
| Plugins             | 为 Ash 增加功能或可执行能力；管理功能包和多能力包 | Academy、编辑器增强、调试、语言支持、主题              |
| Connectors          | 外部服务与工具服务器的连接管理                    | GitHub、Google Drive、手动配置的本地或 HTTP MCP Server |

Academy 属于 Plugins，可标记为 Editor；Editor、Debugger、Language、Document 等属于功能标签，不增加顶级窗格。MCP 是接入协议，服务器配置和运行状态在 Connectors 中管理；连接账户不是必需条件。Connector 账号与 MCP 会话继续由不同领域 owner 持有，不因同一视图展示而合并身份或生命周期。

扩展标题栏右侧提供全局刷新和“更多操作”菜单；菜单按浏览、扩展源和安装分组，复用命令面板中的浏览市场、显示已安装、管理内置插件、管理扩展源、从工作区安装和从 Git 安装命令。下方常驻一个搜索框，右侧内嵌清除和筛选图标。输入文字搜索 Marketplace；筛选菜单可选择已安装、Skills、Plugins、Connectors、内置插件和推荐，分别写入 `@installed`、`@skills`、`@plugins`、`@connectors`、`@builtin`、`@recommended`，并保留已有关键词。清除或按 Escape 移除关键词和筛选，返回三个分类与推荐。刷新重新读取当前分类，保留搜索、选中项和折叠状态。各窗格不再提供独立搜索或刷新；添加 MCP 等领域操作在悬停或键盘焦点进入时显示。技术类型、来源与授权在详情中保留，市场不常驻为额外窗格。

Skill、Plugin、编辑器扩展、MCP 和服务账号共用详情头部模板：身份、来源与简介位于左侧，开关位于简介右侧，授权、配置、安装和卸载等动作位于下方。开关的保存中、取消、失败后重读所属服务和焦点恢复由同一逻辑负责。Skill、Plugin、编辑器扩展和独立 MCP 的开关控制各自领域的启用状态；服务账号的开关表示连接或取消连接，关闭时保留授权与凭据。缺少管理权限或由所属包控制的资源显示不可操作的状态开关。

产品中的 Plugin 表达功能扩展，底层按 `Package → Capabilities → 各领域 Runtime` 分工；既有技术类型中的 Plugin bundle 名称不建立第二套包状态。一个包可提供多个 Skill、Connector 和编辑器能力：安装记录只有一份，能力可同时出现在不同分类中。单独禁用 Skill 或断开 Connector 不卸载包；包级卸载则在详情中说明其全部能力。

### Extensions 包管理与开放来源

产品统一使用 Extensions / 扩展作为获取、安装、更新和管理入口。目标远端来源采用 Ash 开放扩展源，提供 TS/JS 扩展、Rust Provider、Skills、MCP、Connectors、主题、语言和多能力 Plugin bundle。Ash 官方源、社区源和企业内部源使用同一个开放协议，可配置多个命名来源。Open VSX 来源与 VSIX 安装已删除，历史包只保留退休识别和卸载路径。Rust 是执行形态，不是来源类型；内置和本地内容保留来源身份，通过相同领域契约消费。

IDE 和 Agent Window 共用 Extensions 入口，默认包含可折叠的 Skills、Plugins、Connectors 和 Recommended 窗格，选中项在右侧编辑器打开详情；Connectors 同时展示外部服务连接与 MCP 服务器，详情和手动配置保留 MCP 技术名称。产品分类不意味着所有能力已有独立窗格或共用运行状态。前端本地 Plugin 包管理契约归 `platform/extensionManagement`，后端仍拥有安装、启用和授权状态。

四类详情共用已注册的 Extensions Editor：头部展示身份与操作，标签栏切换详情、功能、权限、工具或技能说明与诊断，主内容旁展示安装／来源等信息；窄编辑器把信息栏移到内容下方。编辑器扩展通过现有资源加载服务读取 README、图标和作者署名，README 经过 Markdown 清理且不执行命令链接；资源缺失时展示目录简介。缺少下载量、评分等元数据时不生成对应统计。Skills 说明按需读取，安装和授权动作继续使用原有领域服务。

插件列表依次显示名称、发布者和描述。发布者显示使用清单 `author` 的姓名字符串或 `{ name }`，详情、搜索和无障碍名称保持一致；未声明时省略该行。内部 `publisher` 继续用于包命名空间和身份校验。

Recommended 读取各工作区文件夹的 `.ash/extensions.json`，以及多根工作区文件中的顶层 `extensions` 对象。配置支持 JSONC，`recommendations` 声明推荐 ID，`unwantedRecommendations` 排除 ID；合并时忽略大小写并去重，任一工作区声明的排除项适用于合并结果。现有记录可能包含 Open VSX 的 `publisher.name`；Ash 包使用目录中的完整 ID，退休旧来源不能改写已有包的来源身份。读取遵循当前文件服务的授权范围，不可访问的配置会显示诊断。文件修改自动刷新；无效编辑显示诊断并保留当前工作区的上次有效配置，删除文件则清空对应声明。推荐提供发现入口，安装和权限审核继续由包详情处理。

扩展清单是窗口适用范围的唯一来源。根目录 `plugin.json` 的市场字段 `extensions["io.github.chogng.extensions"]` 和本地字段 `extensions["io.github.chogng.ash"]` 可声明非空 `uiTargets` 数组，值为 `["ide"]`、`["agents"]` 或 `["ide", "agents"]`；重复项和未知值被拒绝。扩展源码 `package.json` 使用 `ashUiTargets`，打包工具将作者声明原样写入市场清单的 `uiTargets`。市场摘要、包详情和推荐读取同一声明，分别显示 IDE、Agent Window、两者或“未声明”；旧包缺少字段时保留未知，不按技术类型、能力列表或产品推荐规则猜测。混合能力包由作者明确声明两者，不自动按能力取并集。字段描述面向的产品窗口，不替代运行时、平台、启用和授权契约，也不增加另一份安装状态。

IDE 和 Agent Window 分别在窗口组合入口为 `IExtensionRecommendationsService` 指定当前场景，列表和通知消费同一份已过滤结果。推荐规则只描述触发依据，不能重新定义包的 `uiTargets`。缺少声明的包可在市场和显式工作区声明中查看，但不自动提示；已声明的推荐按当前窗口过滤。安装、更新、启用、授权和全局忽略继续由原有唯一 owner 管理。 全部产品扩展的逐项核对见[适用窗口清单](extension-ui-targets-audit.md)。

Agent Window 不用项目配置、系统工具或后台文档模型推断编辑器需求；用户实际打开的编辑器或明确的编辑器请求可以在该窗口建立文件与语言推荐依据。Agent 执行任务时读取或修改 Python 文件，不等同于用户打开 Python 编辑器。两个窗口的近期文件推荐分别保存，IDE 保留原有历史键，Agent Window 使用独立历史键，防止旧 IDE 历史进入 Agent 推荐。

场景触发的推荐通知由 Workbench 的 `IExtensionRecommendationNotificationService` 统一持有：已安装、已忽略及工作区排除的扩展不再提示，未能从启用源查到的包不产生通知；注册源不可用不阻塞编辑。通知在同一窗口内按扩展身份去重，“不再显示”对场景推荐保存到 profile，对工作区推荐保存到工作区状态。`extensions.ignoreRecommendations` 隐藏自动通知，仍允许主动浏览扩展。`extensions.showRecommendationsOnlyOnDemand` 可将推荐改为仅在扩展列表中查看。

打开文件、切换语言、工作区声明和项目配置变化统一由 `IExtensionRecommendationsService` 汇总。文件工作副本和编辑器模型分别通过其 owner 事件接入，内部模型和简单输入控件不参与推荐。未识别的文件后缀查询语言资源包；已识别的语言只按精确语言路由查询可执行服务器，不将全文搜索中的名称、描述或 `.css.map` 等关联误作语言能力。当前目录已有启用的服务器，或匹配文档已注册语言智能 Provider 时，不自动推荐替代包；服务器发现不触发启动。富文档和 PDF 使用产品指定的编辑器包身份。工作区根目录的 Cargo、Python、JavaScript/TypeScript、Go、JVM、PHP、Ruby、Docker、CMake 和 Make 配置可触发对应语言推荐，目录监听负责新增和删除后的刷新；多根工作区各根分别检查。Recommended 展示合并后的推荐原因，按扩展身份去重并排除已安装项和工作区排除项；目录离线时仍显示未知的声明 ID。异步发现以当前编辑器、语言和工作区代次为准，过期结果不发布。Docs 缺少富文档 Provider 时也只提交目标文件资源，不拥有推荐包、安装、启用或精确授权状态。

近期文件推荐以包 ID 和时间戳保存到 profile 的 machine 状态，最多保留 200 项，七天后过期；不保存文件路径或文档内容。关闭文件或重启后仍能在 Recommended 查阅历史原因，历史项不重放自动通知。全局忽略由 `IExtensionIgnoredRecommendationsService` 唯一持有并与工作区排除项合并，列表和通知共用；扩展菜单和命令面板可忽略或恢复单项推荐，恢复不会覆盖工作区排除文件。通知的“不再显示”单独保留其原有作用域，“恢复已关闭的扩展推荐通知”可撤销这些选择，保留用户的全局配置开关。每个窗口工作区最多显示三条文件/工具自动推荐，显式工作区推荐保留独立策略；上下文取消不计为用户关闭。多包通知的查看入口打开 Recommended，安装继续逐包审核。

产品推荐目录由 `resources/extension-recommendations.json` 随 Ash 版本分发，统一描述编辑器、项目配置、工具、键位、远程和 Web 的候选；新增候选不另建通知或忽略机制。工具存在性通过版本化 `extensionRecommendations` 契约查询当前连接的 App Server，仅检查目录列出的程序名在绝对 PATH 目录中的文件和执行位，不运行程序，也不向 renderer 返回 PATH、程序路径或内容。远程工作区检查远端主机，旧后端缺少契约或断线时跳过。仅凭工具存在性产生的候选只在 IDE 的推荐列表中显示，不自动提示；文件与项目依据优先于同包的工具依据。键位可通过“显示推荐的键位方案”主动查看；远程连接和工作区 authority 变化刷新远程候选；浏览器工作台补充 Web 候选。产品候选必须先由当前启用来源解析，来源未发布的候选保持安静，已安装、全局忽略和工作区排除继续由统一服务过滤。

`extensions/keymap-sublime` 和 `extensions/remote-workspace` 是可选声明式包，分别提供常用多光标/行编辑键位和 SSH 配置的语言、语法与片段；后者复用产品的 Remote 连接，不实现 SSH 客户端或读取密钥。仓库包的 `ashDistribution: "marketplace"` 只控制构建分发，使其不进入内置目录。用 `pnpm package:declarative <源码目录> <新输出目录>` 生成原有签名市场工具接收的 catalog 与 package；该入口拒绝运行时入口、符号链接和覆盖已有输出。目录候选只有在包发布到启用源后才可安装，源码提交不等于生产市场发布。安装、停用和卸载沿用现有声明式贡献生命周期。

扩展包是安装、更新和卸载单位，capability 是发现和使用单位。纯 Skill 保留标准 `SKILL.md`，由 Skills authority 校验并加载；包含 executable Provider 的能力才进入 `external-ext`。Connector 账号、MCP 会话、Skill 上下文和编辑器文档分别保留原领域 owner。

| Owner          | 职责                                                                             |
| -------------- | -------------------------------------------------------------------------------- |
| 来源 adapter   | 查询目录、解析包格式、验证来源和精确下载；历史记录保留原身份，不能恢复已退休来源 |
| 扩展包管理     | 命名来源、持久安装记录、不可变包、更新和卸载、资源租约；沿现有包管理演进         |
| `external-ext` | 已授权可执行 Provider 的接入、注册、调用、取消、停用和进程监管                   |
| 领域 consumer  | capability 校验、启停策略和业务状态；不复制安装记录                              |
| App / TUI      | 消费共享后端契约；Extensions 页面采用搜索、列表、详情编辑器和来源管理            |

来源配置由 profile 包管理 authority 持久化。添加经校验的 Ash 源后立即参与后续查询；暂停源停止搜索、下载和更新，已安装包仍按现有授权使用。来源身份固定，不能通过修改地址或信任根继承旧包授权。不同源同名包不合并，包引用固定来源、版本及内容摘要。查询按来源返回诊断，一个不可用来源不能阻断其他来源或已安装目录。

第三方可以发布到官方源，也可以自建兼容源。公开发布规范沿现有签名 catalog 和不可变包契约演进，保留上游仓库、版本和内容身份。安装、启用、授权和调用分别检查；停用、撤权和更新使旧身份失效，由领域 owner 和 supervisor 取消任务并释放资源。

包管理产品协议使用 `extensions/*`；各领域仍使用自己的技术契约。Desktop 从侧边栏进入 Extensions，不再在聊天补全中推荐 `/extensions`，手动输入仍保留兼容；`/plugins` 保留为已安装扩展的快捷命令。TUI 和领域命令的接入状态见 [Slash Commands](slash-commands.md#extensions-与领域管理入口)。旧 profile 安装存储只做一次路径迁移，不重新下载或生成第二份安装记录。作者 SDK 和 Host RPC 保持独立版本，不因管理入口改名而改变外部包内容。

当前实现已使用 `IExtensionManagementService` 和 `extensions/*` 包管理协议，来源管理包括列出、添加和暂停／恢复。默认产品配置仅固定官方 Ash 源；第三方 Ash 源由 profile authority 保存独立地址和信任根，使用 revision 防止并发覆盖。Workbench 与 Sessions 共用搜索、能力筛选、已安装列表、详情编辑器和来源操作；TUI 使用同一后端包管理契约。产品服务配置版本为 3，App Server 协议主版本为 8，旧客户端必须与后端一起更新。

旧 profile 的 `marketplace-manager` 目录只迁移到 `extensions-manager` 一次；已签名包、安装 ID、摘要算法和运行授权身份保留原值。既有发布仓库 URL 保持有效，这些持久身份和外部地址不作为产品入口。包格式和 Host RPC 不随 UI 名称变化。

Extensions 统一分发和管理不扩展运行兼容范围。纯 Skill 保持标准资源契约；可执行 Provider 继续经过现有 external-ext admission、授权、取消和 launcher 检查，通用第三方 Rust 执行隔离的缺口仍按下文记录。

### 0.0 共享核心与两类扩展

TS/JS 与 Rust 是两种扩展执行形态。所有 TS/JS 扩展，包括产品自有包，统一使用 `@ash/sdk` 的 `ash.*` 公共 API；SDK 自带 TypeScript 声明与宿主调用封装，不另要求 `@types/ash`。Rust 作者继续使用 `sdk/rust`。两种 SDK 共用现有 Host RPC、能力契约、授权与生命周期，不维护两个后端服务面。旧作者模块、Open VSX 来源和 VSIX 运行入口已删除；只读退休记录不提供兼容执行。

核心保留客户端共用的机制与执行契约，具体可选能力留在扩展。TUI 当前不需要 GitHub 浏览器登录，因此不默认加载该扩展；以后有真实消费者时，可以启用同一个 Provider 并提供终端交互。App 预装一个扩展只改变产品默认选择，不使它成为核心依赖。

| 层                     | 拥有                                                                                                      | 不承担                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 共享核心与通用后端服务 | Agent/Thread/Turn 状态、模型调用与工具执行契约、最终权限裁决、通用存储与 SecretStore、HTTP/进程等资源机制 | GitHub OAuth、Enterprise 规则、PR/Issue API、App 界面   |
| 扩展基础设施           | 包来源与精确版本、安装/启用/授权、Provider registry、能力协商、调用身份、进程监管与恢复                   | 服务商业务、账号有效性判断、编辑器对象                  |
| TS/JS 扩展             | Electron 或 Rust/V8 宿主中的激活与回调、Ash capability Provider、编辑器贡献、扩展自己的业务和流程         | 核心状态副本、产品内部认证、Workbench DOM/Electron 对象 |
| Rust 扩展              | 独立 Rust 程序中的可选后端 Provider、服务商协议与认证、业务状态和后台任务                                 | Node/V8 依赖、核心最终授权、UI 和编辑器模型             |
| App / TUI 客户端       | 默认扩展选择、能力发现、输入输出和交互适配；App 的编辑器与账号选择界面                                    | Provider 的第二份账号、令牌刷新或业务执行状态           |

TS/JS 与 Rust 是执行形态，不限定业务种类。认证 Provider 可以用任一种语言实现；需要 App 和 TUI 共用的能力也可以是扩展。两类包使用 Ash 已有包管理与来源 adapter；Rust 扩展无需包装成 JS 扩展。一个 Plugin bundle 可以携带两类能力，其启用与授权仍分别检查。

```mermaid
flowchart TD
    App[App 领域 service 与 UI] --> Broker[共享能力 registry 与授权 broker]
    Tui[TUI 能力调用与终端交互] --> Broker
    Broker --> Core[共享核心机制与权威状态]
    Broker --> Js[Electron 或 Rust/V8 宿主：TS/JS Provider]
    Broker --> Rs[独立 Rust 程序：Rust Provider]
    Packages[统一包管理与有效授权] --> Broker
    Supervisor[共享进程监管] --> Js
    Supervisor --> Rs
```

App Server 提供 typed dispatch、能力发现和调用路由，不链接每个扩展的业务实现。扩展协议必须固定 Provider 身份、契约版本、请求/响应/事件、结构化错误、取消、截止时间与资源释放；传输 DTO 不进入客户端领域 contract。两类运行时在相同语义的操作上使用同一契约，不开放任意 method 注册或通用后端调用。

Provider 注册绑定精确包、能力 ID 与声明的 scope；同一能力与 scope 的实现选择由有效授权和明确的产品/用户选择决定，重复注册报告冲突，不能靠启动顺序抢占。按能力请求激活，未安装、未授权、契约不兼容或平台不支持时返回明确的能力不可用结果；客户端可以展示安装/启用入口，核心基础任务继续可用，不静默启动另一份内置实现。

每个能力的业务状态只有一个 Provider owner，持久数据通过其隔离命名空间保存；核心存储只拥有安全读写。Provider scope 按真实状态需求选择 profile、Environment 或 workspace，UI 请求另外绑定发起客户端。共享认证 Provider 可以跨 App 窗口存活；窗口关闭取消该窗口的交互和调用，最后订阅退出后由 scope owner 按已声明的后台策略停止或保留任务。不能让 TUI 的存在自动维持 App 登录流程。

停用、撤权和更新先使旧 registration 与调用身份失效，再取消任务、释放订阅并结束旧运行实例。重启重新注册，旧响应不能发布到新实例；写入结果无法确认时保留结果不确定语义，不自动重放。停用扩展与登出账号是不同动作：前者停止使用能力，后者由认证 Provider 撤销会话并按其规则清理凭据。

### 0.1 两类目标运行时与迁移边界

| 扩展形态   | 目标运行时与来源                                                                 | 作者与消费者边界                                                              |
| ---------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| TS/JS 扩展 | Desktop 复用 Electron；共享后端使用独立 Rust/V8 宿主；Ash 来源、本地或产品预装包 | `@ash/sdk` / `ash.*`；业务可在扩展内实现，也可消费已授权 Rust 服务或 Provider |
| Rust 扩展  | 独立 Rust executable；Ash 包来源或产品预装包                                     | 公共能力 SDK/协议；App、TUI 按能力消费，不链接扩展实现 crate                  |

#### 运行时职责与 Ash 契约

共享后端保留 Rust + V8，目标移除独立 Node 的启动与随包依赖。Code Mode 继续在独立 Rust Host 中嵌入 V8，支持 App、远程和 TUI 在执行主机上运行代码，不依赖 Electron 或 Node；TUI 不通过启动 Desktop 来取得 JS 执行能力。扩展宿主与 Code Mode 可以共用引擎版本和初始化设施，但分别拥有执行状态、权限和生命周期，不共享运行实例。

| 职责                                 | Desktop                                                             | 远程 / TUI 后端                                      |
| ------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------- |
| 扩展的 JS 求值、回调与微任务执行     | 复用 Electron 内的 V8，扩展使用独立运行环境                         | 独立 Rust Host 中的 rusty_v8                         |
| 文件、网络与子进程等系统机制         | SDK 宿主 adapter 按执行位置接入已有 Rust 服务                       | 执行主机上的 Rust 机制                               |
| 窗口与桌面系统交互                   | Electron 产品宿主，通过公开且受授权的接口提供；扩展不进入产品主进程 | 向发起客户端请求其已支持的交互，不假定 Electron 存在 |
| 秘密安全存取、共享资源监管与最终授权 | Rust owner；具体服务商业务仍归扩展 Provider                         | Rust owner；具体服务商业务仍归扩展 Provider          |
| Ash 编辑器 API、文档模型与 UI 对象   | 现有 TS 编辑器与 Workbench owner，SDK adapter 转换调用              | 按能力契约路由到客户端；TUI 不建立第二份编辑器模型   |
| 模块加载、事件、定时器与异步回调     | 宿主明确支持的 JS 运行能力，复用 Electron 的适用机制                | 宿主明确支持的 JS 运行能力与 Rust 机制               |

这里按职责分配，不按扩展是否导入 `node:*` 简单切换宿主：Ash API 的资源操作由获授权的领域 owner 执行，JS 模块加载、对象和事件由执行宿主提供。SDK 不承诺 Node 兼容；未提供的宿主能力必须明确报错。Desktop 复用 Electron 不表示 Code Mode 转入 Electron；Code Mode 在各客户端继续使用独立 Rust/V8 宿主，App Server 调度执行而不链接 V8 引擎。

API 按 Ash 的真实能力与消费者设计，不机械复制 VS Code 命名或为单个扩展加入特判。`@ash/sdk` 封装 Promise、事件、取消和资源释放，公共 API 不暴露生成的传输 DTO、任意 App Server method 或产品内部连接。各宿主公布实际支持的能力；未实现的 API 明确报告不支持，不能用空方法表示成功。

能力按扩展声明与工作区的执行位置路由。远程工作区的文件、网络和子进程由远端 Rust owner 执行，不能借本机 Electron 改成操作本机资源；桌面交互回到发起客户端。纯 Web、远端与无 Desktop 的 TUI 不假定 Electron 存在。

这是目标运行时决策；当前 Node、V8 与可信 Worker 已统一使用 Ash API，但产品 Node 路径仍存在。作者 API 与 JS 引擎更换是不同工作，不能由统一接口推断 Node 启动依赖已退休。独立 Node 的后端依赖按运行时迁移单独验证和退休。语言服务器、调试器或其他外部工具自身需要 Node 时，属于该工具的执行依赖，不能因此把独立 Node 重新设为共享后端的必需运行时。

Rust 扩展的边界是独立程序与版本化协议，不建立稳定 Rust dynamic-library ABI，也不把第三方 crate 链入共享核心。作者 SDK 应封装注册、调用、取消与释放，不能要求作者操作 App Server 私有协议。系统隔离和资源限额由对应 launcher 执行；Rust 语言本身不提供沙箱。

#### 共享接入与语言适配的 crate 边界

产品继续支持 TS/JS 和 Rust 两类扩展，采用一个外部扩展接入体系。两种语言通过同一套后端公共契约注册能力、接收调用和请求宿主服务，共享能力协商、调用身份、激活、取消、撤权与恢复语义；TS/JS 使用 `@ash/sdk`，Rust 使用 Rust 作者 SDK，不各自定义后端接口。`external` 表示扩展在共享核心之外执行，包含产品预装、本地与市场来源，不表示仅支持第三方或远程扩展。共享接入不要求两类扩展使用同一个引擎、作者 API 或包格式，也不要求 Rust 扩展包装成 JS。完整规则见[统一后端扩展接口规范](#统一后端扩展接口规范)。

当前 `sdk/rust`（`ash-external-ext-sdk`）是 Rust 作者 SDK，已有 `Extension`、typed DataChannels、scoped Services 和 stdio runtime，并被 GitHub 认证扩展使用；它不是产品侧的扩展管理中心。保留这个依赖方向，不把 V8、进程监管、安装 authority 或 App Server 组合放进作者 SDK。

运行 crate 与作者 SDK 的职责如下，Cargo package 使用产品 `ash-` 前缀。Ash 作者 API 与内部 adapter 接入同一 Host RPC；App Server 运行管理提取和来源解耦按真实消费者推进。

| 当前目录 / 包名                                              | 职责                                                                                                                               |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `crates/external-ext` / `ash-external-ext`                   | 共用启动门禁、进程监管、取消、释放和有界恢复；产品组合与 fleet 仍在 App Server，后续按接入与路由职责提取，不复制领域业务或语言 API |
| `crates/external-js-ext` / `ash-external-js-ext`             | 可选的受限 Rust/V8 扩展宿主、包快照加载、内存限制与系统隔离；退出默认打包、必需 CI 检查和常规 V8 构建组                            |
| `resources/extension-host`                                   | Node 入口、唯一 Ash API 实现、共享回调生命周期与 SCM 适配                                                                          |
| `crates/external-ext-protocol` / `ash-external-ext-protocol` | 扩展进程通信的版本化生命周期、调用身份、错误与取消；业务请求/响应保留 typed 领域契约                                               |
| `sdk/rust` / `ash-external-ext-sdk`                          | Rust 作者注册、typed capability 调用、回调与 stdio runtime；不依赖产品宿主或 V8                                                    |

`host` 不必出现在 crate 名中；具体类型只有确实表达承载扩展的执行环境时才使用它。Rust 扩展运行自己的 executable，由共享接入层监管，不另建 `external-rs-ext` 执行器。`ash-external-ext::packages` 校验内置及外部包快照和资源；浏览器执行入口仍由 TS 构建，主题、语言、grammar 与 snippets 的解析和注册继续由 TS owner 承担；`ash-v8-runtime` 保持引擎初始化设施职责，不承担扩展管理、Node API 或 Code Mode/扩展的执行状态。

协议独立保留，不并入根 `ash-protocol`。扩展进程通信有自身消费者、版本协商和生命周期，Rust SDK、监管器与 JS 执行程序共同依赖这个轻量契约；根 `ash-protocol` 继续维护 Thread、Turn 等共享领域事实。通用 ID 按真实共享需求复用，不复制类型，也不让作者 SDK 为扩展通信而依赖整套产品协议。重命名本身不改变 wire 格式或版本；接口变化另按兼容与能力协商规则处理。

外部扩展运行体系独立于 Plugin bundle。内置、本地、Ash registry 和 Plugin 来源在产品组合层通过 adapter 提供已验证的精确包、入口、来源租约与有效授权；运行层不解释 Plugin manifest，不直接依赖 `ash-core-plugins`。Plugin bundle 可以携带扩展，但不是运行扩展的必要条件。当前 `core-plugins` 已拥有的包存储、安装状态和来源授权继续由它维护，包管理沿该实现演进，不把同一包的状态复制到扩展运行层；消费者与来源适配边界保持解耦。

产品组合继续由 App Server 与各客户端宿主完成：从来源 adapter 取得有效包与授权，按声明的 scope 和执行位置选定 launcher，完成激活后发布能力注册，再通过领域契约调用；停用、撤权和更新按第 0.0 节使旧身份失效并释放实例。运行状态与恢复由 supervisor 拥有，包状态归对应来源的安装 authority，业务状态归 Provider；不新增同时复制这些状态的统一 `Extensions` 对象。前端编辑器注册仍由已有 TS owner 接入。

#### 根目录 SDK 与运行时实现

根目录提供 `sdk/typescript`（npm 包名 `@ash/sdk`）与 `sdk/rust` 两个语言 SDK。TS SDK 自带公共类型和调用封装，由各宿主绑定到当前扩展的身份与生命周期；不通过安装 npm 包获得产品授权。V8 引擎、进程监管、模块解析和产品授权留在运行时 owner。共享宿主资源位于 `resources/extension-host`，V8 专用加载与隔离留在 `external-js-ext`。`ash.js` 是 Node、V8 与可信 Worker 共用的唯一作者 API 实现；旧兼容模块不再打包或加载。

当前目录布局：

```text
sdk/
  typescript/                 # @ash/sdk：TS 作者 API、声明与调用封装
  rust/                       # Rust 作者 SDK
crates/
  external-ext/               # 产品侧接入与监管
  external-js-ext/            # 可选的受限 Rust/V8 扩展宿主
  external-ext-protocol/      # 独立扩展进程通信契约
```

Node、V8 与可信浏览器 Worker 的共享 JS 资源已移到 `resources/extension-host`，默认 Node 打包与浏览器构建不依赖可选 V8 crate 的源码目录。V8 crate 保留 Cargo/Bazel 显式目标和[手动兼容性 CI](../.github/workflows/external-js-ext.yml)；共享 Node 进程测试由常规 Build tooling CI 运行。

Rust SDK 属于根 Cargo workspace，与其他 Rust 包使用相同的依赖与构建约束。共用宿主机制按真实调用关系复用，不为命名创建空壳；Rust 作者 SDK 不依赖 JS 运行时。

#### 统一后端扩展接口规范

**确定的规范：TS/JS 和 Rust 扩展统一通过现有 Host RPC 接入后端。TS/JS 作者使用 `@ash/sdk` / `ash.*`，Rust SDK 是同一公共契约的 Rust 工具包；Workbench 是能力消费者和客户端服务适配器。** 本节规定能力接入的行为，不表示全部接口已经实现；当前支持范围见第 0.6 节。Host RPC v1 沿用现有握手、身份与生命周期；typed 资源读取和 `customTextEditor` 等操作仍须按实际宿主支持协商，不能把旧运行时当作支持新增能力。

这里的“一个接口”指一套版本化接入协议、能力契约与授权规则，包含宿主调用扩展和扩展调用宿主两个方向。进程启动、JS 求值及本地对象操作属于运行实现；使用 stdio 或受绑定的 loopback socket 不产生另一套扩展接口。App Server 的客户端协议承载 Workbench/TUI 消费能力，是该接入协议的产品 adapter，不是供扩展任选的第二个后端入口。

```mermaid
flowchart TD
    Ts[TS/JS 扩展] --> JsApi["@ash/sdk / ash.*"]
    Rs[Rust 扩展] --> RsApi[Rust SDK]
    JsApi --> Contract[统一 Host RPC 与能力契约]
    RsApi --> Contract
    Contract --> Host[共享接入、授权与监管]
    Host --> Backend[后端领域服务 / 扩展 Provider]
    Host --> Client[绑定发起客户端的协议 adapter]
    Client --> Workbench[Workbench API 与现有 TS 服务]
    Client --> Tui[TUI 已支持的交互]
```

**契约源与 owner**

| 部分                   | 唯一 owner / 现有入口                                                                                                                                                    | 规范                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| 扩展接入 wire          | [`external-ext-protocol`](../crates/external-ext-protocol/src/lib.rs)                                                                                                    | Rust 类型定义生命周期、身份、注册和消息封套；TS SDK 宿主 adapter、Rust SDK 与宿主使用同一序列化格式和校验规则        |
| 宿主服务请求与结果     | [`client.rs`](../crates/external-ext-protocol/src/client.rs)、[`services.rs`](../crates/external-ext-protocol/src/services.rs)                                           | 使用闭合的 operation/request/result 类型；区分后端执行与客户端执行，由宿主路由，不让扩展选择产品内部 method          |
| 具体 Provider 业务契约 | 对应领域的公开契约，如 [`ash-login::extension`](../crates/login/src/extension.rs)                                                                                        | 领域 owner 定义请求、结果、事件与权限含义；现有 typed DataChannel 可承载它，不能把 JSON payload 当成未校验的任意调用 |
| 作者接口               | [`@ash/sdk`](../sdk/typescript/README.md)、[`sdk/rust`](../sdk/rust/README.md)                                                                                           | TS 宿主 adapter 与 Rust SDK 适配上述契约、语言对象与取消；不能复制权限状态、注册 registry 或另建宿主协议             |
| 接入与监管             | [`external-ext`](../crates/external-ext/README.md)                                                                                                                       | 唯一的身份验证、注册发布、live authority gate、调用 fencing、配额、取消和进程监管语义                                |
| 产品组合               | App Server 与各客户端宿主                                                                                                                                                | 从现有包来源取得有效授权，选择 scope 和 launcher，绑定后端服务及发起客户端；不链接具体 Provider 实现                 |
| Workbench 适配         | [`IExtensionHostApi`](../src/ash/platform/extensions/common/extensionHostApi.ts)、[`MainThreadExtensionApi`](../src/ash/workbench/api/browser/mainThreadExtensionApi.ts) | 把注册接入现有 TS 服务，把客户端请求交给其真实 owner；不建立语言专用分发器                                           |

共享 wire 的 Rust 定义是跨语言格式的唯一源。TS wire 类型与 schema 从该源生成，沿用仓库现有 `schemars` / `ts-rs` 和 protocol generation 设施；内部扩展消息与 Renderer 可见消息必须有各自明确的导出范围。含凭据的 `CoreService` 请求与结果不能为了类型复用进入 Renderer RPC。领域消费者继续使用自身领域类型，生成 DTO 只留在 adapter；语言包装可以手写，但不能手写另一份 wire 枚举、错误码或协议版本。

共享协议不依赖 SDK、JS 引擎、Workbench 或 App Server 实现。Rust SDK 依赖轻量扩展协议，不能依赖整个产品后端；TS 宿主 adapter 与 Rust SDK 都经共享接入层进入已有领域 owner。安装/启用/授权归现有来源 authority，业务状态归 Provider，编辑器模型、dirty buffer、撤销和 UI 归 TS 客户端。

**双向操作与路由**

| 方向                    | 已有协议端口                                                                | 执行规则                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 宿主 → 扩展：启动与注册 | `Initialize`、`Activate` / `Activated.registrations`                        | 宿主绑定精确包与有效授权；扩展整批返回注册，验证全部通过后原子发布                                                                |
| 宿主 → 扩展：能力调用   | `Invoke` / `Invoked`                                                        | 只调用已发布的精确 registration 和其声明的 operation，验证领域 payload 与结果                                                     |
| 宿主 → 扩展：取消与退出 | `Cancel`、`Deactivate`、`Shutdown`、`Ping`                                  | 共用当前 incarnation、activation generation、deadline 和资源释放语义                                                              |
| 扩展 → 后端服务         | `ExtensionClientOperation::CoreService`、`ReadWorkspaceFile`                | 宿主按有效 scope、命名空间、目录与端点授权调用对应 Rust 服务；不经 Workbench 读取秘密或执行网络请求                               |
| 扩展 → 客户端服务       | `ExtensionClientRequest`、`ExtensionBackgroundClientRequest` 中的已支持操作 | 宿主绑定发起客户端，经已有 `extensionClient/request` adapter 调用 Workbench/TUI；扩展不能选择 window ID 或完整 backend connection |
| 扩展 → 宿主：事件       | 现有 Output event；后续按领域定义的 typed event                             | 绑定实例身份、顺序、配额、背压和订阅生命周期；不开放任意事件广播或无界队列                                                        |

`operation: String` 与 `payload: Value` 是现有 wire 容器，不构成任意 method 注册许可。每个能力必须声明允许的操作、输入/结果 schema、scope、取消及事件规则；注册和调用边界均校验。扩展间调用也由宿主按同一能力和调用方授权路由，不直连另一个扩展进程。

后台请求仅表示 activation-owned 调用，不能凭它选择任意窗口或提升到 profile 服务。需要 UI 的后台操作必须保留真实发起客户端绑定；profile 后台任务只使用明确授予该 scope 的服务。没有 UI 客户端或客户端不支持该操作时，返回明确的能力不可用结果，不借用最近活跃窗口。

**TS SDK 宿主 adapter 与 Rust SDK 的接入要求**

TS SDK 的协议适配跟随扩展执行宿主：后端 V8/Node 执行的扩展由该独立宿主适配，浏览器扩展由 Worker 宿主适配，不能统一塞进 Workbench Renderer。宿主 adapter 把 JS 对象、回调、事件与取消转换为共享契约；协议定义与后端管理层不解释 JS 闭包或 Promise。后端接入层统一管理接入它的 TS/JS 与 Rust 扩展的身份、能力注册、授权、调用和退出；运行时只保留执行该语言必需的对象与回调生命周期。

Workbench 的客户端 adapter 接入命令、语言服务、Debug/Tasks 等已有 owner，并处理绑定该窗口的编辑器和 UI 请求。它不运行后端扩展、不保存 Provider 的业务状态，也不代理所有后端 IO。内置 Browser Worker 由窗口管理编辑器交互及本地生命周期，入口与资源通过 Rust 目录读取；断开后端的窗口不另发现或回退到静态包目录。

| 同一语义       | TS/JS 适配                                                            | Rust 适配                                                                                |
| -------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 激活与注册     | `activate`、公共注册函数及 JS 回调由执行宿主映射到 Host RPC           | `Extension::activate`、`ExtensionContext` 的注册集合由 stdio runtime 映射到 Host RPC     |
| 调用与结果     | Promise、JS Error、CancellationToken 映射到公共请求、结果和错误       | typed callback、`Result`、CancellationToken 映射到同一契约                               |
| 请求客户端服务 | `ash.*` 发起已支持的公共 operation                                    | `ExtensionContext.client` 发起同一个 operation                                           |
| 请求后端服务   | 在获授权的执行位置，通过 `ash.*` 公共服务 facade 接入同一后端服务契约 | `ExtensionContext.services` 或 invocation-scoped `Client::core_service` 接入同一服务契约 |
| 停用与释放     | `subscriptions`、dispose、运行时取消和退出                            | activation scope、取消/等待回调、`deactivate` 和运行时退出                               |

所有 TS/JS 作者，包括产品内置包，使用同一个 `@ash/sdk` 公共契约；Remote 能力按公开领域接口提供，不能为产品自有包另开通用后端连接或私有 SSH 安装/回滚入口。Rust 作者使用相同能力的 Rust 类型与方法；语言方法名及对象形式可以不同，操作含义、授权、错误、取消和生命周期必须相同。公共 `CoreService` 是受约束的共享服务面，不是完整 App Server 调用入口。

进程、文件、网络、秘密存取等机制按 Ash 公共能力契约完善并供所有扩展复用，不按 SSH、容器或某个服务商增加特判。JS 的本地对象、模块加载和事件行为由执行宿主实现，不把每个 Promise/Buffer 操作编码成后端请求。Rust 程序或现有 Node 运行时直接执行系统 IO 的权限由 launcher 单独约束；接入同一协议本身不能被描述为所有系统调用都已经过服务 broker。

**Workbench 的接入要求**

Workbench 经 `IExtensionHostApi` 获取有效注册、发起能力调用及接收绑定它的客户端请求。`MainThreadExtensionApi` 与已有的 Documents、Configuration、Workspace、Debug、Tasks 等 adapter 按领域分发，最终使用现有 TS service 和文档模型；相同注册来自 TS 还是 Rust 不影响消费者行为。

Host RPC 与 App Server 客户端协议是两个真实传输边界，允许机械转换封套和 DTO，不允许重新定义能力语义。Workbench 的领域类型可以为不可变性和本地对象转换提供 adapter，但不得把手写协议 union 变成另一份权威接口清单。新能力的生成类型、授权路由、SDK 适配和 Workbench/TUI 支持范围必须同批声明；未支持的客户端不发布该能力。

**身份、权限、版本与生命周期**

1. 宿主从已验证包和 live authority 绑定扩展身份、digest、scope、执行位置和 registration。子进程或 SDK 提供的身份字段只用于匹配，不能成为权限依据；服务命名空间、网络端点及客户端绑定不能由扩展任意指定。
2. 生命周期沿用 `Initialize → Activate → Invoke* → Deactivate → Shutdown`。每个请求绑定 `protocolVersion`、`requestId`、`incarnation`、`activationGeneration`；后台请求与事件使用对应 activation fence。请求 ID、资源句柄及迟到响应不能跨实例重用。
3. 版本沿用现有 `protocolVersion` 与 `runtimeApiVersion`，注册不得超过 manifest capability ceiling。新增能力先更新公共契约及协商/拒绝规则，再实现语言适配；不能靠忽略未知字段、静默降级或空方法声称支持。破坏兼容的变更须明确版本与旧消费者迁移，不以本节文字直接更改现有 v1 wire。
4. 调用继承父调用的取消与 deadline。SDK 取消不得只结束本地等待而留下后端任务；资源必须绑定真实调用、连接或声明的 Provider scope，显式释放与 owner 退出均完成幂等清理。
5. 窗口关闭只取消其调用和交互；是否保留 profile Provider 由唯一 scope owner 决定。停用、撤权、更新和崩溃使旧注册失效并退役旧调用/资源，重新激活后才能发布新注册；不能把旧响应挂到新实例。
6. 公共操作错误使用现有 `HostErrorCode` / `HostFailure`，传输与监管失败沿用宿主的结构化故障类别，语言异常只在边界转换。无终态的副作用保留 `OutcomeIndeterminate` 语义，重连或重启不能自动重放。
7. 每个公共能力固定 frame/payload、并发、队列和资源上限，事件声明顺序、背压、丢弃/重读规则。非法响应和身份不匹配失败关闭；对外故障清洗凭据、内部路径和实现细节。

**能力接入与验收**

当前作者 API 的支持范围见 [Ash TypeScript API 的实际范围](#06-ash-typescript-api-的实际范围)。新增能力先核对 wire 源，再接 SDK 与现有 adapter，不以 Remote 或单个服务商私有 RPC 跳过公共机制；接口存在于 Rust 端不代表 TS 已开放。

每个切片核对领域 owner、权限和全部消费者，语言适配及 Workbench/TUI 支持范围同批处理，退出旧入口和重复状态；全部消费者迁移及验证前保留原有行为，不先删除后端实现。具体服务实现继续由现有领域 owner 持有，不新增复制注册、授权、包状态和业务状态的总管理对象。

验收必须通过真实 JS 包与独立 Rust 程序，在同一宿主入口和能力契约上比较以下结果；SDK 本地单测和生成检查只作补充：

| 场景                   | 必须观察的结果                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------- |
| 同一能力注册与调用     | 两种语言发布相同语义的注册，消费者得到相同结果/结构化错误；重复选择或未声明能力明确拒绝 |
| 后端服务调用           | 有效 scope 与授权成功，越权命名空间/目录/端点拒绝；服务请求与凭据不进入 Renderer        |
| Workbench 反向调用     | 回到真实发起客户端，读取未保存文本；编辑保留版本冲突、撤销和关闭语义                    |
| 多窗口与无 UI 客户端   | profile Provider 不复制业务状态；关闭一个窗口只取消它的交互，缺少交互能力明确不可用     |
| 取消、超时、停用与撤权 | 在途及后续调用停止，资源释放；不确定写入不自动重放                                      |
| 崩溃、重启与迟到结果   | 旧注册/句柄失效，新实例重新握手；旧结果不能更新新状态                                   |
| 配额、事件与背压       | 超额请求/队列按契约失败，顺序与重读行为一致，没有无限积压                               |
| 版本与执行位置         | 不兼容版本明确拒绝，远端资源在远端操作；切换语言不改变权限或业务 owner                  |

Workbench 行为按仓库规则在 Web 和 Electron 中用 Playwright 断言；TUI 使用其已有能力测试入口。未实现或未验证的语言、平台与客户端写入覆盖表，不用另一条隐式产品接口补偿缺失能力。

#### Ash JS API 与 Rust 扩展接入

TS/JS 作者使用 `import * as ash from '@ash/sdk'`。Node、可选 V8 与可信 Worker 绑定同一 Ash API；调用能力、执行位置与系统隔离仍由各宿主和产品授权决定。后端全面转为 Rust/V8 且去除 standalone Node 是单独的运行时工程，不能把作者 API 迁移当作它已经完成。

```mermaid
flowchart TD
    js["TS/JS 扩展：@ash/sdk / ash.*"] --> adapter["执行宿主的 Ash API 适配器"]
    rs["Rust 扩展：sdk/rust"] --> rpc["统一 Host RPC 与 capability 契约"]
    adapter --> rpc
    rpc --> supervisor["接入、授权、注册、取消、监管"]
    supervisor --> backend["Rust 领域服务 / Provider"]
    supervisor --> workbench["Workbench 文档、编辑、UI owner"]
```

`external-ext-protocol` 是唯一 wire 源；`external-ext` 校验整批注册和每次调用，按 scope 与当前授权路由。私有 `host.mjs` 不提供磁盘、网络、SSH 业务和安装状态，也不作为作者可导入的模块发布。Rust 程序直接通过 `sdk/rust` 注册，使用相同的取消、错误与退役规则。

Ash JS API 提供已有命令、文档事件与快照、诊断集合、语言 Provider、Tasks/Debug 和 workspace/configuration 能力。`workspace.fs.readFile/stat/readDirectory` 对应 typed `readResourceFile/statResource/readResourceDirectory`，Rust SDK 提供同一组操作；Workbench 文件服务拥有资源 provider，App Server 验证调用窗口、工作区授权与身份。`stat.ctime` 当前无来源而为 0，写入与完整文件系统 API 仍不支持。打开的 dirty model 始终先于磁盘，改动保留版本、原文前置条件和已有撤销 owner。

可选安装的 `ash.academy` 经声明式 `customEditors` 和 `editor.client.v1` 选择包内 Stanza Academy profile。扩展启用及精确授权决定新 editor 注册；停用后已打开 tab 保留模型、撤销与未保存内容并冻结编辑。schema、引用视图、分页和 DOCX／PDF 输出均由包拥有；共享宿主提供文档与生命周期机制，不向任意第三方开放内部 DOM/model API。PDF 阅读与批注由 Agent Window 的内置扩展 `ash.pdf-preview` 提供；旧 `ash.pdf-viewer` 包保留兼容入口。

文本自定义编辑器通过 `customTextEditor` 注册，包声明决定 viewType、显示名称和 selector；provider 的标准 `resolveCustomTextEditor` 经统一 invocation 返回 HTML。Workbench 保留模型、readonly、撤销和消息路由。可信 Worker 的库资产沿有界对象 URL 传递，窗口在停用和关闭时回收；该路径只提供已实现的文本自定义编辑器能力。

独立 Remote Provider 位于 `extensions/remote-ssh/src/main.rs`，调用 `context.workspace.register_connection_resolver` 返回已保存连接名。Ash TS Remote 扩展使用 `ash.workspace.registerRemoteAuthorityResolver` 返回 `ResolvedAuthority` 或 `ManagedResolvedAuthority`。两者是同一协议中的不同结果契约，不能把连接名冒充标准 endpoint。

作者示例见 [`examples/extensions/inspect`](../examples/extensions/inspect/README.md)。激活只注册包声明能力，回调通过标准 API 消费服务；支持范围外的 API 明确报错。订阅、取消 token 与文档事件绑定到原 invocation/incarnation，撤权、重启和停用后旧结果不能回到新实例。

V8 宿主保留 macOS Seatbelt 和 64 位 Windows AppContainer 的限制：读取包快照、初始化引擎后才释放启动权限并执行 JS，文件、网络和创建子进程均受限制。每实例 64 MiB 堆与 64 MiB ArrayBuffer 预算，结束执行最多 4 MiB 余量；共享、可调整大小的缓冲区和 WebAssembly 不开放。其余系统拒绝该生产隔离入口。标准 Node 按独立的精确包执行授权运行，不具有这些沙箱限制。可信 Worker 无 Workbench DOM 权限，但仍是同源代码，无生产 hard limits。

媒体预览仍由 `extensions/media-preview` 声明资源匹配并选择产品编辑器；不执行脚本。`ImagePreviewEditorInput` 和 `MediaPlayerEditorInput` 拥有标签身份、分屏复制、资源替换和序列化恢复；编辑器组在打开和恢复资源请求时创建对应输入。每个 pane 独立管理图片解码或音视频播放、视图状态及资源释放。改名和 Save As 经输入的资源替换契约重新选择编辑器，文件扩展名变化可以切换到文本编辑器。

### 0.2 GitHub 的具体分工

`github-authentication` 提供 GitHub.com 与 Enterprise 认证 Provider。它拥有具体服务商登录策略，核心保留通用注册、授权、存储和网络机制；TS 认证作者 API 仍须沿该能力契约建设。

| 职责                                                                                             | 目标 owner                                                                 |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Provider 注册、发现、能力版本、调用与停用                                                        | 核心扩展基础设施                                                           |
| 哪个扩展可访问哪个账号与 scope；最终授权与审计                                                   | 核心权限服务；App 呈现授权交互                                             |
| 秘密加密存储、扩展命名空间与访问控制                                                             | 通用 SecretStore 与宿主服务                                                |
| GitHub OAuth/设备码策略、scope 解释、Enterprise issuer、身份校验、令牌交换/刷新/撤销、会话有效性 | GitHub 认证扩展；TS/JS 或 Rust 实现二选一                                  |
| PR/Issue 查询、分页、限流、Review 与合并语义                                                     | GitHub API 能力扩展，消费认证 Provider                                     |
| 账号选择、浏览器打开/回调接入、列表、评论输入、文件和 Diff                                       | App 的通用 UI/编辑器服务与 TS 扩展贡献；TUI 有需求时提供自己的交互 adapter |
| Git 执行原语、文件事务、进程与通用 HTTP                                                          | 相应共享服务；不依赖 GitHub 登录扩展                                       |

认证 Provider 拥有会话权威状态；SecretStore 只保存凭据，broker 只保存 Provider registration 与消费者授权，不建立第二份会话或刷新任务。登录请求从客户端到认证 broker，经有效授权调用 Provider；Provider 使用公开浏览器/回调和秘密存储接口完成认证并发布会话变化。GitHub API Provider 经同一访问控制取得所需授权，客户端显示账号描述与结果。

默认的 Ash 能力契约使用不透明会话/凭据引用，消费方请求受限操作；认证 Provider 在获准范围内可以读取自身令牌，否则无法完成交换和刷新。后续 `ash.authentication` 按此契约设计，不继续实现 VS Code `AuthenticationSession.accessToken` 兼容桥；不得暴露产品内部认证。

TS 实现 `github-authentication` 时，应通过 `@ash/sdk` 接入相同 Provider 契约；`ash.authentication` 尚未提供，不能把已有 Node 宿主当作认证 API 已完成。现有独立 Rust 认证 Provider 继续拥有会话，未来 TS 接入也不能复制它的登录、存储和刷新逻辑。同一 Provider 身份只允许一个有效 owner。

多窗口共享认证需要一个 profile-scoped Provider 实例；TS/JS 实现也必须把交互路由到发起客户端。当前标准 Node 包仍按窗口启动，这项共享 scope 尚需补齐，不能直接启动每窗口认证实现并声称已有唯一共享会话。会话变化带版本并通知已授权消费者；账号切换、登出或撤权使旧读取与缓存失效，迟到结果不得恢复旧账号。已向兼容扩展交付的 token 不会因 broker 撤权自动消失，须按 Provider 的远端撤销规则处理，不能承诺撤权回滚已完成的外部操作。

App 可预装并按认证请求激活 GitHub 扩展；TUI 默认不加载、不提示 GitHub 登录，也不启动 Node。如果以后 TUI 的 GitHub API 工具需要认证，再显式启用同一能力并协商设备码或终端交互。模型账号登录、Git SSH/HTTPS 凭据和 GitHub API 登录保持各自身份与契约，不能因这个例子把 TUI 必需的认证机制移除。

仓库已经有 [`IGitHubService`](../src/ash/platform/github/common/githubService.ts) 和
[`AppServerGitHubService`](../src/ash/platform/github/browser/appServerGitHubService.ts)，
后者通过生成协议调用 [`App Server GitHub processor`](../crates/app-server/src/server/request_processors/github.rs)
和 [`crates/github`](../crates/github/README.md) 的领域消费者代理。认证由根 [`extensions/github-authentication`](../extensions/github-authentication/README.md) 的独立 Rust executable 拥有；REST／GraphQL API 已迁到 [`extensions/github`](../extensions/github/README.md) 的 `github.api.v2` 能力，API processor 仅做产品协议转换。试点复用 `ash-external-ext-sdk` 的 typed DataChannel／核心 Services 和 `ExtensionHostSupervisor`，App 的领域接口隔离传输类型，托管设置快照随 v2 契约接入。profile runtime 为认证和 API 各持有一个监管器，API 按需启动；目录代理映射交互 ID，核心把完成通知送至发起连接，并同步脱敏账号视图。断连取消该连接的在途登录，保留 profile 共享账号。默认 TUI 组合没有此 Provider。

产品打包包含独立 executable 和根扩展 manifest。产品 launcher 只接受安装目录中选定的 executable，不把受信任产品程序宣称为已受 OS 沙箱隔离的第三方包。通用第三方 Rust 安装／授权、TS 共享认证与公共账号／scope 授权仍未完成；旧 `AuthenticationSession.accessToken` 兼容桥已退出目标。

迁移先固定认证与 API 能力契约、状态 scope 和凭据命名空间，再经一次明确切换转移唯一 owner。迁移既有账号需保留主机/issuer、账号、scope、撤销与历史数据语义；没有显式用户授权不能把旧产品凭据自动授予新第三方包。只有全部消费者、启动注册、数据读取和测试已转移，才从 App Server 组合根及打包依赖移除具体 GitHub 实现。TUI 启动链应验证不加载它。

### 0.3 权限必须在运行环境和服务端执行

- Electron 主进程与受信任 preload 只用于产品自身的宿主工作。Desktop 扩展使用独立运行环境；Ash API 通过 SDK 宿主 adapter 调用获授权的资源机制，不能取得产品 Electron 主进程对象、DOM 或通用 IPC。当前 Node 具有自己的直接 IO 能力，受限 V8 尚不提供 Node 模块；API 迁移不能被描述为已收紧整个进程的系统权限。
- 承载扩展或其界面的窗口关闭 `nodeIntegration`、`nodeIntegrationInWorkers`、
  `nodeIntegrationInSubFrames`，开启 `contextIsolation` 和 `sandbox`。扩展运行环境与产品界面隔离，
  不能取得 DOM、产品存储、登录会话或后端连接。Worker 本身不提供完整的权限隔离。
- 宿主根据已加载包和当前授权绑定扩展身份；请求内自报的 `extensionId` 不能决定权限。请求还绑定
  工作区、窗口和激活代次，宿主只允许公开且获授权的命令和操作。
- Rust 对每次操作复核扩展有效授权、目录或仓库范围、账号、网络目标和写入权限。撤销、更新、
  停用或工作区切换后，旧身份不能继续调用；长任务持有相应授权并处理取消。
- 产品内部认证凭据留在后端，继承与显式环境覆盖均过滤这些变量。当前授权 Node 进程具有用户级 IO，可读取开发凭据和继承开发环境；经 Ash API 的资源操作另绑定执行主机、精确包授权与资源范围。执行确认绑定精确包和宿主权限契约，不能因宿主迁移静默扩大或缩减已声明权限。公共客户端和服务端口仅允许获授权的受限操作。
- Rust 扩展使用独立进程和公开能力接口，同样按精确包、Provider、账号与操作复核授权；自身业务凭据按命名空间存取。它不继承产品内部 token，也不因预装或 Rust 实现获得核心授权权。各扩展宿主的直接 IO 按各自 launcher 契约执行，宿主 broker 的权限检查不能被描述为整个进程的系统沙箱。
- 网络和浏览器存储的限制也在运行环境中执行。只从作者 API 删除 `fetch` 或存储方法不能阻止扩展自己调用
  浏览器 API；必须限制扩展来源、会话、网络策略和消息入口。
- Rust 可以管理已授权 Git、LSP 等外部工具的受限执行；这种工具执行权限不授予 JS 扩展本身。

产品窗口已有禁用 Node、上下文隔离与沙箱设置；preload 仍有按 `ash:` 前缀过滤的通用 IPC，前缀过滤不能代替逐操作授权。
即使扩展绕过语言适配器、自己构造消息，宿主和 Rust 仍须拒绝未授权操作。Electron 官方的
[上下文隔离说明](https://www.electronjs.org/docs/latest/tutorial/context-isolation#security-considerations)
明确指出，开启隔离并不使通用 IPC 自动安全；基础窗口设置不能代替 API 权限检查。

### 0.4 权限与生命周期验收

后续实现必须通过真实扩展入口验证：正常授权操作成功；伪造扩展身份、越界文件或仓库、未授权命令、
受限 V8 的直接 Node 访问及所有扩展的产品 IPC/后端越权访问失败；授权 Node 包的真实文件、网络和子进程调用成功；撤销授权后在途和后续调用停止；关闭窗口释放注册与任务；文档编辑
读取未保存文本并保留版本冲突和撤销语义。扩大作者 API 或平台范围时必须继续验证这条权限和生命周期链。
Rust 扩展还需通过真实独立进程验证注册、业务调用、取消、崩溃恢复和停用；用同一能力契约检查 App/TUI 结果与错误一致。没有启用 GitHub 的 TUI 应正常启动和执行基础任务，不能产生 GitHub 或 Node 进程。App 多窗口登录、取消、登出与关闭窗口的测试应断言实际会话变化和资源释放；截图或旧 Hover 示例不能代替这些验证。

### 0.5 Ash 自有生态与旧来源退休

Ash 不再兼容 VS Code 扩展，不要求第一方功能继续使用 `vscode` 作者接口。新扩展面向 Ash 开放源发布，TS 作者只需安装 `@ash/sdk`、编写 TS 并构建 JS；调用 Ash 已有 Rust 能力无需安装 Rust 编译器。只有扩展自己提供 Rust 算法或原生程序时，才需要构建对应原生能力。

目标分发包使用 `.ashx`；容器格式、清单和发布工具按现有不可变包、来源签名与安装 authority 演进，不因后缀新建第二套包管理。`@ash/sdk` 是开发依赖与类型/调用工具，`ash.*` 是代码 API，`.ashx` 是用户安装包，三者分别版本化。目前 `.ashx` 的统一清单、打包和正式安装仍待实现；迁移试点复用现有本地包与 Host RPC 准入。

包工具继续复用 Manager 的精确摘要、来源签名、租约、更新与授权，不另造包状态；旧来源与旧作者接口的授权不能用于新契约。

签名 registry 的 `EditorExtensionPolicy` 执行授权契约为 6，旧契约 5 的 grant 失效；安装和启停记录保留，执行需要重新精确授权。本地 Plugin Node 执行契约仍为 2，两种来源不共用授权版本。

历史安装保留 registry、publisher、ID、版本、平台、摘要与原验证身份，只用于只读列出、停用和卸载。旧 `api: vscode` 或缺省 API 可解码为退休 metadata，但在安装、启用和授权边界拒绝；它不是可选择的执行模式。协议 schema fingerprint 绑定当前接口变化，不因删除一个来源而盲目增加产品主版本。

这里的 VSIX 退休指 Ash 的扩展安装与加载入口。`extensions/debug-lldb` 仍消费固定 GitHub 上游版本及逐平台 SHA-256 的原生 CodeLLDB archive；该 archive 使用 `.vsix` 容器，但不读取 VS Code manifest、加载 JS 或注册扩展，不属于作者生态兼容。以后若去除这个上游容器，应单独 vendor 并完整重打包原生 libraries、resources 与 licenses，不能只改文件后缀。

VS Code 来源的内部编辑器、Workbench、语言和生命周期代码继续按其真实职责维护，不能因扩展生态不再兼容而按名字整片删除。

### 0.6 Ash TypeScript API 的实际范围

签名 JS 包必须声明 `engines.ash` 和显式 `ashCapabilities` 白名单，缺省不授予广泛能力；`engines.vscode`、`enabledApiProposals` 与产品保留的 Remote resolver 能力拒绝。该清单不是第二份运行时状态，实际准入与每次调用继续由原权限 owner 检查。

公共入口是 `@ash/sdk`，由宿主绑定到当前扩展。`commands.register` 只注册清单中声明的命令；`commands.execute` 交给发起窗口的命令 owner。Node 支持真实 CJS/ESM 加载，V8 使用已捕获的模块，可信 Worker 使用单文件构建快照。入口是 `activate(context)` 与可选 `deactivate()`，订阅归同一实例释放。

| 领域       | 已实现能力与边界                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 文件与文档 | `files.readTextFile` 当前通过具备包级与目录read授权的本地Plugin读取持久UTF-8，最多256 KiB；签名registry JS部署的工作区文件读取仍固定拒绝。`workspace` 的文档读取、事件、编辑、诊断与 URI 文件读/stat/目录查询保留客户端模型和撤销 owner；`ctime` 为 0，不提供文件写入 API。                                                                            |
| 窗口与配置 | 消息和按钮、单选 Quick Pick、状态栏、输出/日志与受限文本自定义编辑器；配置提供 get/has/inspect、scope 和变更事件，`update(key, value, target)` 经现有客户端 owner 写入显式 user/workspace 层，undefined 重置该层。语言 override 和 folder 写入未开放。`window.openComparison` 只允许 text/binary/multiple comparison 输入，不开放任意 editor request。 |
| 语言       | 已有悬停、补全、定义、引用、重命名、符号、折叠、链接、代码操作、结构选区和高亮。补全支持简单替换范围、snippet 和附加文本编辑，不开放 resolve、命令、insert/replace 双范围或未实现的 kind；诊断不开放 relatedInformation、tags 和 code target。                                                                                                         |
| 任务与调试 | 复用现有 Task/Debug service，保留 Provider、执行、会话、描述符、断点、Tracker、事件、取消与释放；能力准入与执行同一 owner。                                                                                                                                                                                                                            |
| 终端与语音 | 提供已有终端 profile/PTY、链接、补全、quick fix、环境变量集合及 Speech 会话。注册受包的 capability ceiling 约束，媒体与具体识别业务归 Provider。                                                                                                                                                                                                       |
| SCM        | 根 `ash.scm` 提供已有资源、输入、历史、diff 与装饰桥；共享注册、发布和取消 owner。没有嵌套兼容对象或公开 backend/raw IPC。                                                                                                                                                                                                                             |

`WorkspaceEdit.renameFile` 可用于语言Provider的编辑结果；`workspace.applyEdit` 只接受文本编辑，明确拒绝文件操作。签名registry resolver目前固定Workspace scope，本地Plugin可声明Profile scope；不能从API名称推断无工作区支持或两类来源具有相同授权。

声明只包含实现接受的操作与字段；宿主缺少的环境能力明确拒绝。Node 的直接文件、网络与子进程仍是用户级 Node 能力，不能据此宣称受限 V8 或可信 Worker 具有同样环境。Node 的激活与后台监听器可以请求已绑定窗口的服务；V8 保持调用级权限。纯 TS 扩展不需要 Rust 编译器即可调用 SDK 已开放的 Rust 服务。

文档事件更新已有 handle，语言 Provider 使用固定请求快照；`workspace.textDocuments` 在事件送达或显式读取后建立，不是激活时完整初始列表。状态栏在停用、重启、卸载或断连时释放；不同调用和进程代次不能借用旧权限。扩展私有 Secrets 的宿主接口见下文；统一认证作者接口仍待真实消费者驱动实现。

JSON 与 JSONC 共用内置 `ash.json-language-features` Browser 扩展的补全、悬停、文档格式化和诊断，IDE 与 Agents 窗口走同一公共 SDK。`ash.json` 继续贡献两种语言的声明、文件关联、编辑规则与语法资源。扩展通过 `languages.getJsonSchemaContributions()` 读取窗口 Schema 注册表的分离快照，通过 `onDidChangeJsonSchemas` 失效语言服务缓存；注册、配置解析、保留注释的读写及保存仍属于核心 owner。停用扩展撤销 Provider 和诊断，不影响这些配置能力。扩展仅解析已注册的 Schema，不额外获取远程 Schema。

`context.storage.get(key)` 读取该扩展 profile 命名空间的最新 JSON 值，缺失返回 undefined；
`update(key, value)` 更新单个 key，undefined 删除、null 保留为值。SQLite 写事务基于最新数据
更新对应 key，避免不同窗口的不同 key 写入互相覆盖。SDK 不保存值缓存，作者不接触整份快照、
revision/CAS、轮询或恢复协议；需要一起保存的字段放在同一个 JSON 值中。
每命名空间最多 256 key，key 最多 1024 UTF-8 字节，总 JSON 数据最多 256 KiB，嵌套最多 64 层。
`LocalProfileRuntime` 复用 `SqliteExtensionStateStore`，存量数据迁移由该 owner 负责。
Workspace/Environment 需要各自稳定身份，不混用 Directory 或窗口 ID。

`context.secrets.get/store/delete` 复用现有 profile SecretStore，TS 读写 UTF-8 字符串，Rust
`Client::secret_load/secret_store/secret_delete` 使用不透明 bytes。key 是非秘密标识，最多
256 UTF-8 字节且不含控制字符；单值最多 64 KiB，空串有效。没有额外的秘密 adapter、值缓存、
通知日志或 cursor/reset 契约；保留已有默认加密和用户明确选择的私有文件模式，失败不降级或
请求系统授权。普通 JSON 和秘密分别使用各自 owner，不把秘密放入 settings 或普通 KV。

两类存储的 namespace 均由宿主按已准入来源和扩展身份绑定，不包含窗口、版本或摘要，
不允许作者选择其他包、profile 或产品凭据 key。私有服务统一检查具体实例身份、进程代次、
来源及必要的目录授权，取消/deadline 与撤权收尾沿用现有 supervisor/lease。
撤权/停用/卸载保留已存值；重新精确授权只准入新实例，不能复活旧句柄。底层已经提交的 IO
不能通过丢弃回复回滚，不确定的写入不重放；恢复后可重新读取对应 key。秘密读出的迟到结果
在取消或退休后不能交付，协议 Debug 继续隐藏 payload。独立可信 Worker 尚无这些持久后端。

历史来源的执行不再恢复。现有包管理保留精确身份、禁用和卸载状态；内置主题、语言、grammar、snippet 与合法来源声明式资源继续由原 loader 使用，保留上游许可和资源身份。`ash.github-authentication` 停用时取消登录与共享实例，保留凭据；重新启用由消费者按原契约恢复。

## 1. 当前 App Server 装载与激活实现

### 1.1 声明式静态扩展

```mermaid
flowchart TD
    builtin["extensions 内置源码"] --> build["构建完整不可变包目录"]
    build --> scan
    package["Extensions exact asset / legacy Plugin exact package / 用户根"] --> scan["ash-external-ext::packages 扫描并冻结包快照"]
    scan -->|非法包| diagnostic["目录诊断；不注册该包"]
    scan --> catalog["不可变目录代次与 package digest"]
    catalog --> protocol["App Server DTO 与有代次约束的资源读取"]
    protocol --> parse["Workbench 严格解析支持的贡献"]
    parse --> prepare["准备语言、snippet、theme、grammar、debugger 注册"]
    prepare -->|任一步失败| previous["保留上一批可用注册并报告失败"]
    prepare --> commit["在统一事件屏障内提交 Workbench 注册"]
    commit --> consumers["Editor / Tree-sitter session / Debug service"]
```

内置包源码位于根目录 `extensions/`。产品安装中的 `ash-resources/extensions` 由 Rust 扫描，
开发环境通过 `.build/builtin/current.json` 选择已完整准备的 immutable package 目录，
每个目录包含 manifest、生成的翻译、声明式资源及必要的已编译 browser 入口。
构建在所有包完成后原子发布清单；内容未变的包保持路径，刷新保留已有 Worker。
目录发现、校验、资源冻结和读取统一由 Rust 提供，客户端没有文件系统或静态目录回退。
无后端窗口返回空目录及本地化连接诊断，基础颜色和初始 NLS 缓存保障界面可用。
App Server 还把当前 Plugin activation snapshot 中的 `declarativeExtensions[]`、Manager 的
Theme/Language capabilities 和 profile 用户根交给 `ash-external-ext::packages` 校验。
后端按 built-in roots → dynamic authority sources
→ profile user 顺序扫描，每个扩展 ID 的第一个有效包获胜。每次 `Refresh` 或任一动态 source
generation 改变都会重新扫描；只有 descriptor、完整 package digest 或 diagnostics 改变才推进目录
代次，并把包内 regular-file bytes 冻结为当前内存快照。内容相同的刷新保留代次，避免启动时多个
加载器互相打断资源读取。资源读取必须携带该代次，只能读取当前快照；目录内容改变后请求旧代次会得到 generation
conflict，而不是从已变化的磁盘路径读取内容。

TS adapter 仅适配 Rust 领域接口及连接代次；目录与资源读取始终绑定同一来源。
后端重连即使复用目录代次，也会退役旧客户端资源引用。带 `browser` 入口的内置包通过该接口
读取编译代码，在客户端 Worker 执行必要的编辑器交互；可读的用户或 registry 包不会因此获得
Worker 执行权限。`ASH_WEB_EXTENSION_PATHS` 开发包保持 user 来源，执行须经后端授权。
扩展列表和详情页消费该接口，不另读浏览器目录；
管理查询可包含禁用包，激活查询继续过滤它们。无查询或能力筛选时默认展示已安装扩展，包含内置包；
输入查询或能力筛选继续浏览扩展源。语言包由显示语言设置管理。
内置后端 Provider 的状态查询允许已认证的 Browser、Desktop 与 Remote 宿主，返回当前连接的
`canChangeEnablement`；普通客户端仍被拒绝。启停只允许已有管理权限的 Product／Remote Host，
查询不会授予执行或管理权限。列表与详情使用该能力决定动作是否可用；只读连接仍显示状态、
禁用详情中的启停按钮并说明需要已授权宿主。该新增结果字段由同一版本的协议生成器和客户端共同消费。
外部包描述保留受授权包的 location 和平台，供 Debug 等 owner 解析程序入口。客户端再以“目录代次 + 扩展 ID + 包内相对路径”请求资源。
App Server 把有界 bytes 放入 connection-owned `ResourceStore`，前端通过分块 API 读取并释放临时
资源。Workbench 最后把声明式贡献投影到各自领域 registry。

Workbench 启动会保留初次 `AppServerExtensionService.start()` 的 Promise，在扩展激活完成或失败后
才恢复 working-copy backup 并推进 `AfterRestored`。App Server 连接状态从任一非 `ready` 状态回到
`ready` 时，组合根调用 `reload()`；该请求复用 single-runner 合并规则。

### 1.2 现有来源授权的可执行 Host v1（待扩展能力契约）

```mermaid
flowchart TD
    manifest["legacy Plugin declaration / Extensions optional Ash sidecar"] --> validate["source adapter: package/digest/executable/capability ceiling"]
    validate --> authority["source enable + grant + exact artifact lease + directory execution Authorization"]
    authority --> launcher{"production enforcing launcher available?"}
    launcher -->|no| unavailable["capability=false / isolationUnavailable"]
    launcher -->|yes| process["one isolated process per extension"]
    process --> handshake["Initialize Host RPC v1"]
    handshake --> activate["Activate + capability-bounded registration set"]
    activate --> broker["App Server broker projection"]
    broker --> domains["Commands / Language / Debug / Tasks / Testing owners"]
    process -->|exit or invalid protocol| recovery["clear registrations + bounded restart"]
    recovery --> handshake
```

Legacy Plugin v1 的 `editorExtensions[]` 仍可作为本地兼容来源。Extensions 来源则由可选
`ash/editor-extensions.json` consumer sidecar 把声明绑定到同 digest 内的 exact `executable`
capability；没有独立 `ExtensionsEditorExtensionAdmission` grant 时 deployment 不会被接纳或启动。
Admission authority 必须为 policy commit 推进 generation，并在可变时发布变更；Host 据此撤销旧
fleet 并重新评估 grant。两条来源都只发布规范化 deployment 与 live authority，不启动进程。Host adapter 还必须绑定当前 Environment 的显式 source 与目录 Grant。独立可执行扩展交给能够实施系统沙箱与进程资源上限的 launcher；JS 包只通过 Ash adapter 接入已选择的宿主。V8 宿主在 macOS 与 64 位 Windows 实施系统沙箱和第 0.1 节的 JS 内存预算。缺少所选运行方式要求的 launcher 时拒绝启动，不能自动改用可信开发 launcher。

一个 `ExtensionHostSupervisor` 只监管一个扩展程序。它先取得 live activation lease，再 spawn、执行
Initialize/Activate，最后一次发布整批 registrations。每次 provider invocation 重新取得 lease，并绑定
request ID、process incarnation 和 activation generation。崩溃后的新进程会重新握手和激活；旧
registration、pending request 和 lease 不会迁移。

Ash JS 扩展由 App Server 在 Rust 中匹配激活事件。启用且授权后先进入 `dormant`，
不创建进程，也不产生 incarnation 或 provider registrations。命令清单先供命令面板展示；第一次
调用等待启动，再使用实际注册和进程代际执行。TypeScript 编辑器传递当前模型的语言，以及窗口
恢复后的 `onStartupFinished`。Rust 支持 `onCommand`、`onLanguage`、`onStartupFinished` 与
立即启动的 `*`，并从标准 commands、languages 贡献生成隐式事件。健康轮询和失败重试不会启动
等待中的扩展，匹配事件也不能绕过精确包授权。切换目录后激活代际仍单调递增，迟到的旧事件
不能使用新目录中的扩展。其他激活事件类型仍需按实际支持范围验证，独立
可执行扩展沿用自身声明的启动方式。`ash-external-ext` 只监管进程，不监听编辑器事件。

内置可选能力按消费者启动：SSH 等待 `onResolveRemoteAuthority:ssh`；Markdown 等待语言、命令或
`onCapability:customEditor:<viewType>`，不在普通窗口恢复完成时启动。GitHub 认证保持 profile 级唯一
实例，但直到账号服务首次调用才创建进程。Academy、PDF 和 Reference Manager 的客户端包使用
`onDemand:dataChannel`；声明式编辑器选择器和文档类型先注册，恢复标签页、创建文档或首次打开才
激活程序并校验、加载客户端模块。启动过程保留首次请求，停用、摘要或进程代际变化撤销旧调用。
Code 的通用编辑能力由 `src/ash/editor/editor.code.all.ts` 在客户端直接装配，不需要扩展进程。
会话快照同时保存输入和选中的编辑器视图，未保存文本仍由客户端 working copy 与备份服务恢复。

Git 的变更等待在真实事件发生时唤醒，20 秒空闲续期；编辑器变化发送轻量版本信号，仓库／配置
变化才重做发现。Blame 先读活动文档元数据，签名变化时才取完整未保存文本。认证与编辑器 helper
共用的 broker 首次需要时创建，阻塞等待连接；释放用本地唤醒连接退出，不再按 50 毫秒轮询。

标准 resolver 使用 `ResolvedAuthority(host, port, token)` 或 `ManagedResolvedAuthority(makeConnection, token)`。
Desktop 的 `NativeExtensionService` 在远端 Workbench 启动前选择本地扩展，`ExtensionHostManager`
执行当前 incarnation 的解析，平台 `RemoteAuthorityResolverService` 保存地址与错误，
`MainThreadManagedSockets` 绑定受管工厂。Rust 在私有调用边界注入 backend connection owner；
私有运行时适配器按此身份隔离工厂与 socket，连接关闭时由 Rust 发送 `remoteReleaseOwner`。断线重连重新解析，
旧结果不能恢复已退役端点。公开声明、调用顺序与当前支持限制见[宿主能力范围](../crates/external-js-ext/README.md)。

## 2. 当前实现所有权

| 能力                                                                                      | 权威所有者                                                                    | 不负责                                            |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- |
| 内置静态资源源码与上游 provenance                                                         | 根目录 `extensions/`                                                          | 运行时扫描、Extension API                         |
| Rust 作者接口、回调分发、scoped Services 与 typed DataChannels（认证试点已复用）          | `sdk/rust` / `ash-external-ext-sdk`                                           | 不拥有产品监管或最终授权；通用第三方支持仍需验证  |
| 静态包扫描、路径/文件类型校验、快照、摘要与目录代次                                       | `ash-external-ext::packages`                                                  | Editor 贡献语义、任意代码执行                     |
| 静态可信根选择和顺序                                                                      | App Server 产品组合根                                                         | 由 Renderer 提交任意主机路径                      |
| Plugin 静态目录选择                                                                       | `ash-core-plugins` activation authority + App Server provider                 | 解析静态 `package.json`、授予代码执行             |
| Extensions Theme/Language 静态目录选择                                                    | `ExtensionPackageManager` + App Server provider                               | 解析 Workbench 贡献、主题选择或 LSP lifecycle     |
| 静态 DTO、connection resource 与错误映射                                                  | App Server / `platform/extensions` adapter                                    | Workbench 领域注册                                |
| 声明式 catalog 与生命周期                                                                 | `IExtensionService` / `AppServerExtensionService`                             | transport DTO、Plugin enable/grant                |
| Extensions package artifact/install/update/uninstall 与 capability lease                  | `ash-core-plugins`                                                            | Editor Extension enable/grant、启动进程           |
| Extensions Editor Extension enable/grant generation、通知与 lease                         | 产品注入的 `ExtensionsEditorExtensionAdmission`                               | package 安装、目录权限、进程隔离                  |
| Legacy Plugin 本地 package 与 enable/grant generation                                     | `ash-core-plugins` compatibility authority                                    | 远端 Extensions 安装、启动进程                    |
| 可执行进程、Host RPC、incarnation、取消和 crash recovery                                  | `ash-external-ext`                                                            | package discovery、目录权限决定、领域 payload     |
| source normalization + Dir Authorization adapter、Host fleet 与客户端 RPC                 | App Server composition                                                        | OS sandbox implementation、Workbench UI           |
| 生产 sandbox、hard resources 与 killable process tree                                     | 注入的 platform `ExtensionHostLauncher`                                       | package enable/grant 或 provider semantics        |
| Host snapshot normalization 与 transport                                                  | `platform/extensions/browser/extensionHostProtocol.ts`、`extensionHostApi.ts` | 领域 provider ownership                           |
| Host fleet 生命周期、刷新和连接状态                                                       | `IExtensionHostService` implementation                                        | 扩展 provider 注册、generated DTO 作为 domain API |
| 扩展 API 的 Workbench 接入、原子注册、调用和 Output 生命周期                              | `workbench/api/browser`                                                       | 进程监管、WebSocket、App Server 协议定义          |
| Renderer Host service 安装与启动阻塞                                                      | Code 产品入口选择的 `workbench/contrib/extensionHost`                         | 通用 Workbench 或 Academy 产品隐式安装            |
| Commands、Language、Debug、Tasks、Testing、DataChannel、LinkPresentation 注册与调用 shape | 各自 Workbench domain owner                                                   | package 安装、进程监管                            |

Frontend common contract 使用 Workbench 自己的 snapshot/descriptor/failure 类型；generated DTO 和
资源传输 shape 只存在于运行时 adapter。`src/ash/base` 不认识扩展、语言、grammar 或 Host RPC。

`workbench/api/browser/mainThreadExtensionApi.ts` 接收宿主服务已取得的扩展快照，把命令、受支持的语言操作、
任务与测试配置注册到现有领域服务，并管理扩展命名 Output。语言和任务结果的严格转换由同目录的
`extensionHostLanguageBridge.ts`、`extensionHostWorkflowBridge.ts` 负责。宿主服务通过实例化容器创建 API
实现；领域注册、调用取消和输出频道只有一个 owner，原服务目录不再保留转换实现。

替换注册集合会取消旧集合的调用；提交失败保留上一组有效注册。断线、停止或释放宿主服务会撤销注册并释放
扩展命名 Output。输出按扩展 ID、激活代次和进程 incarnation 隔离，重新连接恢复内容但不重放旧的显示请求。
此层当前接入已有 Host RPC v1 可执行扩展；JS 加载与 `@ash/sdk` 绑定由对应宿主负责，注册成功不能代替能力和运行环境检查。

数据通道和链接展示由 `workbench/api/browser/mainThreadDataChannels.ts` 单独管理，通用扩展 API
不重复注册这两类贡献。Web、Electron 和 Sessions 入口都装配共享的平台契约与 Workbench 服务。
编辑器补全结束事件经 `DataChannelForwardingTelemetryService` 发布到 `editTelemetry`，再通过现有
`IExtensionHostApi` 与生成协议、Renderer 专属连接交给 App Server。Main 继续只转发消息；没有新增
进程、连接、持久状态或文件写入路径。Rust Host 拥有进程与授权门禁，前端拥有通道订阅和链接显示。

静态 `package.json` catalog 与 executable consumer manifest 之间没有隐式转换。未来即使共享安装
UI，也必须保留两种 package identity、authority、generation 和 failure semantics；不能把“静态资源目录可读”转换成
“允许执行包内程序”。

## 3. 当前支持的声明式贡献

扩展的 `contributes.configuration` 由目录加载器注册到客户端 Configuration Registry；设置页
按配置来源生成扩展分类，不把没有设置的语法包和主题包列为空分类。标量使用现有设置控件，
结构值使用 JSON 编辑器；manifest 的标题、说明和选项通过包 NLS 本地化。
普通前端偏好保存到配置服务拥有的 `settings.json`。Git 的自动获取、间隔和同步变基继续通过
扩展设置绑定读写共享 Git 配置，不另存一份前端值。

目前 Git 声明 23 项设置，Markdown Language Features 声明 13 项，Media Preview 声明 2 项。
Git 的显示设置与 Markdown 的语言功能在配置事件后更新；Markdown 预览换行在渲染预览时读取。
视频自动播放和循环设置应用到播放器并跟随配置变化，音频仍由用户手动开始播放。

| `package.json` 贡献                            | 当前状态     | 当前边界                                                                                               |
| ---------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------ |
| `languages`                                    | ✅           | ID、aliases、extensions、filenames、filename patterns、MIME type、first-line pattern                   |
| language `configuration`                       | ✅           | 读取 JSONC 并注册 comments、brackets、indentation、on-enter 等语言配置                                 |
| `grammars`                                     | ✅           | root/injection grammar、embedded languages、token types、balanced/unbalanced bracket scopes            |
| `snippets`                                     | ✅           | 有 prefix 的 snippet 投影为 completion provider；file template 进入可查询 template catalog             |
| `themes`                                       | ✅           | 严格解析并注册可选择 Workbench color theme，语法与语义高亮直接读取主题的类型及修饰样式                 |
| `debuggers`                                    | ✅（窄契约） | debugger type 映射到默认程序或动态工厂；标准 runtime/平台声明已接入，旧 Debug API 的完整兼容已退出目标 |
| `configurationDefaults`、`semanticTokenScopes` | 尚未完成     | 内置 manifest 可包含，但当前 loader 不投影                                                             |
| JavaScript、LSP server declaration、动态 UI    | ❌           | 不执行、不隐式信任                                                                                     |

内置包当前覆盖 CSS、HTML、JavaScript、JSON/JSONC、Markdown、Python、Rust、Shell、SQL、
TypeScript、XML、YAML 和四个默认主题文档。Manifest 中的 `%...%` 本地化占位符当前没有 NLS
解析；未解析占位符使用 theme document 自身的 name 或稳定 manifest ID 回退。

Theme document 支持包内相对 JSON `include`，解析器拒绝路径逃逸、循环与超过 16 层的引用；`uiTheme` 只接受 `vs`、`vs-dark`、
`hc-black` 或 `hc-light`，颜色必须是合法十六进制值，token settings 只允许
`foreground`、`background` 和受支持的 `fontStyle`。未知 Workbench color token ID 可以保留在
catalog 中，但投影为产品主题时会被忽略。

## 4. 现有可执行 Host v1 的窄契约

### 4.1 清单与激活上限

每个 legacy Plugin `editorExtensions[]` item 或 Extensions Ash sidecar item 必须有唯一
manifest-local ID、唯一入口绑定、数值 `runtimeApiVersion: 1`、非空且有界的 activation events 和 capabilities。
Legacy `runtime: hostRpc` 入口必须有对应 `process` permission；新的 `runtime: javascript` 显式声明 `api: ash`，使用 `@ash/sdk` 的公共契约。旧 `api: vscode` 与缺省 API 只解码为退休 metadata，不能安装、启用、授权或执行；历史同名 `api: ash` 的授权不复活，新执行契约要求重新授予精确包权限。
Node、可选 Rust/V8 与可信 Worker 使用同一 Ash 作者 API 实现和 Host RPC 适配；各宿主仍有明确的环境能力差异。注册受清单中的 capability ceiling 限制，语言 Provider 与 custom text editor 按实际已实现的 API 接入同一协议。Extensions sidecar 的入口仍须绑定同一 Manager package 的
`runtime: direct` executable capability，尚未开放第三方 JS 下载包执行。
regular-file 校验不证明当前 OS、CPU、ABI 或代码签名可运行；launcher 仍需在目标平台失败关闭。

v1 activation event 为 `startup`、`onCommand`、`onLanguage`、`onDemand`、`onDebugType`、
`onTaskType` 和 `onTestProfile`。`workspaceContains` 当前没有 Workspace-owned bounded scanner，因而
明确不在 schema 中；扩展程序不得自行扫描工作区来模拟这一 trigger。

### 4.2 RPC 与注册

Host RPC v1 是 newline-delimited strict JSON 协议，不是 JSON-RPC。请求与响应都绑定 protocol version、
request ID、incarnation 和 activation generation；扩展主动发送的命名 Output event 没有 request ID，但
仍绑定其余三个 stale-process fence。未知 request、response kind 不匹配、correlation 不一致、重复/未知
request ID、无效 Output 操作、超限 frame/Output 队列或未声明 capability 均使当前 incarnation 失败关闭。

| Registration kind          | Runtime v1 ceiling                                             | 产品接入状态                                                                                                                                         |
| -------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command                    | command ID、title、可选 icon/menus 与 brokered invocation      | 已接入；按 registration、incarnation 与 activation generation 调用，菜单解析与执行仍由客户端拥有                                                     |
| Language Provider          | language IDs + operation set                                   | Runtime vocabulary 已实现；Frontend v1 已投影 completion、Parameter Hints、hover、formatting、Inlay Hints、Linked Editing；其余 operation 仍部分接入 |
| Debug Adapter              | debugger type                                                  | 已接入异步 executable descriptor；只在显式启动时调用扩展，Rust 启动现有 DAP process；取消、重启和 stale fence 共用原运行时                           |
| Task Provider              | task type                                                      | 已接入；发布用户可选择的 canonical Task，可选 env 经共享校验与变量解析后交给 PTY；不自动执行命令                                                     |
| Test Profile Provider      | provider ID、label                                             | 已接入 task-backed profile；不冒充完整 test tree/controller API                                                                                      |
| Data Channel               | channel ID；只允许 receiveData                                 | 已接入；当前窗口事件按订阅顺序交给授权扩展                                                                                                           |
| Link Presentation Provider | URI pattern、presentation kind；只允许 provideLinkPresentation | 已接入；Chat 链接展示 title、status、reference 与变更数，保留原目标和键盘焦点                                                                        |

Debug Adapter 的 Host RPC 操作 `createDebugAdapterDescriptor` 接收 `{ configuration: { name, type, request, ...launchArguments }, session: { id, workspaceFolder }, dirId? }`，返回 `{ program, arguments }`。发现 `launch.json` 只确认类型已注册，不能调用工厂或启动进程。配置变量先解析，描述符参数保持字面值；Workspace 切换、工厂撤销或服务释放取消待完成调用。重启重新取得描述符，完成初始化后已失效的进程在会话发布前关闭。配置 provider 已接入 `provideDebugConfigurations`、`resolveDebugConfiguration` 和 `resolveDebugConfigurationWithSubstitutedVariables`；初始配置由 DebugView 创建 launch.json 时使用，解析回调分别位于变量替换前后。扩展收到真实工作区 URI、name、index；注销或工作区切换会取消待完成调用。Select and Start 已支持 Dynamic 配置选择；类型重定向会激活目标休眠扩展，新增 owner 不会取消仍有效的配置解析。描述符工厂接收准备中的稳定 DebugSession，后续 start/custom/end 事件使用同一 ID。`MainThreadDebugService` 接入现有 DebugService；`ash.debug` 已支持活动会话、启动/结束/活动变化/自定义事件、start/stop、customRequest 和名称修改。SourceBreakpoint、FunctionBreakpoint、add/remove、breakpoints、变化事件及会话的 getDebugProtocolBreakpoint 已接入同一断点 owner。源断点 ID 和列号保存在工作区；DAP 返回信息只保存在对应会话，断点删除、禁用或编辑后不再返回旧绑定。适配器 breakpoint 事件更新 DAP 结果，不改写用户原始位置。事件队列按扩展 incarnation 持有，上限 64，结束事件等待适配器释放确认；缺失 body 与 JSON null 保持区别。标准 Tracker 工厂支持多个同类型注册和 `*`，接收准备中的同一会话；六个生命周期/消息回调进入实际 DAP 链，停止和退出回调分别位于进程关闭前后。工厂注销保留运行中 Tracker，超时或迟到的创建结果会释放。标准 DebugAdapterServer、DebugAdapterNamedPipeServer 与 launch.json 的 debugServer 已接入同一 DAP 会话；server/pipe 描述符经现有权限与连接 owner 创建传输，关闭确认等待读写端释放。DebugAdapterInlineImplementation 也进入同一 TypeScript DAP 会话，私有适配器只保留有限消息队列和不透明句柄；工厂注销不终止运行中的实现，会话结束等监听器与实现释放后发布。标准 debug.asDebugSourceUri 支持文件源和绑定活动会话的 debug URI；暂停视图、反汇编和扩展 openTextDocument 共用 DebugContentProvider 与现有模型引用 owner。正数 sourceReference 优先于适配器 path；并发加载共享 DAP source 请求，迟到回复不创建孤立模型，最后引用释放模型。activeStackItem 与 onDidChangeActiveStackItem 从现有会话、所选线程和聚焦帧生成；DebugThread/DebugStackFrame 保留同一 DebugSession 身份，线程切换、继续和停止更新或清空此值。完整 namespace 与会话选项仍未完成。

声明式 debugger 的默认可执行程序与同类型动态 descriptor factory 共用一个注册表；默认程序不会阻止动态工厂注册。工厂接收已解析的默认 DebugAdapterExecutable，实际 descriptor 决定执行路径；debugServer 和显式 debugAdapter 优先。只声明类型的 debugger 可用于动态工厂激活。标准 package.json 的 program/runtime/runtimeArgs/args 默认执行链已接入；win、windows、winx86、osx 和 linux 覆盖使用扩展执行主机的平台。程序相对路径基于目录服务验证的扩展包位置，带路径的相对 runtime 同样基于该包，普通 runtime 名称通过执行主机 PATH 查找。runtimeArgs、程序路径、args 按顺序组合，空参数和美元符号保持字面值。目录协议传递 extensionLocation 和 targetPlatform，前端不根据 Web/Electron 客户端 OS 猜测这些值。跨扩展同类型声明合并、Node 运行时特殊选择与完整 DebugSessionOptions 仍需继续对齐。父会话、受父会话管理的重启/停止、noDebug 继承与覆盖、父子控制台合并已接入标准 API 和同一会话 owner；工厂、tracker 与事件使用相同父会话标识。noDebug 不安装各类断点，合并控制台保留各适配器输出并向当前选中的存活会话求值。无目录配置启动保持 workspaceFolder 为空，绝对适配器/源路径与执行主机环境变量可用；无目录时未限定目录的工作区变量会拒绝。UI 抑制选项与测试运行关联仍待补齐。

Task Events 注册要求 `taskProvider` capability，接收 `taskEvent` 和自身的六个 CustomExecution PTY 操作；不能提供任务目录或执行命令。`ash.tasks` 的四个任务/进程事件使用窗口 TaskService 的执行身份；进程结束事件等待后端释放确认，扩展注销会中止其事件队列。标准 `fetchTasks` 已支持 version/type 筛选，`executeTask` 支持查询得到的 catalog Task 和显式新构造的 shell/process/custom Task，`TaskExecution.terminate()` 和 `taskExecutions` 使用同一运行身份。回复携带顺序号，迟到查询和执行回复不会恢复已经结束的运行。修改过的查询 shell/process Task 通过显式执行保留其公开字段与对象身份，只有 definition 的任务会调用 provider resolveTask。新构造任务绑定认证过的扩展实例，实例退休会取消其任务；CustomExecution 的结束事件等待 PTY 释放确认。标准 Task 默认 presentationOptions/runOptions 是空对象；build/test/clean/rebuild 分组及可选 isDefault 元数据在查询、解析、执行事件间保留。`runOptions.reevaluateOnRerun` 已贯通查询与执行：重跑设为 false 时复用已有变量结果，当前配置中的新变量仍会解析，普通重新执行仍重新解析；工作区切换或扩展退休会清除相应重跑权限。presentation 和自动运行/并发策略仍未完成。

Task Provider 的 `provideTasks` 结果继续使用 `{ tasks: [...] }`，每项可选 `env` 对象与 `.vscode/tasks.json` 的 `options.env` 共用校验、变量解析和后端环境覆盖。不存在的 `${env:NAME}` 解析为空字符串。手动终端、Tasks 与 Debug 继承开发主机环境，字符串覆盖、空字符串保留、`null` 删除；继承和显式覆盖均隔离产品内部认证变量。Agent 执行继续使用独立策略。

标准 Node 扩展按认证窗口创建独立实例，包在第一次收到该窗口的 Workspace/Configuration 快照后才求值。恢复从同一窗口 owner 重新读取事实，关闭窗口只释放它的实例、调用和注册。`ExtensionHostStart.environment` 在选定可执行程序后的握手阶段应用，Node 子进程继承结果；另一个窗口不共享这份环境。单窗口的多个扩展目前仍各自运行进程，跨扩展可调用导出尚未补齐。

这两类注册分别要求 manifest 声明 `dataChannel`、`linkPresentationProvider` capability。数据通道只
接收前端发布的数据；链接供应商只接收正在展示的匹配 URI。查询结果按平台类型校验后以文本更新链接，
不会执行扩展返回的 HTML。订阅队列、更新周期、取消与迟到结果隔离约定见
[Host RPC v1](../crates/external-ext/README.md#4-host-rpc-v1)。产品不收集或上传遥测；
`editTelemetry` 目前只发布补全接受状态与持续时间，扩展订阅不等同于新增产品遥测采集。

扩展命名 Output 是带背压的事件流，不是静态 registration kind，也不扩大 manifest capability ceiling。
扩展必须先 `create` channel，随后才可 `append`、`replace`、`clear`、`show` 或 `dispose`。Supervisor 分配
单调 sequence 并保留有界历史；App Server 通过 fleet generation 投影，Workbench 按 sequence 去重，
恢复内容时不重放旧 `show` 事件。`ash.window.createOutputChannel` 通过同一 owner 发布输出和日志，不另建内容状态。

`capabilities` 是注册种类的最大集合，不代表 extension 已注册 provider，也不批准某次调用的副作用。
App Server 必须对每个 registration 建立 owner-bound identity，并让领域 owner 定义 operation/payload；
Renderer 不能把任意 Host RPC method 直接透传给扩展进程。

Language Provider 调用会把当前 immutable editor snapshot 的完整 normalized text、version、language ID、
可选 resource URI 及本次 position/range/options 交给扩展程序；因此 grant 该 capability 必须被产品明确
解释为“允许 broker 披露当前参与调用的文档内容”，但不等于任意工作区文件读取。独立扩展进程默认受
512 KiB payload ceiling 约束；产品 Provider 的更大额度须由宿主明确授予，客户端 envelope 另有上限。
Directory/source live authority、activation generation 和 incarnation fence 始终生效，超限请求拒绝。
Frontend 通过 [`extensionHostLanguageBridge`](../src/ash/workbench/api/browser/extensionHostLanguageBridge.ts) 的严格 codec 投影已支持的语言操作；未支持的操作发布 `unsupportedRegistrationBridge`，同一 registration 的有效子集继续工作，不能由 Host vocabulary 推断客户端已实现。Task Provider
只能提出用户可选择的任务，实际命令仍由 canonical Task/Terminal 安全边界执行；Test
Profile Provider 只能引用同一扩展当前 Task Provider 贡献的任务。Debug Adapter 也必须经专用 DAP
session seam，不能把任意 executable descriptor 从扩展进程直接交给通用 process API。若这些 broker
规则不存在，对应 registration 应保持不可用，不能因为 runtime capability 已声明就直接透传。

## 5. 信任、完整性和资源限制

### 5.1 声明式静态资源

主机选择的 built-in root、Manager dynamic source 与 legacy Plugin activation authority 是静态来源的
唯一入口。内置根固定优先于 dynamic exact packages，后者又优先于用户 profile 根；Workspace、
Renderer、静态 manifest 和网页内容均不能提交任意绝对路径。目录扫描拒绝 symlink、hard link、special file、越界相对路径和不
满足 manifest 身份的包。当前限制为：manifest 最大 4 MiB，单文件最大 16 MiB，每包最多 4096 个
regular files、8192 个 filesystem entries，总 bytes 最大 64 MiB。

目录代次解决“目录描述与资源 bytes 属于同一快照”，package SHA-256 解决“一个完整包快照的内容
身份”。`manifestSha256` 只校验 transport 暴露的 canonical `manifestJson` bytes；它不能代替完整
package digest，原始 `package.json` bytes 已包含在 `packageSha256` 的整包身份中。当前快照只保留
最新代，旧代资源请求明确失败，不做隐式重绑定。

有效 Plugin 的标准 JavaScript 包另携带可选 `runtimeBinding: { runtimeId, packageDigest }`，
由来源 authority 的同一精确包与可执行贡献生成，不读取 manifest 的同名属性。它关联 Plugin
执行授权摘要与静态资源摘要这两个域，不替换 `packageSha256`，也不授予执行权限。终端 provider
按绑定中的 runtime ID 与授权摘要共同匹配；已有绑定不回退到静态摘要。绑定变化或来源撤销使目录
代次失效，断连和撤权同时撤销环境 collection reader 与缓存。

静态 profile 根当前没有独立 Editor Extension registry、signature、revocation 或 grant authority。
Extensions Theme/Language 静态目录继承 Manager 的 TUF/digest/revocation 与 exact installation
identity，但声明式消费不等于 executable grant；所有来源都只能贡献第 3 节列出的声明式数据。

### 5.2 可执行进程

可执行扩展必须同时满足三层 gate：来源的 exact package/digest + enable/grant lease、当前 Environment 的有效 source/目录 Grant，以及 launcher 对所选运行方式的隔离和资源预算的实际实施。Extensions 来源额外同时持有 Manager
capability lease 与产品 admission lease；admission generation/notification 负责使 grant/revoke 触发
fleet replacement。任一 gate 失效都拒绝新 activation
和 invocation；App Server 还须取消 connection-owned invocation，并在 disable/update/uninstall 或
Environment 或有效目录集合切换时停止旧进程。

默认 process/protocol limits 为 1 MiB frame、512 KiB payload、256 registrations、32 个普通和 8 个
control in-flight requests、256 KiB stderr、4096 个 / 512 KiB queued/retained Output events、10 秒
startup、30 秒 request、2 秒 cancel grace、5 秒 shutdown。独立可执行扩展默认请求 512 MiB 进程内存、
300 秒 CPU 和单进程上限。macOS 与 64 位 Windows JS 扩展分别限制 V8 堆和 ArrayBuffer 为 64 MiB，执行有超时；这不是整个进程的内存上限。restart policy 在 60 秒窗口内
最多允许 5 次，以 100 ms 起步、最高 5 秒指数退避。确切实现和修改义务见 Host crate README。

`TrustedDevelopmentLauncher` 只允许显式可信本地开发。生产第三方执行必须注入能实施所请求隔离的
launcher。macOS 与 64 位 Windows JS 使用 `ProductJavaScriptLauncher`；其他平台或独立可执行扩展缺少符合要求的 launcher 时，App Server 对外能力必须为 false。

## 6. 失败、刷新和恢复语义

### 6.1 声明式刷新

Rust 扫描以包为单位失败关闭：一个无效包产生结构化诊断且不进入目录，其他有效包仍可发布。请求
不安全、缺失、过大或旧代资源分别返回 typed error，不回退到工作区文件系统或磁盘最新内容。

Workbench 刷新采用 single-runner 队列。同一时间只有一次装载；装载期间的多个刷新请求合并为恰好
一次 follow-up refresh，所有等待者等待队列 drain。服务销毁后不再提交 in-flight 结果、启动后续刷新
或发送普通失败事件。

Manifest、配置、snippet、theme 和 debugger 解析及注册组成一条失败安全的激活序列；失败时释放
候选注册并尝试恢复上一批可用状态。提交阶段使用同步事件屏障：各领域 registry 先更新状态，全部
成功后才依次投递已缓冲事件，因此监听者查询其他 registry 时会看到同一扩展代次。同步提交失败会
丢弃候选事件并恢复上一批可用状态。旧 TextMate grammar 声明只保留为校验后的元数据，不再读取其资源或等待 grammar catalog。语法由已注册的 Tree-sitter grammar 与共享后台会话提供。

扩展 snippet 的资源读取与 UTF-8 边界属于 `AppServerExtensionService`；它通过
`IExtensionService.registerSnippetHandler` 将候选资源交给 `SnippetsService`，在提交前完成验证，
并将 snippet 更新纳入同一提交与回滚事务。`contrib/snippets/browser/snippetsFile.ts` 拥有文件解析，
`SnippetsService` 拥有当前定义，`SnippetCompletionProvider` 拥有唯一的 Workbench snippet 补全注册。
补全接受沿用 editor 的 `SuggestModel`，占位符导航与释放沿用 `SnippetController2`、`SnippetSession`。
Workbench 和 Sessions 在启动扩展装载前运行服务装配阶段，由 snippet contribution 在各自窗口注册 owner。
扩展服务发布同一次 snippet 解析得到的文件模板目录。snippet contribution 的「从模板新建文件」命令读取该目录，
按所选模板的正文和语言创建未命名文件。
snippet owner 更换后，下一次刷新会重新交付资源，即使扩展快照没有变化；装载期间更换 owner
会丢弃旧 owner 的候选提交，并由刷新队列装载到最新 owner。资源读取或 UTF-8 解码失败发生在
领域提交之前，保留上一批可用的片段与补全注册。

### 6.2 可执行调用与故障恢复

启动和每次 invocation 都持有 live authority lease。caller cancellation 与 absolute UTC deadline 会发送
独立 control request；cancel grace 内没有 terminal response 时返回 unknown outcome，终止旧进程并进入
recovery。不能把 timeout 映射为“未执行”。connection 断开时 App Server 必须取消该 connection 拥有的
invocation，防止后台结果泄漏或孤儿 lease。

调用通过 `extensionHost/invoke/start` 分配 connection-owned ID，再以 `extensionHost/invoke/read`
读取状态。结果保存后，后端只向发起连接发送 `extensionHost/invoke/completed`；客户端收到通知后读取
terminal result，不按固定间隔轮询。客户端先订阅，再 start；若通知早于 start response，客户端立即
读取一次以覆盖该竞态，其余调用在完成通知后读取。terminal read 或显式 discard 释放结果；等待通知
期间的取消、deadline 与断连仍按同一调用归属清理，通知不携带结果副本。

Host exit、invalid protocol 或 unknown outcome 会清空旧 registration，终止 process tree，并在 authority
仍有效且 restart budget 未耗尽时重新 Initialize/Activate。空闲 crash 由 App Server health loop 调用
`reconcile()` 检测；Runtime core 不自带后台 poller。进入 crash loop 后只发布 terminal failure，不无限
重启。客户端 snapshot 和 registration replace 必须是整批原子操作，不能让旧/new incarnation provider
混用。

## 7. 宿主与 Provider bridge 的限制

JavaScript 的 `window.createOutputChannel` 支持 languageId 和 `{ log: true }` 重载、hide、
LogLevel、分级日志和记录级别变更事件。Output 的记录控制通过绑定 incarnation 的 `outputEvents`
回调通知扩展；频道内容仍由原有 Output owner 管理。

Node 模块加载由真实 Node 负责。当前不支持跨重启 invocation 恢复或多个扩展共享一个 Host process。
来源签名、撤权 feed 和平台制品选择由来源与包管理 authority 负责，不属于 Host RPC v1 的职责。
完整 test tree、任意 Webview/UI contribution、任意 App Server method registration 和扩展直接
filesystem/network access 也不属于 v1 provider bridge；授权 Node 包自身的用户级 IO 见第 0.6 节。

## 8. 按现有扩展需求演进

### 现有能力与待复核需求

新增能力遵循 [SDK 能力开放原则](#sdk-能力开放原则)，先定位具体扩展的实际阻碍，再将所需最小能力及验证范围转入根 [`TODO.md`](../TODO.md)。未开放的 API、语言绑定差异和上游接口清单不构成默认实施队列。当前支持范围由第 0.6、3、4、7 节维护；实施优先级由用户影响、权限或生命周期风险和依赖决定。

普通 TS 作者的 Academy 接线仍需完善。桌面版 F5 支持[本地开发窗口和 Node 源码调试](#当前开发入口)。`.ashx` 工具仍按根 TODO 暂停。PDF 的查看、批注与 AI 阅读需求归 [PDF Viewer 方案](../extensions/pdf-viewer/docs/pdf-content.md)，仓库外开发链仅在实际维护受阻时复核。

### 仓库外开发链的边界与证据

[SDK 导出工具](../build/builtin/extensionSdk.ts) 当前只生成 Academy 项目；[开发宿主](../crates/external-ext/examples/editor_dev.rs) 启动时请求 `editor.client.v1`。PDF Viewer 与 Reference Manager 注册的是 `editor.resource.v1`，不能据此宣称资源编辑器的独立开发流程已闭合。

已有客户端构建验证中，两包在仓库内通过 [compileEditorClient](../build/builtin/editorClients.ts) 构建；仓库外临时副本因源码的仓库相对导入被拒绝，报 `Editor client dependency escapes its package`。临时改用已有 `ash:editor/*` 后，PDF Viewer 构建成功，Reference Manager 仍因 `workbench/services/extensions/browser/extensionEditor.js` 不在[公开模块／类型清单](../build/builtin/editorClientApi.ts)中而被拒绝。该结果只覆盖客户端构建，未覆盖独立 Rust build、开发宿主和产品 UI。

确需仓库外维护时，复用已有公开导入、SDK 声明和构建 helper；先确认 Reference Manager 能否用包内函数类型表达需求，不能把整个内部模块加入白名单。验证需覆盖仓库外类型检查／构建、真实资源扩展进程的 describe、中文标签、修改重载、摘要不匹配拒绝、取消和退出释放。描述、摘要校验、包准入与生命周期继续由原 owner 负责。

## 9. 长期不变量

- TS/JS 扩展按第 0.1 节分配运行时职责，Rust 能力扩展使用独立程序；共享后端目标不依赖独立 Node。宿主支持范围以 Ash API 契约和实际验证为准，不承诺 VS Code/Node 兼容。实现语言、后台存活或跨客户端复用不决定能力必须进入核心。
- 核心拥有通用机制和最终授权；可选 Provider 拥有具体业务与会话，App/TUI 按需消费。产品预装不改变扩展身份、权限或可停用边界。
- 各扩展宿主使用明确的授权与隔离契约；产品内部认证、Electron 主进程、DOM、通用 IPC 和完整后端连接不向扩展开放。
- 静态扩展资源读取绑定精确目录代次；刷新不能使旧描述读取到新 bytes。
- 内置静态产品包不能被可变 profile 包以同 ID 静默覆盖。
- 安装、启用或 manifest validation 都不等于操作授权。身份由宿主绑定，每次操作检查当前权限和范围。
- 取消不代表副作用撤销；超时或断线后的写入结果必须保留明确结果或结果不确定语义。
- 请求、响应和 registration 绑定扩展、声明的状态 scope、调用客户端、激活代次与当前运行实例；共享 Provider 不因 UI 请求而复制状态，恢复不重用旧身份或授权。
- Workbench 消费领域类型，transport DTO 留在 adapter；各 contribution 由自己的领域 registry 拥有。
- Extension Host 服务注册和 MainThread Terminal bridge 消费 `workbench/services/terminal` 的 profile/resolver 与浏览器实例契约；服务层不导入 Terminal contribution 或具体 xterm 实现。原 Terminal contribution 注册并实现服务，resolver、窗口实例和 Rust/扩展 PTY 的生命周期继续由现有 owner 管理。
- 终端 Profile 的规范声明为 `contributes.terminal.profiles`；旧 `terminalProfiles` 只在边界归一化，同时声明两者拒绝。Profile／Link 支持 capability ceiling 内的动态注册和撤回。自供 PTY 使用同一宿主资源表中的独立 `terminalPty` 注册，要求既有 `terminalProfileProvider` 能力；工厂撤回不关闭已发出的资源，撤权或原运行实例退出才统一退休。内部资源结果必须带 `registrationId`；工厂拒绝 PTY IO，缺失资源身份的旧结果也拒绝。现有生产者是随产品打包并同步更新的宿主适配器，未提供旧工厂 IO 的兼容入口。
- Profile 创建结果在原调用会话内保留交接租约，首次匹配 owner、扩展、activation／incarnation、registration 和 PTY 的资源 IO 成功派发后接管。Discard、TTL、连接退出与前端拒绝结果均回收未接管资源；读取结果不可重放，接管后取消旧调用不能关闭正在使用的终端。清理只针对原进程 fence，不把迟到 close 重放到重启后的进程。
- 扩展业务、核心机制与客户端交互各有唯一 owner。服务商认证和 API 可以由 TS/JS 或 Rust 扩展提供，秘密存储和最终授权仍由核心服务管理。
- 包完整性、声明式资源可读和代码可执行分别检查；共享产品 UI 不合并这些授权。

## 10. 实现证据与验证

按受影响的 owner 选择检查，以下入口用于定位已有回归覆盖。新增能力还须通过真实扩展包或独立 Rust 程序，验证第 0 节的权限、取消和生命周期行为；测试文件存在、类型检查通过或共享 API 实现均不能代替当次运行结果。

2026-10-30 在 Windows x64 按代码与测试收口文档扩展及共享宿主：Academy、引用库、模块准入和文档协作 10 文件 94 项，以及 PDF pane／批注 4 文件 13 项通过；覆盖共享模型与工作副本、版本冲突、保存／恢复、组合输入、撤权／取消、远端协作 adapter、可访问视图、DOCX 标准部件与 codec。Academy、Reference Manager、PDF Viewer 的真实 SDK 进程各 1 项通过，精确制品授权／禁用持久化 7 项及注册表 HTTPS／信任绑定 3 项通过。Reference Manager 首次失败是夹具使用 `u64::MAX` 截止时间，被 Windows SDK 正确拒绝；两个资源扩展夹具改为 60 秒的有限截止时间后，`just verify ash-reference-manager` 和 `just verify ash-pdf-viewer` 均通过 check、测试及 all-target warnings。Academy profile 的首次准备命令失败保留于 `.build/todo-code-audit-document-host.log`；独立构建及原文件 4 项复验随后通过，没有据此推断首次构建的根因。

并行合入 `d31d150749` 后，首次完整 `tsconfig.test.json` 编译因 Quick Access 与 Terminal 两处夹具缺少 `ISearchService.registerSearchResultProvider` 失败，日志为 `.build/todo-code-audit-voice-document-final.log`。按相同编译选项、隔离增量缓存并限定本轮 20 个测试根后，文档与语音合计 167 项全部通过；配置和结果为 `.build/todo-code-audit-voice-document.tsconfig.json`、`.build/todo-code-audit-voice-document-scoped.log`。随后补齐两处夹具接口并明确拒绝范围外的 provider 注册，完整测试编译已恢复通过。提交前另有 7 文件 282 项定向回归通过：Chat 的旧 split-button 选择器按共享组件更新后，174 项复验通过，其余 6 文件 108 项复用通过结果；自动化代码 3,086 文件类型检查也通过。日志为 `.build/todo-commit-validation.log`、`.build/todo-commit-chat-retest.log` 与 `.build/todo-commit-automation-check.log`。Rust 进程／授权／信任结果分别见 `.build/todo-code-audit-{academy-runtime,reference-runtime-verify,pdf-runtime-verify,editor-admission-policy,editor-registry-trust}.log`。

原文档扩展／共享宿主待办按本轮代码验收口径消项。上述结果没有新增签名分发包的完整安装、真实 Electron 多窗口／远端、物理输入法／屏幕阅读器或 Word 应用内往返证据；这些环境和目标应用的覆盖边界继续由各扩展文档注明。TS 作者迁移、Agent 结构化编辑领域入口和 Academy 的产品装配收敛仍是独立未完成工作。

| 验证范围                            | 入口与证据边界                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS 作者类型与共享 JS 宿主           | [Node 进程契约](../resources/extension-host/node.test.mjs)、[仓库外 SDK 安装／严格编译](../build/builtin/typescriptSdk.test.ts)、[浏览器打包](../build/builtin/extensions.test.ts)；打包模块执行不等于独立 Worker 或完整 UI 验收                                                                            |
| TS 命令调用 Rust 文件服务           | [App Server 窗口测试](../crates/app-server/src/server/extension_host_window_tests.rs)中的 `ash_sdk_commands_use_rust_workspace_grants_and_retire_on_cancellation_and_disable`；覆盖真实 Node Host、目录授权、越界拒绝、取消与停用                                                                           |
| 静态目录、进程监管与 Workbench 注册 | [Host crate](../crates/external-ext/README.md) 与 [Workbench 接入](../src/ash/workbench/services/extensions/README.md)中的检查入口；不代替第三方系统隔离验收                                                                                                                                                |
| 普通状态与私有 Secrets              | [SQLite 状态测试](../crates/state/src/extension_state_tests.rs)、[多实例状态](../crates/app-server/src/server/extension_host_storage_tests.rs)、[私有 Secrets](../crates/app-server/src/server/extension_host_secrets_tests.rs)；覆盖持久化、隔离、配额及撤权后的旧实例拒绝，加密重开使用注入的内存 keyring |
| 可选 Rust/V8 宿主                   | [真实 V8 进程测试](../crates/external-js-ext/tests/host.rs)；配置写入、UTF-16 文本编辑、状态和 Secrets 分别验证，不从 Node 结果推断 V8 覆盖                                                                                                                                                                 |
| 独立 Rust 作者程序                  | [Rust SDK](../sdk/rust/README.md) 与 [独立开发流程](../sdk/docs/development.md)；SDK 导出、构建和进程诊断不代表完整 TS 作者体验或资源编辑器开发链完成                                                                                                                                                       |
| Desktop 安装与双窗口生命周期        | [Extensions smoke 场景](../test/smoke/areas/chat/extensions.spec.ts)；覆盖安装／精确授权、配置落盘与重载、状态／秘密共享和恢复、撤权取消及卸载                                                                                                                                                              |

共享 Node 宿主与 TS SDK 的定向入口：

```sh
node --test resources/extension-host/node.test.mjs
node --test build/builtin/typescriptSdk.test.ts
```

已有 macOS arm64 验证覆盖上述配置写入、V8 文本编辑、单 key 状态与 Secrets，以及真实 Code／Agents 双窗口的恢复与撤权。Desktop 存储场景在隔离 profile 显式使用私有文件模式，默认加密重开由真实 Node 后端测试配合内存 keyring 覆盖。[开发窗口桌面测试](../test/smoke/areas/windows/extension-development.spec.ts) 单独覆盖创建本地包、启动开发窗口、保存后重载、JS/TS 断点、入口 Source Map、长暂停后单步、局部变量和临时配置清理。这些证据不覆盖 Windows／Linux、Remote／TUI、真实系统 keyring 或完整第三方分发流程。新增结果应说明实际平台、入口与未覆盖范围，不在本文累积批次流水。

## Git 内置能力与构建

[`extensions/git`](../extensions/git/README.md) 是独立 Rust 编辑器扩展，发布为
`ash-git-extension`，每个窗口拥有独立 activation。扩展拥有 Git 命令、SCM provider、历史、
quick diff、忽略规则装饰、blame、timeline 和差异策略；manifest 拥有菜单、设置元数据与中英文消息。
Git 设置均有运行时消费者；安装版本支持由[共享 Git 契约](../crates/git/README.md#git-版本要求)统一决定。共享 `ash-git` 与 App Server `GitRuntime` / `GitService`
继续拥有基础执行、目录授权、仓库事实、状态版本、历史游标、监听和自动 fetch；Agent、Turn
事务与 TUI 直接复用这些机制。

扩展使用公共 Rust SDK 的 SCM、command、terminal 与 Client/Services 契约。通用 TS 桥拥有
编辑器、working copy、UI 和配置服务，依据内置包来源及能力 grant 路由调用。凭据服务只在后端
授予内置 Git 消费端，复用已有 Rust GitHub 认证 Provider；令牌不经过 Renderer RPC。GitHub
PR/Issue 业务由独立的 [`github`](../extensions/github/README.md) Rust 扩展提供。`git.getRepositoryContexts` 与 `git.executeRepositoryCommand`
保留为可选消费者命令，核心不导入 Git 扩展实现。

后台发现和合并后的 SCM 发布不等待 UI 确认；命令重新读取目录级策略。草稿版本、HEAD、
精确提交对象、编辑器版本与 activation 身份绑定操作，退役会取消回调、辅助进程和贡献。
Git 自动获取仍持久化到共享配置 owner，旧用户配置经版本检查写入并回读确认后迁移。
`ash.scm` 使用已接入的Ash Provider契约，没有旧兼容对象或通用后端请求入口。
Git 状态的 `historyChangeSilent` 随最后一次 `historyRevision` 保留，仅由共享后台自动 fetch 设置；扩展快照原样传递，前端历史事件映射为 `silent`。扩展的 `historyOperationRevision` 记录主动同步类操作的完成，即使状态发布合并或没有新提交也不会丢失。主动历史更新和手动刷新回到图表顶部，浏览旧历史时的静默更新保留视口并显示更新提示。

[`build/builtin`](../build/builtin) 打包 manifest、消息与资源，Cargo/Bazel 构建独立 Git
可执行文件，后端包布局与签名包含它。Rust 源码、Cargo 输入和旧 TS 实现不进入资源包。
禁用扩展会撤销该窗口的命令、SCM、终端环境和注释；通用编辑器、其他 SCM Provider、
共享 Rust Git 与 Agent/TUI 保持各自生命周期。
