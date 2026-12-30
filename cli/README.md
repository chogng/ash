# `cli`：用户命令入口

- 生成用户运行的 `ash` 程序和供该程序调用的 `ash_cli` 库。
- 解析命令、生成帮助、校验参数组合，并分发到功能 crate。
- 组装 TUI、本地与远程连接、非交互执行和产品更新，并启动已安装的桌面应用。
- 通过共享 App Server 管理账户、MCP 配置、已安装插件及历史会话。
- 保留后台服务的配置版本检查、精确包身份和权限边界。

`crates/utils/cli` 负责通用解析退出码与命令格式化；命令定义与运行实现仍归 `ash-cli`。
`crates/utils/cargo-bin` 只用于测试中的 Cargo/Bazel 程序、资源定位与可执行脚本夹具，
不依赖产品运行代码。

## TUI 的 IDE 连接与桌面接续

从 Ash IDE 的集成终端启动 TUI 时，默认关联发起它的窗口并启用编辑器上下文。输入 `/ide` 即可关闭，再输入一次重新开启；statusline 显示 IDE 上下文状态。同一项目的多个窗口不会混用上下文。

从外部终端启动时，首次 `/ide` 自动连接与当前目录匹配的 Ash IDE 窗口；仅当多个窗口匹配时显示选择列表，方向键选择、Enter 连接、Esc 返回。

每个新 Turn 都会附带 IDE 当前文件、选区、打开的标签页和未保存文件路径，Agent 可以在选定 IDE 打开文件和展示 diff。向运行中的 Turn 追加指令不会重新抓取上下文。

连接按当前终端连接保存。IDE 内启动的 TUI 新连接会默认关联原窗口；外部终端重连后需重新输入 `/ide`。每个 Turn 固定其目标窗口，审批继续在终端处理；窗口切换或关闭后不会把该 Turn 的请求转发给其他窗口。首版支持本机文件工作区，上下文必须位于会话已授权的目录内；连接不启用编辑器文档写入。

在已有本机会话输入 `/desktop`，即可在 Ash 的 Agents 窗口继续同一个 Session／Thread，保留完整历史、分支身份和执行目录。集成终端使用所属 IDE 窗口，即使 `/ide` 已关闭上下文共享也能接续；外部终端先用 `/ide` 连接目标窗口。`/desktop` 不复制会话，也不自动提交新消息。

目标桌面确认加载该会话后，TUI 才退出。运行中、等待审批或等待输入的任务，以及尚未处理的排队消息，会阻止交接；同一终端连接在其他会话或目录发起的未完成后台任务也会阻止退出。先完成或停止任务，并发送或取消排队消息后重试。窗口不可用、加载失败、连接关闭或超时时，终端保留当前会话，可重新连接后重试。等待期间新输入的文字、附件或排队操作会保留在终端，此时成功打开桌面也不会自动退出。

当前接续需要同一 profile 的 Ash IDE、本机文件工作区和未归档会话。接续后的新请求由桌面连接使用原有审批与编辑器契约提交；交接不改变会话权限，也不把尚未完成的工具调用或审批改派到另一个界面。详情见 [App Server 的 IDE 通道](../crates/app-server/README.md#ash-ide-通道与会话接续)。

## 命令

执行 `ash --help` 或 `ash <command> --help` 查看参数。`ash code` 或无子命令时启动 TUI。

| 命令                                             | 行为                                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `ash code`                                       | 在当前目录启动 Ash Code 交互终端界面                                                                      |
| `ash app [OPTIONS] [PATH]...`                    | [Open files or a project, compare files, or wait for editors to close](../README.md#desktop-and-terminal) |
| `ash ask PROMPT`                                 | 执行问题并输出最终回答                                                                                    |
| `ash exec [OPTIONS] PROMPT`                      | 非交互任务；支持 `--jsonl`、`--resume`、`--fork` 与审批模式                                               |
| `ash resume SESSION_ID THREAD_ID`                | 恢复交互会话                                                                                              |
| `ash sessions`                                   | 列出已保存会话                                                                                            |
| `ash fork SESSION_ID THREAD_ID --title TITLE`    | 复制线程历史到独立会话，输出新身份                                                                        |
| `ash archive SESSION_ID`                         | 归档指定会话                                                                                              |
| `ash unarchive SESSION_ID`                       | 恢复归档会话                                                                                              |
| `ash login [chatgpt\|kimi\|xai]`                 | 设备授权登录；默认 ChatGPT                                                                                |
| `ash login chatgpt --browser`                    | 输出浏览器授权地址并等待完成                                                                              |
| `ash login status`                               | 读取已登录账户                                                                                            |
| `ash login api-key PROVIDER`                     | 从标准输入读取并保存已配置 Provider 的 API key                                                            |
| `ash logout PROVIDER`                            | 登出 `login status` 返回的指定 Provider ID                                                                |
| `ash mcp list` / `get ID`                        | 读取独立 MCP 服务声明                                                                                     |
| `ash mcp add ID --url URL [--disabled]`          | 新增 HTTP 服务声明                                                                                        |
| `ash mcp add ID [--disabled] -- COMMAND [ARGS]`  | 新增 stdio 服务声明                                                                                       |
| `ash mcp enable ID` / `disable ID` / `remove ID` | 修改服务启用状态或删除声明                                                                                |
| `ash plugin list`                                | 读取已安装包的版本、授权与启用状态                                                                        |
| `ash plugin enable ID` / `disable ID`            | 修改包的启用状态                                                                                          |
| `ash plugin grant ID` / `revoke ID`              | 授予或撤销包声明的权限                                                                                    |
| `ash plugin uninstall ID`                        | 卸载指定已安装包                                                                                          |
| `ash doctor [--json]`                            | 检查安装、服务握手、配置、账户与运行诊断                                                                  |
| `ash app-server ...`                             | 服务监听交给随 CLI 一起打包的 `ash-app-server` 程序；`connect` 和 `daemon` 管理本地服务进程               |
| `ash remote ...`                                 | 远程连接、探测、安装与运行配置管理                                                                        |
| `ash update [--channel latest\|stable]`          | 更新程序；`--status` 查看状态                                                                             |

- `exec` 中需要把选项样式的文字作为任务内容时，用 `--` 分隔。
- `app` 接受目录、文件或工作区文件，先解析为绝对路径，再交给桌面已有启动入口处理。macOS 查找 `/Applications/Ash.app` 和 `~/Applications/Ash.app`；Windows 查找 `%LOCALAPPDATA%/Programs/Ash/Ash.exe` 及 Program Files 下的 Ash 安装。其他位置或 Linux 源码启动包装器使用 `--app-path PATH`；macOS 支持 `.app` 或可执行文件，其他平台使用可执行文件。未找到时返回错误，不自动下载安装。
- `app` 不加载 profile 或启动 CLI 后端；桌面应用负责连接和窗口生命周期，CLI 完成交接后退出。`app` 命令的帮助及错误文案通过 `LC_ALL`、`LC_MESSAGES`、`LANG` 依次选择语言，支持英语、中文、日语和法语，未知语言使用英语。
- PATH 中的 `ash` 由独立 CLI 的安装和更新流程维护；打开桌面使用 `ash app`。
- 同一个插件 ID 安装了多个版本时，变更命令必须加 `--version VERSION`。启用不自动授予权限。
- 管理、非交互与 TUI 连接直接启动同包的 `ash-app-server-daemon connect`，连接当前 `ASH_HOME` 的 daemon；尚未运行时按既有生命周期启动。命令退出只关闭自身连接。
- `ash app-server connect` 与 `ash app-server daemon ...` 也交给该独立程序；CLI 不内嵌 daemon 命令实现。Unix 透传入口直接替换进程，保留 PID、信号与退出状态。
- 本地连接复用当前 profile 选中的后台版本；首次没有后台包时，从完整的调用方安装包复制一份到 profile。CLI 更新不会替换正在运行的后台；明确执行 `ash app-server daemon ensure-selected` 才选择调用方的版本，切换可能中断任务。
- `ash app-server daemon update` 单独安装已签名的 stable 后台版本，不更新 CLI，并取消 `ensure-selected` 对调用方构建的固定。带可信公钥的 release 后台运行时也会定时检查 stable 版本；正在运行的任务继续使用旧版，后台下次启动或明确执行 `restart` 后使用新版。
- `ask` 和 `exec` 也通过相同的 profile daemon 执行 Turn；与同时运行的桌面端共用 Session、Thread 和后台任务状态。
- `doctor` 的账户为空属于提示，API-key Provider 仍可使用；检查失败返回非零退出码。
- `mcp add` 拒绝覆盖同名声明；当前入口只配置无认证 transport。
- MCP 命令使用配置领域的完整 ID，例如 `user:mcp:docs`。
- 插件入口管理已有安装；插件下载、MCP OAuth、独立沙箱命令和日志数据库查询尚未接入此 CLI。

## 输出与生命周期

- 账户、MCP、插件与会话管理的标准输出为 JSON，沿用 [App Server API](../docs/app-server/api.md) 的字段。
- 登录授权地址与设备码写入标准错误；标准输出只在成功后给出账户结果。等待中按 Ctrl-C 会取消本次登录。
- API key 只从标准输入读取，不作为命令参数或输出返回。
- 帮助、版本、语法错误不会打开用户配置或启动 App Server。
- 退出码：成功 `0`，执行失败 `1`，参数错误 `2`，登录中断 `130`；非交互任务继续使用 `ash-exec` 定义的结果退出码。
- `main.rs` 只负责进程加固、内部辅助角色分发和调用 `ash_cli::run`；库内按命令组装各功能。

## Remote connections and updates

The CLI also exposes local Remote management commands used by Desktop and operators:

```text
ash remote connect -> resolve a saved/direct target and open the TUI over host-owned OpenSSH
ash remote probe   -> detect the exact POSIX package target through local OpenSSH
ash remote install -> validate a trusted local packaged-node artifact and install it immutably
ash remote profile -> read, activate, or compatibility-check and roll back shared runtime history
```

These commands delegate SSH/package/profile semantics to `ash-remote-connections`. For
`ash remote connect`, the CLI product host owns OpenSSH and gives the transport-neutral TUI an
already initialized `AppServerSession`; the TUI never owns credentials or process launch.
`--name` resolves the shared credential-free target catalog, while direct `--host`/`--workspace`
uses the same path. A managed connection first tries the stored exact runtime or Remote `ash`.
For runtime-unavailable and protocol-incompatible failures only, it can load the authenticated
catalog bound by a packaged `ash code` installation, or an explicit local/HTTPS catalog plus
SHA-256, install the matching immutable package, and retry once. An explicit `--runtime` is never
replaced automatically. The selected runtime is activated only after executable resolution and
the protocol/schema handshake succeed. `--check` performs the same chain without requiring a TTY
and exits after a clean shutdown. Downloads remain local and the installer uploads an already
validated package; no artifact URL or credential is sent to the Remote host.
`ash remote install --progress json-lines` writes typed installation phases to stderr
while keeping stdout reserved for the final immutable executable path. Desktop hosts may
terminate this local command to cancel bootstrap; Desktop does so from its Main-owned pre-Workbench
progress window without exposing artifact paths, SSH options, or credentials to Renderer.

After an interactive SSH TUI has started, a connection loss returns only the durable Session and
Thread identity to the CLI host. The host retries the same verified runtime for 30 seconds with
250ms-to-2s backoff, then starts a fresh TUI connection and reloads the canonical Thread snapshot.
Requests that were in flight and actions queued behind them are discarded rather than replayed.
Runtime disappearance, schema changes, protocol stream failures, and server rejection stop
recovery immediately. The Remote workspace is displayed in the TUI, while local `@file` scanning
is disabled so a local checkout cannot be projected into the Remote conversation; Remote path
completion awaits an App Server-owned contract.

An unpackaged development build has no implicit release trust binding. Use the existing local
bundle explicitly when exercising automatic preparation:

```bash
ash remote connect --name work \
  --runtime-catalog /absolute/path/to/catalog.json \
  --runtime-catalog-sha256 <catalog-sha256> \
  --check
```

Ash-managed installations keep immutable complete packages below a version store and switch a
stable launcher to the selected package. `[tui].autoUpdate` is one of `latest`, `stable`, or
`never`; the first two check at local TUI startup and hourly while it remains open, with network
checks limited to once per six hours per channel. `latest` follows each GitHub Release, while
`stable` follows only versions explicitly promoted by `.github/workflows/ash-code-promote.yml`.
Download, archive extraction and complete package identity validation use the shared update/package libraries. The CLI owns its update schedule, release selection, installation layout and notices.
Each update requires an Ed25519 descriptor signed by the release key stored outside the repository,
then verifies the archive SHA-256 and every file digest in `ash-package.json`. Source builds and
packages outside this layout are never rewritten, and changing streams never downgrades an installed
version. Published macOS and Windows executables also carry platform code signatures; macOS release
ZIPs are submitted to Apple notarization before the update descriptor is signed. A completed
background install uses the existing TUI notice row and takes effect after
restart; failures are retained for `ash update --status`. Run `ash update` or
`ash update --channel stable` for an immediate check. Install the latest managed package directly
with:

```bash
curl -fsSL https://chogng.github.io/ash/cli/install.sh | sh
```

Windows PowerShell uses:

```powershell
irm https://chogng.github.io/ash/cli/install.ps1 | iex
```

### 卸载与保留数据

`ash uninstall` 卸载当前托管 CLI，默认保留设置、账户和历史；`ash uninstall --purge` 同时清除该安装独占的 Ash 数据及其凭据加密密钥。先关闭使用该安装的终端。卸载助手等待当前命令退出后执行，命令打印报告路径；报告的 `status` 为 `complete` 才表示完成，`failed` 包含可重试的错误，`retained` 列出保留项。Windows 桌面卸载器提供相同选择，静默卸载使用 `/ASHDATAMODE=keep-data` 或 `/ASHDATAMODE=purge`。

安装记录追踪实际使用过的 profile。其他桌面/CLI 仍在使用的目录和共享组件始终保留；未登记的历史 profile 或 Electron 数据目录、未知文件、改过的启动器、工作树、仓库和外部目录链接也保留。彻底卸载不会删除用户代码、其他产品的账户目录或独立 Remote 安装。Windows 系统规则和沙箱需要同一账户的管理员权限；清理不了时保留安装记录并报告失败。沙箱只在默认安装记录能够确认本用户的默认 profile 已没有其他消费者时清理，其他用户的运行时会阻止服务卸载。

安装记录和卸载报告保存在系统本地数据目录下的 `Ash/installation-registry`，共享启动器锁保留用于串行化其他安装。这些少量记录是有意保留的诊断信息。保留数据后重装仍可选择彻底卸载。CLI 升级回收确认空闲的旧包，保留当前版本、一个回退版本和运行中使用的版本；不删除无归属标记的临时目录。Windows 桌面升级按文件清单和哈希清理旧版本淘汰的文件，修改过的文件保留。

Windows 原生清理验收使用生产 Inno 脚本、当前构建的 `ash-app-server-daemon.exe`、独立 AppId 和快捷方式名称。设置 `ISCC_PATH`、`ASH_INSTALLATION_TEST_DAEMON` 后，运行 `node test/smoke/run.ts electron-release test/smoke/areas/windows/installation-cleanup.spec.ts`，覆盖升级、两种卸载方式、重装、运行锁、目录链接、共享数据及系统登记清理；测试数据全部位于独立临时目录。完整发布包的窗口、编辑和重启验收仍由 `release-package.spec.ts` 在一次性 CI 主机执行。

### Startup announcements

Ash Code fetches `announcement_tip.toml` from `chogng/ash`'s `main` branch once per
interactive launch, in a background request. Local, resumed and SSH conversations
use the installed local client's version and OS. Source builds also receive
announcements; `[tui].autoUpdate = "never"` only disables automatic installation.
Workspace changes and reconnects reuse the fetched announcement. Noninteractive
commands do not fetch it.

To publish a notice without releasing new binaries, edit the root
[announcement list](../announcement_tip.toml) and publish the change to `main`.
The checked-in list is empty until there is a real notice. Rules and limits are
documented by [product-update](../docs/product-updates.md#共享领域契约). Fullscreen and
inline show the localized notice as wrapped plain text above the page; it stays
visible during the launch and does not replace the current draft or steal focus.
Very short terminals reserve at least four rows for the page and may clip the
notice. A missing locale, failed request or invalid feed displays no notice.

`ASH_ANNOUNCEMENT_URL` selects another announcement feed, including loopback HTTP
for local verification. An empty value disables the request. It is independent of
the authenticated software-update endpoints and cannot change what gets installed.

The [Pages workflow](../.github/workflows/pages.yml) publishes both installers under
`/cli/` from the latest stable release after platform publication, on an installer change,
or on manual dispatch. Until the first stable release, the workflow keeps the previously
published scripts. Installation requires matching packages on GitHub Releases.
The same deployment builds [Component Explorer](https://chogng.github.io/ash/ui/)
from `main`. See the [component publishing guide](../test/componentFixtures/README.md#static-website-and-index).

On macOS, Linux, and WSL, ensure `~/.local/bin` is on `PATH` to invoke `ash` after installation.

The verified download invokes the internal `install-managed` entry point. Bootstrap and updates
share the installation's OS file lock, immutable package publication, package identity checks,
and atomic `current` replacement. A concurrent publisher fails without changing the selection
and can be retried. Staging lives on the destination filesystem so temporary-directory volume
boundaries do not affect publication. Existing unrelated launchers are preserved.
On Windows, an ASCII `ash.cmd` calls an immutable `ash-launcher.exe` adapter, hard-linked from
the initial CLI package when possible. Its adjacent UTF-8 `ash-launcher.json` binds the install
root; only that root's `current` pointer selects the product version. The adapter runs before
product parsing and internal helper roles, forwards OS arguments, and preserves the child exit
code. It does not depend on a console or a code page. Reinstallation migrates the exact legacy
Ash command file while preserving other launchers. Unix App Server forwarding replaces the CLI
process, preserving its PID and signal-based exit status.

`cli/tests/remote_connect.rs` exercises target resolution, the real local Remote Server
broker, trusted runtime preparation, and `--check` through a fake OpenSSH executable.
`cli/tests/remote_connect_interactive.rs` runs the real CLI/TUI in a PTY, cuts the first
SSH proxy after the TUI is ready, proves the replacement generation reads the durable Session and
Thread, and exits through the terminal input path.

## 验证

```text
just check ash-cli
just test ash-utils-cli
just test ash-utils-cargo-bin
just test ash-cli --lib
python3 -B scripts/cargo.py build -p ash-cli --bin ash -p ash-app-server --bin ash-app-server -p ash-app-server-daemon --bin ash-app-server-daemon --profile ci-test --locked
just test-processes ash-cli --test commands --test stdio
just rust-warnings ash-cli
just dependencies
```

- `src/cli_tests.rs` 和 `src/exec_tests.rs` 验证命令图、帮助、透传与参数到实际执行模式的转换。
- `login_tests.rs` 验证精确登录身份、失败与断线处理。
- `tests/commands.rs` 使用独立的临时 `ASH_HOME`、`CODEX_HOME`、`ZCODE_DATA_BASE_DIR` 和真实 CLI；夹具启动并回收 daemon，验证跨进程配置、插件权限、会话生命周期、诊断和退出码。使用 `test-processes` 在 Cargo 的 Windows Job 外运行，以验证版本切换时 daemon 的独立生命周期；普通 `test` 的 Job 禁止该进程脱离，导致创建失败。
- `tests/stdio.rs` 验证 App Server stdio 握手、目录隔离，以及显式 shutdown 和 Drop 后立即删除 profile。客户端先关闭 stdin，再等待转发的服务进程退出，确保 Windows SQLite 句柄已释放。Unix 用例另检查 CLI、真实服务端和 SSH 传输的 PID 已退出，并用 `lsof` 检查目录内没有打开的文件；删除成功不能替代句柄检查。真实 OpenSSH 回环用例使用临时密钥和严格 host-key 校验，覆盖 shutdown 与 Drop；独立后台应跨连接保留，随后由正式 stop 命令关闭并回收。夹具所需 `lsof`、`ssh-keygen`、`/usr/bin/ssh` 和 `/usr/sbin/sshd` 缺失时测试失败。运行前同一 profile 构建 CLI、App Server、独立 daemon、Remote Server 和 JS Extension Host，并按 Ash 的 runtime lock 准备 ripgrep，通过 `ASH_RG_PATH` 提供给宿主；Linux/macOS 由 `rust-warnings.yml` 的 `stdio-lifecycle` 作业运行完整目标。完整 TUI 行为使用产品已有 PTY 场景。
- `tests/commands.rs` 中的 `app_` 用例无需 App Server，验证真实 CLI 启动、路径透传、错误和中文帮助。设置 `ASH_CLI_EXECUTABLE` 为编译出的 `ash` 的绝对路径后，执行 `pnpm run test:smoke:ui:no-compile test/smoke/areas/windows/launch.spec.ts --grep 'ash app hands'`，通过真实 Electron 窗口验证交接；Unix 覆盖可执行文件，macOS 另覆盖 `.app` 与 LaunchServices。
