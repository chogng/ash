# 产品更新

> 状态：Target architecture 与当前实现差距。本文拥有 Desktop 与 CLI/TUI的更新责任边界、共享契约、
> 安装交接和演进顺序；产品线定义见 [Products and hosts](architecture.md#products-and-hosts)，配置系统见
> [`config.md`](config.md)。

## 结论

Desktop 与 CLI/TUI 共用更新领域，安装与重启由各自宿主负责。长期结构固定为：

1. 发布系统提供同一种签名描述、版本通道和不可变产物；
2. 共享 Rust 更新领域负责检查、下载、签名与摘要校验、调度和状态；
3. 每个产品宿主负责自己的安装格式、进程退出、版本切换和重启；
4. 每个 UI 只编辑本产品策略，并展示共享领域产生的类型化状态。

更新单位是**已发布的产品安装包**，不是实现它的语言。Electron Desktop 的 Renderer、Electron Main、
随包 Rust App Server 和 update host 共用一个产品版本与发布身份，必须作为一个安装包一起更新；
打包时校验 TS 包与 Rust 后端的版本、协议和二进制身份。单独替换随包后端会使已安装产品失去这项保证。
`ash code` 是独立产品线，选择和安装自己的完整包，可以与 Electron Desktop 处于不同版本。Remote runtime 按连接兼容性独立安装，见下文“App Server 与 Remote 边界”。

```mermaid
flowchart TD
    Release["签名发布源\nlatest / stable"] --> Core["ash-product-update\n版本 · 签名 · 下载 · 校验 · 状态"]
    Core --> ElectronHost["Electron update host"]
    Core --> CliHost["ash CLI host"]
    ElectronHost --> ElectronInstall["Electron Desktop 安装与重启"]
    CliHost --> CliInstall["Ash Code 版本目录与启动入口"]
    ElectronUI["Electron Renderer UI"] -. "策略 / 状态 / 操作" .-> ElectronHost
    Tui["TUI"] -. "策略 / 状态 / 操作" .-> CliHost
```

这里的共享更新领域是产品发布能力，不是 Session、Thread、Turn 或 Remote 执行能力。它可以作为
Rust library 被产品宿主组合，也可以通过一个本机 update host 提供给 Electron Main；它不进入
Remote App Server，不跟随当前 Workspace 或 Environment 切换。

## 三种错误拆法

| 拆法                            | 结论   | 原因                                                                             |
| ------------------------------- | ------ | -------------------------------------------------------------------------------- |
| 两端各写完整实现                | 不采用 | 签名格式、通道语义、限流、回滚和安全修复会产生两个权威实现                       |
| App Server 统一检查、下载并安装 | 不采用 | App Server 可能连接远端或脱离外层产品存活，不拥有 Electron 和 CLI 的安装生命周期 |
| 共享检查下载，Renderer 自己安装 | 不采用 | Renderer 不能获得任意文件路径或替换产品文件的权限，Electron 安装必须留在可信宿主 |

## 分层与 owner

| 层                   | 唯一 owner                                    | 负责                                                                             | 明确不负责                             |
| -------------------- | --------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
| 发布控制面           | CI 与 Release 工作流                          | 版本、通道晋升、签名、各产品与平台产物                                           | 用户设置、进程退出、安装目录           |
| 更新领域             | 目标 `crates/product-update`                  | 描述解析、签名验证、版本比较、目标选择、有界下载、摘要校验、检查调度、状态与错误 | UI、Electron IPC、窗口、启动入口       |
| Electron update host | 目标 Rust update host + Electron Main adapter | 启动可信更新进程、接收类型化结果、调用 Desktop 安装与退出能力                    | 解析发布规则、接受 Renderer 提供的路径 |
| Ash Code 宿主        | `cli`                                         | CLI 包安装、版本目录、启动入口切换、TUI 通知                                     | 把安装副作用放进 `ash-tui`             |
| 两端 UI              | Renderer、TUI                                 | 策略编辑、进度、成功、失败、重启操作                                             | 下载、校验、路径选择、文件替换         |

crate 用来隔离共享更新能力和依赖，不代表所有产品必须使用同一个进程。CLI 可以直接组合更新领域；Electron Main 不能复制 Rust 规则，应用一个只连接本机可信子进程的窄 adapter。
该 update host 只接收类型化命令并返回类型化事件，Renderer 不接触它的进程句柄、下载路径或密钥。

## 共享领域契约

[`ash-product-update`](../crates/product-update/src/lib.rs) 先核验签名的发布身份、产品和目标，
暂存时检查声明大小和摘要。安装方显式启用 `archives` 才能限量解压 tar 或 ZIP，
并检查路径、重复条目和文件类型。签名只供发布工具使用。[更新助手](../crates/product-update/src/bin/ash_update_host.rs) 的打包名称为 `ash-update-host`。

### 发布描述

签名 payload 至少包含：

| 字段             | 含义                                                                      |
| ---------------- | ------------------------------------------------------------------------- |
| schema version   | 描述格式版本                                                              |
| product          | `ash-desktop` 或 `ash-code`；App Server runtime 独立使用 `ash-app-server` |
| channel          | `latest` 或 `stable`                                                      |
| version          | 语义版本                                                                  |
| release identity | 不可变发布身份，防止指针换包                                              |
| target           | 操作系统、CPU 和 ABI                                                      |
| package format   | 该产品宿主支持的安装格式                                                  |
| size             | 下载与磁盘预算                                                            |
| SHA-256          | 完整产物摘要                                                              |

外层 envelope 只包含原始 payload 和签名。签名工具、发布工作流和运行时验证必须消费同一组 Rust
类型与 canonical encoding，不能分别维护结构相似的 DTO。`stable` 是签名指针，只能由显式晋升
工作流更新；它不是按发布时间猜出的“较旧版本”。

### 更新状态机

共享状态机固定为：

```text
Idle
  → Checking
  → Current | Available
  → Downloading
  → Verified
  → ReadyToInstall
  → Installing
  → RestartRequired | Completed

任一步骤 → Failed
```

每次状态变化携带 product、channel、当前版本、目标版本、attempt identity 和时间。新的 attempt
使旧下载与旧完成事件失效；取消必须停止下载或安装准备，不能只让 UI 丢弃 Promise。自动检查失败
保留最后一次成功状态，同时单独记录本次失败证据。

### 安全不变量

- 私钥只存在于发布 secret store；构建、包内容、命令参数和日志不能包含私钥。
- 安装包只携带公钥；公钥轮换必须由旧钥匙签名的版本完成信任交接。
- 先验证签名，再相信版本、URL、文件名、大小和摘要。
- 下载使用大小上限和临时文件；完整验证前不能进入可执行版本目录。
- UI 只能传 product action 或 opaque identity，不能传任意路径、URL、公钥或摘要。
- `stable` 与 `latest` 分别保存检查时间，切换通道不能复用另一个通道的缓存。
- 自动更新和手动更新都拒绝降级；回滚是显式选择已验证历史版本的独立操作。
- 发布产物不可覆盖；只有 `stable` 指针允许在通过签名验证的晋升操作中更新。

### 系统签名、公证与更新签名

这三件事解决的是不同问题，不能互相代替：

| 检查                     | 用户机器相信什么                                      | 实现位置                                  |
| ------------------------ | ----------------------------------------------------- | ----------------------------------------- |
| macOS / Windows 系统签名 | “这个可执行文件确实由 Ash 发布，且签名证书有效”       | `build/lib/signing.py`                    |
| macOS 公证               | “Apple 已扫描并接受这个最终发布包”                    | `build/darwin/notarize.py`                |
| Ed25519 更新描述签名     | “更新器拿到的版本、通道、下载地址和 SHA-256 没被替换” | `ash-product-update` 与 `ash-update-sign` |

发布顺序固定为：构建可执行文件 → 组包 → 系统签名并验证所有可执行文件 → 重算包内摘要与
`buildId` → 生成最终安装包或压缩包 → macOS 公证或 Windows 安装包签名 → 为最终产物生成
Ed25519 更新描述 → 发布。签过名后再改一个字节，后面的摘要和签名都必须重做。

macOS 默认使用 ad hoc 签名，不提交 Apple 公证。配置 `ASH_MACOS_SIGNING_IDENTITY` 后，发布使用
Developer ID Application 证书、Hardened Runtime 和安全时间戳，并提交最终压缩包公证。Desktop
在公证后将票据附到 `.app`，验证票据后重新压缩。通过浏览器下载 ad hoc 包时，首次打开可能需要在
macOS 的「隐私与安全性」中手动允许。Windows 使用代码签名
证书、SHA-256 文件摘要和 RFC 3161 时间戳。GitHub Release 使用 Azure Artifact Signing 与 OIDC，
Windows 代码签名私钥不进入 GitHub secret，也不落到 runner 文件系统；本地或自管 runner 仍可让
`system_signing.py` 按证书指纹使用已经安装在用户证书库中的证书。

三个产品共用下列发布凭据，产品代码和安装包都不能读取它们：

| GitHub 配置                       | 类型                              | 用途                                    |
| --------------------------------- | --------------------------------- | --------------------------------------- |
| `ASH_MACOS_SIGNING_IDENTITY`      | repository variable               | Developer ID 证书名称                   |
| `ASH_MACOS_CERTIFICATE_P12`       | secret                            | base64 编码的 Developer ID 证书与私钥   |
| `ASH_MACOS_CERTIFICATE_PASSWORD`  | secret                            | P12 密码                                |
| `ASH_MACOS_NOTARY_KEY_P8`         | secret                            | base64 编码的 App Store Connect API key |
| `ASH_MACOS_NOTARY_KEY_ID`         | secret                            | API key ID                              |
| `ASH_MACOS_NOTARY_ISSUER`         | secret                            | API issuer ID                           |
| `ASH_AZURE_CLIENT_ID`             | repository variable               | 与 GitHub OIDC 绑定的 Entra 应用 ID     |
| `ASH_AZURE_TENANT_ID`             | repository variable               | Entra tenant ID                         |
| `ASH_AZURE_SUBSCRIPTION_ID`       | repository variable               | Artifact Signing 所在订阅               |
| `ASH_WINDOWS_SIGNING_ENDPOINT`    | repository variable               | Artifact Signing 区域 endpoint          |
| `ASH_WINDOWS_SIGNING_ACCOUNT`     | repository variable               | Artifact Signing account 名称           |
| `ASH_WINDOWS_CERTIFICATE_PROFILE` | repository variable               | 发布证书 profile 名称                   |
| `ASH_WINDOWS_SIGNING_THUMBPRINT`  | 本地/自管 runner 环境变量         | 已安装证书的指纹；GitHub Release 不使用 |
| `ASH_WINDOWS_TIMESTAMP_URL`       | 本地/自管 runner 环境变量，可省略 | RFC 3161 服务；省略时使用 DigiCert      |
| `ASH_UPDATE_PUBLIC_KEY`           | repository variable               | 随产品分发的 Ed25519 公钥               |
| `ASH_UPDATE_SIGNING_KEY`          | secret                            | 只在发布工作流使用的 Ed25519 私钥种子   |

Windows 签名和 Ed25519 更新凭据缺失时，Release 工作流停止。macOS 配置 Developer ID 后也必须
提供配套证书与公证凭据。证书到期后，带可信时间戳的旧版本仍可验证。新版本必须换用续期后的证书。
Ed25519 密钥与系统证书分别轮换，不能
把 P12/PFX 私钥当成更新描述私钥。

## 三端安装边界

### Electron Desktop

Renderer 中的领域 service 只暴露策略、状态、检查、安装和重启意图。Electron Main 启动本机 update
host，并通过私有 typed channel 接收已经验证的产物身份；Main 只把该身份交给 Electron Desktop
安装 adapter，并协调窗口关闭与重启。

TS 的 `platform/update` 定义服务契约、设置和 Electron adapter，`workbench/services/update` 注册桌面服务，
`workbench/contrib/update` 提供菜单和状态展示。Rust 的 `crates/product-update` 拥有发布描述校验、
版本选择及下载文件的大小与摘要校验。这里按职责分开代码，更新时仍替换同一个 Electron Desktop 安装包。
`update.policy` 存在本机 UI profile：`latest` 或 `stable` 每天自动检查，`never` 停止自动检查；
手动检查在 `never` 下仍使用 `latest`。Remote workspace 不改变此策略。

应用级 `network.meteredConnection` 同样保存在本机 `settings.json`：`auto` 使用浏览器明确的
`saveData` 或 `metered` 信号，`on` 始终视为计费网络，`off` 始终视为非计费网络。网速不参与判断。
Renderer 上报初始观察及其变化，`platform/meteredConnection` 的 Main 服务统一解释配置并广播有效状态。
`checkAutomatically()` 等待初始状态，在计费网络下跳过检查且不占用每日冷却期；自动检查启动后，
恢复非计费状态会触发重试。手动检查和下载不受此策略限制。浏览器没有明确计费信号时，
用户可以用 `on` 覆盖；这里没有直接读取操作系统的计费网络设置。

禁止以下调用链：

```text
Renderer → arbitrary URL/path → Electron Main → open/replace
```

允许的调用链是：

```text
Renderer action
  → typed Main IPC
  → local update host command
  → verified update identity
  → Main-owned Desktop installer
  → typed progress/result
  → Renderer presentation
```

Main 不解析签名描述，不保存更新业务状态；update host 不拥有 BrowserWindow、Workbench reload 或
Electron 生命周期。

### Ash Code

CLI host 直接组合共享更新领域。`ash-tui` 的 Config 只保存并展示一个三态策略：

```toml
[tui]
autoUpdate = "latest" # latest | stable | never
```

CLI 使用版本目录和稳定启动入口切换完整包；当前进程继续使用启动时的版本，新版本在下次启动生效。
当前选中版本的 CLI 在首次连接本地 App Server 前核对随包 `buildId` 与后台程序摘要，必要时结束旧代并启动新包；
仍在运行的旧 CLI 不切回旧包。远端连接不改变本地 daemon 代际。
更新成功与失败通过类型化 notice 进入 TUI 已有提示区域，不能向备用屏幕直接写 stderr。

`never` 只关闭自动检查，不禁止用户显式执行手动更新。手动更新仍执行完整签名与摘要校验。

## 启动公告

`AnnouncementDocument` 读取[纯文本公告](../announcement_tip.toml)。公告不能触发更新或安装。
每个 `[[announcements]]` 必须指定 `target_app` 和按语言组织的 `content`。
`version_requirement` 使用语义版本范围，预发布版本须显式包含。
`from_date` 和 `to_date` 为 UTC 日期，含起日、不含止日。`target_oses` 接受 `macos`、`linux`、`windows`。
最后一条匹配的公告生效，缺少当前语言时隐藏。发布时应提供 `en`、`ja`、`zh-CN`、`fr`。

文件须为最多 64 KiB 的 UTF-8 TOML。未知字段、无效筛选条件、空正文、单语言超过 1024 字符或换行以外的终端控制符
都会使整份文档失效。请求只允许 HTTPS 或回环 HTTP，超时两秒，不跟随重定向。

## 设置与状态

Desktop 与 CLI/TUI 共享 `UpdatePolicy` 的语义和值，但不共享一份可写用户配置：

| 产品             | 用户设置位置                     | 作用域                   |
| ---------------- | -------------------------------- | ------------------------ |
| Electron Desktop | 注册到 profile `settings.json`   | 本机 Electron UI profile |
| Ash Code         | profile `config.toml` 的 `[tui]` | 本机 CLI/TUI profile     |

连接 Remote workspace 不改变本机更新策略。组织将来可以提供只读的强制策略层，但不能让两个 UI
相互改写设置。发布 URL、公钥、产品身份和平台目标属于可信包配置，不属于用户设置。

检查时间、下载进度、失败原因、已准备版本和重启要求是可重建运行状态，保存在对应产品安装根或
状态存储中，不写回 `settings.json` 或 `[tui]`。

## App Server 与 Remote 边界

产品更新不是 Agent 业务 API，不加入普通 Session/Thread App Server connection。原因是：

- Electron 和 CLI 更新的是本机外层产品，不是当前 Environment；
- TUI 连接 Remote App Server 时仍应更新本机 CLI，不能更新远端 `ash-remote-server`；
- app-server daemon 的存活时间可能长于窗口，不能自行决定关闭和替换产品；
- Renderer connection、Remote connection 和产品安装身份不是同一个生命周期。

Remote runtime 的下载、兼容握手、安装与回滚继续由 `ash-remote-connections` 拥有。它可以复用签名
描述与摘要验证 primitive，但不与本机产品更新共享 selected version、检查时间或安装目录。

## 当前状态

“已有代码”不代表共享架构已经完成。当前 Ash Code 和 `zui` 仍各自拥有下载与调度代码，这些逻辑
需要继续迁到共享领域，不能被 Electron 复制为第三套实现。

## 验证要求

### 共享领域

- 正确签名、错误签名、错误公钥、错误 product/channel/target 和重放旧版本；
- 下载大小、摘要、文件名、路径逃逸、截断和取消；
- `latest`、显式晋升的 `stable`、`never`、独立检查缓存和不降级；
- 并发检查、进程中断、staging 恢复、状态持久化和公钥轮换。

### 产品宿主

- Electron：Renderer 无路径权限、Main/update host 关闭顺序、安装器失败、窗口退出与重启；
- Ash Code：真实 PTY 配置持久化、当前会话不中断、下次启动选中新版本；
- Remote：连接远端时只更新本机产品，Remote runtime 继续走独立兼容与安装流程。

### 发布系统

- 五个平台目标完整，版本与 tag 一致，产物不可覆盖。
- macOS 可执行文件通过 `codesign --verify --strict`。Developer ID 构建通过公证，Desktop 产物还须通过 `stapler validate`。
- Windows 每个 Ash 可执行文件和最终安装器通过 `signtool verify /pa /all /v`，且签名包含
  SHA-256 RFC 3161 时间戳；
- 私钥缺失或公私钥不匹配时停止发布；
- 签名 payload 与运行时 decoder 使用同一 schema fixture；
- `stable` 只能由显式晋升工作流改变，并且不能成为 GitHub Latest release。
