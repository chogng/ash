# 远程开发

> 状态：Desktop 与 `app` 都已有 SSH 单文件夹基础路径；远端由同用户、同 profile 的共享
> App Server 接收独立目录连接；`ash code` CLI 已可通过命名连接或直接 target 打开 SSH TUI，并在 managed
> runtime 缺失或 schema 不兼容时从产品绑定或显式认证 catalog 自动准备 runtime；`ash code` SSH
> TUI 与 `app` Agent 都已有 30 秒有界重连，`app` 与 Desktop Remote Terminal
> 都已有短租约恢复；Rust
> host layer 已有平台/runtime/compatibility probe、认证本地/网络 catalog、内容寻址下载缓存、不可变完整包安装和 loopback
> Tunnel primitive；app 发布包可把 catalog URL 与摘要绑定进签名 binary，Desktop 可从签名应用包
> metadata 读取本地 catalog 或网络 URL + 摘要，两者都能下载、验证并自动安装缺失或协议不兼容的 runtime；共享安装器还提供有界
> JSON Lines 进度；app 和 Desktop Main 都会按 host/Workspace 持久化已验证的 active/previous runtime；
> app 已有无凭据命名连接 CLI、Native 连接选择器与图形管理面板；从现有 Native 窗口发起连接时，
> 面板会展示有界的 runtime 准备进度，并支持启动前取消、失败保留与重试；app 也已有显式安全回滚，
> 前台 loopback Tunnel CLI 和 Remote 窗口内的 Native Tunnel 管理面板；app Native Host 与 Desktop Main Tunnel coordinator 都会在 SSH 短暂断开后于 30 秒窗口内复用同一本机端口恢复；Desktop Browser 与 Browser Automation 已通过 BrowserSession 的 SSH SOCKS5 代理访问 Remote 网络；app 已把编辑器语言请求投影到 Remote App Server；Desktop Main 已接入缺失/协议不兼容 runtime 安装协调、可信回滚重连与 Tunnel
> coordinator，并在自动 crash retry 耗尽后提供 Main-owned 手动重连。Desktop 也已通过共享 catalog
> 的本机 `ash remote connections` 边界提供命令面板
> 连接选择和图形管理；Main 负责校验新增、原子编辑/改名和删除请求，并在连接时按名称重新读取权威
> host/Workspace，再为目标创建独立 Workbench 窗口及 supervisor。需要安装或替换 runtime 时，Desktop 会在
> Workbench 打开前显示 Main-owned 准备窗口，投影校验、平台探测、上传和提交进度，并允许取消本次
> Remote 启动。正式生产发布 feed/publisher 自动化、缓存 GC、远程多根 Workspace 和跨重启 Terminal 持久化尚未实现。
> 本文是 Desktop Remote 开发行为、进程边界和演进状态的 canonical 系统文档。

runtime 内的 `ash-app-server-daemon start|restart|stop|version` 提供单行 JSON 生命周期
控制，但不自行下载或替换 runtime。它只管理当前精确 runtime 的 App Server process generation；
下载、校验、激活和回滚仍由 host-owned catalog/installer 完成。

Remote Server 的 `connect` 通过 `ash-app-server-daemon::connect_selected` 选择随包的独立
`ash-app-server`。端点只按 profile 区分，目录和窗口不再决定进程身份；重新编译同一路径的后端
会通过内容摘要识别新代次。选择另一 runtime 后端会替换整个远端 profile 进程，影响其所有连接
与 PTY，不只影响发起选择的窗口。

Desktop Remote 连接先进入本地共享 Rust 后端，由该后端持有每条连接的 OpenSSH 子进程。
Main 仍负责 runtime 准备与窗口生命周期，业务协议帧透明转发。目前 Desktop Remote 默认 Agent
请求仍在远端执行，本地 Agent 尚未接替这一入口。历史迁移和远端停写已有内部操作：保留原始事件
字节与 Session/Thread ID，持久停写后导出，再在本地原子导入；可靠的远端目录映射为 SSH 执行
目标，没有可靠目录的历史保持未绑定，恢复执行前必须显式绑定。

本地 App Server 已可以通过宿主配置的 SSH 执行环境运行 Agent 工具，审批和新 Thread 历史
留在本地，远端执行连接只处理文件与进程。配置入口见
[`ash-exec-server`](../crates/exec-server/README.md#启动与连接)。这项能力尚未替换 Desktop Remote
默认入口。历史迁移操作及调用顺序见
[`ash-remote-server`](../remote-server/runtime.md#history-ownership-transfer)；Desktop 尚未自动
调用迁移，已有用户历史未被修改。迁移完成的远端 profile 重启后只开启执行服务，不恢复旧 Agent、
Queue 或 Automation，也不接受旧 Agent 写入入口。

Desktop 的 App Server 连接已使用标准 `ISocket` 与 `IRemoteSocketFactoryService` 字节契约。
每次取得 MessagePort 都注册本次端口的 managed 句柄，重新取得端口时注销旧注册；窗口代次
仅用于状态校验。`AppServerSocketTransport` 在字节通道之上独占 JSONL 解码，Main 不读取
JSON-RPC method。写入确认来自 stdin 完成回调和背压解除，`drain()` 等待这些确认；端口
退役会拒绝在途 drain 并禁止旧句柄写入。底层继续使用现有 Rust daemon/SSH carrier 与
JSON-RPC，未切换成 VS Code 的 PersistentProtocol。Web 的鉴权 WebSocket 连接保持原有路径。

## 扩展连接入口

Remote 使用[统一后端扩展接口](editor-extensions.md#统一后端扩展接口规范)。TS/JS 作者的目标接口是 `@ash/sdk` / `ash.*`；旧 `vscode.workspace.registerRemoteAuthorityResolver` 在消费者迁移前保留现有宿主适配，注册、调用、取消和资源释放继续使用同一个 Host RPC，Rust 扩展使用 `sdk/rust`。SSH 安装、升级和 Ash Remote 公共接口按真实消费者继续建设；完整 VS Code Remote 扩展兼容已退出目标。

产品内置 `extensions/remote-ssh` 是独立 Rust 程序，通过 `context.workspace.register_connection_resolver("ssh", callback)` 返回 `SavedConnection { connection_name }`。这是已有保存连接选择行为，使用 `remoteConnectionResolver` / `resolveConnection`，与标准 endpoint resolver 的 `remoteAuthorityResolver` / `resolveAuthority` 区分。标准 JS 作者不能注册产品保留的 `ssh` 前缀。

Workbench 读取权威连接目录，展示扩展身份、主机和目录，确认后交给现有命名连接入口；Main 再核对目标，发生编辑或删除时拒绝启动。目录、凭据与 SSH carrier 继续由后端管理。解析重复前缀使整批注册失败，取消、撤权和重启使旧注册及在途结果失效，已交给 host 的新窗口有独立生命周期。

App Server 对精确产品可执行文件授予产品 authority，并交给同一个 Supervisor 启动和监管。该 Rust Provider 不需要 Node 或 V8，也不读取工作区，可以在首页激活。通用第三方 Rust 包的安装与系统隔离仍未完成。

标准 TS resolver 返回 `ResolvedAuthority(host, port, token)` 或 `ManagedResolvedAuthority(makeConnection, token)`，token 只用于其授权连接；支持限制见[宿主](../crates/external-js-ext/README.md)。安装、启用和执行授权仍是独立动作。

标准端点窗口先建立本地扩展控制连接，在本地标准扩展解析 authority 后，再通过
`IRemoteSocketFactoryService` 建立远端 App Server 连接；远端初始化成功后才启动 Workbench。
`workbench/services/extensions/electron-browser/nativeExtensionService.ts` 协调解析与重试，
`common/extensionHostManager.ts` 执行扩展调用，`platform/remote/electron-browser/remoteAuthorityResolverService.ts`
保存解析结果，`workbench/api/browser/mainThreadManagedSockets.ts` 绑定受管 socket。Main 继续只
启动本地 relay 与 SSH carrier，不解析端点协议；通用 authority 不再误走 SSH launcher。
WebSocket 使用 Ash 的鉴权 JSON frame，受管连接使用现有 JSONL 字节协议。Rust 按可信连接
owner 发起释放，避免一个窗口的重连销毁另一窗口的受管资源。
本地 `LocalProfileRuntime` 持有唯一的扩展安装、启用与授权状态，目录窗口和空远端窗口共享
这个 owner；在一个窗口安装、授权或撤销扩展后，另一个窗口的解析会读取当前状态。

canonical URI 沿同一本地扩展实例调用链执行：`ExtensionHostManager.getCanonicalURI` 调用私有标准 API 适配器
resolver 的可选回调，`NativeExtensionService` 注册 provider，平台 resolver 合并相同 URI 的查询并
缓存结果。省略回调或返回 null/undefined 保留原 URI。重连、provider 替换、扩展实例退役和窗口
关闭清除旧缓存及在途查询；Web 的对应平台实现默认保留 URI。
`workbench/services/workspaces/common/workspaceTrust.ts` 先核对同一主机的 canonical 目录身份，
当前工作区根目录按已激活目录 ID 读取 Rust 有效权限；配置中保存的授权不替代运行时权限。
canonical URI 不允许将目录授权改向其他主机或本机文件系统。
通用 Remote URI 的 authority 由 `platform/remote/common/remoteHosts.ts` 读取，不限定 resolver 前缀；
`team+` 等扩展端点的文件夹与 SSH 文件夹共用 canonical 绝对路径及权限检查。OpenSSH host alias
校验只在 SSH 身份与执行入口生效，不参与其他 provider 的资源身份解析。

`ResolvedOptions` 随端点一起发布、重连一起清除；`isTrusted=false` 限制 UI 信任视图，true 不能
替代 Rust 目录能力授权。空远端窗口先核对 canonical 远端命名空间仍指向当前主机，再使用
resolver 的信任提示；不会读取或授权文件系统根目录。兼容层的
`authenticationSessionForInitializingExtensions` 只转换成 `{ id, providerId }`，不传递 access token、
账户信息或 scopes。`workbench/services/extensions/common/remoteExtensionHost.ts` 在远端连接就绪后、
Workbench 扩展启动前读取 `extensionHostEnv`，通过既有 Rust 协议启动连接专属的扩展进程。
环境在 V8 加载模块前进入 `process.env`；字符串设置值，null 删除值。隔离宿主只提供显式环境，
不继承共享 App Server 的环境或提供其他 Node process API，也不会影响可执行文件加载器。
每次重连重新读取 resolver options；连接关闭取消调用、停止该连接的扩展进程，其他窗口继续运行。
`NativeExtensionService` 管理本地 resolver 与远端扩展的路由，进程标识包含连接代次，旧调用不能进入新宿主。
运行的包仍必须通过远端安装、启用、包授权及目录发现权限；初始化不复制或自动授权本机扩展。
认证引用保留标准契约，但账户同步扩展清单尚无 owner，本轮未实现账户初始化或自动安装。

当前还未支持递归 ExecServer、自动远端扩展宿主部署或 VS Code Server 线上协议。
通用 authority 当前启动空远端窗口，文件夹映射和端口
转发仍走既有 SSH 路径。Web 启动保留原有鉴权入口；本机入站 Tunnels 托管仍待实现。

## 快速理解

跨机器验收可以通过 Agent 的任务投递工具创建独立的目标 Session，携带当前 Thread 的 Git 快照和
来源验收上下文。收到回执后目标任务由其持久队列继续执行，发送窗口可以关闭；发送端可查询进度，
目标端可打开关联 Session 继续对话。它复用已保存的 SSH 连接和共享 App Server，契约与限制见
[跨机器任务投递](#跨机器任务投递)。

Ash Desktop 的本地共享 Rust 后端通过 OpenSSH 连接目标主机的共享 App Server，并继续使用已有的 Files、Git、
Terminal、Search 和语言协议。前端不会为每个领域复制一套 Remote provider，SSH
凭证也不会进入 Renderer。

| 用户场景                                   | 当前行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 用户需要做什么                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 打开 SSH Remote 文件夹                     | Desktop 可用 `Remote: Manage Saved SSH Hosts` 新增、编辑/改名或删除共享命名连接，再从 `Remote: Connect to Saved SSH Host` 选择；连接时 Renderer 提交名称和确认时的目标，Main 精确复核记录并新建绑定该 SSH Workspace 的 Workbench 窗口。每个窗口拥有独立 supervisor、Browser Automation、Remote context 和 Tunnel。启动后优先读取 host/Workspace 上次验证的精确 runtime；缺失或 schema 不兼容时，从签名产品包绑定的本地或网络 catalog 选择、下载、安装、重新握手并持久激活                                                                                         | 在命令面板管理 OpenSSH host alias 和绝对远端路径；也可再次启动 Desktop 并传入目标参数。准备窗口可取消下载/安装，不影响其他窗口                                                                                                                                                              |
| 用 `ash code` 打开 SSH TUI                 | CLI host 从共享命名 catalog 或直接 host/Workspace 构造 target，优先使用显式 runtime、已验证 active runtime 或远端 `ash`；managed runtime 缺失或 schema 不兼容时，从签名产品 metadata 绑定或显式 catalog+摘要选择、下载/校验、安装并重试一次。完成 executable probe 和 initialize/schema handshake 后才持久激活精确路径，并把已连接的 App Server session 交给原有 TUI                                                                                                                                                                                              | `ash remote connect --name work`，或传 `--host`/`--workspace`；开发态可传本地 catalog+SHA-256；诊断可追加 `--check` 只验证完整链路而不打开 TUI                                                                                                                                              |
| 用 `app` 打开 SSH Workspace                | Native host 可在图形管理面板新增、编辑、删除无凭据 target；从现有窗口连接时，面板监督新进程并展示检查、下载、校验、平台探测、上传、提交和失败状态。新进程仍独立读取已验证 runtime，完成 availability + initialize/schema preflight，并在需要时物化、安装和激活新一代                                                                                                                                                                                                                                                                                              | 点击底部 `Local/Remote` 打开 Native picker；等待期间关闭面板可取消，失败后可直接重试；也可使用 `app remote save/connect` 或直接传 `--remote/--workspace`；需要回退时追加 `--rollback-runtime`                                                                                               |
| 浏览、编辑、语言功能、搜索和运行终端       | 请求由远端 App Server 在受限 Workspace root 内执行；`app` 的诊断、Hover、Completion 和位置跳转使用独立 language connection，远端路径不会交给本机 LSP                                                                                                                                                                                                                                                                                                                                                                                                              | 无需配置领域专属 Remote provider                                                                                                                                                                                                                                                            |
| App Server 断线                            | `ash code` CLI host 和 `app` Agent 都在 30 秒窗口内按 250ms 到 2s 的退避重连并重读 durable Session/Thread snapshot。ash code TUI 先交还纯 durable identity，丢弃本代 pending request 与 queued action，再由 CLI 重建 SSH；app 断线期命令明确失败而不延迟回放，旧 generation 的语言请求立即失效，重连后重新同步打开的文档。`app` 与 Desktop Remote Terminal 都在 30 秒 bearer lease 内重新连接同一共享后端并 attach 原 PTY；Desktop Renderer 的终端进程适配层保管 token，实例服务只在首次续读成功后显示已恢复。Desktop 自动重试耗尽后可在原窗口发起受信 stop/start | 短暂断线无需操作；Desktop 显示 Disconnected 后可执行 `Remote: Reconnect to SSH Host`。超过 Terminal lease 或远端主机/daemon 重启后需 Relaunch 终端                                                                                                                                          |
| 回退 Desktop Remote runtime                | 命令面板的 `Remote: Roll Back Remote Runtime` 请求 Main 验证 previous runtime；验证成功并原子切换 profile 后，Main 通知 Renderer 关闭或放弃旧后端 lease，再替换 Remote backend，不会把必然失败的 attach 重试到 30 秒超时。Renderer 将这些终端标成可 Relaunch 的 error                                                                                                                                                                                                                                                                                             | 确认回滚；验证失败时现有连接和终端保持不变，成功后按需 Relaunch 原终端实例                                                                                                                                                                                                                  |
| 从 Remote 窗口打开本地文件夹               | 当前 Remote 窗口保持原 Workspace，Main 为本地文件夹打开独立窗口；目标已打开时聚焦已有窗口                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 使用普通 Open Folder 动作，无需重启产品                                                                                                                                                                                                                                                     |
| 在 Desktop Remote Browser 打开远端本机服务 | Browser 与 App Server Browser Automation 保留请求 URL；Electron Main 为 Remote BrowserSession 持有 SSH SOCKS5 代理，Chromium 的导航、DNS、子资源和 WebSocket 经该代理访问 Remote 网络                                                                                                                                                                                                                                                                                                                                                                             | 照常输入远端服务 URL；同一 BrowserSession 的页面共享代理，最后一个页面释放会话网络 owner 后关闭代理                                                                                                                                                                                         |
| 端口转发                                   | `ash-remote-host` 提供可复用的 loopback-only Tunnel 生命周期、稳定 listener gate、同端口有界恢复和 typed events；app 图形宿主和 Desktop 均使用该 Rust 生命周期实现。Desktop 的 Ports 面板经 `ITunnelService` 读取窗口的 Tunnel catalog，可新增、Stop、Stop All 并显示 Open/Recovering/Failed；Remote app 窗口可从 location picker 或可绑定命令 `workbench.action.manageRemoteTunnels` 打开管理面板；`app remote tunnel <name> --remote-port <port>` 仍提供前台 CLI                                                                                                | 图形入口可关闭面板而保留 Tunnel，再次打开可查看或 Stop；首次启动失败立即报告，CLI 需保持前台运行。readiness 只证明本地 forward，不证明远端应用协议已 ready；Debug stdio adapter 已直接在 Remote App Server 执行而不需要 Tunnel，socket/server adapter 与统一 Remote Explorer 连接树仍未接入 |
| 远程多根 Workspace                         | 尚未完成                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 等待后续独立能力                                                                                                                                                                                                                                                                            |

启动参数使用 OpenSSH 配置中的 host 名称，而不是包含密码或私钥的连接串：

```text
--remote-ssh work-server --folder /home/ash/project
```

Desktop 与其他本机产品共享的 catalog CLI 是：

```text
ash remote connections save --name work --host work-server --workspace /home/ash/project
ash remote connections list
ash remote connections get --name work
ash remote connections update --name work --new-name production --host production-server --workspace /srv/project
ash remote connections remove --name work
ash remote connect --name work
ash remote connect --host work-server --workspace /home/ash/project
# 无 TTY 的本地/CI 链路验证
ash remote connect --name work --check
# 未打包开发构建显式提供认证 catalog
ash remote connect --name work --runtime-catalog /absolute/catalog.json --runtime-catalog-sha256 <digest> --check
```

Desktop 命令面板的 `Remote: Manage Saved SSH Hosts` 使用同一组 CLI 操作新增、原子编辑/改名和删除，
`Remote: Connect to Saved SSH Host` 负责连接选择。当前 App Server supervisor 和
Trusted IPC routes 在窗口创建时绑定到一个固定 launcher，因此 Desktop 不会把本地 `workspace/switch`
冒充 authority 切换；确认连接后由同一 Main 进程创建新的窗口级启动门禁、supervisor 和 SSH launcher。
同一 Workspace 的并发打开请求会合并，已存在的目标窗口会被聚焦。

`ash remote connect` 是 `ash code` 自己的产品入口，不是 Desktop adapter。CLI host 保留 SSH
credential/process ownership；`ash-tui` 只消费已经完成 schema gate 的 `AppServerSession`。`--name`
读取与 Desktop、app 共用的无凭据 target catalog，不能再覆盖保存的 host/Workspace。没有显式
`--runtime` 时依次使用该 target 已验证的 active runtime 或远端 `ash`；握手成功才把 probe 返回的
canonical executable 激活到 profile store。若失败分类是 runtime 缺失或 schema 不兼容，CLI 才读取
运行中产品包 `ash-package.json` 的 `signedProductPackage` catalog binding，或消费命令行显式提供的
本地/HTTPS catalog+SHA-256；在本机认证 artifact、SSH 安装后重新 probe/握手一次。显式
`--runtime`、SSH transport failure 和 server rejection 都不会触发替换。`--check` 执行完全相同的
准备、共享后端 connect、握手和 clean shutdown，但不要求 stdin/stdout 是 TTY，便于开发态和 CI 验证。

`app` 的对应入口是：

```text
app --remote work-server --workspace /home/ash/project
# 或
app remote save work --host work-server --workspace /home/ash/project
app remote connect work
```

默认远端 runtime 是 `ash`，也就是 `ash code` CLI 的可执行入口；如安装路径不同，可以追加
`--runtime /opt/ash/bin/ash-remote-server`。`--ssh` 只选择本机 OpenSSH 可执行文件。两条参数都由 Native
host 解析，不能由 Renderer 提供凭据或私钥。

如远端 `ash` 不在默认 `PATH`，主进程可以通过 `ASH_REMOTE_ASH_PATH` 指定远端可执行文件；
`ASH_SSH_PATH` 可以选择本机 SSH 可执行文件。两者都只由主进程读取。

```mermaid
flowchart LR
    CLI["Desktop launch arguments"] --> WINDOWS["Workbench window registry"]
    MANAGER["Remote saved-host manager"] --> MUTATE["Main: ash remote connections save/update/remove"]
    MUTATE --> TARGETS["shared Remote connection catalog"]
    TARGETS --> PICKER
    TARGETS --> MAINCAT
    PICKER["Remote saved-host picker"] --> NAME["canonical connection name"]
    NAME --> MAINCAT["Main: ash remote connections get"]
    MAINCAT --> WINDOWS
    WINDOWS --> WS["Remote Workspace identity"]
    WS --> MAIN["per-window Electron Main context"]
    MAIN --> FETCH["local ash remote fetch-runtime"]
    FETCH --> CACHE["content-addressed local cache"]
    CACHE --> INSTALL["local ash remote install"]
    MAIN --> BOOTSTRAP["sandboxed install progress window"]
    INSTALL --> OBJECT["immutable packaged-node runtime"]
    OBJECT --> SSH
    MAIN --> CARRIER["per-renderer local daemon connector"]
    CARRIER --> BACKEND["shared local Rust App Server"]
    BACKEND --> SSH["OpenSSH stdio process(es)"]
    SSH --> BROKER["Remote Server connect proxy"]
    BROKER --> SERVER["shared remote profile App Server"]
    SERVER --> DOMAIN["Files / Git / Terminal / Search / LSP"]
    MAIN --> IPC["Sanitized state + generation IPC"]
    IPC --> SERVICE["IAppServerRemoteAgentService"]
    SERVICE --> UI["Remote contribution"]
    MAIN --> TUNNEL["SSH -N loopback Tunnel coordinator"]
    TUNNEL --> LOCAL["127.0.0.1:localPort"]
    PORTS["Ports / ITunnelService"] --> TUNNEL
    BROWSER["Browser / Browser Automation requested URL"] --> SESSION["Remote BrowserSession"]
    SESSION --> PROXY["Main-owned SSH SOCKS5 endpoint"]
    PROXY --> WEBVIEW["Chromium DNS / navigation / subresources"]
    ZCAT["signed-binary-bound URL + catalog digest"] --> APP["app Native Host"]
    DCAT["signed Desktop package catalog binding"] --> MAIN
    APP --> CACHE
    APP --> OBJECT
    APP --> SSH
    APP --> TUNNEL
    SERVER --> ZTERM["Remote terminal/*"]
    ZCLI["ash remote connect"] --> SSH
    ZCLI --> CACHE
    ZCLI --> OBJECT
    SSH --> ZTUI["ash code TUI session"]
```

## Desktop SSH / Tailscale 联调

先准备同一 checkout 的后端和 Desktop：

```sh
pnpm prepare:backend
pnpm build
```

在 OpenSSH 配置中保存目标 alias，`HostName` 可使用目标的 Tailscale IPv4 或 MagicDNS
名称。先用 `ssh -o BatchMode=yes <alias> 'uname -sm'` 确认同一账号的非交互连接可用。
目标机器需要与当前 Desktop schema 匹配的 Remote 包；开发时可以显式指定该包中
`bin/ash-remote-server` 的远端绝对路径：

```sh
ASH_REMOTE_ASH_PATH=/absolute/remote/package/bin/ash-remote-server \
  pnpm start --remote-ssh=<alias> --folder=/absolute/remote/workspace
```

`ASH_REMOTE_ASH_PATH` 在目标机器上解析；`ASH_SSH_PATH` 则选择本机 SSH executable。
已安装且兼容的 runtime 可以直接启动，不要求开发包绑定发布 catalog。只有 runtime 缺失或
schema 不兼容、实际进入安装流程时，Desktop 才读取并验证安装 artifact / catalog binding。
显式 runtime 保持开发者所选路径，不写入 active/previous profile。

完整窗口回归使用真实 OpenSSH、临时密钥、严格的 host-key 校验和隔离 profile：

```sh
pnpm smoketest-no-compile test/smoke/areas/windows/remote-ssh.spec.ts
ASH_TEST_SSH_ADDRESS="$(tailscale ip -4)" \
  pnpm smoketest-no-compile test/smoke/areas/windows/remote-ssh.spec.ts
```

该 macOS 测试默认从 loopback 连接独立 sshd；第二条命令把客户端入口绑定到本机 Tailscale
IPv4，不需要更改用户 SSH 配置或 authorized_keys。测试从生产 Desktop 入口打开包含空格和
中文的远端目录，验证编辑保存、搜索、PTY、Ports 转发；复用现有 Remote 验收运行不需要凭据的
确定性 Agent turn。测试主动切断 SSH 字节流，确认新连接
generation、同一个 shell PID、未保存内容和同一本机转发端口恢复。截图、trace 和连接摘要写入
`.build/desktop/playwright/test-results/`。本机 Tailscale 地址回归不代表另一台设备的跨机网络验收；
跨机联调仍使用上面的 alias 和目标机器独立构建的 runtime。

## 所有权

Ports 面板消费 [`ITunnelService`](../src/ash/platform/tunnel/common/tunnel.ts)，
Desktop 由 [`TunnelService`](../src/ash/workbench/services/tunnel/electron-browser/tunnelService.ts)
拥有隧道句柄引用、事件转换和 IPC 数据校验，通过注入的 `IMainProcessService` 访问 `remotePortForwarding` channel。
Main 根据已认证的窗口上下文选择该窗口唯一的 `SshPortForwardingService`；Renderer 不能指定窗口、SSH host 或凭据。
Rust `RemoteTunnelHost` 持有 OpenSSH 进程、就绪检测和恢复。Main 为每条转发持有本机 helper 的 stdin 租约并投影 catalog。Workspace 变化或窗口销毁时关闭租约，覆盖已就绪和仍在启动的转发。SSH 凭据由本机 OpenSSH 管理。
Web 的 [`TunnelService`](../src/ash/workbench/services/tunnel/browser/tunnelService.ts) 当前没有 Tunnel provider，枚举返回空列表，打开返回 `undefined`；两个运行环境分别在对应 Workbench 入口注册服务。
当前 Tunnel 服务提供 Ports 实际使用的枚举、打开、关闭和句柄释放接口；SSH 隧道的可选 `state`
是 Ash 扩展，用于保留恢复和失败状态。扩展 Tunnel provider、环境隧道、权限提升、可选本地端口和
隐私/协议切换尚未接入，不将它们表示成已支持的空 API。
本机入站托管由 [`IRemoteTunnelService`](../src/ash/platform/remoteTunnel/common/remoteTunnel.ts) 承接，
标准路径 `platform/remoteTunnel/{common,node,electron-browser,browser}` 分别负责公开契约、应用 helper 生命周期、桌面 IPC facade 和 Web 不托管实现。
[`remoteTunnel.contribution.ts`](../src/ash/workbench/contrib/remoteTunnel/electron-browser/remoteTunnel.contribution.ts) 提供启用、关闭、查看和复制连接说明命令。
它与出站 `ITunnelService` 使用不同的 `remoteTunnel` / `remotePortForwarding` channel。

托管使用自有 SSH 中继，在命令面板选择 OpenSSH alias；密钥和 known-hosts 由 OpenSSH 配置/agent 管理，不经过 renderer。
应用从发起窗口的已认证上下文取得当前单一本地目录；renderer 不能指定目录、backend binary 或转发地址。
内部 `ash-remote-host` helper 由 Rust `remote-host` crate 持有，取得现有共享 App Server 的 Web launch lease，
通过 OpenSSH private ControlMaster 和 `-O forward -R 127.0.0.1:0:127.0.0.1:PORT` 请求中继端口。
只有 Web listener 和 SSH 端口分配均成功，标准服务才发布 `connected`；启动失败清理全部子进程，断线发布 `disconnected`，再次启用会建立新租约。

使用前在两台设备配置相同的 SSH alias，并确认密钥认证和反向转发权限。中继的 sshd 应配置
`AllowTcpForwarding yes` 和 `GatewayPorts no`（或保留请求的 `127.0.0.1` 绑定的 `clientspecified`）；
可用 `PermitListen` 限制回环监听。托管不会部署或管理中继，也不使用 Microsoft Dev Tunnels。
在命令面板执行 **Remote Tunnels: Turn On Remote Tunnel Access**，输入中继 alias，复制连接说明。
另一台设备按说明启动 SSH 本地转发并打开 Browser Workbench 地址。客户端必须保留说明中的本地端口，
才能符合 Web listener 的精确 Host/Origin 校验；本地端口被占用时 OpenSSH 会失败，需要释放端口后重试。
URL 票据只存在 fragment，需与 SSH 访问权限一同使用；票据只能兑换一次，后续同一浏览器会话可以刷新，
新设备需要再次启用以签发新票据。托管期间所有窗口观察同一状态，窗口刷新不会停止访问；显式关闭或应用退出
先终止反向 SSH listener，再关闭 Web lease，撤销该会话及连接。启动中关闭也会取消后端资源取得。
当前实现随应用运行，不支持 `asService` 系统服务安装或账户同步；Web 端只消费托管会话，不创建进程。
此入口开放所选工作区；客户端切换到另一个目录产生的新 Web listener 尚未纳入同一反向转发。

| 层                                       | 负责                                                                                                                                                                                                                                                                                                | 不负责                                                                                                                               |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 远端 Remote Server / App Server          | 按用户 profile 共享进程；每条连接独立授权目录，运行文件、Git、PTY、搜索、索引、语言服务和扩展；PTY lease 与过期回收。选择新的 runtime 后端更换整个 profile 代次                                                                                                                                     | Desktop/app 状态栏和本机 SSH 凭证                                                                                                    |
| Desktop 本地共享 Rust 后端               | 校验连接的 SSH host、可选目录和精确 runtime，持有每条连接的 SSH 子进程；健康检查与远端可用性分离，连接关闭只释放对应 carrier                                                                                                                                                                        | text model、dirty buffer、窗口 UI                                                                                                    |
| Electron Main / app 产品宿主             | Desktop 启动本地 connector 并透明转发；app 继续持有自身 SSH 连接。各自负责 runtime 准备与窗口连接生命周期；Desktop 消费签名产品包 catalog binding                                                                                                                                                   | 编辑器展示状态、Desktop Terminal token；SSH 凭据不进入 Renderer                                                                      |
| Desktop Renderer 终端进程适配层          | 宿主直接选择完整 SSH 进程适配器；复用 Renderer protocol client，保存并旋转 Remote Terminal lease、按连接代次 attach 原 PTY，转换原始输出字节与前端退出码                                                                                                                                            | SSH 凭据、连接建立、后端进程与屏幕网格                                                                                               |
| `ash code` CLI host                      | `ash remote connect` 的 target 解析、OpenSSH child、产品包 catalog binding 选择、managed runtime 自动准备、schema gate、profile activation、TUI session composition，以及运行中 transport loss 的 30 秒精确 runtime 重连                                                                            | TUI transport ownership、远端凭据存储、替换显式 `--runtime`、回放不确定请求、把 runtime/schema/server rejection 当作可重试 transport |
| Electron Main named-connection adapter   | 通过本机 `ash remote connections list/get/save/update/remove` 消费共享 Rust catalog；管理时严格校验无凭据 name/host/Workspace，连接时只接受 Renderer 选择的规范名称并重新读取记录，再请求窗口 registry 打开或聚焦目标                                                                               | SSH 凭据、任意 SSH options、Renderer 直接读写 catalog 文件                                                                           |
| Electron Main Remote runtime coordinator | 通过本机 `ash remote profile` 读取/激活共享 profile；探测远端 target，从签名产品 binding 选择本地 catalog 或调用 `ash remote fetch-runtime`；只对 runtime 缺失或 typed schema mismatch 安装，消费下载/安装结构化进度、复核精确路径并重新握手；显式回滚先验证 previous，再替换 App Server connection | 发布频道/签名策略、Renderer 文件路径、静默降级                                                                                       |
| Electron Main 安装准备窗口               | 每个 Remote 窗口启动门禁持有自己的安装 operation、`AbortSignal` 和无凭据状态；独立 sandboxed Renderer 只能读取 host/phase、订阅变化或请求取消。关闭/取消只终止该窗口的本机安装命令，完成后仍等待精确 runtime 复核再打开 Workbench                                                                   | artifact 路径、SSH option、凭据、安装决策或普通 Workbench IPC                                                                        |
| Desktop Workbench 窗口 registry          | 合并同一 Workspace 的并发打开；为每个不同目标建立独立 Workspace context、supervisor、Browser Automation、IPC 与 Remote context；保存多个窗口的位置并按最近活动顺序聚焦                                                                                                                              | 跨窗口共享 supervisor、把 Remote authority 热切换进已有窗口                                                                          |
| Electron Main Remote 窗口上下文          | `RemoteWindowMainContext` 将一个窗口的 Agent、命名连接、Tunnel、手动重连、回滚路由和状态事件绑定到同一个 `AppServerSupervisor` 与 Workspace context；重连和回滚共用串行恢复门；Workspace 变化时关闭该窗口的全部 Tunnel，窗口销毁时再释放监听器和 Tunnel coordinator                                 | 创建应用窗口、在多个窗口之间共享 supervisor、保存 SSH 凭据                                                                           |
| Electron Main Remote Tunnel coordinator  | 根据当前窗口的 SSH authority 启动 `ash-remote-host forward`，持有窗口/Workspace 租约与 catalog 投影；Rust 监督 `ssh -N`、loopback 绑定和同端口恢复                                                                                                                                                  | 公开监听、反向转发或领域协议                                                                                                         |
| Electron Main Remote Browser adapter     | 识别当前窗口的 Remote authority；BrowserSession 持有 SSH SOCKS5 代理，Chromium 负责 DNS、导航和子资源请求；代理失效时关闭现有网络连接，最后一个页面释放网络 owner 后关闭代理                                                                                                                        | Browser DOM、通用导航策略、SSH child、非 loopback 公网 URL 或任意子资源代理                                                          |
| app Native Tunnel host                   | 从当前 Remote 窗口复用 host 与 OpenSSH executable；通过 `ash-remote-host` 后台监督 `ssh -N`、自动本地端口和同端口有界恢复，自己负责 `WorkbenchEvent`、可访问管理状态、Stop 和窗口级销毁                                                                                                             | Local 窗口任意选择 host、公开监听、反向转发、凭据输入或 Remote Server endpoint discovery                                             |
| `platform/remote`                        | Remote URI、authority、原生连接元数据和 IPC 契约                                                                                                                                                                                                                                                    | 各领域业务状态                                                                                                                       |
| `workbench/services/remote`              | 后端状态的只读 Workbench 投影                                                                                                                                                                                                                                                                       | 启动 SSH 或决定重连                                                                                                                  |
| `workbench/contrib/remote`               | 状态栏、saved-host 选择/管理 Quick Pick 和 Remote 恢复协调                                                                                                                                                                                                                                          | 连接事实源、catalog 文件解析或 SSH 启动                                                                                              |

### SSH 目标与转发进程

[`RemoteProfile`](../crates/remote/src/lib.rs) 将一个 SSH 目标与一个运行时引用绑定。主机仅接受 OpenSSH 别名，
拒绝用户名、口令、Shell 语法及控制字符。目录须是绝对 POSIX、Windows 盘符或 UNC 路径。
Windows 分隔符规范化为 `/`，POSIX 路径中的反斜杠按字面保留。平台区分 Apple Silicon macOS，
以及 aarch64、x86_64 上的 Linux GNU、musl 和 Windows MSVC。无效引用在启动进程前返回 `RemoteAddressError`。
校验通过不保证网络可达或程序已安装。凭据与 SSH 配置由连接时的本机 OpenSSH 管理。

Desktop 通过 `ash-remote-host forward <host> <remote-port> <ssh-executable>` 为每条转发启动本机助手。
[`RemoteTunnelHost`](../crates/remote-host/src/lib.rs) 在有限窗口内退避重连，保留本机回环端口，
通过 JSON Lines 输出状态。关闭 stdin 后助手停止 OpenSSH，等工作线程退出再结束。
转发独立于 App Server 会话。目标解析与生命周期分别运行 `cargo test -p ash-remote` 和 `cargo test -p ash-remote-host` 验证。

## Workspace 与安全边界

Remote 单文件夹使用 `ash-remote://ssh+<host>/<absolute-path>` 作为资源身份。`host` 只能是没有
凭证的 OpenSSH 配置名称；路径必须是 canonical POSIX、Windows 盘符或 UNC 绝对路径。Renderer 只把 Workspace 内资源
转换成 root-relative App Server 请求，远端 App Server 再执行 canonical root confinement。路径按
POSIX 字符原样保留，反斜杠仍是合法文件名字符。Windows 路径统一保存为正斜杠、盘符大写；
URI 使用 `/C:/...` 表示盘符路径，解码后恢复 `C:/...`。

SSH launcher 使用 `BatchMode=yes`，不会在后台窗口等待密码输入。用户、端口、代理跳转、主机密钥
和私钥选择都由 OpenSSH 配置及 ssh-agent 管理。本机进程环境只提供给受信任的 SSH 客户端；发往
远端的显式环境当前只有 `ASH_WORKSPACE_ROOT`。

## 当前执行流程

1. `WorkspacesMainService` 解析 Desktop 的 `--remote-ssh`/`--folder`。图形管理入口把严格限定为
   name/host/Workspace 的记录交给 Main；Main 校验后调用本机 `ash remote connections save/update/remove`，
   共享 Rust catalog 继续拥有 lease、完整文档校验和原子写入。连接入口让 Renderer 从 Main
   返回的无凭据记录中选择规范连接名；Main 随后调用本机 `ash remote connections get --name`，由共享
   Rust `RemoteConnectionCatalog` 在 advisory lease 下重新读取并验证 host/Workspace，然后以精确
   `--remote-ssh`/`--folder` 身份请求窗口 registry 打开新 Workbench；若同一目标正在打开则等待同一
   operation，若已经打开则聚焦已有窗口。`app` Native Host 解析 `--remote`/`--workspace`，或
   直接从 `remote/targets.json` 解析命名连接。远端路径在这里是目标身份，不会被当成本机路径访问。
   `ash code` 的 `remote connect` 同样从该 catalog 解析 `--name`，或接受互斥的直接
   `--host`/`--workspace`；CLI 而非 TUI 拥有后续 SSH transport。managed runtime 缺失或 schema
   不兼容时，CLI 从产品包 metadata 或显式参数取得认证 catalog，复用共享 downloader/installer
   准备精确 runtime，并只重试一次；任何失败都不会提前改写 active profile。
2. Workspace 被序列化成受校验的 `ash-remote` URI。
3. `RemoteAppServerProcessLauncher.validate()` 先验证本地共享 daemon carrier，再通过本机 `ash remote profile get` 读取该 target 的
   active exact runtime，没有记录时才探测 `ash`。若缺失，Main 先用本机打包的 `ash remote probe`
   探测目标，再读取签名应用包 `ash-package.json` 中唯一的 Remote catalog binding。本地 binding
   直接验证包内 catalog；网络 binding 则调用 `ash remote fetch-runtime --progress json-lines`，用
   签名包认证的 HTTPS URL + catalog SHA-256 将目标 artifact 原子物化进内容寻址缓存。随后 Main 调用
   `ash remote install --progress json-lines`；安装器再次探测目标、在本机验证
   完整包，再经 SSH 上传、远端复核并提交摘要目录。Main 对返回的精确路径重新 probe 后才执行
   本地 `ash-app-server-daemon connect`。carrier 将 host、可选远端目录和精确 runtime 放入连接
   prelude；共享 Rust 后端创建 SSH，运行远端 `<exact-runtime> connect`。Remote Server 通过随包
   独立 `ash-app-server` 连接或启动同用户、同 profile 的共享后端，再把 SSH stdio 代理到该连接。
   `ash code` host 仍将已发现的 packaged product-services manifest 显式交给通用 Remote Server。
   若 initialize 返回 typed schema mismatch，Supervisor 给
   Remote launcher 一次不消耗普通 crash retry budget 的受信安装恢复机会；transport、server identity 和
   其他初始化失败不会触发安装。initialize/schema 成功后，Main 才调用 `ash remote profile activate`
   原子保存 resolved path。Desktop 只有在进入安装恢复时才创建独立准备窗口；Main 把安装操作与
   canonical host、结构化 phase 和取消信号绑定，下载和上传分别投影字节进度。Renderer 不能提交 URL、host、路径或
   SSH 参数。用户取消或关闭窗口会终止本机 `ash remote install`，远端脚本收到输入结束后由 trap
   清理 staging/lease；Desktop 不会打开 Workbench。安装报告 complete 后窗口仍保留到 launcher 对
   exact executable 的重新 probe 成功，避免把“上传结束”误报为“runtime 已可用”。app 在
   availability probe 后额外运行短生命周期
   initialize/schema preflight；对 typed runtime-missing 或 `ProtocolIncompatible`，它从
   signed-binary-bound 本地 catalog 或网络 URL + 摘要调用同一 Rust updater/installer，不依赖本机另装
   `ash` CLI，然后对精确
   路径重新执行两种 probe。握手成功后，app 才把 resolved exact runtime 原子写入本机
   `<local-profile-root>/remote/connections.json`；后续启动优先使用该记录。
4. `AppServerSupervisor` 复用本地启动相同的 initialize、schema hash 和 capability gates。
5. Renderer/Native UI 继续使用原有 App Server API；只有资源 URI 或 Native workspace target 的
   authority 不同。`app` terminal 以 `reconnectable` lifecycle 创建 PTY，并通过
   `terminal/create|attach|read|write|resize|close` 复用远端 PTY；连接关闭时 daemon 保留 PTY 30 秒，
   attach 成功后旋转一次性 token。Desktop Remote 窗口的 Renderer 进程适配层把 create
   设为 `reconnectable`，保存 bearer token，并在新的 App Server connection generation ready 后
   用最后尺寸 attach。Workbench 实例只收到无凭据的 persistence 分类，保持原 output 与
   command cursor；第一次续读成功前维持 `reconnecting`，连续 transport generation 会取消旧轮询。
   本地 Desktop 和 Vite development terminal 仍是 `connectionOwned`。
   app Agent 的 event stream 或请求若返回 transport loss，则进入独立 30 秒 recovery window；
   每次连接曾完成正常 snapshot/event-loop bootstrap 后发生的新断线都会开启新窗口。等待退避期间
   worker 消费并拒绝命令，不会把用户在 disconnected 状态下的 mutation 延迟到重连后执行。
   `ash code` TUI 收到 connection closed 后立即结束当前 connection generation，把 Session/Thread
   durable identity 交还 CLI host；当前 generation 的 request task 与 queued action 随 event loop
   一起丢弃。CLI 只对 SSH transport failure 重试同一 verified exact runtime；新连接握手成功后，TUI
   读取该 Session 的 canonical active Thread 和完整最新 snapshot。若原 Thread 不存在或尚未 active，则选择该
   Session 最新 active Thread；runtime 缺失、schema 改变、protocol stream failure 或 server
   rejection 不进入退避。Remote TUI 状态栏显示远端 Workspace。`@` 可查找远端对话，文件和文件夹补全仅在本地工作区提供。见 [TUI 命令与补全](../crates/tui/README.md#命令与补全)。
   `app` 的语言文档同步和请求使用独立 App Server connection，避免慢语言请求阻塞 Agent、文件和
   Session 请求；当前它对应独立 SSH stdio，后续连接池可在 transport 层复用底层 SSH。UTF-8 编辑器
   byte position 在发出请求前转换为协议 UTF-16 position，返回的诊断、Hover 和 Completion range
   在 exact revision 上转换回 UTF-8 byte range。断线会清除 in-flight request，连接恢复后重新同步
   全部打开文档。
6. 每次进程连接尝试递增 generation；Remote service 将 sanitized metadata 投影给 contribution。
   Supervisor 自动 crash retry 耗尽并停在 `crashed` 后，命令面板只在 SSH + `disconnected` context
   显示 `Remote: Reconnect to SSH Host`。Renderer 发送无参数 intent；Main 的
   `RemoteConnectionRecoveryCoordinator` 将当前 supervisor 从 `crashed` 规范化到 `stopped` 后重新
   `start`。手动重连不更换 远端 profile 进程代次，也不放弃 Terminal lease；与 runtime 回滚共用
   exclusive operation gate，连接已 ready 时幂等返回，其他 transition 期间明确拒绝。
7. Desktop Tunnel 请求只经过 Trusted IPC；Main 从当前 Remote Workspace 派生 SSH host，Renderer
   不能提交 host、私钥或监听地址。Remote app 窗口同样从其 `AppServerHost` backend 派生 host 与本机
   OpenSSH executable；Native manager 只接受远端 TCP port，并自动选择本机 loopback port。UI 关闭
   不会停止 Tunnel，显式 Stop 或产品窗口退出会终止 OpenSSH。已经 Open 的 child 意外退出时，两种 host
   都在 30 秒内按 250ms 到 2s 退避并复用原 local port；首次启动错误仍立即失败。Desktop 通过
   `open/recovering/failed` 状态事件投影生命周期，Close、Workspace 切换或窗口销毁会取消退避和候选
   child。两条产品路径都不把凭据交给 UI。Desktop 的 Browser 网络由 Main 的
   `BrowserSessionRemote` 管理：在网页创建前，通过当前 Workspace 的 SSH 主机启动 SOCKS5
   代理并配置对应 Electron Session。主页面、子资源、fetch、WebSocket 和 loopback 请求使用同一
   策略，域名交由远端解析；远程页面禁止未经代理的 WebRTC UDP。浏览器不改写地址，远程与本地
   Session 分区分开，工作区及 Agent Thread 的存储隔离继续生效。代理断开会关闭该 Session 的
   网络连接并保留代理规则，后续请求失败；最后一个页面关闭、创建被取消或窗口退出时释放代理。

8. Desktop 回滚命令只向 Main 发送无参数 intent。Main 显示确认框，调用
   `ash remote profile rollback` 在独立 SSH connection 上验证 previous runtime 的 availability、
   initialize/schema compatibility 和 profile generation；验证失败时不关闭当前连接。条件交换成功后，
   `RemoteConnectionRecoveryCoordinator` 通过窗口通知 Renderer-owned Terminal lease service 关闭并丢弃旧后端
   generation 的 lease，再串行 stop/start 当前 Supervisor；这些终端不会进入必然失败的有界 attach
   重试，新 connection 首次读取时立即进入带 Relaunch 提示的 error。SSH launcher 只接受 CLI 返回的
   canonical exact runtime。Renderer 收到的回滚结果只有 `rolledBack` 或 `cancelled`，不接触 runtime 路径。

## 运行时安装、升级与回滚

目标运行基础是 Rust + V8：远端和 TUI 的 Code Mode 不依赖 Node 或本机 Electron，后端扩展按[运行时职责与 Ash 契约](editor-extensions.md#运行时职责与-ash-契约)迁移。以下 packaged-node 清单与校验是当前实现；移除随包 Node 仍需同步扩展/LSP 调用方、artifact metadata、安装校验、升级兼容和测试，不能仅修改打包配置就宣称迁移完成。

远端分发要求由根目录 [`remote-server/package.json`](../remote-server/package.json) 声明。
`just remote-package --target <target> --package-dir <directory>` 通过
[`build/remote.py`](../build/remote.py) 读取支持平台和随包 Node 要求，再复用
[`共享包构建`](build.md#共享包布局与发布)。独立发布由
[`remote-server.yml`](../.github/workflows/remote-server.yml) 完成；发布命令和客户端绑定见
[`Remote 分发`](../remote-server/README.md#independent-release-and-first-connection)。Desktop 发布等待同协议的
独立 Release，只打入 URL 与摘要，不打入远端连接器或完整远端包；本机 App Server 保留。

Remote runtime artifact 必须是 canonical layout version 2 的 rootless `tar.gz`，并使用
`javascriptRuntime.kind=packagedNode`。它包含 `bin/ash-app-server`、`bin/ash-remote-server`、`bin/ash-app-server-daemon`、`ash-path/rg`、Node、Skills、Extensions、
product services 与平台 sandbox 资源；安装器不会用裸二进制伪装成完整 `ash code` runtime。
daemon 不运行独立 updater，也不能绕过内容寻址 artifact 与 active/previous profile 的条件交换。

网络发布先要求产品已认证无凭据 HTTPS `catalog.json` URL 和 64 位小写 SHA-256。共享 updater 拒绝
任意重定向、入口 URL 的 query/fragment、私网解析和代理环境；仅允许 GitHub Release 到其 HTTPS
资产 CDN 的一次跳转。catalog 限制为 1 MiB，archive 限制为 1 GiB，声明
展开大小限制为 4 GiB；缓存路径由 catalog 摘要寻址，命中也重新检查整个 archive。新文件只有在
长度、摘要、entry、package metadata 和展开大小全部通过后才从同目录临时文件原子发布。

Linux 和 macOS 主机需要 `flock` 或 Perl，以便为同一 runtime 的安装加锁。
本机随后校验受信发布记录给出的压缩大小、展开大小和 SHA-256，并拒绝非规范路径、重复 entry、链接
或特殊文件。远端只接收 stdin bytes，不联网下载，再次校验压缩大小和 SHA-256，最后从 staging
提交到：

```text
$XDG_DATA_HOME/ash/remote/runtimes/<target>/<version>/<sha256>/
# 或 $HOME/.local/share/ash/remote/runtimes/...
```

安装不会修改 `current` symlink。升级应先安装新对象并完成 App Server schema handshake，再由产品
保存新的精确 `RemoteRuntime`。共享 `RemoteConnectionProfileStore` 以 host + Workspace 为 key，使用
advisory lock、完整文档校验和 atomic replace 保存 active 与一代 previous，不含密码、私钥或 SSH
参数。app 和 Desktop 都只在握手成功后激活 resolved exact runtime；app 的
`--rollback-runtime` 会先验证 previous，再通过条件交换避免并发进程回滚错代。自动下载只发生在
runtime 缺失或明确协议不兼容的恢复门禁，不会静默降级。Desktop 的命令面板回滚复用同一验证/条件交换入口，并由 Main 在成功后替换连接；两端旧
immutable object GC 仍未完成。

用户命名连接与 runtime 代际是两个独立资源。共享 `RemoteConnectionCatalog` 在
`<local-profile-root>/remote/targets.json` 只保存规范化名称、OpenSSH host alias 和绝对 Remote
Workspace；`RemoteConnectionProfileStore` 继续在 `remote/connections.json` 按 host + Workspace
保存 active/previous exact runtime。前者表达用户要连哪里，后者表达哪个远端 runtime 已验证可用，
两者都不保存 SSH 凭据。app 当前提供完整的无窗口管理入口：

```text
app remote save <name> --host <ssh-host> --workspace <absolute-remote-path> [--replace]
app remote list
app remote connect <name> [runtime/ssh selection options]
app remote tunnel <name> --remote-port <port> [--local-port <port>] [--ssh <openssh-path>]
app remote remove <name>
```

`ash code` CLI 同时提供 `ash remote connections list|get|save|update|remove`，作为 Desktop Main 与共享
Rust catalog 之间的稳定 JSON 边界。Desktop 图形管理器只提交限定字段的无凭据记录；Main 规范化并
委托 CLI。新增 IPC 固定使用 create，Renderer 不能请求 replace；`update` 在一个 catalog lease 内按
原名称定位并原子编辑或改名。连接动作仍只提交选中的
name；Main 在 connect 时再调用 `get`，拒绝已删除、改名、非规范或扩展字段记录。Desktop 不在
Renderer 里复制 Rust 的锁、完整文档校验或 atomic-write 规则。

`remote connect` 只把命名记录还原为 `SshTarget`，之后复用与显式 `--remote/--workspace` 完全相同的
runtime 探测、自动安装、兼容性预检和 Native-owned OpenSSH 链路。目录不允许通过 connect 参数覆盖
保存的 host/Workspace；认证继续由本机 OpenSSH config、agent 和平台能力负责。
app 的底部 location 按钮和可绑定 `PickExecutionLocation` 命令读取同一目录并打开可搜索的 Native
picker。选中项后，Native host 不经过 shell，以 `current_exe remote connect <canonical-name>` 启动
受监督的新进程；当前窗口不切换 authority。picker 只接触规范化连接名及目录中已验证的无凭据展示
字段，SSH、runtime 解析与兼容性决策仍全部发生在新进程的 host 启动路径。父窗口只读取子进程 stdout
上的内部、带前缀 JSON Lines 进度；普通诊断继续写子进程 stderr。收到 `Ready` 后父窗口解除监督并
关闭 manager，新窗口独立运行；在 `Ready` 前关闭 manager 会终止该子进程。
picker 的管理项打开 Native modal manager，可新增、编辑或改名 target，以两步确认删除，并从已保存
记录启动连接。创建拒绝同名覆盖；编辑通过目录的原子 `update(original, entry)` 在单次 advisory
lease 内完成，即使改名也不会暴露半完成状态。存在未保存草稿时，选择其他记录或 New 会被拒绝；
Connect 也要求草稿已经保存。面板不接受密码、私钥、SSH executable、runtime 或任意 SSH options。
若需要安装 runtime，app 在窗口创建前把共享 updater/installer 的 typed progress 投影到 stderr：
目录下载、artifact 下载、本地包校验、远端平台探测、按 10% 分别节流的下载/上传进度、远端原子提交以及
downloaded/cached/installed/reused 结果都可见。通过
现有 Native 窗口启动时，同一 typed progress 还会被压缩成有界内部协议并投影到 manager；失败原因
保留在面板内，解除 launching 锁后允许再次 Connect。直接从 shell 首次启动 `app remote connect`
仍使用 stderr，不会为了显示进度先创建一个本地窗口。两种投影都不改变 installer 生命周期或 SSH
所有权，也不复制安装逻辑。

Desktop 的安装投影位于 Workbench 启动门之前。`RemoteRuntimeInstallProgressMainService` 只允许一个
active operation，并用 operation identity 拒绝已结束任务的迟到进度；bootstrap Renderer 只拥有
`read`、`cancel` 和 change event 三个窄 IPC。取消信号贯穿平台 probe、`ash remote fetch-runtime`
与 `ash remote install` 本机
子进程，关闭窗口与点击 Cancel 具有同一语义。进度完成后 Main 先重新探测 CLI 返回的 canonical exact
runtime，成功才关闭准备窗口并继续 App Server initialize；失败则进入已有启动失败恢复，不会先展示
一个未连接的 Workbench。单次启动门最多执行一次协议不兼容安装恢复；用户在失败对话框显式 Retry
会开始新的启动门，因此 transient 安装失败不会永久耗尽当前 launcher 的恢复机会。

`remote tunnel` 从命名连接只读取 OpenSSH host，不使用或覆盖其 Workspace，也不要求远端 App Server
runtime。它通过共享 `SshTunnelOptions` 启动 `ssh -N -T`，固定本地监听与远端目标都是
`127.0.0.1`，并启用 `BatchMode=yes`、`ExitOnForwardFailure=yes` 和连接超时。省略 `--local-port`
时，host 先用临时 loopback listener 选择当前可用端口，立即释放并启动 OpenSSH；并发抢占仍由
OpenSSH 的 forward-failure gate 权威拒绝。CLI 在 12 秒有界窗口内轮询实际 listener，并要求两次
成功 loopback connection 之间保持稳定且 OpenSSH child 仍存活，之后才输出
`forwarding <name> <local-endpoint> <remote-endpoint>`，随后前台监督子进程；SIGINT/SIGTERM、输出
失败或正常作用域退出都会收掉 tunnel。基础 SSH `-L` 不经过 `remote-server`，因为监听器和凭据都
属于本机产品 host；未来非 SSH transport、远端动态服务发现才需要 Remote Server 的逻辑 endpoint
协议。

Remote app 窗口还会在同一个 location picker 中显示 `Manage Remote tunnels…`；同一入口也注册为可绑定命令
`workbench.action.manageRemoteTunnels`。该动作不让用户再选
host，而是复用当前窗口已经验证并正在使用的 SSH transport 输入；因此 Tunnel 与文件、Agent、语言和
Terminal 保持同一个 Remote authority。面板只接受 `1..=65535` 的远端端口，Native worker 自动选择
本机端口，经过同一 listener readiness gate 后才把实际 `127.0.0.1:<local-port>` 标为 Forwarding。关闭
面板只移除 modal presentation，Tunnel 记录和 OpenSSH child 继续由 `RemoteTunnelHost` 持有；再次打开
可查看状态或逐项 Stop。重复远端端口会被拒绝。首次 OpenSSH 启动早退会立即失败；已经 Forwarding 的
child 退出后，supervisor 在 30 秒窗口内按 250ms 到 2s 的退避重新启动，并始终复用第一次发布的本机
端口。面板投影 Recovering/Forwarding 状态，恢复成功后 endpoint 不变；恢复耗尽才移除记录并报告失败。
Stop 和窗口关闭会唤醒恢复退避并收掉 child。以上状态都通过 Native event loop 投影回面板。Local 窗口
没有当前 Remote authority，因此命令会拒绝打开管理器，location picker 也不会展示该动作；关闭整个
Remote 窗口会通过 host owner 的 Drop 路径收掉全部 Tunnel。

运维/开发入口如下，大小和摘要必须来自本机已认证的发布记录：

```text
ash remote probe --host <ssh-host> [--ssh <openssh-path>]

ash remote fetch-runtime \
  --catalog-url <https-catalog.json> --catalog-sha256 <digest> \
  --target <target> --cache-root <absolute-local-path> \
  [--progress json-lines]

ash remote install --host <ssh-host> \
  --archive <ash-package.tar.gz> --version <version> --target <target> \
  --archive-size <bytes> --unpacked-size <bytes> --sha256 <digest> \
  [--ssh <openssh-path>] [--install-root <absolute-remote-path>] \
  [--progress json-lines]

ash remote profile get --host <ssh-host> --workspace <absolute-remote-path>
ash remote profile rollback --host <ssh-host> --workspace <absolute-remote-path> \
  [--ssh <openssh-path>]
```

`profile activate` 是给已完成 compatibility handshake 的受信 host adapter 使用的提交入口；普通运维
回退应使用 `profile rollback`，后者会自行完成 previous runtime 的 availability、schema handshake 与
并发条件交换，不接受未验证路径直接降级。

Desktop 正式发现边界是签名产品包根下 `ash-package.json` 的 `remoteRuntimeCatalog` binding。它必须
恰好选择本地 `path + sha256` 或网络 `url + sha256`，且 `trustBinding=signedProductPackage`。Main 不从
Renderer 或普通环境读取 URL。两种来源最终都由共享 Rust catalog/installer 严格拒绝未知字段、重复
target、非规范/符号链接路径、大小或 SHA-256 不匹配，并在远端 probe 后只选择精确 target。

开发/发布包可选择离线 bundle：

```text
python3 -B build/prepare.py \
  --remote-runtime-bundle <bundle-directory>
```

也可生成只绑定网络发布目录的轻量产品包；URL 与摘要随后由平台应用签名认证：

```text
python3 -B build/prepare.py \
  --remote-runtime-catalog-url https://releases.example/ash/<version>/catalog.json \
  --remote-runtime-catalog-sha256 <catalog-digest>
```

Desktop Main 仍可通过一组 all-or-nothing 的受信环境覆盖接入单个 artifact：
`ASH_REMOTE_RUNTIME_ARCHIVE`、`ASH_REMOTE_RUNTIME_VERSION`、`ASH_REMOTE_RUNTIME_TARGET`、
`ASH_REMOTE_RUNTIME_ARCHIVE_SIZE`、`ASH_REMOTE_RUNTIME_UNPACKED_SIZE`、
`ASH_REMOTE_RUNTIME_SHA256`，可选 `ASH_REMOTE_RUNTIME_INSTALL_ROOT`。这是显式 host override，
不是签名或 updater；SHA-256 只证明内容身份，publisher provenance 仍须由本机发布层认证。

## 跨机器任务投递

用户明确委托跨机器任务后，发送端使用已保存的 SSH 目标及验证过的运行时。两端工作目录都必须是有提交的 Git 仓库根。
接收端须支持 `taskDelivery` v1 并启用 Queue，只有执行服务的 Profile 不能接收任务。
投递需外部写入权限，查询需外部读取权限。接收端使用自己的模型、凭据、审批与界面能力。
需要人工审批时打开回执中的目标 Session。界面验收还需要目标机器已连接的 Ash 客户端。

[投递包](../crates/task-delivery-contract/src/lib.rs) 包含任务要求、显式上下文、当前 Thread 的 HEAD 和磁盘树。
它包括暂存、未暂存、未忽略的新文件与二进制文件，保持真实 index 不变。未保存的编辑器内容、忽略的产物、
登录信息、模型凭据和隐藏推理不随包发送。遇到子模块或嵌套仓库直接拒绝。
Git 包上限为 64 MiB，有共同提交时以接收端 HEAD 为前置对象发送缺失对象，否则发送完整闭包。
接收端核对摘要、对象完整性与前置提交，再创建隔离工作树，原工作目录保持不变。

[发送端](../crates/task-delivery/src/lib.rs)先将目标和完整包保存到 `state.sqlite3`。结果未知时用错误中的
`delivery_id` 或 `remote_task_list` 找回原编号，向 `remote_task_send` 提交原编号和原参数。
重试复用原包，换参会被拒绝。接收端先保存包，再以固定的 Thread、Session 和队列命令身份恢复中断步骤，
队列持久接受后才确认。回执丢失时重复投递不会新建会话。关闭发送窗口或断开 SSH 不删除已接收的工作。

`task/read` 返回的状态、错误和消息对应同一 Turn。`messageTruncated` 表示消息被截断，完整历史留在目标 Session。
验证入口为 `just test ash-task-delivery --features runtime`、`just test ash-git transfer` 和
`just test ash-app-server-runtime --lib task_delivery`。

## 当前限制

- 只支持一个 Remote 文件夹，不支持 Remote `.ash-workspace` 多根配置。
- 只支持 OpenSSH config host，不接受 `user:password@host` 或 Renderer 提供的私钥。
- 常规远端 runtime 是 `ash code` 的完整 packaged-node 包，不是另造一个名为 `ash` 的 Remote
  产品；`ash-remote-server` 仍只是可选的窄 headless runtime。
- Host layer 已区分“缺失 runtime”“协议不兼容”和 SSH transport，并已实现 compatibility preflight、
  本地/网络认证 catalog、内容寻址缓存与不可变安装；app 与 Desktop 都已消费缺失/不兼容自动安装和
  credential-free active/previous profile；Desktop 已提供 Main-owned 显式回滚与重连。正式生产
  publisher/feed、企业代理配置、下载重试/断点续传和旧缓存/runtime GC 仍未完成。
- Windows OpenSSH 使用显式 PowerShell 平台探测、安装和启动策略，支持 x64/ARM64 MSVC 包、盘符及 UNC 路径。
  PowerShell 5.1 启动通过继承原始标准流保持协议字节；安装要求系统 `tar.exe`。Windows 源码包支持与
  正式发布矩阵分开管理，当前自动发布仍只有 macOS/Linux。
- `ash remote connect` 已能从认证 catalog 自动准备 managed runtime。正式打包产品可从
  `ash-package.json` 取得签名产品 binding；未打包开发构建没有隐式发布信任根，必须显式传入本地或
  HTTPS catalog 及 SHA-256。CLI 当前只输出粗粒度准备阶段，没有 Desktop/app 的图形进度、取消和
  失败重试面板；终止前台进程仍会关闭本机 SSH stdin，并由远端 installer trap 清理 staging。
- 当前窗口不能热切换 Remote 与本地 launcher。Desktop saved-host、第二实例目标和 Remote 窗口中的
  Open Folder 会创建或聚焦独立 Workbench；每个窗口都有自己的 supervisor、Browser Automation、
  Remote Agent/Connections/Tunnel/回滚上下文和 Sessions 窗口。当前尚未提供显式 New Window 命令，
  也不会把一个已有窗口从本地 authority 热切换成 Remote authority。
- `app` 当前已消费 Remote 诊断、Hover、Completion、Declaration/Definition/Implementation/
  Type Definition/References；其他语言协议能力仍按产品 UI 的实际消费者逐项接入。
- `ash code` SSH TUI 与 `app` Agent 断线后都会在 30 秒窗口内重连并重新读取 durable
  Session/Thread snapshot。ash code 当前重开 TUI connection generation，因此会恢复服务端持久化
  transcript/turn 状态，但不会恢复尚未发送的 composer draft、临时选择面板或本机滚动位置；这些本机
  UI 状态后续需要独立 retained handoff。`app` 与
  Desktop Remote Terminal 可在 30 秒 lease 内恢复同一共享后端中的 PTY。该 lease 只覆盖短暂 transport
  中断，不覆盖远端主机重启、daemon 崩溃、远端 profile 进程代次 替换、跨设备漫游或长期离线；
  这些场景仍需要持久 session identity 与恢复协议。
- Desktop 与 app Native host 复用 `ash-remote-host` 的 loopback-only Tunnel lifecycle；首次
  启动和恢复都必须先观察到稳定的本机 listener，两个产品 host 才会发布 Open/Forwarding，并会在运行中
  SSH 断开后以同一本机端口做 30 秒有界恢复。app 还保留前台命名连接 Tunnel
  CLI。Desktop Browser 与 Browser Automation 已通过 BrowserSession 的 SSH SOCKS5 代理访问远端网络；
  导航、子资源和 WebSocket 使用同一代理。HTTPS
  仍遵循 Chromium 的正常证书校验。Desktop stdio Debug 已通过 Remote App Server 启动 adapter，
  `${workspaceFolder}`、断点、调用栈源码和 `runInTerminal` 都保留远端语义，不需要 Tunnel；Debug
  socket/server adapter、app Browser consumer 和统一 Remote Explorer 连接树尚未完成。Desktop 已有
  saved-host 选择器和新增、原子编辑/改名、删除管理器、Ports 面板，以及 Workbench 前的可取消安装准备窗口。app 已为从现有 Native
  窗口发起的连接提供图形准备进度、启动前取消和失败重试；直接从 shell 首次启动仍只有 CLI 进度。
  Desktop 已可在自动重试耗尽后从原窗口手动重连，但远端主机/daemon 重启后的 Terminal/session
  重建引导仍未完成。

### Workbench 端口转发契约

Ports 通过 `src/ash/platform/tunnel/common/tunnel.ts` 的 `ITunnelService` 查询、获取和显式关闭转发。Electron 的工作台实现只把端点描述与释放操作映射到窗口 IPC；窗口服务持有句柄引用，Main 持有窗口租约，Rust 持有 SSH 进程和恢复状态。同一 host/远端端口的并发启动共享一个结果。`openTunnel` 和 `getExistingTunnel` 返回的句柄各持有一个引用，`dispose` 幂等释放该引用；最后一个引用释放时关闭进程。`tunnels` 查询返回 catalog 描述，不增加引用；描述的 `dispose` 按端点身份显式关闭转发，与获取句柄的引用释放不同。

Ports 中已经列出的端口再次 Forward 不增加引用；关闭面板保留用户打开的转发。显式 Stop 经 `closeTunnel` 关闭整个端点并使旧句柄失效，之后释放旧句柄不会影响新建端点。工作区切换取消尚未发布的共享启动并关闭全部转发，窗口关闭释放协调器。

Browser 当前无转发 provider，工作台入口返回空 catalog 和不可用结果。当前契约只覆盖实际 SSH Ports 调用链；provider、公开监听、提权和协议切换仍需在真实消费者接入时扩展。Main 的 SOCKS5 BrowserSession 网络能力由独立会话资源持有，不消费 Ports 的引用。

## 后续演进

下一阶段应让正式 release publisher/feed 生成并分发已绑定目录，增加 updater 重试/断点续传与
content-addressed cache/远端旧 generation GC，并让统一 Remote Explorer 连接树与需要 socket/server endpoint 的 Debug adapter 等具体能力消费已有的 host-owned Tunnel service。BrowserSession 已通过 SSH SOCKS5 处理 loopback 及子资源。Tunnel 必须默认绑定
loopback，公开监听和反向转发必须经过独立授权。
远程多根 Workspace 需要先定义每个 folder 的 authority 一致性规则，不能让一个 App Server session
隐式跨越多个主机。

## Remote 路径与职责边界

Ports 面板由 `workbench/contrib/remote/browser/tunnelView.ts` 的 `TunnelPanel` 与
`media/tunnelView.css` 负责；`ITunnelService` 执行转发，Electron Main 拥有 SSH 进程和
端口目录。面板只持有当前窗口显示状态，连接代际变化后释放迟到的转发结果。

`workbench/services/remote/common/appServerRemoteAgentService.ts` 声明 Ash 专属的
`IAppServerRemoteAgentService`，其 browser 实现通过 DI 接收 `IAppServerApi`，读取
Rust supervisor 状态，并使用窗口宿主提供的 SSH 重连、runtime 回滚操作。Workbench
和 Sessions 共用这一适配器。它不承担 VS Code `IRemoteAgentService` 的远端环境、
IPC channel、diagnostics 或 telemetry 职责。

现有 Rust/OpenSSH、saved-host catalog、runtime 安装和窗口适配文件保留其 Ash
专属归属。WSL、远端扩展 scanner、远端文件 IPC provider、共享进程 tunnel proxy、
候选端口自动发现、统一 Remote Explorer 和 Microsoft Dev Tunnels CLI 尚未接入；
文件与扩展操作继续使用现有 Rust 领域 API，入站 Tunnel 使用已选定的自有 SSH 中继。
账户同步扩展初始化仍按当前范围暂缓。
