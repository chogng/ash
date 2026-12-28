# Core Plugins 架构

> 类型：canonical 跨仓架构文档。
> 当前状态：`ash-core-plugins` 通过具名 provider 聚合来源，现有 registry adapter 消费
> HTTPS/TUF 静态分发；旧 JSONL compatibility adapter、独立 Core Plugins 进程和 Desktop packaging 已删除。
> App Server package RPC、Web/Electron Extensions 页面及 `/skills`、`/lsp` 领域入口已接通。Skill、MCP、CLI、Connector、Theme、Language、
> Localization
> 和可选 executable Editor Extension 都从同一个 ExtensionPackageManager artifact/installation 入口进入各自领域；
> 旧 Plugin/Language 专用远端分发与安装链路均已删除。
> 客户端的连接与关闭流程见 [App Server 客户端](../../docs/app-server/client.md)。

## CLI 插件

Manager 从同一份已验签的目标元数据中读取 `marketplaceCli` 和目录清单，将列出的插件可执行入口识别为 `cli`。
每个入口必须位于 `cli/` 下，并明确声明 `node` 或 `direct`。CLI 可与 Skill 一起安装，独立于 MCP 和语言服务器。
客户端可按 `capabilityKind: "cli"` 搜索。获取能力后，RPC 只返回运行时和受租约约束的资源引用。
安装和获取资源都不执行命令。Playwright CLI 的配套 Skill 通过宿主现有终端执行命令，沿用该终端的权限和审批流程。

## 快速理解

目标扩展包括使用 `@ash/sdk` / `ash.*` 的 TS/JS 包与独立 Rust 程序中的能力包，通过 Ash 开放来源接入。ExtensionPackageManager 继续统一拥有包安装、完整性、来源授权与租约，能力 runtime 按有效授权注册 Provider，App/TUI 按需消费，不建立第二套包生命周期。现有 executable sidecar、统一 Host RPC 与 Node/V8 adapter 复用同一 Ash API。旧兼容 facade、Open VSX 下载和 VSIX 运行入口已删除；历史 marker/API metadata 只允许识别、停用和卸载。Rust SDK 与产品 launcher 已被认证和 Remote Provider 复用，通用第三方 Rust 安装、隔离与其余业务拆分尚未完成，见 [扩展架构与编辑器接入](../../docs/editor-extensions.md#0-确定的产品方向)。

Extensions 的总类、能力类型与 Marketplace 层级由[扩展产品层级](../../docs/editor-extensions.md#extensions-的产品层级)维护；远端 registry 是包来源。`ash-core-plugins` 聚合内置、远端和本地来源，
远端签名 registry 只是其中一个 adapter；它们不是 client/server 进程对，也不通过 JSONL 相连。

| 组件                        | 位置                                                                    | 职责                                                            |
| --------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------- |
| Ash 签名分发                | GitHub Pages（地址由产品服务配置提供）                                  | catalog、publisher、签名、撤销、TUF metadata 和 package targets |
| Extensions registry adapter | `crates/core-plugins/src/registry.rs`                                   | HTTPS/TUF、远端发现和 verified download 的私有适配              |
| Core Plugins                | `crates/core-plugins`                                                   | Plugin 来源聚合、安装、authority、lease 和 opaque resource      |
| Plugin archive verification | `crates/plugin-archive-verification`                                    | 解压前校验压缩包签名，按来源和身份缓存公钥                      |
| Plugin materialization      | `crates/plugin-materialization`                                         | 清单读取、快照、解包、摘要复核与不可变存储                      |
| Plugin definitions          | `crates/plugin`                                                         | 包身份、清单与路径契约                                          |
| App Server                  | `crates/app-server`                                                     | 稳定 RPC、connection-owned lease 和 error mapping               |
| capability consumers        | Skill/MCP/Connector/Theme/Language/Localization/Editor Extension 各领域 | enable/grant、认证、配置、激活、执行、停用                      |

Ash 产品层依赖 Core Plugins，不依赖 registry 的远端存储形式。当前静态分发没有远程业务服务器，
因此这些实现细节由 `ash-core-plugins::registry` 封装。App Server、Renderer 和 capability runtime 都看不到
catalog manifest、TUF role、ZIP、target URL、cache path 或 extracted path。

## 端到端链路

```mermaid
flowchart LR
    UI["Extensions UI / domain service"] --> RPC["App Server extensions/* RPC"]

    subgraph Ash["Ash process"]
        RPC --> Manager["Core Plugins"]
        Manager --> Providers["ExtensionSources：按来源精确路由"]
        Providers --> Client["ExtensionsRemoteClient / 自有 provider"]
        Manager --> Store["ash-plugin-materialization / immutable files"]
        Manager --> State["profile-local installation records"]
        Manager --> Lease["capability leases + opaque resources"]
        RPC --> Runtime["Skill / MCP / Connector / Extension / Language runtimes"]
    end

    Client -->|"HTTPS"| Pages["Remote Extensions static distribution"]

    subgraph Remote["Extensions repository / GitHub Pages"]
        Pages --> TUF["TUF metadata + revocations"]
        Pages --> Catalog["signed catalog"]
        Pages --> Targets["immutable package targets"]
    end

    Lease -->|"ActivationSpec"| Runtime
```

真实请求链是：

```text
Renderer
→ App Server Plugin RPC
→ ash-core-plugins
→ ash-core-plugins::registry
→ HTTPS/TUF Extensions
→ ash-plugin-archive-verification / detached signature when present
→ verified opaque payload
→ ash-plugin-materialization / immutable artifact
→ ExtensionPackageManager / installation record
→ InstalledPackage / CapabilityRef
```

没有 `extensions-manager` 子进程，没有 Extensions 仓库的 Rust path dependency，也没有 Desktop
携带的 compatibility adapter。

## 内部接口

Ash 内部有两个刻意分开的接口。

### Core Plugins 使用的 package 接口

`ExtensionPackageService` 由 `ExtensionPackageManager` 实现：

```text
search / get / download
install / update / uninstall / listInstalled
acquireCapability / releaseCapability / openResource
```

这些方法服务 Plugin 安装与 capability 消费，不是独立的产品领域。`ArtifactHandle`、
`CapabilityRef`、`ResourceRef` 和 lease 都是 opaque identity，不是路径或 URL。

### 自动更新策略

`ExtensionPackageManager` 在 profile 的 `extensions-manager/manager-state.json` 中保存更新策略和独立 revision。默认自动检查开启、自动安装关闭；开启自动安装必须同时开启检查。App Server 的 profile watcher 只创建一个定时任务，启动一分钟后开始检查，此后按小时检查；关闭 watcher 时停止调度和后续包操作。多个目录或窗口共用该策略与任务。

检查只处理非产品托管的 registry 安装，从已配置的签名来源查找更高的稳定版本；同版本、降级和预发布版本不自动安装。暂停或不可用的来源按包报告失败，其他包继续检查。自动安装复用现有 `update` 和租约流程，不赋予新版本执行授权；内置产品包随 Ash 更新。检查结果只保存在运行时，重启后重新获取。

产品通过 `extensions/updates/read`、`extensions/updates/setPolicy` 和 `extensions/updates/check` 读取、按 revision 修改和手动检查。修改策略与手动检查沿用扩展源配置的连接权限，读取结果携带 `canManage`；支持这些接口的后端声明 `extensionUpdates` contract v1。设置页在“功能 → 扩展”展示该状态，并复用扩展源管理和推荐通知恢复命令。

### 远端注册表接口

`ExtensionSource` 由来源实现，`ExtensionSources` 负责注册、聚合发现和精确路由：

```text
search / get / download
```

`download` 返回 `ExtensionPackagePayload`。该对象只允许 `ExtensionPackageManager` 把已经验证的内容复制到一个空的
staging directory；没有 source-path getter。远端 Extensions 不拥有 install、update、
uninstall、lease 或 activation API，因为这些都是本地状态。

## 所有权

通用 Extensions 基础设施和模板不得硬编码仓库 owner、个人命名空间或产品身份；publisher
身份来自仓库配置。产品专属 manifest 只属于可选 consumer adapter，Extensions 校验与发布不得
要求任何消费产品的源码树或发行状态。

| 能力                                  | Remote Extensions | Registry adapter | Core Plugins | 产品 runtime |
| ------------------------------------- | ----------------- | ---------------- | ------------ | ------------ |
| catalog、publisher、版本发布          | ✅                | consume          | ❌           | ❌           |
| TUF、revocation、target download      | 发布              | ✅ verify        | ❌           | ❌           |
| remote cache / temporary extraction   | ❌                | ✅ private       | ❌           | ❌           |
| local artifact store / digest recheck | ❌                | handoff          | ✅           | ❌           |
| install/update/uninstall/list         | ❌                | ❌               | ✅           | ❌           |
| capability ref / lease / resource     | ❌                | ❌               | ✅           | consume      |
| permission/authentication             | ❌                | ❌               | ❌           | ✅           |
| activation/execution/deactivation     | ❌                | ❌               | ❌           | ✅           |

Extensions package lifecycle：

```text
Available → Verified download → Installed → PendingRemoval/Removed
```

Capability lifecycle：

```text
Installed → Acquired → Authorized → Activated → Deactivated → Released
```

`install()` 不授权、不登录、不启动进程。`acquireCapability()` 只返回 lease 和 path-free
`ActivationSpec`，也不等于激活。

## 一个包入口，多个领域消费方

Package 是下载、安装、更新和卸载单位；capability 才是领域发现与激活单位。`packageType=plugin`
只是一个可同时携带 Connector、MCP、Skill 与 executable 的集成 bundle，不是第二个安装器、第二个
Extensions 或必须常驻的 Plugin runtime。

产品入口采用统一包管理与领域使用页面，具体命令及接入状态见
[`Slash Commands`](../../docs/slash-commands.md#extensions-与领域管理入口)。所有入口复用同一
ExtensionPackageManager；领域页面不另建安装记录、更新策略或下载链路。

远端包搜索读取已验证 catalog 的包信息、capability ID 和语言声明（ID、名称、别名、扩展名）。
因此按 `jsonc`、`typescriptreact` 或服务器 ID 查找时，可以发现包含该能力的包；搜索不授予能力，也
不把静态语言资源当作服务器。`packageType` 筛选整个包的 family；`capabilityKind` 筛选包携带的能力，包括 Plugin bundle；
`languageId` 只匹配明确绑定 executable 的语言，三个筛选条件同时生效。

| Extensions capability                            | Ash consumer                                                 | 进入方式                                                                                                                           | Core Plugins 不拥有                         |
| ------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `skill`                                          | `ash-skills-extension` / Skill catalog                       | verified exact Skill root                                                                                                          | 选择、完整 `SKILL.md` 加载与执行            |
| `mcp`                                            | MCP composition                                              | HTTPS 或 package-relative stdio transport；调用持有 capability lease                                                               | OAuth、审批、Tool policy                    |
| `connector`                                      | Connector authority                                          | 绑定同 digest 内 exact MCP，credential 由 Connector domain 注入                                                                    | 登录、SecretStore、连接状态                 |
| Theme package 的 `asset`                         | `ash-external-ext::packages` → Workbench Theme               | 规范化为 Theme capability，主题清单交给 TS Theme loader 解析，后端只校验包身份与资源                                               | Theme 选择与应用                            |
| Language package 的 `asset` + `executable`       | `ash-external-ext::packages` + `LspServerProviders`          | editor assets 与 LSP route 分别消费同一安装                                                                                        | 文档路由、LSP lifecycle                     |
| Editor package 的 `asset` + 可选 `executable`    | Extension catalog / Editor Extension source → Host           | 仅 `editor` family 的 `editor/` asset 映射为既有 `editorExtension` capability；可信 executable 的客户端准入另需 exact digest grant | manifest 解释、执行授权、renderer factory   |
| `localization`                                   | `platform/languagePacks` → `workbench/services/localization` | 读取静态 locale catalog，按 locale 和 catalog contract 应用；选择与 lookup 保持在 client/window                                    | 文案提取、产品 bundle 设计与 UI 重建        |
| `executable` + 可选 `ash/editor-extensions.json` | Editor Extension source/admission → Host                     | Ash consumer sidecar 绑定 exact executable；admission generation/lease 与 ExtensionPackageManager lease 同时成立                   | enable/grant、目录执行 capability、进程隔离 |

Editor family 在市场扩展中使用 `packageType: "editor"`，恰好一个 `asset` 指向 `editor/`，
可附带显式 `runtime` 的 executable。`editor/package.json` 是该 family 的公开标准扩展资产格式，
远端 registry 原样归档和签名其中的扩展字段与自有运行声明，不解析 Ash 的运行时协议。
Ash 的可选 `editor/ash/editor-extensions.json` sidecar 由本地 product adapter 解释；既有包根
`ash/editor-extensions.json` 只保留已有包兼容。

根目录的 `plugin.json` 使用 [Agent Plugins 1.1.0](https://agent-plugins.org/specification)。`name` 是可移植名称，`displayName` 是可选显示名。作者名和发布来源不授予市场身份。市场按登记信息生成签名索引，已发布旧版保留原始文件和下载地址。

`mcp.json` 的 `mcpServers` 按服务 ID 声明传输配置。远程服务使用 `streamable-http` 和 HTTPS 地址。本地 `stdio` 服务使用包内启动命令，`args`、`env` 的值和 `cwd` 支持 `${PLUGIN_ROOT}` 和 `${PLUGIN_DATA}`。数据目录按安装身份隔离，升级时保留。文件和网络限制见[本地 MCP 的运行边界](../../docs/plugins.md#本地-mcp-的运行边界)。

Ash 为 `auth: "oauth"` 的远程服务生成独立的连接器和凭据槽，凭据只绑定对应的连接器和服务。无需认证的独立服务默认没有连接器，绑定本地应用时可显式声明 `connector`。官方 GitHub 插件的 `auth: "github"` 仅说明原生 API，宿主控制账号权限。

需要 Ash 专有能力时，插件在 `extensions["io.github.chogng.ash"]` 中保存包标识、展示设置、权限和 `servers`。Ash 按服务 ID 匹配 `mcp.json` 中的传输配置。远程地址、命令和参数只出现在传输配置中。Ash 从远程端点提取网络主机，从本地 stdio 命令提取包内可执行文件路径，生成待批准的权限请求。市场展示字段不能授予这些权限。

没有 sidecar 的 executable 可以继续被 Language 等其他 consumer 使用；
有 sidecar 但没有产品 admission grant 时也不会执行。`ash-editor-extension-host` 只消费已经规范化并
授权的 deployment，不解析 Extensions 或 Plugin manifest。

内置内容不需要伪装成已下载 package：它保留 `BuiltIn` provenance，但进入相同的 Skill、声明式
Extension、Language 等领域校验和注册路径。来源统一的是 consumer contract，不是把 product-shipped
bytes 复制进 ExtensionPackageManager store。

`Extension` catalog 是 Ash 对 `package.json` 静态 editor assets 的声明式 consumer contract，
与远端 `editor` package family 的名称和安装生命周期分开。Theme 与 Language family 先由各自
portable adapter 规范化，再进入该 contract；只有明确的 `editor` family 会将其 `editor/` asset
映射为 `editorExtension`，不能把任意通用 `asset` 自动识别为 Extension。已退休来源的安装记录不进入动态目录、租约或执行准入。
可信 Editor 包的 native runtime 与 renderer client 仍走 product proof + exact admission + Host，
同一完整包 digest 绑定唯一 descriptor 与 runtime；禁用或撤销时保留文档路由声明并移除执行准入。
TS/JS 宿主必须独立校验运行和操作授权，不能从声明式 catalog 可读或旧 executable grant 推导新权限。

官方 MCP Registry 是上游发现源，不是 Ash 的安装信任根。Extensions publisher 将选中的
Registry record 转换成固定版本 package，经审核后写入 signed catalog；Ash 只安装经过 TUF 与
digest 验证的 Extensions target。catalog 中可选的 `upstream` 字段保留精确 Registry record 和
repository 链接用于展示与审计，但不会让 Renderer 绕过 Core Plugins 直接下载或执行上游内容。

### MCP 权限审核

发布工具从已校验的传输配置生成 `marketplaceMcpPermissions`，按服务 ID 保存网络主机或包内进程路径。本地命令额外声明的网络主机和工作区访问也进入审核列表。签名目标只记录主机名，带查询参数的地址仍可在安装前核对主机。

Ash 在安装前展示权限，并在准备运行时依赖前核对下载包和签名记录。自动更新遇到新主机、新进程路径、新工作区访问或缺失的 MCP 权限信息时，保留当前版本，等待用户确认更新。权限声明本身无法限制子进程的网络访问。

### MCP 详情卡片

市场签名目标的可选字段 `marketplaceMcpPreviews` 按 MCP 能力 ID 提供本地化名称、说明、工具名称和关联连接器。发布工具从服务定义生成 `hosting` 和 `mcp_url`。本地进程使用 `local`，远程服务使用 `<服务 ID>_hosted`。没有可公开的 HTTPS 地址时，`mcp_url` 为 `null`。

注册表校验后通过 `extensions/get` 的 `capabilities[].mcpPreview` 返回展示数据，保留兼容字段 `mcpUrl` 和 `apiUrl`。每个服务只显示一个地址，远程服务优先展示 MCP 地址，原生或本地服务展示公开 API 地址。地址仅供展示和复制，不授予网络权限，也不决定认证方式。客户端按来源、包、版本和摘要匹配安装记录。独立服务单独展示，已绑定服务归入连接器。预览不启动服务，也不授予工具权限。运行时就绪后以实际工具目录为准。

### 本地 MCP 的 Python 和 Node.js 环境

插件源清单按服务填写 `runtime` 运行时锁与 `tools` 原始工具名。打包后保留在对应的 `servers` 条目中。Ash 仍能读取旧包中的 `mcp_runtimes` 和 `mcpRuntimes`。App Server 通过
`with_mcp_interpreters` 提供当前配置下已验证的解释器、版本和租约。
安装或更新时，Core Plugins 检查解释器版本和锁定的直接、间接依赖。
省略 `runtime.dependencySource` 或设为 `registry` 时，缺少的 wheel 和 npm 压缩包
分别从 `files.pythonhosted.org` 和 `registry.npmjs.org` 下载。
下载不跟随重定向。校验 SHA-256 后，归档按摘要缓存在配置目录的
`extensions-manager/mcp-runtimes/` 下。

设为 `bundled` 时，安装、更新和重启都只读取已验证插件中的
`mcp-dependencies/<sha256>.whl` 或 `mcp-dependencies/<sha256>.tgz`。
宿主按当前平台选择归档，逐个检查摘要并使用相同的解包限制。缺少归档或摘要不匹配会失败，
不会读取下载缓存或访问公共仓库。离线安装仍需要宿主提供受管解释器和可信的插件分发渠道。
所有入口准备成功后才提交安装状态。

每个入口使用独立的临时目录。Python 用受管解释器创建不含 pip 的虚拟环境。
Node.js 使用包的私有副本和独立的 `node_modules`，支持扁平的依赖树。
准备环境时不运行插件、不构建源码，也不执行安装脚本。启动时重新取得解释器租约，
重启后仅使用已校验的本地归档重建环境。解释器停用或缓存损坏时，该入口停止提供服务，
不会改用系统解释器。卸载后，最后一个持有环境的服务释放时清理临时目录，保留可复用的归档。
安装本身不授予工具调用权限。未声明 `runtime` 的入口沿用原有的启动方式。

## 插件标识与 provider

共享 `PluginId`、`ExtensionSourceId` 和 `PluginPackageId` 由 `ash-utils-plugins` 定义与校验；
来源 adapter 负责包格式映射，Manager 负责安装和授权状态。

| 值                  | 格式与用途                                                                 |
| ------------------- | -------------------------------------------------------------------------- |
| `PluginId`          | `name@source`，用于发现、查询、安装和更新；名称不要求发布者前缀            |
| `ExtensionSourceId` | host 配置中的唯一来源名，绑定一个 provider                                 |
| `PluginPackageId`   | 现有 `plugin.json` 包格式中的 `publisher/name`；仅该包格式和对应消费方使用 |
| `PackageRef.id`     | 对外返回完整 `PluginId`；客户端原样传回，版本和摘要使用独立字段            |

通用 ID 校验只约束非空、长度和安全字符。插件名允许 ASCII 字母、数字、`_`、`-` 与分隔非空名称段的
`.`；来源名不允许 `.`。禁止路径分隔符、空白和额外的 `@`。字段私有，构造和反序列化使用同一校验。
每段最多 128 字节，完整 ID 最多 160 字节，为各领域的贡献标识留出空间。

现有 TUF registry 在 provider 内将 `publisher/name` 映射为 `publisher.name`，因此完整 ID 可以是
`ash.commit@ash`。转换不修改已签名 manifest、包内容或摘要，也不要求其他 provider 使用
发布者前缀。发布者白名单、签名、撤销和内容校验仍由对应来源负责。

`ExtensionSource` 只提供发现、详情和经过来源校验的 `ExtensionPackagePayload`。payload 保留私有来源资源，
只能复制到 Manager 提供的空 staging 目录。Manager 重新核验摘要和文件统计，统一拥有安装、lease 和
资源读取；接入 provider 不等于安装、授权或执行插件。宿主通过 `AppServerOptions::with_plugin_providers`
注入自有实现，产品配置中的 `extensionSources` 列表则创建多个独立的 HTTPS/TUF provider。

注册时拒绝重复来源名。聚合搜索按完整 ID、版本排序，再应用全局数量限制；任一来源失败时返回错误。
get/install/update 只访问 ID 指定的来源，并核对返回的名称和精确版本。未配置来源、缺少来源名或返回身份
不匹配时直接失败。同名、同版本、同摘要在两个来源中仍有不同的 installation 和 capability identity。
移除来源后，已安装包仍可列出、读取和卸载；更新需要重新配置对应来源。

旧安装状态没有来源名。首次打开时仅在配置了原来的单个来源时写入完整 ID，并重新生成安装和 capability
引用；包内容继续复用。存在旧记录且同时配置多个来源时，打开失败并要求先用原来源完成一次迁移；不会猜测
来源或改写文件。完成迁移后可以添加来源。现有独立 `plugin.json` 配置请求仍使用 `PluginPackageId`。

## 包验证与发布

[包物化](../plugin-materialization/src/lib.rs)在同一次扫描中读取本地清单并计算摘要。
源文件变化时，只在 ID 和版本不变的前提下使用新暂存目录重试。本地包使用 `ash-plugin-package-v1` 摘要域，
市场包使用 `marketplace-package-v1`。两者共用文件顺序和大小限制，发布与复用前都要复核内容。
移除时先解除无引用对象的绑定，再清理文件。

`Manager::acquire_local_source` 只锁定已验证的文件。运行时按包、能力和宿主权限版本另查启用状态与执行许可，
撤销回调后才确认策略变更。已退役的包只保留列举、停用和卸载能力。
公开源不接收账户凭据。[独立签名校验](../plugin-archive-verification/src/archive_verification.rs)
先于 ZIP 解压与缓存，[签名密钥缓存](../plugin-archive-verification/src/archive_signing_keys.rs)按来源隔离并跨目录刷新保留。

## 配置与启动

产品资源 `resources/product-services/product-services.json` 按名称分别 pin 远端 registry：
产品服务文档版本为 3，固定来源使用 `extensionSources` 列表；默认产品配置仅保留 Ash 源。旧 `openVsx` 字段由严格解析明确拒绝，不保留可选旧来源。第三方 Ash 源通过 `extensions/sources/*` 在 profile 内添加和暂停，不要求改写产品配置。

```json
{
  "schemaVersion": 3,
  "extensionSources": [{
    "name": "ash",
    "metadataBaseUrl": "https://chogng.github.io/extensions/metadata/",
    "targetsBaseUrl": "https://chogng.github.io/extensions/targets/",
    "trustedRoot": "extensions-root.json",
    "catalogRefreshIntervalSeconds": 300
  }]
}
```

固定 HTTPS 来源可通过可选的 `tlsRootCertificates` 列表引用产品配置目录内的 DER 证书文件。
显式配置后，该来源只信任这些证书根，走共享 Rust HTTP 客户端，保留证书链、有效期、主机名与 TUF 校验；
不跟随 HTTP 重定向。省略此字段保留现有系统证书传输。空列表、超过 32 个根、无效 DER、目录外路径和符号链接
都会在配置加载时被拒绝，证书内容也计入 profile authority identity。测试 HTTPS 源使用这一入口，
不改系统证书库，不写入离线缓存，也不需要发布到公开 Marketplace。

App Server 启动时：

1. `LocalProductServicesConfig` 读取 HTTPS endpoints 和 product-pinned trusted root；
2. 为每个签名 Ash 来源创建 `ExtensionsRemoteClient`，延迟访问网络，并注册到 `ExtensionSources`；
3. `ExtensionPackageManager::open(<profile>/extensions-manager, providers)` 打开唯一的本地安装状态；
4. App Server 注入 `Arc<dyn ExtensionPackageService>`；首次 Extensions 请求才访问对应来源。

产品配置不接受旧 `openVsx` 字段；它由严格字段校验明确拒绝。Open VSX client、旧编辑器来源的 VSIX 下载/解析、来源枚举与 gallery RPC 已删除。
历史安装仍保留原 `package@source` 身份，按不可变 artifact 中已有的 `ash-open-vsx.json` marker 判定为退休；不得 acquire、创建本地租约、下载、安装、启用或重新授权，仅允许列出、停用和卸载。旧 `api: vscode` 或缺省 API 只解码为退休 metadata，不是运行模式。不能将旧记录或校验和改写成 Ash 签名包或恢复历史授权。

签名 registry 的 `EditorExtensionPolicy` 执行授权契约为 6，旧版本 5 授权失效，安装与启停记录保留；本地 Plugin Node 契约仍为 2。签名 JS 包要求 `engines.ash` 并显式声明 `ashCapabilities` 白名单；缺省不授予广泛能力。`engines.vscode`、`enabledApiProposals` 与保留的产品 Remote resolver 能力均拒绝。作者模块统一为 `@ash/sdk`；包管理、能力准入和实际调用继续分别校验。

`catalogRefreshIntervalSeconds` 控制已验签目录的复用时间，允许范围为 60–86400 秒，默认 300 秒。
`ExtensionsRemoteClient` 在 `<profile>/cache/extensions/<SHA-256(extensions name)>` 保存产品来源的签名仓库。
成功联网后，获取时间标记随仓库一同发布，绑定元数据地址、资源地址和初始信任根。重启后只复用剩余时间，
从磁盘重新校验 TUF 签名、有效期、回滚、撤销和发布者策略。标记缺失、时间异常、超时或缓存校验失败时重新联网。
只有传输失败才尝试原有的离线读取，离线读取不更新磁盘标记。

Yours 先显示本地资源，再通过 `extensions/lookup` 一次提交去重后的完整 `package@source` ID。
每个来源从已验签索引按 ID 读取最新摘要，不受搜索条数限制。未匹配或来源不可用时保留本地信息。
安装版本、启用状态和操作始终由本地资源提供。

发现页普通浏览和搜索共享已验签索引。手动刷新通过 `extensions/search` 或 `extensions/searchPage`
发送 `forceRefresh: true`，分页时每个来源只在第一页强制刷新。更新确认通过 `extensions/get`
强制重新检查待更新包，下载仍独立刷新和校验。Renderer 只短暂复用无搜索词的完整列表摘要，
不缓存失败结果、分页游标或包内容。列表按能力筛选时直接使用摘要，打开详情或确认安装时再读取包信息。

Desktop 的 Skills/MCP 窗格通过 `platform/customizationMarketplace` 的公共契约发现资源。
`CustomizationMarketplaceWorkbenchService` 使用已有 `IExtensionManagementService` 的 capability
筛选与目录读取，不另存目录或安装状态；每个已启用的 Ash 签名 registry 是可独立选择的来源。
发现结果打开已有包详情页，审阅与安装仍经过包管理服务；`extensions/changed` 使发现列表重新读取
安装标签，返回已安装模式后由 Skill/MCP owner 提供运行状态。`extensions/searchPage` 按精确来源
返回总量与游标；游标绑定查询、页大小、来源和已验证目录内容，30 分钟后过期，目录变化时失效。
Renderer 的 `CustomizationMarketplaceService` 仅拥有有上限的短期分页续读状态，按来源保留缓冲结果
和失败信息，不重建目录；“加载更多”持续读取后续页，不受原先 100 条展示上限限制。
已退休来源不进入发现或租约，也不冒充其他能力来源。取消只结束窗口对目录读取的等待，不宣称停止后端读取。
`chat.customizations.marketplace.enabled` 是 TypeScript UI 的 profile 发现偏好，保存于既有
`settings.json`；它不修改后端源启停、安装、信任或权限。

Desktop 只打包 `product-services.json` 和 `extensions-root.json`，不编译、不复制、不监督任何
Core Plugins 子进程。`ash-app-server-client` 统一发现该发行资源，但产品宿主仍显式选择
是否注入：Desktop/独立 `ash-app-server`、`ash code`/TUI 和 app 的本地 authority 都注入同一
typed `LocalProductServicesConfig`；远端 app session 由远端 `ash-app-server` 注入。各客户端读取
Extensions 的方式始终是 App Server `extensions/search`（空 query 即 list）等业务 RPC，而不是读取
cache 文件。因此 PreferencesView 不拥有 cache，也不需要为 TUI/app 维护第二份列表；三个产品的
兼容连接进入同一个 profile-scoped App Server daemon，共享一份 ExtensionPackageManager、磁盘 cache 和安装状态；
各前端只维护可丢弃的展示 projection。

install/update/uninstall 成功提交后，profile broker 递增共享 generation，并向该 profile 的所有
Workspace connection 广播 `extensions/changed { instanceId, generation }`。若卸载因 live lease 延迟，
最后一个 lease 被显式释放或随客户端退出清理、真正完成删除时会再推进一次 generation 并广播。
`extensions/listInstalled`
同时返回当前 instance/generation；新连接或重连先 list 补读，在线连接把通知只当失效提示，再按需 list，不能把
通知本身当成安装状态。Desktop 已按此规则失效 Browse snapshot；Ash Code 把 Extensions/Plugin
source 变化投影为 Skill catalog 与已打开 Connector picker 的刷新。app 当前不缓存 Extensions
展示状态，可直接使用同一 typed client 方法；它尚无独立 Extensions 浏览界面。

广播不依赖某个 RPC 调用者“记得通知”。共享 profile runtime 为唯一 ExtensionPackageManager 持有一个
committed-change watcher；非共享的 standalone App Server 自己持有 watcher。同一 profile 的变更闸门保证
显式写入先完成 consumer reconcile，再发布通知，内部 Connector/MCP/Editor Extension lease 异步释放造成的
最终删除也由同一 stream 补发。broker 仍按 ExtensionPackageManager stream + generation 去重，防止重复观察推进两次对外
generation；同一 profile 也会拒绝绑定第二个 Extensions authority。

## 安全和失败语义

| 失败                                                      | 稳定结果                                | 行为                                                |
| --------------------------------------------------------- | --------------------------------------- | --------------------------------------------------- |
| package/version 不存在                                    | `packageNotFound` / `versionNotFound`   | 展示业务错误，可重新查询                            |
| trust、expiry、rollback、digest、revocation、archive 失败 | `packageUntrusted`                      | fail closed，不落盘、不激活                         |
| local artifact/state I/O 失败                             | `storageUnavailable`                    | Extensions 调用失败，不泄露路径                     |
| capability 无 path-free handoff                           | `capabilityUnsupported`                 | package 可保持 installed，不走路径 fallback         |
| installation 有 lease                                     | `installationInUse` 或 `pendingRemoval` | 等待 release 后删除                                 |
| remote 网络不可用                                         | `serviceUnavailable`                    | Extensions 功能不可用，其他 App Server 能力继续工作 |

v2 清单允许省略 `license` 标签，许可证正文随包放在根目录 `LICENSE` 中。缺少标签时，包详情中的 `license` 字符串为空。
v1 清单仍须提供标签。registry 在下载前核对刷新后的 ZIP 摘要、字节数、文件统计和独立签名，使用同一份签名记录生成安装能力。

所有远端包都要通过 TUF 校验。发布者可在 ZIP target 的 `custom.release.signing` 中附加独立签名。
缺少该字段或值为 `null` 时跳过独立验签，不请求公钥。字段存在时，`ash-plugin-archive-verification`
先核对原始 ZIP 的小写十六进制 `sha256`，再按 `key_id` 选择公钥，使用 `RSA_PKCS1_SHA256` 校验 Base64 编码的 `signature`。
格式错误或验签失败会阻止解压和安装，已安装版本保持不变。

公开来源只从配置的 `metadataBaseUrl` 下的 `ps/plugins/signing-keys` 获取发布公钥，
沿用该来源的 HTTPS 信任配置，拒绝重定向，不发送账号凭据，也不接受评估密钥。
公钥列表按服务端 `cache_ttl_seconds` 在内存中复用，未知密钥会触发一次刷新。密钥服务不可用时下载失败，可重试。

`ash-plugin-materialization` 将 ZIP 解压到新目录，按 `marketplace-package-v1` 计算内容摘要，并核对签名的文件数和总字节数。
Manager 提交安装前，存储层再次检查复制后的内容或已有 artifact。安装、升级和卸载记录写入失败时，内存状态保持不变。
并发安装相同摘要的包时，复用校验通过的同一份内容，并清理未采用的临时目录。
读取包资源时检查租约、能力标识、相对路径与大小限制。

## 当前实现与后续迁移

| 项目                                                                                       | 状态                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 远端 HTTPS/TUF catalog + verified download                                                 | ✅                                                                                                                                                                                  |
| Ash 本地 artifact/install/update/uninstall state                                           | ✅                                                                                                                                                                                  |
| immutable installation、lease、deferred removal                                            | ✅                                                                                                                                                                                  |
| App Server package RPC 与 connection cleanup                                               | ✅                                                                                                                                                                                  |
| profile-scoped single writer、`extensions/changed` fan-out 与重连 instance/generation 补读 | ✅                                                                                                                                                                                  |
| Desktop 无独立 Core Plugins binary / adapter                                               | ✅                                                                                                                                                                                  |
| Extensions Skill                                                                           | ✅ 安装后进入共享 Skill catalog；完整内容仍按需加载                                                                                                                                 |
| Extensions MCP / Connector                                                                 | ✅ HTTP/packaged stdio materialization、Connector credential binding、热重建与调用 lease                                                                                            |
| Language、Executable activation spec                                                       | ✅ opaque manifest/entrypoint resource；本地 adapter 另用 verified host handle                                                                                                      |
| Extensions Language editor assets                                                          | ✅ 进入共享 declarative Extension catalog，来源标记为 Extensions                                                                                                                    |
| Extensions Language server                                                                 | ✅ 按 signed language route 组合 `node`/`direct` provider，并在 install/update/uninstall 后热重建                                                                                   |
| Extensions Theme                                                                           | ✅ Theme activation spec + TS portable manifest parsing + validated external resources；来源标记为 Extensions                                                                       |
| Extensions Localization                                                                    | ✅ 独立 `localization` package family、静态 catalog capability、安装生命周期通知、内置 en/zh-CN、核心 Workbench shell 与 Settings locale selector；领域文案仍按 bundle/key 增量迁移 |
| Extensions executable Editor Extension                                                     | ✅ 可选产品 sidecar、独立 admission + 目录执行 capability、ExtensionPackageManager lease 与 Host deployment seam；生产 launcher 仍按 Host 文档失败关闭                              |
| Plugin bundle 语义                                                                         | ✅ `ash-core-plugins` 聚合来源、统一安装与 activation，再按 capability 分解                                                                                                         |
| 旧 Plugin distribution consumer 迁移                                                       | ✅ 专用 catalog、install/update RPC 与远端 crate 已删除                                                                                                                             |
| 旧 Language distribution consumer 迁移                                                     | ✅ 专用 crate、RPC、Desktop service 与 duplicate storage 已删除                                                                                                                     |

如果未来 Extensions 从静态 TUF 分发改成真正的 HTTPS business API，替换
`ExtensionSource` 的实现即可；ExtensionPackageManager、App Server RPC、Renderer service 和 capability
runtime contract 不应改变。

## 修改影响与验证

| 修改                              | 必须联动检查                                                                |
| --------------------------------- | --------------------------------------------------------------------------- |
| remote catalog/TUF contract       | Extensions build/verify、Ash client tests、trusted-root rollout             |
| public Plugin package DTO/service | App Server protocol/schema、frontend service、ExtensionPackageManager tests |
| artifact/install state            | digest、atomic persistence、restart、update/uninstall tests                 |
| ActivationSpec                    | 对应 runtime、permission/auth policy、无路径泄漏测试                        |
| Desktop product services          | packaging tests、trusted-root resource、App Server startup                  |

最低验证集：

```bash
just test ash-plugin
just test ash-plugin-materialization
just test ash-core-plugins
just test ash-app-server extensions
just check ash-app-server
just test-python build
```
