# 构建与开发

所有命令均在仓库根目录执行。首次开发先[准备环境](#构建入口)并[初始化](#初始化)，再按[Products and hosts](architecture.md#products-and-hosts)选择入口。

| 任务         | 入口                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 启动开发环境 | [桌面端和 TUI](#启动)、[前端启动与热更新](frontend.md#启动项目)、[Dev Container](#dev-containerlinux-desktopweb-与后端)                                |
| 编译或组包   | [产品与 Rust](#构建与维护)、[前端构建](#前端构建)、[共享运行包](#共享运行包)、[组包与签名](#共享包布局与发布)、[发布符号](#发布调试符号与离线崩溃解析) |
| 验证改动     | [测试](#测试)、[前端测试](#前端测试)、[提交前验证](#提交前本地验证与-ci)、[CI 检查](#ci-检查)                                                          |
| 排查构建问题 | [Electron 安装失败](#electron-安装失败)、[输出布局](#输出布局)、[清理与缓存](#清理与缓存)、[协议生成](#协议生成与复用)                                 |
| 分析耗时     | [Rust 依赖检查与构建测量](#rust-依赖检查与构建测量)、[历史记录](#历史测量与适用范围)                                                                   |

## 构建入口

工具版本以仓库配置为准。

| 工具          | 版本来源                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| Rust          | [`rust-toolchain.toml`](../rust-toolchain.toml)                                                               |
| Git           | [共享 Git 最低版本要求](../crates/git/README.md#git-版本要求)                                                 |
| Node.js       | [`.nvmrc`](../.nvmrc)；pnpm 使用 [`package.json`](../package.json) 中的 `devEngines.runtime` 自动获取固定版本 |
| pnpm          | 根 [`package.json`](../package.json) 的 `packageManager`，安装方法见[初始化](#初始化)                         |
| Python        | [`scripts/pyproject.toml`](../scripts/pyproject.toml) 的 `requires-python`，建议 3.12                         |
| uv            | [`scripts/pyproject.toml`](../scripts/pyproject.toml) 的 `tool.uv.required-version`                           |
| Just          | [`.just-version`](../.just-version)，安装对应版本并确保 `just` 在 PATH 中                                     |
| Bazel（按需） | Bazelisk 读取 [`.bazelversion`](../.bazelversion)                                                             |

### macOS 与 Linux 开发环境

macOS 架构支持范围见 [Getting started](../README.md#getting-started)。

安装 Rust、Just、仓库要求的 uv 和 Python 3.11 及以上版本。首次初始化使用 PATH 中的 `python3`；确认 `python3 -c 'import tomllib'` 成功。macOS 自带 Python 可能不满足要求，可用 `uv run --python 3.12 just install` 初始化；Apple Silicon 上的 Homebrew Python 3.12 也可将 `/opt/homebrew/opt/python@3.12/libexec/bin` 放在 PATH 前部。初始化后，Just 和前端构建入口优先复用 `scripts/.venv`，日常启动无需再包装 `uv run`。

完整后端包使用锁定的 [LiveKit Server 预编译产物](../third_party/livekit/README.md)，无需安装 Go。Linux 的完整后端构建需要 ALSA 开发库；沙箱构建需要 C 编译器和 libcap，见 [共享包构建](#共享包布局与发布)。

开发版默认在系统应用数据目录下使用独立的 `ash-dev` 目录。macOS 使用 `~/Library/Application Support/ash-dev`，Windows 使用 `%APPDATA%\ash-dev`，Linux 使用 `$XDG_CONFIG_HOME/ash-dev`（默认 `~/.config/ash-dev`）。各工作树共享该目录。Desktop 使用其中的 `profile` 和 `user-data`，开发 Web 使用 `web-profile`。

开发凭据存放在对应 profile 的 `development-secrets/values/` 私有文件中，Unix 目录权限为 `0700`、文件为 `0600`，Windows 使用仅当前账户可访问的 DACL。文件未加密，同一账户运行的应用可以读取。开发后端不自动生成签名证书，也不为默认凭据存储访问系统钥匙串；可在 Models 设置中显式切换加密存储以测试钥匙串集成。

正式 Desktop 继续默认使用系统钥匙串和加密文件。开发版启动不会迁移或覆盖原 `secrets/` 中的加密凭据；已有开发 API Key 需要重新输入到新的开发存储，原加密存储仍可通过原有授权流程恢复。自动化测试仍默认使用内存存储，持久化场景单独启用文件存储。

### Windows 开发环境

安装下列工具后，使用对应目标架构的 **Visual Studio Developer PowerShell** 构建。已安装的 Ash 产品不依赖这些开发工具。

| 工具                         | 安装要求                                                                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visual Studio Build Tools    | 2022 / MSVC v143，选择“使用 C++ 的桌面开发”和 Windows SDK                                                                                                                               |
| Visual Studio English 语言包 | 在 Installer 中补装，避免中文链接器进度被 Rust 误报为 warning                                                                                                                           |
| PowerShell 7                 | 支持 `-CommandWithArgs`；`just install` 可通过 winget 安装缺失的工具                                                                                                                    |
| Python                       | `python` 命令指向满足仓库要求的版本                                                                                                                                                     |
| uv                           | 安装 `scripts/pyproject.toml` 要求的版本并加入 PATH                                                                                                                                     |
| Git、ripgrep、CMake          | 安装并加入 PATH                                                                                                                                                                         |
| LLVM/Clang                   | Visual Studio Installer 中安装 C++ Clang tools，或安装完整 LLVM；符号测试需要 `llvm-pdbutil.exe`、`llvm-symbolizer.exe`。自定义安装路径时，`LIBCLANG_PATH` 指向含 `libclang.dll` 的目录 |
| Bazelisk（按需）             | 运行 Bazel 测试前，将 `BAZEL_SH` 设为 Git Bash 路径                                                                                                                                     |

无需全局设置 `CC`、`CXX`。Windows 桌面构建和平台验证在 Windows 上完成；Dev Container 用于 Linux 开发。

Windows x64 的 Cargo 链接默认使用 Rust 工具链自带的 `rust-lld`；MSVC 和 Windows SDK 仍用于 C/C++ 依赖与系统库。配置位于 `.cargo/config.toml` 的 `target.x86_64-pc-windows-msvc`，与其他平台共用源码和开发入口。首次切换链接器会使 Cargo 重建受影响的缓存；后续编辑复用增量产物。Windows ARM64、macOS 和 Linux 保留各自原有配置。按目标选择链接器的规则见 [Cargo 配置文档](https://doc.rust-lang.org/stable/cargo/reference/config.html#targettriplelinker)。

### 复用 AWS-LC 静态库

有同目标、同 CRT 的 AWS-LC 静态安装时，开发后端和仓库 Cargo 入口可以通过 `ASH_AWS_LC_ARTIFACT` 复用它。安装目录包含 `include/openssl/`、`lib/crypto.lib`（Windows）或 `lib/libcrypto.a`，以及与该库符号前缀匹配的 `share/rust/aws_lc_bindings.rs`。启用 AWS-LC `ssl` feature 的构建还需要对应的静态 SSL 库和联合绑定。绑定使用 AWS-LC 的 CMake 安装输出。

```powershell
scripts/.venv/Scripts/python.exe -m build.lib.aws_lc C:/native/aws-lc --target x86_64-pc-windows-msvc
$env:ASH_AWS_LC_ARTIFACT = "C:/native/aws-lc"
pnpm prepare:backend
```

首次命令记录 Cargo.lock 中的 `aws-lc-sys` 版本、目标和文件摘要。切换版本或工具链 ABI 时使用新的安装目录。构建校验摘要后交给 `aws-lc-sys` 的系统安装模式，维持静态链接。未设置变量时使用原有 Cargo 路径。

### 初始化

1. 使用 [pnpm 独立安装方式](https://pnpm.io/installation/)，安装根 [`package.json`](../package.json) 的 `packageManager` 指定版本。仓库安装检查要求版本一致。
2. 执行 `pnpm install`，安装 Node workspace 依赖。
3. 执行 `just install`，先检查 Rust 和当前平台的符号工具，再获取 Cargo 依赖并通过 uv 同步 `scripts/uv.lock` 中固定的 Ruff 和 codespell 到 `scripts/.venv`。Windows 缺少 PowerShell 7 时，此步骤会安装它；随后重启终端和编辑器以更新 PATH。

可单独运行 `just check-build-tools` 检查工具路径和可执行性；全量 `just test-python build` 和默认 Python 测试入口会在任何测试开始前执行同一预检，一次列出全部缺失或不可用的工具。Windows 自动发现 PATH、标准 LLVM 安装目录及 `vswhere` 返回的 Visual Studio LLVM 目录，按宿主架构选择工具，无需为了交叉编译改用目标架构工具。自定义 LLVM 可设置 `ASH_LLVM_BIN` 指向其 `bin`。Linux 符号测试需要 `llvm-nm`、`llvm-objcopy`、`llvm-strip`、`llvm-dwarfdump`、`llvm-symbolizer`（Debian/Ubuntu 可安装 `llvm`）；macOS 使用 Xcode 命令行工具，并检查 LLDB 的 Python 支持。

直接执行 `node` 时使用 `.nvmrc` 指定版本；pnpm 脚本使用仓库固定的 Node。Just 和 Node 启动的 Python 构建工具优先使用初始化创建的 `scripts/.venv`。Node 入口可用 `PYTHON` 显式指定解释器，Just 可用 `just --set python <解释器路径> <命令>` 覆盖；尚未初始化时，Just 使用 Windows 的 `python` 或其他平台的 `python3`。

Python 工具依赖只在 [`scripts/pyproject.toml`](../scripts/pyproject.toml) 声明，解析结果及下载哈希由提交的 [`scripts/uv.lock`](../scripts/uv.lock) 保存。修改依赖后执行 `uv lock --project scripts`，再运行 `just install-python`。安装入口和 CI 都使用 `uv sync --locked`；声明与锁文件不一致时失败，不自动改写锁文件。同步复用选定的 Python，不下载其他解释器，也不从源码构建依赖。

pnpm 根据 `devEngines.runtime` 下载并使用固定的 Node 版本，通常不需要单独安装 Node。`pnpm install` 可在 PowerShell 与 Bash 中执行。运行 Electron 或 Browser Workbench 前需要前端依赖；只开发 CLI/TUI 时按所需 Rust 工具和后端资源准备环境。

#### Electron 安装失败

遇到 `ERR_PNPM_ENOENT`、`electron_tmp` 或 Electron 目录 rename 错误时，关闭本项目的 Electron、Vite 和相关 Node 进程，再在仓库根目录重建依赖：

```powershell
Remove-Item -LiteralPath .\node_modules -Recurse -Force
pnpm install
pnpm dev
```

这里只删除生成的依赖目录。Electron 安装脚本由 [pnpm-workspace.yaml](../pnpm-workspace.yaml) 的 `allowBuilds` 管理。

## 项目命令

### 启动

| 产品                 | 命令            | F5 配置          |
| -------------------- | --------------- | ---------------- |
| 完整 Electron 桌面端 | `just ash`      | `Ash`            |
| 终端界面             | `just ash-code` | `Ash Code (TUI)` |

仅前端、只监听前端、完整 Web 和独立编辑器的区别及对应命令见 [前端启动方式](frontend.md#启动项目)。

### 独立更新内置 Rust 编辑器扩展

Desktop 的 `pnpm dev` 或 `just ash` 首次启动会准备完整开发包。更新到支持此模式的宿主和监听器后，保存下列扩展 `src/` 下的 Rust 实现，监听器会只构建并发布对应程序。已有开发包也可手动发布，例如执行 `node build/python.ts -B build/desktop/develop.py --extension-only git`。只执行 Cargo 构建不会切换正在使用的程序。

- [构建清单](../build/source-layout.json) 中的名称可直接传给 `--extension-only`，包括 `git`、`markdown-language-features`、`markdown-math`、`remote-ssh`、`debug-javascript`、`debug-lldb` 和 `debug-server-ready`。
- [开发发布器](../build/desktop/develop.py) 把程序绑定到当前 App Server 版本，原子替换 `.build/desktop/dev/app-server/<程序名>/current.json`。编译失败保留上一版。程序内容相同不切换实例。JavaScript 调试器随附同一基础版本的启动脚本和适配器资源。
- [宿主](../crates/app-server/src/server/extension_host_runtime/product.rs) 在开发模式的健康检查中读取指针，校验基础版本和内容摘要。版本变化会结束该扩展的旧实例并通知客户端，旧调用失效。Git 按窗口重新激活，按需扩展等到下次匹配事件才启动。更新不会迁移扩展内部的临时状态，也不会自动重放写操作。
- 清单、翻译、预览脚本等资源变更走完整准备。共享 SDK、锁文件及混合的宿主修改仍走后端构建，可能重启 App Server。发行包和按需下载的调试器使用产品选定的版本。独立发布只面向 Desktop 开发包中的本地程序。

### 独立更新 GitHub 工具目录

[Symphony 同步规则](../extensions/github/src/issue_sync.rs)和 [PR 写操作](../extensions/github/src/pull_requests.rs)复用同一条发布链路。首次接入要更新共享契约、宿主和扩展。此后只改上述实现，下一次请求就会选用新程序。修改 `crates/github` 中的共享类型仍会重编宿主。

Desktop 开发包也支持 `node build/python.ts -B build/desktop/develop.py --extension-only github`。开发监听器识别 [GitHub 工具目录](../extensions/github/agent/tools.yaml) 和 `extensions/github/src/` 下的 Rust 文件。首次切换到支持此功能的版本需要更新宿主、开发包和监听器。后续单独改动这些文件只发布 `ash-github-extension`。扩展清单、翻译和混合修改仍走完整构建。

- 发布器调用新编译程序的 `--export-agent-catalog`，把确切的目录和可执行文件放入同一个版本。每个版本绑定当前开发包，使用与编辑器扩展相同的摘要检查和租约。单独执行 Cargo 构建不会发布。
- [目录读取器](../crates/app-server/src/github_extension/catalog.rs) 先校验版本、操作和参数约束。运行中的宿主遇到错误会保留上一份有效目录。各工作目录按自己的权限重新组合工具，通知工具列表与扩展权限页。更改定义会改变对应的权限摘要。
- GitHub API 扩展按用户配置共享，下次请求才启动新程序。已有调用保留使用中版本的租约。发现和离线导出无需启动 API 服务或登录。发行包直接读取随包资源。

### 独立更新比较判决规则

首次接入需要更新宿主、开发包和监听器。在 Desktop 开发模式下，单独保存 [app-tools 校验器](../crates/ext/app-tools/verdict/src/main.rs) 目录下的 Rust 源文件，只编译和发布 `ash-app-tools-verdict`。也可以在已有开发包上运行 `node build/python.ts -B build/desktop/develop.py --extension-only app-tools`。修改进程内的 `crates/ext/app-tools/src/` 或共享契约仍需重编宿主。直接使用 Cargo 时需同时构建 `-p ash-app-server -p ash-app-tools-verdict`，将两个程序放在同一目录。

[宿主](../crates/app-server/src/server/request_processors/app_tools.rs) 从调用者当前轮次提取唯一的冻结清单，确认已成功读取且没有成功提交过判决。[调用入口](../crates/app-server/src/server/comparison_verdict.rs) 每次提交时选取与当前开发包匹配且通过摘要校验的版本，保留在途调用的租约。发行包使用随包程序。校验器只收到角色、候选编号与状态、待校验判决。宿主只接受成功退出并明确通过的结果，原样返回判决。程序缺失、超时或输出异常时拒绝提交，失败不会耗掉提交机会。

### 独立更新连接器操作规则

[connectors 扩展](../crates/ext/connectors/catalog/src/main.rs) 的 `connector_dto` 和 `oauth_connected_actions` 决定各连接状态下展示的操作和 OAuth 登录方式。首次接入要更新宿主、开发包和监听器。之后在 Desktop 开发模式下单独保存 `crates/ext/connectors/catalog/src/` 内的 Rust 文件，监听器只编译和发布 `ash-connectors-catalog`。也可手动运行 `node build/python.ts -B build/desktop/develop.py --extension-only connectors`。直接使用 Cargo 时需同时构建 `-p ash-app-server -p ash-connectors-catalog` 并将程序放在同一目录。进程内的 `crates/ext/connectors/src/` 和共享协议仍走宿主构建。

- 扩展不接收请求数据，按 MCP 绑定、浏览器 OAuth、设备码 OAuth、设备远程撤销四项能力导出 16 组规则。[宿主](../crates/app-server/src/server/connector_catalog.rs) 在下一次 `connector/list` 加载并校验新表，同版本并发请求共享一次导出。发布沿用 [app-tools 的程序选择和租约](../crates/app-server/src/server/extension_binary.rs)。发行包使用随包程序。
- [请求处理器](../crates/app-server/src/server/request_processors/connectors.rs) 按当前快照和服务实际支持的能力选择规则，投影账号、连接版本和清理状态。操作列表只控制展示。宿主继续验证调用方，写操作仍经原有授权、版本和密钥服务，保留断连后的清理重试。
- 发布与当前开发包不匹配或摘要损坏时，保留上一个已选程序。程序缺失、超时、导出版本不匹配、组合缺失或输出包含未知字段时，列表返回 `ConnectorsUnavailable`。恢复有效版本后可再次读取。

### 独立更新听写和语音会话规则

首次接入需要更新宿主、开发包和监听器。之后在 Desktop 开发模式下，保存下表目录中的 Rust 源码会独立编译并发布对应程序。已有开发包也支持手动运行 `node build/python.ts -B build/desktop/develop.py --extension-only <模块>`。

| 模块             | 独立源码                                                | 程序                   | 生效时机                                                 |
| ---------------- | ------------------------------------------------------- | ---------------------- | -------------------------------------------------------- |
| `realtime-voice` | [听写规则](../crates/realtime-voice/policy/src/main.rs) | `ash-dictation-policy` | 下一次查询选项、启动听写或清理文字                       |
| `voice-agent`    | [会话规则](../crates/voice-agent/policy/src/main.rs)    | `ash-voice-policy`     | 下一次查询语音选项或启动新会话。现有通话保留启动时的规则 |

听写规则声明云端模型、转写协议、语言提示、偏好使用方式、清理指令和输出预算。会话规则声明候选连接、协议筛选、指令、上下文预算和任务播报方式。[宿主](../crates/app-server/src/server/speech_policy.rs) 校验导出版本、协议与账号绑定、历史消息上限和允许使用的播报标签。导出程序不接收请求数据、音频、转写、个人偏好或凭据。每个版本只需成功导出一次，音频帧和任务事件不触发版本检查。

宿主继续负责本机媒体准入、直接凭据检查、原始会话和线程归属、设备和房间权限、听写与通话互斥、输入租约、取消、旧媒体事件隔离和用量记录。缺失或无效的规则不能启动新会话，停止和取消不依赖规则程序。

直接使用 Cargo 时，需同时构建 `-p ash-app-server -p ash-dictation-policy -p ash-voice-policy` 并将程序放在同一目录。修改进程内的 `crates/realtime-voice/src/`、`crates/voice-agent/src/`、共享协议或权限边界仍需重编宿主。

### 独立更新账号用量规则

首次接入需更新宿主、开发包和监听器。在 Desktop 开发模式下单独保存下表 `usage/src/` 中的 Rust 文件，发布后的下一次 `account/rateLimits/read` 即使用新版本。也可运行 `node build/python.ts -B build/desktop/develop.py --extension-only <模块>`。手动用 Cargo 构建时，宿主和所需程序放在同一目录。发行包随包交付四个程序。见[独立更新实测](#2026-12-26-账号用量规则独立更新)。

| 模块        | 规则入口                                           | 程序                  | 负责的转换                                                                       |
| ----------- | -------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `chatgpt`   | [ChatGPT](../crates/chatgpt/usage/src/main.rs)     | `ash-chatgpt-usage`   | 主次窗口、重置时间、模型限制和积分余额                                           |
| `kimi`      | [Kimi](../crates/kimi/usage/src/main.rs)           | `ash-kimi-usage`      | 订阅窗口及 `provider/subscriptionQuota/read` 的 Desktop 总量、月度用量和到期时间 |
| `glm`       | [GLM](../crates/glm/usage/src/main.rs)             | `ash-glm-usage`       | 两个地区的 Coding Plan 额度和毫秒时间戳、Start Plan 计量单位和周期               |
| `supergrok` | [SuperGrok](../crates/supergrok/usage/src/main.rs) | `ash-supergrok-usage` | 小数用量、账期和以美分表示的精确余额                                             |

[账号处理器](../crates/app-server/src/server/request_processors/account.rs)通过原有登录服务和供应商客户端选择账号、读取凭据、发起请求、检查身份并处理取消。Start Plan 的有效模型筛选和访问授权仍在进程内。[宿主](../crates/app-server/src/server/account_usage.rs)只传递转换所需的套餐和用量数据，不传递账号身份、密钥、历史账单或续订授权。程序只能返回展示数据，RPC 的供应商和账号 ID 由宿主绑定。

每次读取使用[独立程序发布和租约](../crates/app-server/src/server/extension_binary.rs)。基线或摘要无效时保留已选版本。在途调用持有原版本。新进程不继承宿主环境，输入和输出各限 512 KiB。程序缺失、5 秒超时、版本或结果类型不符时返回 `AccountOperationFailed`，取消返回 `RequestCancelled`。修改[共享契约](../crates/account-usage/src/lib.rs)、进程内账号服务或 HTTP 类型仍需重编宿主。

### 独立更新扩展推荐和离线插件清单

首次接入需更新宿主、开发包和监听器。Desktop 开发模式下，保存下表任一文件会单独发布该资源。也可执行 `node build/python.ts -B build/desktop/develop.py --extension-only <名称>`。后续增量构建宿主时，两份资源会随新基线一起发布。见[热更新和编译实测](#2026-12-26-产品资源独立更新与-runtime-复测)。

| 名称                        | 源文件                                                             | 生效时机                                                                                         |
| --------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `extension-recommendations` | [产品推荐目录](../resources/extension-recommendations.json)        | 下次 `extensions/recommendations/environment` 读取。IDE 刷新推荐时同时获取推荐规则和本机探测结果 |
| `offline-plugins`           | [离线发布清单](../resources/product-services/offline-plugins.json) | 现有插件管理器下次校验离线安装、查询已安装版本详情或读取图标时                                   |

发行包使用 `ash-resources/` 中的固定相对路径和 `ash-package.json` 的文件摘要。开发包通过[发布仓库](../build/lib/development_store.py)独立更新两份文档。[宿主](../crates/app-server/src/server/product_resources.rs)检查运行目录、基线、清单摘要、文件类型、单链接、1 MiB 上限和内容摘要，在租约内解析整份配置。新版本无效时保留已选快照。在途操作继续使用原快照。无可信来源时跳过程序探测并拒绝离线授权。直接运行裸 Cargo 产物不会从工作区、用户配置或 `ASH_PRODUCT_SERVICES_PATH` 旁边寻找这两份文件。

推荐请求不接受程序名或路径。只有通过目录校验的程序名才能在绝对 PATH 目录中查找，宿主只检查文件和执行位。旧宿主未提供目录或连接断开时，IDE 可用随客户端打包的推荐数据，不能自行探测程序。离线包仍须通过解包内容摘要、身份和能力校验。移除清单条目会撤回相应的离线安装许可，不会删除已安装内容或更改现有使用权。

### 独立更新语言服务配置

首次使用此功能时，Desktop 需要用新宿主和监听器启动一次完整开发包。之后 `pnpm dev` 或 `just ash` 监听以下编辑。已有开发包也可以手动执行对应命令。

| 扩展                                                       | 独立更新范围                                                                           | 手动发布                                                                              |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [Rust](../extensions/rust/package.json)                    | `ashLanguageServers.servers[0]` 的 `initializeFromSettings` 和 `initializationOptions` | `node build/python.ts -B build/desktop/develop.py --extension-only rust`              |
| [TypeScript](../extensions/typescript-basics/package.json) | 同一声明的 `entrypoint` 及包内 `.mjs`、`.cjs` 服务脚本                                 | `node build/python.ts -B build/desktop/develop.py --extension-only typescript-basics` |

Rust 发布初始化配置。TypeScript 使用正式打包器生成入口脚本和随包运行依赖。两者都沿用开发包版本绑定、原子切换和租约。下一次语言请求读取新版本，仅回收启动策略改变的服务。发布或校验失败时继续使用上一份有效配置。其他清单字段、依赖或宿主源码的混合修改走完整构建。发行包不读取开发发布目录。

实测数据见[语言服务独立发布](#2026-12-26-语言服务独立发布)。

### 构建与维护

| 命令                                              | 结果                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------- |
| `just build`                                      | 构建两个产品及其开发所需服务程序                                           |
| `just build-code` / `just build-ash`              | 构建指定产品                                                               |
| `just build-rust`                                 | 构建根 Rust workspace                                                      |
| `just check <package>`                            | 检查指定 Rust 包                                                           |
| `just lint`                                       | 检查 Python 代码                                                           |
| `just spellcheck`                                 | 检查仓库源码和文档中的常见英文拼写错误                                     |
| `just fmt` / `just fmt-check`                     | 调用各语言工具，格式化或检查 Just、Rust、Python、TS/JS、配置与文档         |
| `just fmt <路径...>` / `just fmt-check <路径...>` | 只格式化或检查指定的仓库文件或目录                                         |
| `just fmt-check --changed <base-ref>`             | 检查相对基准分支共同祖先的提交、暂存、未暂存及未跟踪文件改动               |
| `just rust-format` / `just rust-format-check`     | 单独格式化或检查 Rust，不需要前端依赖                                      |
| `pnpm format:ts` / `pnpm format:ts:fix`           | 检查或格式化第一方 TS/JS；可追加文件或目录                                 |
| `pnpm format:config` / `pnpm format:config:fix`   | 用 Bun 检查或格式化 JSON、YAML、Markdown、CSS、HTML                        |
| `pnpm format` / `pnpm format:fix`                 | 检查或格式化上述前端源码、配置与文档                                       |
| `pnpm typecheck:build`                            | 检查 TypeScript 构建工具                                                   |
| `pnpm stylelint`                                  | 只读检查生产 CSS 的变量和选择器，报告文件、行和列；可追加文件、目录或 glob |
| `pnpm hygiene`                                    | 检查 CSS 变量和选择器，再用前端单测验证变量清单与注册表一致                |
| `pnpm stylelint:update`                           | 用真实颜色、尺寸注册表更新变量清单，保留组件变量；审阅生成差异后再检查     |
| `pnpm clean`                                      | 清理本地产物和 Python 缓存                                                 |

TS/JS 使用 TypeScript 格式化 API 和 [tsfmt.json](../tsfmt.json)，配置与文档使用仓库锁定的 `bun fmt` 和[格式规则](../.prettierrc.toml)，Rust 使用 `rustfmt.toml`，Python 使用固定版本 Ruff。全量、增量与编辑器入口均读取 [Git 排除规则](../.gitignore)和[格式化排除规则](../.prettierignore)。前端与 Rust 格式化入口只处理第一方源码；检查命令不修改文件。修改后优先检查受影响的文件，格式不符时运行对应 `:fix` 命令，完整格式检查见 [Formatting CI](../.github/workflows/format.yml)。

已提交的语言注册表和图标库由生成器在写入前使用相同 Bun 规则格式化，因此重新生成后可直接通过检查，不需要另跑修复命令。`.build/protocol` 中的协议 types 由 Rust 导出器管理，生成缓存保留内容和时间戳未变的文件；这些构建产物保留 Rust 导出格式。

VS Code 的 TS/JS、配置与文档保存格式化使用工作区推荐的 [Simple LSP Client](https://marketplace.visualstudio.com/items?itemName=wdomitrz.simple-lsp-client) 扩展的外部 formatter，以独立参数和 stdin 调用 `node_modules/bun/` 中的原生 Bun，文件名不经过 shell 解释。安装推荐扩展并完成 `pnpm install` 后，编辑器、增量脚本和 CI 使用同一 Bun 版本与规则；Markdown 内嵌代码保持原样。`pnpm test:format` 验证编辑器命令与 CI 的 TS、TSX、JS、JSX、JSON、JSONC、YAML、Markdown、CSS、HTML 输出一致。

真实保存接线由 [`build/formatEditor.test.ts`](../build/formatEditor.test.ts) 验证：使用独立 VS Code profile 打开合成工作区，修改未保存内容后执行保存，并比较编辑器、磁盘与 Bun 的输出，同时验证忽略文件保持原样、空结果和大段中文正确保存，以及带 shell 语法的文件名不会执行命令。先用 VS Code CLI 的 `--extensions-dir <隔离目录> --install-extension wdomitrz.simple-lsp-client@0.1.22` 安装扩展，再设置 `ASH_VSCODE_EXECUTABLE` 为桌面可执行文件、`ASH_FORMATTER_EXTENSIONS` 为该扩展目录，运行 `node --test build/formatEditor.test.ts`。未指定 VS Code 时该测试显式跳过；报告、截图与 trace 写入 `.build/formatter-editor-validation/`。

根 `package.json` 通过 `bun: "runtime:1.5.0"` 固定 Bun，由 pnpm 直接安装官方发布的原生 runtime；各平台归档与 SHA-256 校验值记录在 `pnpm-lock.yaml`。此路径不执行 npm `bun` 包的 postinstall，也不需要 Bun 补丁或 `pnpm rebuild bun`；`--ignore-scripts` 安装后即可使用。

增量入口复用上述格式化器和排除规则；Rust 按文件读取，不递归格式化其他模块。提交前显式运行检查并修复所需文件，CI 保留全仓格式检查。Just 版本不符时检查会明确失败，本地和 CI 都读取 `.just-version`。修改格式规则后执行全仓检查。

`just spellcheck` 使用固定版本 codespell，扫描范围和允许词分别由 [`.codespellrc`](../.codespellrc)、[`.codespellignore`](../.codespellignore) 维护。`pnpm stylelint` 检查生产 CSS 的变量与选择器；更新变量清单使用 `pnpm stylelint:update` 并审阅差异。

### 前端构建

独立前端构建复用已校验的协议。首次构建或协议输入变化时，先运行 `pnpm protocol:generate`，也可[从匹配的后端包恢复协议](#协议生成与复用)。

| 命令                       | 覆盖范围                                          |
| -------------------------- | ------------------------------------------------- |
| `pnpm build`               | Electron Main、Preload 和 Renderer                |
| `pnpm build:stanza`        | 独立编辑器                                        |
| `pnpm build:web`           | 不连接 App Server 的 Web 工作台                   |
| `pnpm build:web:full`      | 连接 App Server 的 Web 工作台                     |
| `pnpm prepare:desktop`     | 准备 Electron、原生模块和生成文件，必要时生成协议 |
| `pnpm prepare:backend`     | 准备 Desktop 后端包                               |
| `pnpm prepare:backend:web` | 准备带 Node 的 Web 后端包                         |

两种 Web 构建共用输出目录，切换模式会覆盖上一次的产物。需要验证两种模式时，每次构建后先运行对应测试。完整 Desktop 和 Web 启动入口会自动准备后端。

### 共享运行包

`just ash-package` 构建完整开发包，`just ash-package-run` 使用该包启动 TUI。日常 `just ash-code` 只准备源码运行所需程序。

发布时按目标平台选择 `--target`，输出目录必须尚不存在。以下以 macOS arm64 为例，第一条命令随包提供 Node，第二条使用 Electron 提供的 Node。

```sh
python3 -B build/app_server.py \
  --target aarch64-apple-darwin \
  --package-dir /absolute/path/to/ash-package
```

```sh
python3 -B build/app_server.py \
  --target aarch64-apple-darwin \
  --javascript-runtime host-provided-node \
  --package-dir dist/ash-electron
```

包内容和签名顺序见[共享包布局](#共享包布局与发布)。Code 还需要[加入 CLI 并归档](../build/code/README.md)。

### Rust 模块与叶函数热更新实验

`ash-build` 是 Ash 自有的开发构建器，当前覆盖无状态的 `ash-app-server-diff` 适配器及其中一个登记的标量叶函数 `zero_based_line_index`。完整模块使用当前固定的 Cargo/rustc 检查和增量构建；符合限制的函数体修改会提取成无第三方依赖的临时 crate，由同一 Cargo/rustc 单独检查和编译。不需要安装或运行 rust-analyzer。构建器尚未接入通用函数语义分析、MIR 失效跟踪或 Cranelift JIT，不能当作 ra-jit 的等价替代；独立分析能力见下方桥接入口。

在启动 Electron 开发实例的同一终端设置独立目录，例如 Windows PowerShell：

```powershell
$env:ASH_RUST_LIVE_DIRECTORY = "$PWD\.build\desktop\dev\rust-live"
just live-build
pnpm dev
```

正常开发构建会启用 App Server 的 `rust-live` feature。此路径还要求 `debug_assertions`，默认 release 配置不编入装载路径。未设置环境变量时保留普通构建流程；退出实验时移除该变量并重新执行正常开发准备。

Electron Rust watcher 仅把 `crates/app-server-diff/src/` 内的 `.rs` 修改交给模块构建器；共享 diff 算法、其他 crate、协议和 Cargo 清单修改仍执行普通后端构建。已有完整构建失败时，后续模块保存也必须先重试该完整构建。Web watcher 保留原来的构建与选择流程。

初始化和 `just live-build` 建立完整模块基线。watcher 的适配器保存会请求常驻 `ash-build` 的函数路径，并通过独立的未修改 RA 桥接更新内存源码、检查类型／布局和 MIR：仅当其余源码、清单、工具链、模块代次以及函数签名和行／列占位保持一致时，单独编译该函数。当前支持参数、整数／布尔字面量、基本运算、条件表达式及列出的 `usize` 饱和／环绕算术方法；局部绑定、宏、外部名字、扩展方法、泛型和其他函数均回到完整模块编译。布局变化也保守回退，以免改变后续 `line!()`／`column!()` 的值。一次性 Python `--functions-only` 参数也通过相同桥接，但每次重载 RA；watcher 使用 `--serve` 复用分析库。依赖／协议保存关闭旧会话后执行完整构建，退出 watcher 通过 EOF 释放子进程及缓存租约。

函数 DLL 只交换 `usize` 和状态码，按完整模块的独立代次隔离。每次 diff 请求选择一次函数镜像，所有行和 hunk 使用同一代；编译错误保留上一版本，函数 panic 则用模块原生实现重新计算整个请求。编译器相关的语法与 TOML 依赖只在 `ash-dev-build` 的 `compiler` feature 下启用，宿主仅依赖装载器。生成 crate 复制实际 `dev`／`dev-small` 配置及 diff 包覆盖值，复用工作区 Cargo 配置中的目标、链接器、CRT 和缓存；自定义编译器／flags 等环境覆盖会保守回到完整模块。

模块通过版本化 C ABI 传递有界 JSON 字节，宿主同步复制返回内容，双方各自释放自己的 Rust 分配。模块发布在协议 schema hash 隔离的目录中，用内容摘要命名 DLL／动态库，校验可装载性和 ABI 后原子更新 `current.json`；借用检查或其他编译错误不会前移指针。请求持有当前模块的引用，更新时旧请求可以完成，之后的新请求使用新模块。加载异常保留上一可用模块；没有可用模块时使用宿主编译时的适配器并记录原因。

模块与函数对象暂不自动回收，清理实验发布目录前先退出加载它的开发宿主。构建产物继续使用现有 Cargo 缓存租约和预算，保持当前静态 CRT、链接器和 profile 参数。本地 ra-jit 提供了失效边界、不可变产物和运行时替换的设计参考；该实现未复制或依赖其 rust-analyzer 分支，也未改动本地 ra-jit 检出。

### 未修改 rust-analyzer 的分析桥接

`just analyze-rust <源路径> <UTF-8 字节偏移>` 通过独立进程调用上游 `ra_ap_* = 0.0.358`，不依赖 ra-jit 分支。已在真实 Ash 工作区验证函数、类型、布局、结构化 MIR 摘要、引用、声明宏及内存增量分析；过程宏和生成源码通过独立 Cargo fixture 验证。`ash-build` 已将桥接用于已注册标量函数的编译准入；机器码继续由 rustc 生成。使用、JSON 协议和能力缺口见 [Rust 分析桥接](rust-analysis.md)。

## 测试

| 命令                                            | 覆盖范围                                                 |
| ----------------------------------------------- | -------------------------------------------------------- |
| `just test <package>`                           | 指定 Rust 包                                             |
| `just test-processes <package> --test <target>` | 独立运行指定进程集成测试，支持多个 `--test` 和测试名过滤 |
| `just test-tui-unit <filter>`                   | TUI 库单测，默认使用 `ci-test`                           |
| `just test-tui <filter>`                        | 真实 CLI/TUI PTY 场景，服务程序与测试统一使用 `ci-test`  |
| `just test-python` / `just test-python build`   | 全部仓库 Python 测试，或仅构建工具测试                   |
| `pnpm test`                                     | Rust 协议验证、构建工具检查和前端单测                    |
| `pnpm test:build`                               | TypeScript 构建工具单测                                  |

### 前端测试

| 命令                            | 覆盖范围                                       |
| ------------------------------- | ---------------------------------------------- |
| `pnpm typecheck:renderer`       | Renderer 类型检查                              |
| `pnpm valid-layers-check`       | 检查分层依赖、宿主 API 和各运行环境的类型      |
| `pnpm test:main`                | 构建工具和前端单测                             |
| `pnpm test:integration`         | 浏览器集成测试                                 |
| `pnpm test:web`                 | 浏览器生产资源与本地文件操作，无 App Server    |
| `pnpm test:web:dev`             | 同一 Browser UI 项目，运行 Vite 开发资源       |
| `pnpm test:web-integration`     | 浏览器与真实 App Server                        |
| `pnpm test:desktop:smoke:ui`    | Electron UI，无 App Server                     |
| `pnpm run smoketest`            | 准备并运行 Electron 与真实 App Server 冒烟测试 |
| `pnpm run smoketest-no-compile` | 运行已准备好的同一套冒烟测试                   |
| `pnpm test:desktop:app`         | Code 模式的 Electron 编辑器应用测试            |

测试入口会准备对应输入；完整 Web 测试不构建 Electron Main/Preload。Electron UI、Browser UI 和真实后端测试使用各自的 Playwright 项目，失败时查看报告和 trace。

单元、编辑器和扩展单测可加 `--plan` 查看所选文件及原因，或加 `--affected` 按改动筛选。无法判断影响范围或共享运行时代码变化时运行全套。文件过滤未命中或执行零项测试会失败。单测默认最多并行四个进程，`--workers 1` 串行执行。

源码、生成文件、编译配置和依赖均未变化时，可用 `pnpm test:unit:no-compile` 或 `pnpm test:editor:unit:no-compile` 复跑。输入变化后重新编译。具体用例见[工作台回归场景](frontend.md#工作台回归场景)。

### 提交前本地验证与 CI

交付前在当前平台完成受影响范围的必要验证；已有诊断和通过结果覆盖当前输入时直接复用，无需为提交或推送重复构建。Rust 按所属包及受影响消费者使用下方的 `just verify`，可用 `--lib`、`--test <target>` 和 `--filter <test-name>` 缩小测试范围；前端按改动选择已有类型检查、构建以及按文件或场景过滤的测试入口。完整 workspace 回归与跨平台 CI 矩阵由远端工作流执行；本地全量复现仅在明确要求时运行。预计长时间验证前按 [测试规范](../.github/instructions/testing.instructions.md#learnings) 确认范围。

推送后，[已配置的 CI](#ci-检查) 继续验证提交的代码及对应平台、工作流环境。Windows 本地结果不代表 Linux 或 macOS 通过；本地执行构建、测试命令也不代表 GitHub 上的调度、权限、签名或上传流程已通过。工作流是否触发及覆盖哪些目标，以其事件和路径条件为准。

交付说明列出实际执行的命令、平台和结果。剩余验证应注明具体工作流或作业、平台或目标及本地无法覆盖的原因；缺少依赖或既有失败造成的阻塞也要明确说明。完整要求见 [测试规范](../.github/instructions/testing.instructions.md#本地结果与-ci-覆盖)。

### 固定开发步骤

以下入口由 [`scripts/workflow.py`](../scripts/workflow.py) 组织现有命令：

| 命令                           | 完成的步骤                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| `just context <file>`          | 列出所属 Cargo 包、适用规范与引用的 skill                                                          |
| `just verify <package>`        | 使用同一 `ci-test` profile 执行包级 `check`、`test`、`rust-warnings`；失败或没有通过任何用例时停止 |
| `just snapshot <path.snap>...` | 定位所属 TUI 测试并按组运行；展示待审阅差异，有待审阅基线时返回非零退出码                          |
| `just snapshot --pending`      | 汇总 TUI 的 `.snap.new`，按测试分组复跑并展示差异                                                  |

`verify` 支持 `--lib` 或可重复的 `--test <target>`、`--filter <test-name>`、`--features <features>` 和 `--profile <profile>`；目标选择与过滤条件只传给测试，feature 与 profile 传给三个步骤。对显式选择的集成测试，可加 `--process-tests` 使用独立进程测试入口，仍执行 check、测试通过数检查与 warning 检查。`verify` 和 `snapshot` 支持 `--plan`，只解析并展示命令，不编译或运行。路径可以使用仓库根目录下的相对路径或绝对路径。

只有 trait 契约或测试设施、由消费方覆盖行为的包，可以在自己的 Cargo 清单中声明
`[package.metadata.ash.verify]` 的 `test-packages` 列表。例如 `ash-core-api` 声明 `["ash-core"]`，
`ash-http-test-support` 声明三个共用 HTTPS 设施的消费方：check 和 warning 检查仍检查所属包，
测试按声明顺序运行消费方的真实行为用例。列表必须非空、名称不能重复，全部消费方必须属于
当前 workspace；测试过滤、feature 和 profile 同样应用到每个消费方，任何一套测试失败或
零通过用例都会停止验证。不声明该字段时测试所属包。

```sh
just context crates/tui/snapshots/fullscreen/composer/composer_focused.snap
just snapshot crates/tui/snapshots/fullscreen/composer/composer_focused.snap
just snapshot --pending --plan
just verify ash-utils-home-dir --lib
```

`snapshot` 覆盖 `crates/tui/snapshots/` 下由带字面量名称的断言生成的外部快照，接受 `.snap` 和 `.snap.new`，同一测试只运行一次。动态名称、共享 helper 中的断言和真实 PTY 快照使用所属测试入口。需要进程内 App Server 时传入 `--features in-process-tests`。运行生成 `.snap.new`，不直接覆盖基线。

按 [test-tui](../.agents/skills/test-tui/SKILL.md) 逐份审阅后，显式列出要接受的具体文件：

```sh
just snapshot crates/tui/snapshots/fullscreen/composer/composer_focused.snap --accept
```

`--accept` 必须显式列出已审阅文件，不能与 `--pending` 同用；接受后按组复跑测试。其他待审阅文件保留；目录中还有 `.snap.new` 时返回非零退出码并列出路径。

Windows Cargo 的测试 Job 禁止子进程脱离。验证共享 App Server 独立于启动者存活时，使用 `just verify ash-app-server --process-tests --test managed_lifecycle`，先由 Cargo 编译，再独立运行测试程序；单独复跑测试使用 `just test-processes ash-app-server --test managed_lifecycle`。此入口只接受显式选择的集成测试；普通测试使用 `just test`。

修改 TUI 后先运行受影响的单测，需要验证真实进程、终端信号或恢复时再运行 PTY 场景：

```sh
just test-tui-unit session_manager
just test-tui actual_tui_process_interrupts_an_inflight_http_stream
ASH_USE_INMEMORY_SECRETSTORAGE=1 just test-tui -- --test-threads=4 --skip actual_tui_sandbox_
```

整组 PTY 回归中的 Issues 场景会在测试进程内创建 App Server，因此需要为该进程设置测试密钥存储。macOS 所需的原生 watcher host 由 Cargo 包装器准备；真实沙箱场景由独立作业覆盖。

涉及进程内 App Server 的会话测试需显式启用功能：`just test-tui-unit conversation_flow_tests --features in-process-tests`。两个入口都可用 `just --set tui_profile <profile> ...` 覆盖配置；PTY 入口的服务程序和测试会一起切换。首次构建服务程序仍需时间。日常启动验证用 `just build-code`，使用 `dev-small`。

同一轮验证按单测、必要的 PTY 场景、warning 检查顺序运行；不要同时启动这些 Cargo 任务。`test-tui-unit` 和 `test-tui` 复用 `.build/cargo` 中同配置的产物，并发运行仍会等待 Cargo 构建锁。

### UI 场景录屏

场景录屏需要带 `drawtext` 滤镜的 FFmpeg：macOS 使用 `ffmpeg-full` 并将其 `bin` 加入 PATH，Windows 可安装 `Gyan.FFmpeg`，Linux 可安装 `ffmpeg`。

[test/scenario](../test/scenario) 的 Playwright 运行器保存步骤截图、trace、录屏、字幕 MP4 和 HTML 报告。

先执行 `pnpm run scenario:compile`。已有开发构建时运行 `node test/scenario/out/runScenario.js <scenario.cjs> --dev`，Web 场景增加 `--web --headless`。需要从构建开始准备时使用 `pnpm run scenario -- <scenario.cjs> --dev`。临时场景和证据放在 `.build/ash-playwright-mcp/`，证据位于 `evidence/` 子目录。

### Bazel TUI 场景测试

运行与 Linux CI 相同的 CLI/TUI 场景：

```sh
bazel test //cli:tui-real-scenarios --compilation_mode=opt \
  --test_output=errors --test_env=PATH --test_env=ASH_RG_PATH --test_env=ASH_TGREP_PATH \
  --test_arg=--test-threads=4 --test_arg=--skip --test_arg=actual_tui_sandbox_
```

`--test_env=PATH` 将固定版本 Node 的路径传给测试进程。`//cli:tui-real-scenarios` 运行同一组 CLI/TUI PTY 场景；先将锁定的 `rg`、`tgrep` 路径设为 `ASH_RG_PATH`、`ASH_TGREP_PATH`。优化构建使二进制摘要校验在既有启动预算内完成。Linux CI 无法运行的真实沙箱场景由 macOS 作业覆盖。

Linux 构建需安装 `pkg-config` 和 `libwayland-dev`。Bazel 只导入宿主的 Wayland client 共享库，不把 pkg-config 返回的整个系统库目录加入链接路径，避免宿主 libc 覆盖固定工具链的 libc；运行时仍由操作系统提供 Wayland。

## Dev Container：Linux Desktop、Web 与后端

安装 Docker 和 VS Code Dev Containers 扩展，执行 **Dev Containers: Reopen in Container**。配置见 [`.devcontainer/`](../.devcontainer)，首次创建需联网安装工具、项目依赖、Chromium 和后端资源。

镜像基于 Debian 13（trixie），保留仓库固定的 Node、Rust 和 Just，并从官方镜像安装与 `scripts/pyproject.toml` 一致的 uv；LLVM 包含构建预检所需的符号工具，Zenity 及 AT-SPI 提供 Web 服务端工作区审批的原生对话框和 GTK 无障碍运行环境。系统 Git 须满足[共享最低版本要求](../crates/git/README.md#git-版本要求)。切换基础系统后重新执行 `sh .devcontainer/post-create.sh`，让旧 Python 环境卷按新系统解释器重新同步。

在容器终端执行 `just ash` 启动 Electron，在宿主机打开转发的 6080 端口，使用 VNC 密码 `vscode` 查看桌面。容器启用 `privileged` 并配置 Electron 沙箱权限；依赖和产物使用容器卷，与宿主机隔离。`/dev/shm` 配置为 1 GiB：Chromium 并发加载本地 Renderer 模块和样式时会占用共享内存，Docker 默认的 64 MiB 会导致 `net::ERR_FAILED`。修改该配置后须重建容器。手动创建测试容器时保留 `--shm-size=1g` 和 namespace 能力（本机 Linux Docker 已验证 `--cap-add SYS_ADMIN`），再运行 `.devcontainer/configure-electron-sandbox.sh` 配置沙箱权限；不要用 `--no-sandbox` 绕过启动失败。

容器启用 Docker init 回收退出的 Electron 后代进程。镜像显式保留 `XAUTHORITY=/home/node/.Xauthority`，使隔离测试的临时 `HOME` 仍能连接受认证的 VNC X11 桌面；手动创建容器时同时保留 `--init` 和该环境变量。TigerVNC 使用 `~/.config/tigervnc`，入口等待受认证的 X11 就绪后再启动 noVNC，桌面启动失败会退出容器。构建输出卷与源码 bind mount 可以属于不同文件系统，需原子发布到源码目录的生成文件必须在目标目录旁创建临时文件，再 `rename`；不能从 `.build` 卷直接重命名跨卷文件。

镜像将 `SHELL=/bin/bash` 声明为 `node` 用户的实际登录 shell。手动通过 `docker exec` 启动产品或测试时须保留该环境，旧容器可显式传入 `-e SHELL=/bin/bash`；没有 `SHELL` 时终端后端会回退到 `/bin/sh`，不会获得 Bash 的路径转义与 shell integration 能力。

仅前端 Web 模式执行 `pnpm dev:web --host 0.0.0.0`，打开转发的 5173 端口。完整 Web 模式和 App Server 只监听容器回环地址，须在容器内运行 Playwright，不能通过端口转发在宿主机浏览器访问。Browser 测试执行 `pnpm run test:smoke:browser` 或 `pnpm test:browser:integration`；Electron Playwright 使用容器桌面。

## 输出布局

构建源码按职责组织：根目录 `remote/` 声明远端交付要求，`build/app_server.py` 和
`build/remote.py` 是产品组装入口，`build/lib/` 持有共享依赖解析与包校验，
`build/prepare.py` 准备共享开发包，`build/desktop/develop.py` 选择 Desktop 增量版本，
`build/lib/development_store.py` 为 Desktop 和 Code 提供版本存储、租约与回收。
源码布局与下面的输出布局分别维护；迁移构建源码不会改变现有开发包位置或租约。

| 路径                                                                              | 内容                                                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `.build/cargo/`                                                                   | 默认 Cargo 输出，可由 `CARGO_TARGET_DIR` 覆盖                             |
| `.build/code/dev/generations/<digest>/bin/`                                       | Code 源码运行所需程序；保留当前版本与仍在运行的版本，程序对象以硬链接复用 |
| `.build/desktop/`                                                                 | Electron、Renderer、生成的测试程序和 Playwright 报告                      |
| `.build/desktop/web/ash/`                                                         | 独立 Web 构建，包含浏览器 Workbench 与 Sessions 页面                      |
| `.build/runtime/dev/`                                                             | 完整后端开发包和选用记录                                                  |
| `.build/build-health/`                                                            | 构建测量日志与报告                                                        |
| `.build/ash-playwright-mcp/`                                                      | 临时 UI 场景与验证证据                                                    |
| `.build/protocol/`、`.build/protocol-inputs.json`、`.build/protocol-sources.json` | 共享协议生成物和输入缓存，正常构建自动重建                                |
| `.build/bazel-*`                                                                  | Bazel 工作区便捷链接；Bazel 输出缓存另行管理                              |

Sherpa ONNX 静态库使用按版本共享的校验缓存，位于 `third_party/.cache/sherpa-onnx/`。仓库 Cargo 入口与产品构建会准备并复用该资源，详见 [资源锁定与离线构建](../third_party/sherpa-onnx/README.md)。

### Electron 开发运行包

`pnpm prepare:electron` 准备并缓存开发运行包，macOS 包含 Ash 名称和图标。主可执行文件保留 `Electron` 名称：Electron 根据该文件名判断 `app.isPackaged`，改名会让源码目录启动误用发布包路径。Desktop build/dev 与 CI 在准备阶段调用；TS 启动器和测试只读取产物路径，缺失或过期时提示重新准备，不在启动时复制或签名。

### Electron 平台模块

`pnpm install` 不编译 `native-keymap` 和 `native-is-elevated`。Desktop 的 build/dev 准备入口执行 `pnpm prepare:desktop-addons`：使用当前 Electron 加载实际 `.node` 文件并检查导出；现有产物可用时不启动 rebuild，也不遍历依赖树。Windows 额外准备权限检测模块，其他平台只准备键盘布局模块。仅 Web 构建和类型检查无需这些二进制。

缺失或加载失败时，先从 `.build/desktop-addons/` 恢复与模块源码、平台、架构和 Electron 精确版本匹配的产物，校验 SHA-256 并重新验证加载；没有可用缓存才调用编译器，编译后仍须通过 Electron 加载检查。CI 复用精确 lockfile 和准备脚本对应的缓存。`pnpm prepare:desktop-addons --force` 可显式重新编译；缓存不替代各平台的行为测试。

macOS 和 Windows 发布组包使用同一个准备入口，不再无条件重新编译。交付时保留模块加载器、许可证和唯一的 Release 二进制，排除源码、构建中间文件和重复的 `bin/` 副本；非 Windows 包排除整个权限检测模块。

### 清理与缓存

`pnpm clean` 删除 `.build/`、旧 `target/`、`dist/`、旧 `test/integration/browser/dist/`，以及根目录和 `build/`、`scripts/` 内的 Python、pytest、Ruff 缓存；同时删除本地 `node_modules/` 内的 `.vite/`、`.vite-temp/` 缓存。清理前停止构建和开发进程；下次启动会重新构建。

清理保留源码、依赖包、用户级 pnpm store、`third_party/.cache/`、`.ash/` 配置，不遍历符号链接指向的目录。Bazel 外部输出缓存单独用 `bazel clean --expunge` 清理。

仓库 Cargo 和产品构建入口每小时最多检查一次闲置增量缓存预算。磁盘空闲低于 32 GiB 时，自动清理才检查整套编译产物的预算。`just prune-build-cache` 可在任意磁盘空间下立即按指定预算清理。整套 profile 回收后需要重新编译。

| 清理参数             | 默认值 | 回收内容                                                                          |
| -------------------- | ------ | --------------------------------------------------------------------------------- |
| `--max-gib`          | 32 GiB | 闲置增量缓存；保留依赖库和程序                                                    |
| `--artifact-max-gib` | 64 GiB | 闲置 profile 的全部产物，包含增量缓存；按最近使用时间整组清理，下次使用需要重编译 |

全部产物的 64 GiB 预算已包含增量缓存。整套产物回收保留锁文件，跳过最近一分钟使用过的 profile 以及持有运行租约或 Cargo 锁的 profile。仓库入口在自动清理前取得本次构建的租约，并持有到命令结束。直接运行 Cargo 产物的进程没有运行租约。自定义 `CARGO_TARGET_DIR` 的仓库构建使用对应目录的预算，显式清理可用 `--target-dir` 指定仓库内的输出目录。

开发运行版本由发布器按租约回收，保留当前版本与仍在运行的版本。验证脚本应在结束时删除自行创建的临时编译、索引目录，只保留报告和复现材料；`just bench-build` 会自动清理自己的编译目录。开发包的发布与回收规则见 [开发包发布与回收](#开发包发布与回收)和 [Code 构建](../build/code/README.md)。

Docker 缓存单独用 `just prune-docker-cache` 维护，默认固定本机 `desktop-linux` context，拒绝远端 endpoint；其他本机 context 用 `--context` 指定。macOS 执行 `just prune-docker-cache --install` 安装当前用户的每小时 launchd 任务，不依赖宿主机继续构建。任务不启动 Docker Desktop；未运行时记录失败，下一小时重试。卸载时执行 `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/dev.ash.docker-cache.plist` 并删除该 plist。

Docker 维护通过 BuildKit 按最近使用顺序回收超过 8 GB 的构建缓存，保留最近 24 小时使用过的记录，并请求 Docker 内至少 32 GB 可用空间；正在使用的记录由 BuildKit 保留。当前 checkout 的开发容器停止满 24 小时后，其 `.build` 卷内 Cargo 缓存使用同一套租约和 Cargo 锁保护，增量预算为 8 GiB、全部产物预算为 32 GiB；`--empty` 将本次闲置 Cargo 预算降为零。宿主机 checkout 所在卷不足 32 GiB 可用时，闲置 Cargo 预算降为 8 GiB、BuildKit 降为 1 GB。仅删除无任何容器引用的标准 Ash `build-output`、`tool-cache` 卷及已知旧测试缓存卷，不删除容器、镜像、依赖卷或其他业务卷。仍被容器引用的工具缓存卷保留，其中 Bazel disk cache 由 Bazel 在空闲时按 4 GiB、7 天的限制自行回收；Cargo 以外的验证报告和产物不在 Docker 维护任务中删除。日志位于 `~/Library/Caches/ash/docker-maintenance/`。

`scripts/cargo.py` 的普通 check、test、clippy 命令默认使用共享 `ci-test` profile，包括 `just check`、`just test` 和 `just rust-warnings`；显式 `--profile`、`--release` 或 `-r` 优先。`ci-test` 只是编译配置名，不执行 CI 流水线。产品开发程序和协议生成器继续复用 `dev-small`，发布使用 release；普通 build/run 保留 Cargo 默认配置及现有工具的产物路径，保留各自的体积与调试约束。`just rust-warnings` 检查新生成与已缓存的编译警告，保持 `RUSTFLAGS` 与普通构建一致，避免生成另一套产物。

### 前端编译器与缓存

单次纯类型检查使用锁定的 Bun 1.5.0：Renderer、Common、Protocol、Extensions、Memories、Stanza、构建工具和单元测试运行器工具均通过 `bun check -p <config> --all` 检查。Browser integration、Smoke automation 和 Scenario 的配置也都是 `noEmit`，其准备阶段使用 Bun 检查类型。现有 pnpm 入口继续准备协议、本地化等生成输入；Common 沿用配置中的增量检查，Renderer 和 Web 本地构建启用 `-i`。分层检查通过 [项目引用](../build/checker/tsconfig.layers.json) 一次检查七个环境，各自保留独立的类型声明。Bun 将增量缓存写入 Git 忽略的 `*.bun-check.tsbuildinfo`，与 TS7 的缓存分开。追加 `--force` 可强制全量检查，共享机器可用 `--threads 4` 限制并行度。对照数据见 [Bun 1.5 测量](#bun-15-type-check-measurements)。

Electron 主进程/preload、单元测试与扩展测试的 JavaScript 编译，以及开发 host watch 和 `typecheck:web:watch`，继续使用 TypeScript 7.0.2；Bun 1.5.0 尚不支持独立的 `bun check --watch`。工作区将编译器固定在 `@ash/typescript-compiler` npm 别名下，`pnpm exec tsc` 调用 TS7。Vite/Rolldown 和 Scenario 的 esbuild 继续打包，Node.js、Mocha 和 Playwright 继续执行测试，pnpm 管理依赖与锁文件。`typescript` 别名保留 `@typescript/typescript6@6.0.2` 兼容包提供的 TS6 JavaScript API，供本地化提取、热更新分析、格式化和架构测试使用；它提供独立的 `tsc6` 命令。升级时同步根目录和 `build/` 的编译器/API 依赖、`test/scenario/` 的编译器依赖及锁文件，并验证 host watch 的失败与恢复、preload 导入限制和 Web/Electron 启动。

### 前端构建实现

`build/checker/layersChecker.ts` 在 Bun 上使用 TypeScript Compiler API 跟踪重命名导入、再导出和推断出的原生服务引用。检查器利用模块解析缩小推断范围，遇到环境声明或模块扩充暴露服务时保留完整推断。宿主全局对象按符号来源检查，防止依赖的 Node 声明向 Web 代码开放宿主 API。

Desktop Host 用 Node 监听源码、生成协议、本地化、项目配置和包输入，避免 TS7 依赖树监听器因缓存和运行产物触发 FSEvents 溢出。保存合并为串行增量构建，构建期间最多保留一次待处理请求。`[host] Input changed:` 标明触发源。只有通过验证的 Main 或 Preload 内容发生变化才重启 Electron。单测独立进程在支持的文件系统上通过 reflink 保存输出快照，重新编译时各文件保持独立。

图标生成、本地化、CSS 检查和 TS/JS 格式化使用 Bun。格式化器按 Git 字面路径筛选，无参数时只枚举归属目录。每个工作进程至少处理 250 个文件，最多四个进程，小批次和编辑器缓冲区在当前进程处理。浏览器扩展准备仍用 Node，Bun 1.4.3 对照中压缩后的 Markdown Webview 资源字节发生过变化。

本地化提取每批最多读取 32 个文件，保持诊断和目录顺序。没有 NLS 导入或颜色注册的源码跳过解析，含转义的文件仍交给解析器。本地化、扩展和图标监听器串行重新读取全部输入，生成期间只保留一次待执行任务。Vite 关闭时移除监听、取消等待任务并抑制在途生成触发的重载，中间件模式也适用。

### 协议生成与复用

前端与构建工具直接消费 `.build/protocol/typescript/` 的共享生成协议，产物不提交到 Git。桌面启动准备、Rust Just 和打包入口优先复用本地缓存或源码匹配的后端包，缺少匹配产物时用 Rust 工具链重新生成。独立前端准备使用 `--no-build`，只复用校验通过的缓存或后端包。修改后端协议后可运行 `just generate-protocol`，再运行 `pnpm typecheck:protocol`；直接 Cargo 构建前必须先准备。协议生成器与开发后端统一使用 `dev-small` profile，复用相同配置的依赖产物；生成器的 `export` feature 仍保留独立编译变体。受版本控制的图标工厂使用 `pnpm icons:generate` 更新。

每次导出都从 Cargo 为 `generate_protocol` 生成的 `.d` 文件读取实际编译依赖，并记录本地依赖清单、工作区配置、构建脚本声明的路径和环境变量指纹。Rust 导出器列出本次生成的文件，缓存校验、恢复和打包共用这份清单。导出期间检测到输入变化时，准备流程会列出变化路径，丢弃本次临时产物并最多重试两次。三次都未稳定时保留上次成功的产物。编译失败或产物不完整会直接报错。

只构建前端的设备可以使用另一台设备或发布流程生成的完整后端包。解压后设置 `ASH_PROTOCOL_PACKAGE` 为包根目录，再运行现有 pnpm 构建或安装命令；也可直接运行 `python -B build/protocol/generate.py --package-root <包根目录>`。生成器会比较相对路径下的源码内容、Cargo 清单和锁文件、生成器及编译标志，并校验包内每个协议文件的摘要和协议身份。匹配时恢复 `.build/protocol/`，无需 Cargo；源码、输入清单或包内容变化时重新生成，不会把旧包的接口视为当前源码。当前开发包存储中的最新选中包会被自动检查，无需设置环境变量。

开发和发布后端包均携带 `ash-resources/protocol/` 中的 TS 类型、运行时解码器、JSON Schema 和 metadata，以及 `ash-resources/protocol-sources.json` 源码指纹。所有文件进入现有包摘要和 build identity。该复用只免去协议生成所需的 Rust；编译或修改后端仍需要 Rust，运行时继续严格校验协议 major 和 schema hash。

## 共享包布局与发布

[共享运行包命令](#共享运行包)调用 `build/app_server.py`。开发和发布共用 `build/lib/package.py` 与 `build/lib/package-layout.json`。组包器在目标目录旁的临时目录完成组装和全文件校验，再重命名到目标位置，拒绝覆盖已有目录。

```text
<package>/
├── ash-package.json
├── bin/
│   ├── ash-app-server-daemon[.exe]
│   ├── ash-app-server[.exe]
│   ├── ash-remote[.exe]
│   ├── ash-remote-server[.exe]
│   └── ash-exec-server[.exe]
├── ash-path/
│   └── rg[.exe]
└── ash-resources/
    ├── protocol/                    # TS types, decoders, JSON Schema, metadata
    ├── protocol-sources.json        # portable source and artifact digests
    ├── tgrep/tgrep[.exe]              # Agent grep runtime
    ├── bwrap                         # Linux only
    ├── node/                           # packaged-node variant only
    │   └── bin/
    │       └── node[.exe]          # shared JavaScript LSP runtime
    ├── skills/
    │   └── skill-creator/SKILL.md
    ├── extensions/
    │   ├── css/package.json
    │   ├── ...
    │   └── yaml/package.json
    ├── product-services/
    │   ├── product-services.json      # official service endpoints
    │   └── extensions-root.json      # public pinned TUF root
    └── licenses/
        ├── bubblewrap/COPYING        # Linux only
        ├── node/LICENSE                # packaged-node variant only
        ├── tgrep/LICENSE
        ├── ripgrep/
        │   ├── LICENSE-MIT
        │   └── UNLICENSE
        └── vscode/LICENSE.txt        # built-in Editor Extension resources
```

### 运行时选择

布局版本 2 用 `javascriptRuntime.kind` 声明运行时，校验器检查文件与声明是否一致。

| 类型                 | 使用方                            | 组包要求                                                                                                                             |
| -------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `packaged-node`      | CLI、Web、Remote、独立 App Server | 发布默认值，随包提供 Node 和许可证。完整 Web 开发显式选择此类型。                                                                    |
| `host-provided-node` | Electron Desktop                  | 开发默认值，发布时用 `--electron-version` 绑定精确版本。宿主提供 `process.execPath`，通过 run-as-Node 运行标准 JS 扩展和语言服务器。 |

`build/desktop/package_runtime.py` 也能从已校验的独立包生成宿主版本，保留源包，移除 Node 程序、许可证、组件和签名记录。daemon 将 Electron 路径、SHA-256、Electron/Node 版本与选中的包清单原子提交，签名文件保持不变。普通客户端复用选择，重启时重新探测。Electron 缺失或不兼容时，Rust 后端仍可用，相关 JS 能力停用。显式选择时若绑定或可用性变化，daemon 切换进程代次。Desktop 通过签名整包更新，独立 App Server 更新不能替换 Desktop 绑定包。

内置语言扩展通过 `marketplacePackage` 指定提供语言服务的市场插件。桌面安装包保留语言配置、语法和代码片段，省略 TypeScript 和 CSS 的服务入口及运行依赖。服务代码由插件市场单独发布。

`build/remote.py` 读取 [Remote 目标清单](../remote-server/package.json)，仅为声明的 POSIX 目标交付带 Node 的包，跳过本地媒体构建、附件和下载描述。

### 编译与预构建输入

`build/lib/cargo_inputs.py` 根据选定依赖图准备语法、V8 和语音链接输入。组包器先验证预构建文件，再用一次带锁的 Cargo 构建补齐 App Server、独立 daemon、Code Mode Host、Remote 和目标所需的沙箱程序。开发与发布均遵循 `CARGO_TARGET_DIR`，只接受 Cargo JSON 消息报告的产物路径，缺少请求的产物即失败。

- 已构建或已签名的程序可通过 `--server-bin`、`--app-server-daemon-bin`、`--remote-bin`、`--remote-server-bin`、`--exec-server-bin` 和 `--code-mode-host-bin` 原样复制。摘要写入 `ash-package.json`。
- 标准扩展使用 `resources/extension-host` 和绑定的 Node 或 Electron。开发包和发布包默认省略 Rust/V8 扩展宿主。发布时可通过 `--external-js-ext-bin` 加入，已有该组件的包继续参与完整性和签名校验。
- Windows 开发和发布显式选择 MSVC 目标。Bazel 的 `//:v8_host_binaries` 仅提供 Code Mode Host，可选扩展宿主单独构建 `//crates/external-js-ext:ash-external-js-ext`。两者的宿主依赖均使用 MSVC，外围产品可保留 GNU ABI，通过 IPC 通信。用 `bazel cquery <target> --output=files` 获取相对 `bazel info execution_root` 的实际路径，避免猜测平台切换后的输出目录。

### 下载与平台资源

`build/download/artifacts.py` 对限长下载流计算摘要，每次使用独立临时文件，通过校验后才发布。失败请求不会删除其他进程的结果。`build/lib/ripgrep.py` 和 `build/lib/node.py` 按目标核对锁定的大小和 SHA-256，只解压指定的普通文件和所需许可证。组包不从 PATH 查找 Node。可用 `--rg-bin`、`--node-bin` 覆盖程序。musl 发布必须显式提供 Node，许可证仍取自锁定的上游归档。LiveKit 由 `build/lib/livekit.py` 解析。

| 平台    | 沙箱交付                                                                                                                                                                                                                                 |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | MXC 使用 Seatbelt 策略和系统启动器。                                                                                                                                                                                                     |
| Linux   | 校验 [bubblewrap 源码](../crates/vendor/bubblewrap/README.md)，用目标 C 编译器和 libcap 构建 `ash-bwrap`，放入 `ash-resources/bwrap`，可用 `--bwrap-bin` 覆盖。MXC 代理网络还需要 slirp4netns、util-linux、iptables 和内核命名空间支持。 |
| Windows | 直接链接 MXC SDK，随包校验并签名 `bin/ash-windows-sandbox.exe` 和 `bin/ash-windows-sandbox-service.exe`，服务可通过 `--windows-sandbox-service-bin` 提供。许可证放在 `ash-resources/licenses/mxc/LICENSE.md`。                           |

内置 Skill 从 `crates/skills/assets/` 复制到 `ash-resources/skills/`，声明式扩展从 `extensions/` 复制到 `ash-resources/extensions/`。两者都拒绝链接和无效目录。扩展共用的 `third_party/vscode/LICENSE.txt` 只复制一份。运行时发现和贡献语义见[扩展包](../crates/external-ext/src/packages/README.md)和[编辑器扩展](editor-extensions.md)。

组包器复制 `resources/product-services/`，检查 schema v2 来源列表、名称唯一性、官方固定值，以及各信任根文件的大小、路径边界和普通文件类型。运行时负责端点、发布者策略和 TUF 验证。

### Linux 沙箱程序

[`ash-bwrap` 的构建脚本](../crates/bwrap/build.rs) 编译 [Bubblewrap 源码](../crates/vendor/bubblewrap/README.md)，
将上游 `main` 重命名为 `bwrap_main`。Rust 入口只传递进程参数，
[MXC](../crates/mxc-sandbox/README.md) 决定策略并通过 `--version` 探测版本。
构建和打包共用 `ash-source.json`。升级 0.13.0 时须复核 `network.c` 的两处指定字段初始化修正、
`safe_openat.c`、`chroot_realpath.c`、`COPYING` 和 `COPYING.LIB`，同步来源元数据、工具链及组包测试。

2026-10-11 在 WSL2 Linux x64 上，`just verify ash-bwrap` 通过。上游沙箱测试 68 项通过，
1 项因用户命名空间不支持 mqueue 跳过。Ash PTY 6 项通过，文件、取消与互操作隔离 3 项在 Linux 临时目录
和 Windows 挂载目录分别通过。macOS 仅交叉编译了相关 Rust 测试目标。

### 桌面端 Agent 工具

Desktop 在计算运行时身份前调用 [stage_agent_tools](../build/lib/agent_tools.py)。Desktop 和 App Server 按[产品清单](../crates/package-store/src/tool-releases.json)固定的 [Release](https://github.com/chogng/ash-agent-tools/releases) 标签选择 `ash-<runtime>-<target>.zip`，核对长度和 SHA-256，构建缓存位于 `.build/agent-tools/inputs/`。构建和修复使用公开下载地址，无需 GitHub 凭据。独立 App Server 和 Remote 各自交付。

维护者在 [ash-agent-tools](https://github.com/chogng/ash-agent-tools) 更新依赖、许可证和转换器。发布后执行 `scripts/.venv/bin/python -m build.lib.agent_tools <新标签>`，通过 GitHub CLI 对照发布元数据验证清单和所有附件后替换产品清单。审阅差异并运行[运行时测试](design/agent-tool-runtimes.md#验证)。

### 可选 MarkItDown 运行时

在已安装 uv 的目标机执行 `python3 -B build/markitdown/package.py --output .build/markitdown/release`，从锁定的 CPython 和 wheel 集合生成独立归档及摘要。用 `--artifact-url` 指定最终 HTTPS 地址可生成能力描述。

解压后在归档根目录使用 `python/bin/python3.12`（Windows 为 `python/python.exe`）执行 `-I -B -X utf8 convert.py <文件>`。本地 PDF、DOCX、PPTX 和 XLSX 转换为 UTF-8 Markdown 后写入标准输出。Desktop 发布和导入流程尚未使用该归档。

### tgrep 组包与搜索验收

`build/lib/tgrep.py` 和开发入口 `build/prepare.py` 按[运行时锁](../third_party/tgrep/runtime-lock.json)使用相同的 tgrep 源码、Ash 补丁和文件搜索排序与准入代码。各目标按 release 编译，关闭调试信息并剥离符号，编译配置计入缓存身份。所有产品和 Remote 都携带 `ash-resources/tgrep/tgrep[.exe]` 和 MIT 许可证，程序纳入组件摘要、文件清单和签名，布局保持版本 2。构建时可用 `--tgrep-bin` 覆盖，开发运行时可用 `ASH_TGREP_PATH`。查询期间不下载程序。

```sh
just test-search-package --package-dir /absolute/path/to/package \
  --report /absolute/path/to/search-smoke.json
```

宿主提供 Node 的开发包可追加 `--node-bin <绝对路径>`。测试使用隔离的配置和工作区，从 PATH 移除两种搜索引擎，校验包内 tgrep 摘要，通过 stdio RPC 测试索引、分页和当前磁盘搜索。App Server 必须正常退出并清理 tgrep，强制关闭会失败，清理诊断保留原始错误。发布工作流在签名上传前验证当前 runner 能运行的包。

### 开发包发布与回收

`build/prepare.py` 先检查后端源码、构建设置、资源和运行时锁的指纹。命中时直接复用最新清单选中的包，跳过 Cargo 和归档解析。仅修改 CLI、终端 crate 或 Code 签名助手不会使 Electron 后端包失效。未命中时使用 `dev-small` 增量编译，复用已验证的解压文件，再按实际程序和资源计算第二次指纹。输入未变仍复用原包。

新包通过全文件验证后发布到 `.build/runtime/dev/store-v1/<target>/<javascript-runtime>/dev-small/packages/<version>/<build-id>`，并生成不可变的编号清单。[包存储](../crates/package-store/src/lib.rs) 只按最新有效编号清单选择包。
`validate_package_identity` 可单独复核 `buildId`，不会发布或切换版本。宿主在运行期间持有共享 `.lease`，
启动 daemon 的父进程等子进程接管才释放。清理保留当前包和一个回滚包，取得独占租约后才删除旧包、孤立包和未提交清单。
修改摘要、清单或布局要同步各端读取逻辑，运行 `just test ash-package-store`、`pnpm --dir build test` 和 `python -B scripts/test-python.py`。

启用 `installation` 后，`install_executable` 在锁内下载指定的 HTTPS 发布件，检查压缩大小及 SHA-256，
限量解压 gzip 或仅含目标文件的 ZIP。相同发布可离线复用，失败保留原选择，调用方持有 `InstalledExecutable` 直到子进程退出。

`build/desktop/develop.py --prepare` 与 Rust 监听器共用构建锁和 Cargo 缓存。监听期间只增量编译后端，复用选定资源包。资源或工具锁变化后需重新准备。每个开发版本通过同一文件系统内的硬链接复用未变化的程序对象和 `ash-path/`，单独复制 `ash-resources/`，满足扩展和 Skill 文件只能有一个硬链接的要求。删除准备包后仍可运行。`ash-development.json` 的版本参与身份计算，资源发布契约变化会生成新版本，开发版本不能用于发布安装。

Windows 的 `dev-small` 宿主构建在准备和监听时都先编译核心组，再编译媒体组。App Server 重建后可与媒体组并行预加载。Windows x64 的八个内部程序按依赖 feature 分成两组。PDF Worker、Computer Use 和单个扩展的独立发布仍可单独编译。

常规 Desktop 监听器只跳过当前运行版本已确认的纯测试文件内容变更。构建计划保留测试文件名，并核对各组的 Cargo dep-info、构建脚本和协议导出输入。新增、删除、重命名、被生产代码引用的测试文件仍进入构建检查。计划不完整、运行版本不匹配或独立编译了原生扩展时，监听器恢复常规检查，直到下次完整构建确认输入。启动准备对 `crates/` 下已确认的纯测试源码只核对路径和文件模式，仍完整检查随包分发的扩展和资源。构建结束后按新发现的依赖重新计算构建前快照的指纹，避免把编译期间的生产源码变更记作已发布。

`develop.py` 原子写入 `.build/desktop/dev/app-server/current.json`，其中 `version: 3`、`runtime: generations/<sha256>`。Desktop 通过 `ASH_DEV_RUNTIME_ROOT` 限定资源根目录，自定义启动器可用 `ASH_DEV_APP_SERVER_GENERATION` 指定指针文件绝对路径。每个配置目录共用一个重载器，断开本地连接后重启一次 daemon，再重连活动窗口。

发布、回收和选择共用 `publish.lock`。Desktop 从回收目录外的准备包启动 `lease-development`，在释放发布锁前读取指针并取得租约。标准输入管道随 Electron 生命周期关闭，重载器在连接切换完成前同时保留当前和待切换租约。每次选择成功后，即使版本没变，也会尝试回收旧版本。只有取得独占 `.lease` 锁才能删除未选中版本，随后清理没有硬链接引用的程序对象。

### 签名与归档

`buildId` 覆盖按路径排序的文件摘要与身份元数据，计算时排除自身和清单字段。`ASH_UPDATE_PUBLIC_KEY` 或 `--update-public-key` 将更新公钥绑定到 App Server 组件，供发布后端验证独立稳定版更新。无公钥的开发包不自动检查更新。

1. 共享包不含 `ash`。Code 使用 [package.py](../build/code/package.py) 加入 CLI 和 Ed25519 更新公钥，重新计算包身份。
2. 依次执行 `build/sign.py`、`build/code/archive.py`、`ash-update-sign`。macOS 和 Windows 签名并验证每个程序后重新计算摘要和 `buildId`。macOS 默认临时签名，配置 Developer ID 后启用公证。所需凭据缺失会在上传前失败，详见[产品更新](product-updates.md)。
3. macOS 生成无顶层目录的 ZIP，Linux 和 Windows 生成无顶层目录的 tar.gz。Code 与 Remote 共用 [archive.py](../build/lib/archive.py)，gzip 级别为 6，清空原文件名，时间戳为零。各构建器维护 tar 格式、顺序、权限和元数据。首次安装验证同名 SHA-256 文件，后续更新验证签名描述并复查每个文件。
4. Code 和独立 App Server 分别签名、归档，通过 `ash-code-promote.yml` 和 `ash-app-server-promote.yml` 独立推进稳定版。

CI 从仓库变量 `ASH_UPDATE_PUBLIC_KEY` 和密钥 `ASH_UPDATE_SIGNING_KEY` 读取公钥与对应的 32 字节种子（hex 或 base64）。维护者先构建签名工具，仅向 `ash-update-sign public-key` 进程提供种子，保存输出的公钥。种子不得提交、传入构建参数或暴露给 Cargo 构建脚本。

### 运行包验收

[构建工具测试](#测试)离线验证目标锁、两种 Node 布局、内置扩展和 Skill、模板、许可证、信任根、归档解压、平台程序、权限、拒绝覆盖和摘要失败清理。测试在临时目录准备独立协议源码、产物与指纹，使用生产校验逻辑。所有平台验证依赖排除和硬链接拒绝，POSIX 另测符号链接。

[Desktop 运行时验收](../.github/workflows/desktop-runtime-acceptance.yml)由前端 CI 调用，也可手动触发。Windows 和 macOS 使用未签名 Desktop 包与紧凑开发后端，验证启动退出、终端和文件操作、TUI 复用与重启、崩溃恢复、绑定升级回滚、版本不兼容和 Electron 缺失。真实 Electron LSP 与扩展窗口测试覆盖初始化、请求、退出和进程归属。发布优化、签名和公证由发布工作流验证。

## 发布调试符号与离线崩溃解析

[`BuildInfo`](../crates/build-info/src/lib.rs) 的默认构建 ID 来自提交与目标的 SHA-256，无法标识未提交修改。
只有构建身份库在编译时读取 Git。源码包未注入身份且缺少 Git 元数据时，提交和构建 ID 为空。
宿主向诊断服务传入构建身份，可通过 `ash doctor --json` 核对。

第一阶段已接入 Cargo 发布组包、符号归档和离线工具。符号接入时，release 仅增加 `line-tables-only`、`split-debuginfo = off`、`strip = false`；macOS 发布入口覆盖为 `packed`，当时未调整优化、LTO、codegen units、开发和测试 profile。后续 Windows x64 组包优化见[历史测量](#rust-与产品构建)。[宿主工具验收](#发布符号工具验收)覆盖 macOS arm64 的真实 release 程序、内联源码行、离线 Mach-O core 加载及栈展开；Linux/Windows 与正式签名、上传流程须由发布 CI 验证。统一 panic 采集、Electron 和 JavaScript 符号属于后续阶段。

### 生成和解析符号

本地发布前设置编译身份和符号目录；`ASH_BUILD_ID` 必须为这次编译的新身份，不能在编译结束后才注入。Python 使用仓库虚拟环境的 3.11+ 解释器；先运行 `just check-build-tools` 验证宿主符号工具，各平台安装要求与 `ASH_LLVM_BIN` 用法见[初始化](#初始化)。dump 导入另外需要支持 Python 的 LLDB。

```sh
export ASH_BUILD_COMMIT="$(git rev-parse HEAD)"
export ASH_BUILD_ID="local-$(date -u +%Y%m%dT%H%M%SZ)-$(uuidgen)"
export ASH_SYMBOLS_DIR="$PWD/.build/releases/symbols/local"
python -B build/app_server.py --target aarch64-apple-darwin --package-dir .build/releases/runtime
```

`build/app_server.py`、`build/remote.py`、`build/code/package.py` 支持 `--symbols-dir`，也读取 `ASH_SYMBOLS_DIR`；Desktop 组包读取该环境变量并收集 update host。普通开发组包不开启符号流程。CI 在 release 编译前设置身份和目录，签名完成后执行归档；无精确匹配符号的第一方模块会使归档失败。

```sh
# 在产品签名和 archive.py 完成之后绑定最终文件；输出归档和外部 .sha256。
python -B build/release/symbols.py archive \
  --package ash-app-server=.build/releases/runtime \
  --archive ash-app-server=.build/releases/ash-app-server.tar.gz \
  --output .build/releases/assets

# sha256 来自对应 Release companion checksum；.ips 或经典 .crash 报告无需最终程序。
python -B build/release/symbolicate.py \
  --symbols <ash-symbols-构建身份.tar.gz> --sha256 <归档SHA256> \
  --input <报告.ips> --output .build/crash-analysis.json
```

core/minidump 还需 `--images <最终解压产品根目录>` 和 `--executable <该包的主程序>`。输入按魔数识别，原始报告和 dump 不会改写；输出 JSON 和同名 `.txt`，退出码 0 表示帧全部解析，2 表示仍有未解析帧，其他非零表示输入或工具失败。外部模块缺少供应方符号时保留原始 PC 和原因。ELF core 必须包含模块身份所在的文件映射页；缺页时不会借用用户提供程序的 build-id。LLDB 的 Mach-O stack core 可从 `all image infos` 元数据获取 UUID。

LLDB 初始化先关闭符号预加载和符号文件脚本，再创建不自动加载宿主依赖的目标，只添加校验后的产品映像；独立目标的用法见 [LLDB 离线符号解析](https://lldb.llvm.org/use/symbolication.html#using-python-api-to-symbolicate)。Mach-O 回归测试使用真实优化、剥离后的程序及其 dSYM，构造确定的寄存器和栈快照，经真实 LLDB 加载和展开后检查源码行及未解析的外部返回帧；此测试覆盖 core 导入，不依赖运行中进程的捕获。

具有模块 ID 的 JSON 也可输入：`schemaVersion: 1`，`modules` 每项含 `format`（`macho`/`elf`/`pe`）、`arch`（`aarch64`/`x86_64`）、`id` 和加载 `base`；`frames` 每项含 `module` 索引、`pc` 和可选 `thread`。ELF 还需按 PT_LOAD 得到的 `loadBias`，或帧中的 `fileAddress`。UUID/build-id 使用无连字符的小写十六进制，PDB ID 为小写 GUID 加十进制 Age，例如 `<guid>-1`。`addressKind: returnAddress` 明确标记原始返回 PC，解析器按架构回退到调用指令；OS 已处理的地址不重复回退。

符号清单绑定最终模块与产品包的 SHA-256、包 `buildId`、Git 提交、编译身份、配置和锁文件摘要、工具版本、CI 来源、源码路径映射与 release OUT_DIR 的生成 Rust 源码。正式 Cargo 入口记录真实产物消息中的 features、有效 profile 和构建命令；手动传入的 prebuilt 程序明确标记未捕获编译调用。Desktop update host 也通过 Cargo 产物消息选择输入，避免猜测输出目录。发布先上传并下载核对符号归档，再上传产品包；Actions artifact 只作任务间运输。保存全部正式及撤回版本的 companion assets 和匹配产品包；本地 `.build/` 清理不替代持久归档。当前覆盖 Cargo 构建；Bazel、第三方源码符号和自动崩溃上传尚未接入。

### Codex 的已有流程与 Ash 的差异

对照 Codex 提交 `c3d3b142d10f4316b46e35aad7e5317e7e506cb7`：

- [release profile](https://github.com/openai/codex/blob/c3d3b142d10f4316b46e35aad7e5317e7e506cb7/codex-rs/Cargo.toml) 保留 `line-tables-only` 调试信息和未剥离符号；发布 CI 为 macOS 覆盖 `split-debuginfo = packed`，其他平台使用 `off`。
- [符号归档脚本](https://github.com/openai/codex/blob/c3d3b142d10f4316b46e35aad7e5317e7e506cb7/.github/scripts/archive-release-symbols-and-strip-binaries.sh) 保存 macOS dSYM、Linux `.debug` 和 Windows PDB。Unix 分离符号后剥离程序，Linux 还写入 `.gnu_debuglink`。
- [发布工作流](https://github.com/openai/codex/blob/c3d3b142d10f4316b46e35aad7e5317e7e506cb7/.github/workflows/rust-release.yml) 上传独立符号归档，并将符号产物纳入最终发布资产；Cargo 和 Bazel 产物用不同名称区分。
- [包级验证](https://github.com/openai/codex/blob/c3d3b142d10f4316b46e35aad7e5317e7e506cb7/scripts/codex_package/smoke_tests/test_codex_package.py) 在 Linux 检查函数及源码行、macOS 检查函数解析、Windows 检查 PDB 与程序匹配。这些检查没有证明所有真实崩溃都能自动采集、展开和解析。

符号接入前，Ash 的 release 使用 Cargo 默认调试信息设置，当时组包与签名会计算和更新文件摘要，但没有第一方符号归档入口。接入时采用 Codex 的按平台分离方式，统一在包的 staging 副本上剥离，保留 Cargo/Bazel 原始输出；增加逐模块身份、最终包绑定和真实崩溃验证。该阶段没有调整 LTO、codegen units 与优化级别。

### 生成与组包顺序

根 release 的符号配置已生效：

```toml
[profile.release]
debug = "line-tables-only"
split-debuginfo = "off"
strip = false
```

发布入口在 macOS 构建时设置 `CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO=packed`，让 Cargo 在对象文件仍可用时生成可独立归档的 dSYM。Bazel 入口必须生成等价调试产物，不会自动读取 Cargo profile。已有预编译程序必须携带匹配符号，不能对已经剥离的程序事后重建符号。[Cargo 的调试信息与分离规则](https://doc.rust-lang.org/cargo/reference/profiles.html#debug) 保留源码行而不提供完整局部变量，因此发布崩溃解析不承诺变量查看能力。

唯一顺序为：

1. 校验 release 来源、工具链与目标，注入编译身份，构建未剥离程序与符号。
2. 将程序复制到 staging，从同一次构建提取符号，检查模块 ID 和调试行信息。
3. 仅修改 staging 中尚未签名的第一方程序：Unix 剥离调试信息，Linux 补 debuglink；保留动态导出和展开所需的元数据。Windows 保留 PE 调试目录，PDB 不进产品包。
4. 组装产品并生成未签名包的文件摘要；执行现有系统签名，再通过现有签名记录流程刷新摘要和包 `buildId`。Desktop 封装、重签名和 notarization 完成后，再检查其中实际发出的程序。
5. 对最终包扫描模块 ID 和文件 SHA-256，将最终包身份绑定到符号清单。使用这些最终程序执行符号验证和原有包级验收。
6. 冻结并归档符号清单和符号文件，验证归档哈希；产品包、更新描述与匹配符号都完成持久保存后，才允许最终发布。

不能在签名或最终包摘要计算后剥离程序。修改一个已签名输入时应重新走 staging、签名和验收流程；引用供应方的已签名外部程序时保留其字节，不把它交给第一方剥离步骤。

| 平台                     | 符号产物         | 匹配身份                        | 提取与检查                                                                              |
| ------------------------ | ---------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| macOS arm64              | `<binary>.dSYM`  | Mach-O UUID 与架构              | Cargo 的 packed dSYM；检查程序和 dSYM UUID 一致，使用 `atos`/LLDB 解析                  |
| Linux GNU/musl arm64/x64 | `<binary>.debug` | ELF GNU build-id 与架构         | `llvm-objcopy --only-keep-debug`，剥离 staging 后写 debuglink；检查 ID 和 debuglink CRC |
| Windows MSVC arm64/x64   | PDB              | PE CodeView 与 PDB 的 GUID、Age | 从 PE 引用定位 PDB，校验签名；不能只按文件名猜测或选择最新 PDB                          |

Linux release 必须有非空 GNU build-id；若所选链接器没有生成，在 Linux 发布入口增加对应链接参数并验证，不能对所有平台设置同一链接参数。Windows PDB 必须独立可用，不允许依赖构建机 `.obj` 的 FASTLINK 产物。匹配规则分别参考 [GDB 独立符号文件](https://sourceware.org/gdb/current/onlinedocs/gdb.html/Separate-Debug-Files.html) 和 [LLVM 的 PDB/PE 匹配说明](https://llvm.org/docs/PDB/PdbStream.html#matching-a-pdb-to-its-executable)。

覆盖清单从真实产品组装输入和最终包枚举，不只扫描 CLI。包括 CLI、App Server、daemon、remote、exec server、V8 两个宿主、voice host、collaboration server、Windows sandbox 程序、update host 和其他实际发出的第一方 Rust 程序或动态库。共用同一模块的 Code、App Server、Desktop 包复用符号，但各自记录最终文件摘要和包身份。Remote 后续独立分发也必须提供同样的符号绑定。

静态链接的 Rust 依赖随第一方程序一起解析；预编译 V8/C++、Go LiveKit、Electron、Node、插件及系统库的源码符号需要各自供应方产物，不能通过开启 Rust debug 补回。清单逐项标记覆盖范围和不可用原因，未知外部帧保留原始地址。

### 身份、归档与保存

现有 [`ash-build-identity`](../crates/build-identity/src/lib.rs) 提供编译身份，发布前通过 `ASH_BUILD_COMMIT` 和 `ASH_BUILD_ID` 注入 Git SHA 与构建身份。构建身份由发布任务在编译前确定，记录 CI run、attempt、job、target 和输入配置；同一版本重建不覆盖先前身份。现有 commit 派生的默认 ID 不足以区分同一源码的不同构建。

编译身份、模块 ID 和 [`build/lib/package.py`](../build/lib/package.py) 按最终文件计算的包 `buildId` 分开记录。后者只能在组包或签名后得到，不回填进已编译程序，避免循环依赖。解析匹配以模块 ID 为准，版本与 Git SHA 仅用于检索候选和定位源码。

每次发布构建保存 `ash-symbols-<version>-<target>-<builder>-<build-key>.tar.gz`，在 `.build/releases/symbols/` 下准备；`build-key` 是编译身份 SHA-256 的前 24 个十六进制字符，归档路径独立于产品包。归档包含 `manifest.json`、平台符号、路径映射和必要的生成源码。最终发布程序保留在既有发布包中，可按清单摘要取回用于展开 dump；只保存 `.debug`/PDB 不代替最终程序保存。

`manifest.json` 使用 `schemaVersion`，包含：

- 构建来源：版本、Git SHA、编译身份、target、Cargo/Bazel、Rust/链接器/符号工具版本、实际 profile/flags/features、依赖锁文件摘要和 CI 来源。
- 模块记录：产品内相对路径、第一方/外部来源、架构、平台模块 ID、PE 引用的 PDB basename、符号相对路径及 SHA-256、覆盖状态。
- 包绑定：产品、最终包 `buildId`、发布包路径与 SHA-256，以及每个模块在各最终包中的文件 SHA-256。重复模块共用符号记录，签名导致字节变化时分别保留绑定。
- 源码来源：Git SHA、调试路径到仓库相对路径的映射、构建时生成源码的归档路径及哈希。解析输出指向该提交，不能指向当前工作区的同名文件。

首版沿用 GitHub Release companion assets 保存符号；GitHub Actions artifact 只作任务间传递。保留所有正式发布版本和撤回版本的符号及匹配程序，直到明确终止这些版本的诊断支持，不用“最近一次成功 CI”替代历史产物。资产位置与可见性继承仓库发布策略；若要保持符号私有，则整个归档和查询索引改为受控存储，不同时维护两份独立清单。

归档创建使用临时路径，全部验证成功后原子完成。归档本身的 SHA-256 写在外部发布索引或 checksum 文件中，不放进它自身的 manifest；绑定现有发布来源验证或签名流程。上传后重新核对哈希和可取回性，失败则阻止对应产品发布。产物缓存可以清理，已发布版本的持久符号不能随 Cargo 缓存回收。

### 崩溃输入与离线解析

第一版不要求部署新的崩溃上传服务。解析输入为原始 OS 报告/dump，或具有模块 ID、模块加载信息和原始帧地址的 panic/栈记录。单独一个绝对地址、函数名或版本号不足以精确解析，解析器应报告缺少信息，不能猜测匹配模块。

| 输入             | 采集与解析方式                                                                                               | 边界                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Rust panic       | 产品宿主统一安装有界 panic hook，保留原有 hook；记录编译身份、线程、模块身份和原始帧，诊断导出时包含这些记录 | 现有代码尚无完整第一方实现；`RUST_BACKTRACE=1` 仅为临时排查入口，文本 backtrace 不保证完整模块信息 |
| macOS 程序崩溃   | 导入系统 `.ips`/crash report 的线程和 Binary Images，用匹配 dSYM 在 macOS 上运行 `atos`/LLDB                 | 按 UUID 匹配，使用加载地址处理 ASLR；无系统报告时不能声称已捕获                                    |
| Linux 程序崩溃   | 导入已有 core/`coredumpctl` 导出结果与映射信息，GDB/LLDB 使用最终程序和独立符号展开，再交给地址解析器        | core 是否生成由系统配置决定；产品不默认修改系统 core 策略                                          |
| Windows 程序崩溃 | 导入 WER/ProcDump 的 `.dmp`，有 Python 支持的 LLDB 使用匹配 EXE/DLL 展开，LLVM 用 PDB 解析                   | WER LocalDumps 默认关闭，按需配置单个程序并说明管理员要求，不默认写全局注册表                      |

WER 的行为与权限参考 [Microsoft 的本地 dump 文档](https://learn.microsoft.com/en-us/windows/win32/wer/collecting-user-mode-dumps)。OS 级信号、访问违规、abort 与被系统终止不能用 Rust panic hook 兜底，也不在信号处理器里调用分配内存、锁或外部工具。panic 记录与 OS dump 使用同一离线模块匹配契约。

解析顺序为：校验归档与清单摘要 → 读取报告内模块身份 → 找到相同架构和 ID 的符号 → 按报告格式处理地址 → 展开及解析帧 → 关联准确提交的源码。ELF 由 LLDB 按 PT_LOAD 展开并导出文件地址，Mach-O 使用 image load address/slide，PE 使用 RVA；不能把三种格式统一成简单减去映射起点。保留原始 PC、调用返回地址类型、模块信息和转换后的地址，按工具约定处理返回地址，不统一盲目减一。

地址解析优先调用 [`llvm-symbolizer`](https://llvm.org/docs/CommandGuide/llvm-symbolizer.html)，保留 Rust demangle 与内联帧；macOS 未安装 LLVM 时使用 `atos -inlineFrames -fullPath`。平台 dump 通过隔离的 LLDB Python 适配器展开，禁用用户初始化脚本和符号文件脚本。输出包含输入哈希、所用归档及模块 ID、函数、源码路径/行号、内联帧和未解析原因，支持 JSON 与可读文本。模块不匹配或归档缺失时保留原帧并返回未完成状态，不选择相同版本的另一个模块。对 OOM kill、SIGKILL 或没有足够栈数据的退出，只报告已有进程退出事实。

诊断共享字段归 `crates/diagnostics`，编译身份仍归 `crates/build-identity`；各产品宿主负责注册 hook，daemon 负责现有子进程退出观察与 stderr 生命周期，不把产品宿主职责迁入 CLI。默认记录有界、无内容的崩溃元数据；dump 可能包含会话内容或凭据，只在用户主动导出时加入，不默认远程上传。解析在产品进程外进行，限制报告/归档大小、路径、解包成员、工具超时和工具输出；取消时终止并回收工具子进程及临时目录，失败保留输入和已完成报告。

### 落点、验收与分步实施

构建所有权保持在 `build/`。[`build/release/symbols.py`](../build/release/symbols.py) 统一生成、staging 剥离、模块校验和最终包绑定；[`build/release/symbolicate.py`](../build/release/symbolicate.py) 负责离线导入与平台工具调用。两者分别服务发布和故障排查，避免在每个 CI shell 中复制平台规则。共享组包逻辑在 [`build/lib/package.py`](../build/lib/package.py) 写摘要前调用前者；CLI 包、Desktop update host 和后端包均传入实际构建输入，而非让脚本猜测 Cargo 输出位置。

[Unix 发布入口](../.github/workflows/platform-checks.yml)、[Windows 发布入口](../.github/workflows/release-windows.yml) 和 [Desktop macOS](../build/desktop/package-darwin.ts)/[Windows](../build/desktop/package-win32.ts) 组包入口接入同一契约，最终发布 job 检查对应符号索引。`platform-checks.yml` 已改为检查 `ash-app-server`，删除历史 `zui` 入口并沿用实际 Python 组包测试；工作流配置检查通过不代表正式发布已运行。GNU/musl、CPU 和构建器逐项声明实际发布覆盖，不因支持列表中存在一个 target 就宣称已经验证。

验收必须使用实际发出的 stripped/signed 程序及 companion symbols，不能只断言符号文件存在：

1. 每个第一方模块校验 ID、哈希、架构和调试行信息；三平台各用独立 release 测试程序验证已知非内联函数及内联函数的源码行，Windows 不能停留在 PDB 路径检查。
2. 在有 dump 支持的隔离 CI 场景中触发受控 panic 和进程崩溃，验证从报告/dump 到函数、行号和提交的完整流程。测试程序不进入产品，正式包另外执行启动/RPC/原有 smoke 验收。
3. 验证 ASLR、同版本不同构建、重命名 PDB、错误 UUID/build-id/GUID、损坏归档、缺失符号和缺失源码；错误匹配必须被拒绝。
4. 验证剥离后启动正常、动态导出及栈展开可用、签名通过、最终包文件摘要与更新描述一致、符号和 source map 未混入默认产品包。给已签名输入做负向测试，确认不会未经重签就改写。
5. 按既有构建测量流程比较 release 调试信息接入前后的构建时间、峰值内存、最终程序和符号归档大小；测量结论只覆盖实际执行的目标，不顺便调整优化参数。

第一阶段完成 Rust 发布符号、持久归档、精确匹配、手动导入 OS 报告和离线解析；第二阶段统一第一方 panic 记录与诊断导出，使没有 OS dump 的 panic 也能进入同一解析链；第三阶段补 Electron Crashpad、与实际 Electron 版本匹配的供应方符号、Node addon 符号及 JavaScript source map。Electron 的 [crashReporter](https://www.electronjs.org/docs/latest/api/crash-reporter) 可配置只在本地保存报告，不能据此认为独立 Rust 子进程也被覆盖。前端 source map 由前端构建负责，在持久索引中按生成文件哈希绑定后才从用户包排除；第二、三阶段完成前明确报告相应采集和解析缺口。

## Rust 依赖检查与构建测量

### 构建配置

配置以 [`Cargo.toml`](../Cargo.toml) 与 [`.cargo/config.toml`](../.cargo/config.toml) 为准：

| Profile     | 用途                                                                | 调试信息           |
| ----------- | ------------------------------------------------------------------- | ------------------ |
| `dev`       | 普通开发构建，保留增量编译                                          | `limited`          |
| `dev-small` | Code 等产品开发程序；关闭本地 LTO，按包调整优化级别和 codegen units | 关闭并剥离符号     |
| `ci-test`   | 包级完整验证、TUI 单测与 PTY 场景，共用编译产物                     | `limited`          |
| `release`   | 发布产品；Windows x64 后端组包额外使用 CGU=1                        | `line-tables-only` |

`ci-test` 继承 `test` 的优化配置：共享包为 1，TUI 为 0，App Server 及其客户端为 `s`。不要全局降到 0，否则 macOS 服务程序的 `__eh_frame` 可能超过 compact-unwind 的 16 MiB 偏移限制。

Windows x64 后端 release 组包在[共享可执行文件构建入口](../build/lib/package_binaries.py)显式传入 `--config profile.release.codegen-units=1`，覆盖也进入既有符号编译记录。优化级别保持 3，LTO 沿用默认值；根 Cargo release、开发/测试 profile 和直接构建的 CLI/TUI 配置保持原有职责。该覆盖只应用于 `release` 与 `x86_64-pc-windows-msvc` 的组合，详见 [Windows x64 体积对照](#2026-10-17windows-x64-release-体积-ab)。

协议消费者使用队列、通话、协作和任务交付的轻量契约，服务实现使用同一份类型；schema/export 按需启用。优化依赖范围与实际编辑循环后，再决定是否调整编译参数。本地保留增量编译；使用 sccache 的 CI 作业关闭增量编译，不能直接照搬到本地。

### 依赖检查

按 [Rust 依赖规范](../.agents/skills/rust-development/SKILL.md#dependencies) 检查依赖。工具使用下列固定版本：

```sh
cargo install cargo-shear --version 1.13.4 --locked
just dependencies
cargo install cargo-deny --version 0.20.2 --locked
just dependency-security
```

检查覆盖依赖声明、产品依赖方向、无用依赖和 [已审查的多版本集合](../.cargo/dependencies.toml)。集合变化时通过 `cargo tree --workspace --target all -i <package>` 审阅；误报需在所属包的 `package.metadata.cargo-shear` 中逐项说明。

`dependency-security` 根据 [Ash 安全策略](../.cargo/deny.toml) 检查整个 workspace、全部 features 和所有目标平台的漏洞、停止维护及撤回版本、第三方许可证和来源。许可证集合与 Git 来源取自 Ash 实际依赖图；Git 依赖必须固定 revision。Ash 自身未发布的专有包不参与第三方 SPDX 许可证检查。重复版本和依赖方向仍由 `dependencies` 负责；安全例外需要逐项审查，不能用整体关闭检查来通过 CI。

2026-10-22 在 Windows 11 23H2 x64、`c1906879d` 的依赖图上，使用锁定的 cargo-deny 0.20.2 执行 `just dependency-security`，advisories、licenses、sources 全部通过；本轮未修改依赖或安全例外。已移除 MXC 清单中旧的 zbus 生态安全门禁阻挡项。原始结果见 `.build/local-todo-windows-20261022/dependency-security-final.log`；这不代表远端 CI 或 PSEC 执行验收通过。

2026-10-10 安全修复将 rustls 的最低版本提高到 0.23.45，并将撤回的 chacha20 0.10.1 更新到 0.10.2。rustls 新版本要求升级 aws-lc-rs、aws-lc-sys 和 rustls-webpki，属于 TLS 修复的必要依赖变化。

依赖整改优先采用兼容发布版或固定 revision 的上游修复，不为消除停止维护告警而复制整个依赖源码树。BM25、Syntect、Ratatui、V8 继续使用发布版；Cargo 与 Bazel 由根 manifest 和 lockfile 选择相同来源。已撤掉 `third_party/rust` 的十二个副本及专用校验、源码准备器和 CI 路径规则。

停止维护报告按具体 advisory ID 审查，原因和移除条件只维护在 [安全策略](../.cargo/deny.toml)；它们不豁免其他漏洞、撤回版本、许可证或来源检查。消费者测试继续覆盖实际使用的语法高亮与搜索边界。

BM25 的同分候选由上游 HashSet 顺序决定。Ash 在自己的搜索入口按原始分数和工具名称排序，再截断候选并转换 reciprocal rank，保证重建索引、单条结果和排除项不会受到哈希遍历顺序影响；无需修改或复制 BM25 源码。

2026-10-14 移除内置 Typst 编译器及其协议、字体、许可证和 citationberg patch。下述 2026-10-11 验证记录描述当时的依赖图，不表示现版本仍提供 Typst。

2026-10-11 在 Windows 恢复发布版后，CLI 的 40 项、Code Mode runtime 的 19 项及 tokenizer 的 12 项库测试首轮通过；搜索同分排序修复后，`just test ash-tools -p ash-typst -p ash-v8-poc --features ash-v8-poc/sandbox --profile ci-test --lib` 通过 tools 的 39 项、Typst 的 11 项和 V8 sandbox 的 7 项测试。`just test-tui-unit render::highlight::tests` 的 4 项与 `just test-tui-unit app::extensions_tests` 的 24 项通过，合计 156 项消费者测试。已移除随序列化补丁及字体回补一起撤掉的专用测试和资源，保留真实高亮、排版、搜索及 XML 边界覆盖。

`just check ash-tools -p ash-model-tokenizer -p ash-typst -p ash-tui -p ash-v8-poc -p ash-code-mode-runtime --profile ci-test` 的正常编译检查通过；相同六个包加 `ash-cli` 的 `just rust-warnings ... --profile ci-test` 全部目标检查通过。`just dependencies`、使用锁定 cargo-deny 0.20.2 的 `just dependency-security` 通过；`just test-python scripts` 运行 162 项，7 项按平台条件跳过，其余通过。Bazel 的 `build @crates//:bm25 @crates//:syntect` 实际编译通过并更新 lockfile；改动文件的 Rust、Python、JSON/Markdown 格式及 `git diff --check` 通过。未运行完整 workspace 回归或 Web/Electron UI，本轮未修改 UI 行为；Linux/macOS 的消费者编译由 `rust-warnings.yml` 的对应 warnings 作业覆盖，本机无法执行这些系统上的运行验证。

2026-10-10 的此前验证覆盖 Windows product-update 的 signing 构建与下载测试、daemon、http-client、Symphony；相应正常构建与 warning 检查通过。Symphony 的一个既有测试需要在独立测试子进程中设置 HOME。恢复发布版后的消费者验证需以本次实际运行结果为准，不能复用已撤掉源码补丁的验证结论。

CLI commands 的七项 Windows 10060 超时已定位并修复：控制连接能及时返回，业务连接却在初始化内置 SSH 扩展时递归修改整个 Cargo 输出目录的 ACL，阻塞 `initialize` 响应。启动方现在显式区分安装包和内置模块；内置模块不需要磁盘包读取授权，保留相同的 AppContainer、限制令牌和 Job 隔离。账号夹具同时固定 `ZCODE_DATA_BASE_DIR`，避免宿主凭据覆盖临时 home。重建 App Server 后，`just test-processes ash-cli --profile ci-test --test commands` 的全部 10 项通过，0 项跳过，未放宽断言或延长超时。版本切换用例使用该入口在 Cargo 的 Windows Job 外运行，以验证 daemon 的独立生命周期。

扩展宿主的 38 项进程测试、3 项 Windows 隔离测试及共用监管器的 19 项单测通过；新增回归用例在修复前失败，修复后验证内置模块不遍历无关目录。隔离探针同时验证内置模块不获得工作目录的临时读取权限、句柄存活时 ACL 不变，以及进程结束后的权限和 AppContainer 回收。App Server 和 JS 宿主正常构建通过；Windows sandbox、Editor Extension Host、JS Extension Host 和 CLI 的普通编译及全部目标 warning 检查通过，统一使用 `ci-test`。

stdio 的两项 Windows 错误 32 也已修复。进程探针确认旧实现只杀掉并回收 CLI 转发进程，真正的 App Server 仍持有 `connectors.sqlite3`、`state.sqlite3` 及其 WAL/SHM 文件；取消 stdout 读取不能证明后代进程已退出。会话现在先 join 写入线程，关闭 stdin 触发服务端 EOF 清理，再等待转发命令退出和读取线程结束。显式 shutdown、stdio Drop 和初始化拒绝共用该清理路径，进程等待失败会返回错误；未添加延时、重试或测试豁免。`just test-processes ash-cli --profile ci-test --test stdio` 的原有两项及新增 Drop 用例全部通过（3/3，0 项跳过），保留立即删除 profile 的断言。`just test ash-app-server-client --profile ci-test --lib` 全部 45 项通过，包括四项子进程 EOF 清理回归；`just test ash-remote-connections --profile ci-test --lib` 在 Windows 可执行的 26 项通过。CLI 正常构建、`just check ash-app-server-client -p ash-cli --profile ci-test` 和 `just rust-warnings ash-app-server-client -p ash-cli --profile ci-test` 的全部目标检查通过。Linux/macOS 的完整 stdio 与 SSH 生命周期目标接入 [rust-warnings.yml](../.github/workflows/rust-warnings.yml) 的 `stdio-lifecycle` 作业（`ubuntu-24.04`、`macos-15`），由 blocking CI 汇总结果；缺少 OpenSSH 或 `lsof` 会失败。作业复用 Ash 的校验和锁定 ripgrep 准备器，同一 `ci-test` profile、`--locked` 和 warning 门禁构建实际 CLI、App Server、Remote Server、JS 宿主，并分别编译和运行测试。

Linux WSL 的独立源码快照验证已通过：`scripts/cargo.py --deny-warnings --process-tests test -p ash-cli --test stdio --profile ci-test --locked` 全部 8 项通过；`scripts/cargo.py --deny-warnings test -p ash-app-server-client -p ash-remote-connections --lib --profile ci-test --locked` 分别 45/45 和 35/35 项通过，均无跳过。关闭前确认服务端持有 SQLite 文件并记录后代 PID，关闭后要求 CLI、实际服务端、SSH 传输及所记录的后代退出，`lsof` 没有目录文件占用，再立即删除夹具目录。真实 OpenSSH 回环覆盖 shutdown 和 Drop，独立后台跨连接保留后通过正式 stop 关闭；已移除两个 500ms 等待及终端 attach 重试。Linux 的四个正常可执行产物构建以及 CLI、客户端、远程连接库的全部目标 warning 检查通过；结束后的进程清点没有 Ash 运行时或夹具 sshd 遗留。Windows 客户端 45 项回归及同一组包的全部目标 warning 检查通过；并行夹具的时间戳目录冲突由唯一序号修复。macOS 本机不可用，新增 `stdio-lifecycle (macos-15)` 作业尚未触发，不能报告 macOS 运行通过。

TLS 最低版本、撤回的 chacha20 更新、citationberg 的 quick-xml 修复和 Liquid 上游固定提交继续保留；它们不依赖本地 Rust 源码副本。停止维护告警的逐项例外不能代替消费者正常构建、行为测试和 warning 检查。Linux/macOS 运行及 Android loader 编译仍需在所属平台验证；V8 源码生产仍由 [独立 V8 发布流程](https://github.com/chogng/rusty-v8/blob/main/.github/workflows/rusty-v8-release.yml) 负责，Ash 仅消费[锁定输入](../third_party/v8/README.md)。本轮不声称完整 C++ 源码构建通过。

### 构建测量

测量工具需要 macOS 或 Linux 的 `/usr/bin/time`，默认重复三轮，分别记录空输出目录构建、无改动重跑和仅触碰源码时间戳后的重编译：

```sh
cargo fetch --locked
just bench-build ash-cli --profile dev-small --jobs 4
```

报告保存在 `.build/build-health/`。每轮使用独立 Cargo 输出目录，完成后仅清理该目录；共享 `.build/cargo` 保留。依赖需预先下载，构建使用离线模式。

比较报告时保持机器、工具链、profile、target、并发数和缓存条件一致：

```sh
just bench-build ash-cli --profile dev-small --jobs 4 --compare .build/build-health/<run>/report.json --max-regression 15
```

`--absolute-regression 2` 可额外允许两秒以内的波动。RSS 是 `time` 报告的最大驻留集；产物大小是 Cargo 输出文件大小。空输出目录不会清空系统或外部编译器缓存，touch 场景也不能证明实际代码编辑的重编译速度。

测量真实源码编辑时，恢复原内容后保留新的文件修改时间，再构建最终产物。把修改时间退回编辑前可能让另一个 profile 误用实验源码的缓存；仅触碰时间戳且内容未变的场景不受此限制。

## CI 检查

### 前端构建与验收

前端 CI 在各平台检查 Renderer 和自动化类型，复用已准备的输入。日常开发使用[前端构建](#前端构建)和[测试](#前端测试)中的完整入口。

- `pnpm prepare:generated` 准备生成文件并检查 Common，供 `test:unit:prepared`、`build:stanza:prepared` 和 `test:browser:integration:prepared` 复用。`pnpm build:prepared` 还要求 Renderer 和自动化检查通过，仍会编译 Host 并验证 preload。
- `pnpm bundle:web` 和 `pnpm bundle:web:full` 只运行 Vite。连接后端的 `test:smoke:browser:full:no-compile` 需要预先准备后端，各测试使用独立的配置目录。
- 构建工具测试先执行 `pnpm --dir test/scenario compile`，再执行 `pnpm --dir build run test:prepared`。格式化器行为测试归构建工具测试。单测运行器回归使用 `pnpm test:unit:runner`，在测试编译后单独执行。

Windows 安装验收在宿主工具已就绪后运行 `python -B build/setup_acceptance.py --output .build/benchmarks/windows-setup`。脚本在仓库外复制 Git 可见的源码，从空 pnpm 和浏览器缓存开始，验证冻结锁文件安装、离线重装、两次重建、中英文 Git 浏览器集成和切换版本后的协议指纹。结果见 `setup.json` 和命令日志。修复失败步骤后可用 `--resume` 重试，依赖变化或基线测试后的源码变化需要重新开始。

手动 [Bun CI 验收](../.github/workflows/bun-acceptance.yml) 对比 Linux 和 Windows 的冷安装与离线缓存安装，记录输入摘要、五轮预热后交替检查和 TS2322/TS2345 诊断。冷安装不能证明检查时文件系统缓存为空。产品构建和测试由 Frontend 工作流验证。

### 工作流选择与检查范围

[blocking-ci.yml](../.github/workflows/blocking-ci.yml) 是常规检查的 PR、main 推送和 merge queue 入口。路径规则集中在 [ci-workflows.json](../.github/ci-workflows.json)，选择器读取完整 Git diff，不受 GitHub 路径过滤的文件数量限制；没有基线的新分支和手动运行检查全部常规工作流。子工作流保留独立手动入口，Bazel 的 release 入口和依赖安全的每周检查也保留。平台与发布工作流继续使用自己的入口。

汇总检查名为 `CI required`。被选中的检查必须成功，只有选择器明确排除的检查才允许跳过；失败、取消、缺少结果或选择器失败都会阻断。GitHub 仓库 ruleset/分支保护需要将 `CI required` 设为必需检查；修改工作流文件不会自动修改仓库设置。

Git blob 默认上限为 1 MiB，包括二进制文件。检查候选提交中新增或修改的对象；重命名按目标路径重新判断。已审查的大文件在 [blob-size-policy.json](../.github/blob-size-policy.json) 中使用精确路径、有限预算和原因，不能使用目录豁免。本地检查当前提交的完整树：

```sh
python -B scripts/check_blob_size.py --head HEAD
```

检查指定范围时加入 `--base <commit>`；检查器读取 Git 对象，未提交的工作区内容不计入。

| 工作流                                                              | 覆盖                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [blocking-ci.yml](../.github/workflows/blocking-ci.yml)             | 按变更选择检查，并汇总为 `CI required`                                   |
| [blob-size-policy.yml](../.github/workflows/blob-size-policy.yml)   | Git 对象大小和已审查的精确路径预算                                       |
| [cargo-deny.yml](../.github/workflows/cargo-deny.yml)               | Rust 依赖安全、许可证、来源；每周更新 advisory 检查                      |
| [format.yml](../.github/workflows/format.yml)                       | TypeScript、Rust、配置、文档格式                                         |
| [codespell.yml](../.github/workflows/codespell.yml)                 | 拼写检查                                                                 |
| [frontend.yml](../.github/workflows/frontend.yml)                   | TypeScript 构建工具、编辑器、前端单测和 Browser/Electron UI Playwright   |
| [tooling.yml](../.github/workflows/tooling.yml)                     | Python 检查及构建、包布局、签名契约测试                                  |
| [media.yml](../.github/workflows/media.yml)                         | 媒体相关 Rust 检查和平台集成测试                                         |
| [bazel.yml](../.github/workflows/bazel.yml)                         | Bazel 构建下的 Linux CLI/TUI PTY 场景                                    |
| [platform-checks.yml](../.github/workflows/platform-checks.yml)     | 跨平台验证、Linux/macOS 发布构建，以及统一发布验证和上传                 |
| [release-windows.yml](../.github/workflows/release-windows.yml)     | 由主流程调用，构建并签名 Windows Code/App Server 包及 x64 Desktop 安装器 |
| [rust-warnings.yml](../.github/workflows/rust-warnings.yml)         | Rust warning 检查和 TUI 测试                                             |
| [rust-build-health.yml](../.github/workflows/rust-build-health.yml) | 依赖检查、Rust 测试和构建性能比较                                        |

相关文件变更推送到 main 后，性能检查在同一 runner 和工具链下对协议包前后版本各测三轮；耗时中位数同时增加超过 25% 和两秒时失败。具体触发条件和平台分工以工作流为准。

## 构建源码与仓库脚本边界

`build/` 下的产品入口组合共享构建工具，Vite 和 Cargo 负责编译。`desktop/runtimeStore.ts` 为 Electron 和 Web 读取开发包选择，`lib/development_store.py` 为 Desktop 和 Code 管理开发版本。`protocol/generate.py` 准备 Rust 协议，`protocol/artifacts.py` 校验可移植指纹和包内产物。

根 `justfile` 和 `package.json` 声明命令并调用构建工具。`scripts/` 可以调用 `build/`；构建实现不反向调用仓库脚本。前端构建工具使用 TypeScript，后端构建和组包使用 Python。测试内容归对应产品，运行产物归 `.build/`。

工具需要从仓库根发现的 Cargo、pnpm、Bazel 和 TypeScript 配置留在根目录；Node workspace 共用根锁文件。共享包布局和发布流程见 [构建器说明](#共享包布局与发布)，桌面开发生命周期见 [前端开发](frontend.md)，文档站由独立的 `ash-docs` 仓库负责。

## 历史测量与适用范围

测量结果仅适用于记录中的源码、平台和缓存条件。复测方法见[构建测量](#构建测量)。

### 前端构建工具

<details>
<summary>查看前端构建工具记录</summary>

#### Bun 1.5 type-check measurements

On macOS arm64, each cell shows median wall time in ms and peak RSS in MiB
over five runs after one warm-up. The measurements use direct compiler processes
with warm filesystem caches, excluding preparation, import analysis and bundling.
The 1.4.4 layer result sums seven sequential checks and uses the largest process
RSS. Bun 1.5.0 uses one process, with `-i --force` for full checks and `-i`
for unchanged inputs. Parallel projects increase peak memory on full checks.

| Scope              | 1.4.4 full |  1.5.0 full | 1.5.0 unchanged |
| ------------------ | ---------: | ----------: | --------------: |
| Common             |  167 / 240 |   157 / 204 |         40 / 25 |
| Renderer           |  554 / 747 |   489 / 596 |         45 / 30 |
| Seven environments | 1853 / 734 | 1365 / 1361 |         60 / 67 |

A separate Renderer probe added two files and changed an exported numeric
literal consumed by the second file on each run. Median wall time fell from
533 ms to 89 ms. Changes with many dependents can approach full-check costs.

#### Windows 格式化与本地化

Windows x64 Bun 1.4.3 comparisons used one warmup
and five alternating runs per version, with these median process times:

| Incremental optimization        | Check                          |  Before |   After |
| ------------------------------- | ------------------------------ | ------: | ------: |
| Filter before file status reads | `format:ts build/format.ts`    |  537 ms |  454 ms |
| Skip unrelated syntax trees     | Localization source validation | 2303 ms | 1733 ms |
| Scope Git enumeration           | `format:ts build/format.ts`    |  433 ms |  269 ms |
| Batch source reads              | Localization source validation | 1906 ms | 1686 ms |

Diagnostics matched, and all ten generated localization files had identical
hashes, including the English and Chinese catalogs. The measurements use a warm
filesystem cache and exclude pnpm and protocol-generation prehooks. Each pair
measures the named change against the preceding implementation; separate pairs
must not be added together. Scoped Git enumeration retained all 4547 source-root
inventory entries. Script snapshots, commands, logs and hashes are in
`.build/benchmarks/bun-review-followup/` and `.build/benchmarks/bun-review-io/`.

#### 开发资源监听

On Windows x64 with Node 24.21.0, eight notifications separated by 75 ms timers
triggered eight localization scans before this change and three to four afterward.
One warmup preceded three alternating runs per version with a warm filesystem
cache. Median time from the first notification until generation drained fell
from 8.718 s to 4.158 s (52%). Synchronous parsing can delay notification timers;
their actual delivery times are recorded. All ten output hashes matched, and
unchanged outputs caused no reloads. This measures a burst of development edits,
not startup or single-save latency. Snapshots, commands, timings and hashes are
in `.build/benchmarks/watch-rebuild/`.

#### Renderer 跨平台对照

Linux ARM64 Renderer checks were compared in the existing Debian 12 devcontainer
on an Apple M5, with 10 Docker VM CPUs and about 8 GB VM memory. The source and
prepared protocol/localization data were snapshotted onto container storage.
After one warmup, five alternating full checks per checker had median times of
0.814 s for TS7 7.0.2 and 0.337 s for Bun 1.4.3; median peak RSS was 1.042 GiB and
0.341 GiB respectively. Both passed the complete Renderer project, and injected
TS2322/TS2345 diagnostics matched in file, position, code and message. Raw data,
resource limits and the input manifest are in
`.build/benchmarks/bun-renderer-linux-arm64/`. These are warm-cache container
measurements.

The eleven no-emit projects were also compared on macOS/Apple M5 using the
repository's pinned Bun and TS7 packages, prepared inputs, a first process start
and five alternating repeated full checks per checker. Input hashes and file
lists stayed stable within each project's measurement. Diagnostics matched in
file, position, code and message, including existing source errors and isolated
TS2322/TS2345 probes; the build-tools probe also verified `erasableSyntaxOnly`.
Bun's repeated full checks were 1.8–3.8 times faster in this run. Raw commands,
input manifests, diagnostics, timings and peak RSS are in
`.build/benchmarks/bun-typechecks/results.json`. These measurements use a warm
filesystem cache; the first process start does not establish OS cold-cache or
installation performance. Common's unchanged incremental TS7 checks took a
median 137 ms versus Bun's full-check 119 ms; those runs are recorded separately
in `.build/benchmarks/bun-typechecks/common-incremental.json`.

Local Windows x64 acceptance on 2026-10-12 used Bun 1.4.3, TS7 7.0.2 and
Node 24.21.0 with 16 logical CPUs and 63.8 GiB physical memory. Both checkers
passed all eleven no-emit projects. After warmup, five alternating full Renderer
checks had median process times of 1.146 s for Bun and 3.236 s for TS7, with
median peak working sets of 0.391 GiB and 1.040 GiB. Renderer input hashes stayed
stable; TS2322/TS2345 probes matched in file, position, code and message and
emitted no probe files. The five targeted build/lifecycle/host-watch tests,
`pnpm build`, `pnpm build:web`, and one startup smoke each for Browser UI and
Electron UI passed with no test skips. Electron rebuild initially failed Python
discovery and passed with process-local `PYTHON` selecting `scripts/.venv`.
Commands, input manifests, diagnostics and measurements are in
`.build/benchmarks/bun-windows/`. Earlier measurements overlapping a rebuild or
source edits were excluded. These warm-cache local results do not cover the CI
runner, cold installation, cache restoration, full job time or connected-backend
acceptance.

#### Bun CI 验收

- [x] CI runner comparison completed on 2026-10-12 at `81e60027d` in
      [Bun CI acceptance](https://github.com/chogng/ash/actions/runs/38196463913).
      All four jobs and the report passed with Bun 1.4.3 and TS7 7.0.2. Each
      runner reported four logical CPUs. Successful Renderer checks and injected
      TS2322/TS2345 diagnostics matched, probe checks emitted no files, and input
      hashes stayed stable both within each job and between each platform's cold
      and warm jobs. The five alternating full checks after warmup gave:

| Runner         | pnpm store | Bun ms / MiB | TS7 ms / MiB  | Install s | Cache restore s | Complete job s |
| -------------- | ---------- | ------------ | ------------- | --------- | --------------- | -------------- |
| ubuntu-24.04   | cold       | 1943 / 311.3 | 3241 / 1179.8 | 10.0      | —               | 208            |
| ubuntu-24.04   | restored   | 1909 / 312.3 | 3186 / 1169.5 | 0.5       | 2               | 194            |
| windows-latest | cold       | 1004 / 317.4 | 2101 / 1145.6 | 59.6      | —               | 288            |
| windows-latest | restored   | 2177 / 313.4 | 3918 / 1128.7 | 2.6       | 6               | 356            |

Checker times and peak memory are medians. Linux uses GNU time maximum RSS;
Windows uses peak working set. Installation covers the whole pnpm workspace,
including Bun, TS7 and package build scripts. Warm jobs restore only the pnpm
store and use `pnpm install --offline`; other toolchain and backend caches are
outside that cache. Complete job time includes setup, preparation, both checkers,
cache operations and evidence upload. It does not compare separate Bun and TS7
product jobs: the slower Windows warm job illustrates variation between fresh
runners despite the faster package installation. The checker processes use warm
filesystem caches in both installation phases.

Raw manifests, commands, logs and memory samples are in the four `bun-ci-*`
artifacts; `bun-ci-summary` retains completed jobs and step timings. The separate
[Frontend run](https://github.com/chogng/ash/actions/runs/38196550734) at the same
commit did not pass: Linux build-tool tests reported missing generated language
pack resources in two budget fixtures and a host watch rebuild timeout; macOS
backend preparation could not find the `rusty_v8` static library. Product build
and connected-backend acceptance remain incomplete.

</details>

### 发布符号工具验收

<details>
<summary>查看发布符号工具验收记录</summary>

2026-10-18，在 macOS 27.0.1（26A434）、arm64 实机执行 `just check-build-tools` 和 `just test-python build scripts` 通过：构建测试 249 项、脚本测试 196 项，各跳过 1 项。跳过项分别要求 Windows 长路径边界和显式构建的 Agent eval 产品程序；12 项发布符号回归均执行通过。宿主使用 Xcode Command Line Tools 26.2、Apple LLVM 17.0.0、LLDB 1703.0.236.21（Python scripting 可用）、Rust 1.98.0 和 Python 3.12.14。未安装 `llvm-symbolizer`，因此真实源码行与内联帧解析走 `/usr/bin/atos`，没有用 mock 代替平台符号工具。

本次覆盖真实优化 Rust 测试程序的 dSYM 收集与 staging 剥离、UUID／摘要核对、Cargo dSYM 符号链接归档、ASLR 地址转换及错误构建拒绝，并通过真实 LLDB 加载确定的离线 Mach-O core、展开第一方栈帧并保留未解析的外部帧。初次完整入口因两个测试把 `/var` 别名当作物理路径而失败，修正预期为解析后的路径后重跑通过；构建参数和环境隔离断言保留。工具、源码指纹、红绿日志与结果见 `.build/macos-symbol-acceptance-20261018/validation.json`。这些是宿主工具与测试程序验收，不代表本次执行了正式产品签名、系统崩溃采集或发布上传。

此前已有 Windows 真实工具预检及 23 项相关测试记录（跳过 2 项）。2026-10-18，WSL2 `AshBuild`（Ubuntu 24.04、x86_64、Rust 1.98.0、LLVM 18）执行 `just --set python python3 check-build-tools` 和 `just --set python python3 test-python build scripts`，构建 248 项（跳过 3 项）、脚本 196 项（跳过 4 项）通过，包含真实 ELF/DWARF 符号处理；这两组是既有平台证据，本次未重跑。

</details>

### tgrep 体积与功能验收

<details>
<summary>查看tgrep 体积与功能验收记录</summary>

WSL2 Ubuntu 24.04 x64 上，版本 `1.2.2-ash.29b7e2e.1` 剥离符号后从 21,882,856 字节降至 14,084,552 字节，减少 35.64%。真实 ash-tgrep 搜索和进程生命周期测试通过。磁盘扫描与索引在字面量、正则、Unicode、忽略大小写、glob、无匹配以及写入后重建索引的场景下结果一致。

</details>

### Rust 与产品构建

<details>
<summary>查看Rust 与产品构建记录</summary>

#### 2026-12-27 Windows Desktop 后端分组与测试文件监听

Windows x64 MSVC、Rust 1.99.1、`dev-small`、Cargo 默认并发、`c37070826c`。按准备和监听的真实程序清单交替调用 `build_binaries`，准备额外包含 `ash-package-store`，监听传入重编回调。保留已预热的 `.build/cargo`，每次使用空的构建计划目录。每版交替三轮，表中为墙钟中位数，包含输入准备、Cargo 和构建计划记录，不含协议生成、程序预加载、组包、发布和重启。另有一次切换时 Git HEAD 变化，已排除。

| 构建阶段             | 原分组 | 仅统一媒体分组 | 统一媒体分组、合并工具并过滤测试文件 |
| -------------------- | -----: | -------------: | -----------------------------------: |
| 准备（秒）           |  19.52 |          15.07 |                                11.42 |
| 监听（秒）           |  23.11 |          14.97 |                                11.34 |
| 监听调用 Cargo build |     12 |             12 |                                    6 |
| 监听重编目标数       |     23 |              0 |                                    0 |

`cargo tree --locked --offline --target x86_64-pc-windows-msvc --edges normal,build --prefix none --format "{p}|{f}"` 按各组包名和 feature 比对。原分组有 11 个共享包版本的 feature 不同，拆出媒体组后为 0。仅增加 `ash-package-store` 未改变共享依赖的 feature。单独测 10 个工具，按单包与合组时的 feature 一致性分为 4 组，三轮中位数从 7.50 秒降到 3.86 秒，两版均未重编。监听侧 33 个可执行文件合计均为 434,128,896 字节。

保留准备和监听各自的 `build-plan.json` 再交替执行，两边各连续两次复用全部 6 组，耗时 3.03–3.12 秒。用真实 `watchAppServer` 各三次只修改 `crates/ext/skills/src/selector_tests.rs` 的时间戳，在请求构建时中断，触发次数从 3 降到 0。新版本再写入并还原一行测试注释，也没有请求构建。

单独验证启动准备。未过滤外层源码指纹时，还原测试文件后首次 `pnpm prepare:backend` 调用了 6 次 Cargo，20.08 秒后复用原包。过滤后先预热，再各次更新同一测试文件的时间戳并运行该命令，分别耗时 1.76、1.71、1.72 秒，均在调用 Cargo 前复用原包。前后触发方式和样本数不同，仅用于确认复用路径。以上样本没有测量冷编译、生产处理器编辑、峰值 RSS 或其他平台。

#### 2026-12-26 Language 文本大小限制隔离

[`language_text.rs`](../crates/app-server/src/server/request_processors/language_text.rs) 将编辑内容的合计字节数、编辑后的文档大小、保存文本和磁盘读取上限放在同一个模块。函数为同步调用，使用 `#[inline(never)]` 隔离代码生成。没有增加装箱的 Future 或异步任务。[请求处理器](../crates/app-server/src/server/request_processors/language.rs) 继续校验目录和文档版本，持有连接锁并发布文档。目标文本优先使用请求时捕获的快照，回退到磁盘时仍通过宿主授权的文件系统读取。语言服务进程和取消仍由宿主管理。

沿用 [Git 图查询试验](#2026-12-26-git-图查询分发隔离) 的 M2 Max、macOS arm64、Rust 1.99.1 和 12 jobs。在隔离工作树中依次预热原实现和新实现。运行 `cargo build --locked --offline -p ash-app-server --profile dev-small --jobs 12 --timings`。两组都从 10 MiB 开始，只将 `MAX_LANGUAGE_TARGET_BYTES` 依次改为 10 MiB 减 1、2、3 字节，最后恢复原值并重编。

| 指标，单位为秒   | 拆分前三轮             | 拆分后三轮           | 中位数变化     |   降幅 |
| ---------------- | ---------------------- | -------------------- | -------------- | -----: |
| runtime 库单元   | 63.87、61.04、61.49    | 7.12、4.96、4.89     | 61.49 → 4.96   | 91.93% |
| 其中代码生成     | 56.73、56.16、56.45    | 0.80、0.80、0.79     | 56.45 → 0.80   | 98.58% |
| 完整宿主增量构建 | 72.162、69.859、70.380 | 11.421、8.435、8.382 | 70.380 → 8.435 | 88.02% |

六轮均重编 runtime、宿主库和主程序，未检测到并行 rustc 或 Cargo 锁等待。各列独立取中位数。前端为 5.04 → 4.16 秒，主程序编译和链接为 7.65 → 2.83 秒，无改动为 0.605 → 0.651 秒。首次应用拆分、恢复上限、发布和重启均不计时。恢复后的 runtime 库增加 3800 字节，主程序减少 528 字节。

用 `nm` 确认符号归属，逐轮比对 512 个增量目标文件。拆分前每轮改写 5 个，其中 3 个含 `dispatch_request` 符号。拆分后每轮只改写一个约 19.6 KiB 的文本处理目标文件。包括 10.67 MiB 大文件在内，所有含 `dispatch_request` 定义的文件均复用，inode、修改时间、大小和 SHA-256 均不变。

**高频请求。** 用两个版本的生产 runtime 分别链接同一测量程序，直接调用 `AppServer::handle_json`。每个进程新建本地配置和目录，使用两个 Tokio 工作线程、一个连接、4 KiB 文档和常驻的本地模拟 LSP 子进程。循环执行一次单字符替换、保存和两次 `language/directorySymbols`。一个符号指向未保存的文档，另一个必须从磁盘读取。每次都校验编辑已应用、保存成功或符号范围正确。客户端构造请求、解析响应和启动服务均在计时区间外。

每组交替先运行原实现或新实现，每次先预热 100 轮。延迟用无计数器的程序测 8 组，每种请求每版每组 750 次。分配另测 4 组，每种请求每版每组 500 次。下表取每组 P50、P95 和分配中位数后，再分别取组间中位数。分配列为请求线程的 Rust 分配器调用数和申请字节数，含清零分配和重新分配，后者按新大小计入。两版在四组中的分配中位数完全相同。

| 请求                 | P50 微秒，前 → 后 | P95 微秒，前 → 后 | 每次分配调用 | 每次申请字节 |
| -------------------- | ----------------: | ----------------: | -----------: | -----------: |
| 编辑同步             |   135.00 → 133.65 |   179.94 → 173.33 |          142 |       84,788 |
| 保存                 |   127.25 → 126.00 |   174.31 → 173.02 |          103 |       87,369 |
| 符号定位，未保存快照 |   191.90 → 189.17 |   253.42 → 241.54 |          148 |       90,192 |
| 符号定位，磁盘回退   |   284.23 → 279.65 |   372.83 → 363.44 |          236 |       96,208 |

四种请求的配对延迟差值均有正有负，没有观察到稳定的延迟回退。宿主全进程计数另含并发后台工作，配对的分配调用中位数差值在 −1 至 +1 次之间。分配计数不含子进程或绕过 Rust 分配器的原生库。结果仅覆盖单连接串行负载，未测量真实语言服务器的分析成本或多连接吞吐量。

**单包对照。** 另运行 `just bench-build ash-app-server-runtime --profile dev-small --jobs 12 --runs 3`，拆分后再用同一测量入口和参数补测三轮。拆分前 3 轮有效，拆分后 6 轮中 4 轮受并行编译或锁等待干扰，剔除后剩第 1、4 轮。下表为有效样本中位数。每轮从空 Cargo 输出目录开始，包含锁定依赖的构建。

| 场景           |      包耗时，秒 | runtime 库单元，秒 | 峰值 RSS，GiB |
| -------------- | --------------: | -----------------: | ------------: |
| 冷构建         | 341.92 → 351.08 |    170.27 → 205.77 |   6.54 → 6.01 |
| 无改动         |     2.40 → 3.89 |              0 → 0 |   0.23 → 0.23 |
| 仅改入口时间戳 |    9.01 → 16.47 |       7.41 → 13.88 |   2.15 → 1.93 |

这些场景的耗时中位数均上升。拆分后两个有效冷构建分别为 348.81 和 353.36 秒，仅改时间戳为 12.81 和 20.14 秒。组间未交替，样本少且负载有波动，无法将差异归因于拆分。收益结论仅适用于共享字节上限的真实编辑。原始记录、对象摘要、RPC 程序和逐请求数据保存在本机 `.build/build-health/language-target-20261226-h49dcayn/`。

#### 2026-12-26 Git 图查询分发隔离

[`git/graph`](../crates/app-server/src/server/request_processors/git.rs) 的入口用 `#[inline(never)]` 和 `BoxFuture` 隔离分页实现的具体 Future 类型。[总分发器](../crates/app-server/src/server.rs) 仍在原请求内等待结果。调度时选定的仓库、操作锁、连接游标、读授权和取消仍由宿主管理。每次图查询增加一次堆分配，轮询经过动态分发。未测量 RPC 延迟。

在 M2 Max、macOS arm64、Rust 1.99.1 的同一份隔离工作树里，先测原实现，再换入两个生产文件的差异并重新预热。两组均运行 `cargo build --locked --offline -p ash-app-server --profile dev-small --jobs 12 --timings`。每组只将 `MAX_GIT_GRAPH_PAGE_SIZE` 从 1000 依次调为 999、998、997。恢复 1000 后重编并确认下一次无改动构建全部命中缓存。首次应用拆分和恢复轮均不计入下表。

| 指标，单位为秒   | 拆分前三轮          | 拆分后三轮       | 中位数变化   |   降幅 |
| ---------------- | ------------------- | ---------------- | ------------ | -----: |
| runtime 库单元   | 61.58、61.69、62.75 | 5.55、5.59、5.72 | 61.69 → 5.59 | 90.94% |
| 其中代码生成     | 57.07、56.76、58.26 | 1.24、1.28、1.45 | 57.07 → 1.28 | 97.76% |
| 完整宿主增量构建 | 68.89、69.54、71.52 | 9.07、9.17、9.52 | 69.54 → 9.17 | 86.81% |

六次编辑均重编 runtime、宿主库和主程序，未观察到 Cargo 锁等待或并行的其他 rustc。runtime 前端中位数为 4.51 → 4.31 秒，主程序编译和链接单元为 7.12 → 2.90 秒。无改动构建中位数为 0.63 → 0.65 秒。各项单独取中位数。完整耗时不含发布和进程重启。

用 `nm` 定位含 `dispatch_request` 定义的最大目标文件，再逐轮核对增量目录中 512 个目标文件的 inode、修改时间、大小和 SHA-256。拆分前每轮改写 4 个文件，包含 10.73 MiB 的分发文件。拆分后每轮只改写包含 `GitRequestProcessor::graph_page` 的 304 KiB 文件，10.67 MiB 的分发文件和其他含 `dispatch_request` 定义的文件全部复用。恢复上限后，runtime 的 rlib 为 171.23 → 171.44 MiB，主程序为 263.18 → 263.25 MiB。

同一个拆分后缓存中，将 [Language 目标字节上限](../crates/app-server/src/server/request_processors/language.rs) 从 10 MiB 减少 1 字节，仍改写 5 个目标文件，包含同一个 10.67 MiB 的分发文件。该轮 runtime 为 61.74 秒，完整宿主为 69.13 秒。这一轮仅用来确认[下一处试点](app-server-extension-audit.md#p2-完成后的拆分判断)的失效范围。Language 尚未拆分。

另用 `just bench-build ash-app-server-runtime --profile dev-small --jobs 12 --runs 3` 单独测量。两组每轮冷构建、无改动和只改入口时间戳分别编译 930、0、1 个单元。下表保留工具输出的三轮中位数。两个版本各补测一轮，合计八轮均观察到其他 rustc 并行。单包数据只记录当时负载下的耗时和内存，排除在收益计算之外。

| 单包场景       | 拆分前墙钟时间（秒） | 拆分后墙钟时间（秒） | 拆分前峰值 RSS（GiB） | 拆分后峰值 RSS（GiB） |
| -------------- | -------------------: | -------------------: | --------------------: | --------------------: |
| 冷构建         |               277.14 |               272.43 |                  6.89 |                  6.90 |
| 无改动         |                 2.32 |                 2.32 |                  0.23 |                  0.23 |
| 只改入口时间戳 |                 6.06 |                 6.17 |                  2.15 |                  2.15 |

增量对照、符号与文件快照、单包日志和复测记录保存在本机 `.build/build-health/git-graph-20261226-q_tyxac/`。

#### 2026-12-26 产品资源独立更新与 runtime 复测

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离副本预热 `ash-app-server`。迁移前，给两份 JSON 分别追加换行，Cargo 两次都重编了 runtime、宿主库和主程序。迁移后，两个文件均已从主程序的编译依赖记录中移除。

Desktop 的 `watchAppServer` 监听[两份产品资源](#独立更新扩展推荐和离线插件清单)。同一个 app-server 通过 stdio 处理请求。各改五次，计时含监听防抖，取中位数。分别还原，再撤销测试插件许可。后续 Cargo 复核不计入读回时间。

| 资源     | 验证内容                                                    | 保存至发布 | 保存至首次读回 |
| -------- | ----------------------------------------------------------- | ---------: | -------------: |
| 扩展推荐 | 逐项核对完整目录和工具名，测试程序未启动                    |   374.4 ms |       375.2 ms |
| 离线插件 | 同一安装实例的详情依次显示 Review 1 至 Review 5，包摘要不变 |   390.0 ms |       390.8 ms |

共 13 次保存，监听器未调用重启回调。宿主 PID 始终为 `35319`。每次再构建 `ash-app-server`，所有目标均为 `fresh`。发布中的主程序、Cargo 主程序、runtime 的 rlib 和宿主发布指针的 SHA-256、大小、修改时间均未变化。撤销后再次安装相同归档返回 `ExtensionsUntrusted`。

另测发行包目录布局、错误基线、损坏摘要、符号链接、重复摘要、未授权的 CLI 和可执行能力、含路径或参数的探测目标。通过目录别名启动时，宿主只接受实际可执行文件所在发布目录的更新。错误更新未替换有效快照。初始文档无效的开发宿主拒绝探测和离线安装，独立发布修正后在原进程恢复。所有测试使用本地临时目录和合成插件，未访问外部注册表。

运行 `just bench-build ash-app-server-runtime --profile dev-small --jobs 12 --runs 3`。每轮以新 Cargo 输出目录开始，使用默认功能、已下载的依赖和准备好的原生输入。每次冷构建包含 930 个单元。下表分别给出包的墙钟时间和 Cargo 时间线中 runtime 库单元的时间，单位为秒。

| 场景           | 包含依赖，按轮次       | 包中位数 | runtime 库单元，按轮次 | 单元中位数 |
| -------------- | ---------------------- | -------: | ---------------------- | ---------: |
| 冷构建         | 370.56、425.34、455.24 |   425.34 | 198.36、199.05、319.38 |     199.05 |
| 无改动         | 3.20、4.12、4.62       |     4.12 | 全部命中缓存           |          0 |
| 只改入口时间戳 | 10.46、14.05、15.65    |    14.05 | 8.60、11.80、13.44     |      11.80 |

冷构建的峰值 RSS 中位数为 5.92 GiB，rlib 为 171.02 MiB。第一批测量期间共享的 Markdown 扩展源码发生变化，整批作废。上表为隔离全部 Rust 和 TOML 输入后的复测。三轮均有其他 Rust 构建同时运行，结果仅代表本次负载。12 月 8 日测的是 `ash-app-server`，不能用两批数字推算此次迁移的冷构建收益。

再在预热的隔离副本中执行 `cargo build --locked --offline -p ash-app-server --profile dev-small --jobs 12 --timings`。每次只改一个处理器里的限制值。首轮按三个处理器轮换，剔除遇到 Cargo 锁等待或抽样发现并行 rustc 的构建，补齐每项三个样本。无改动中位数为 0.59 秒。下表各列独立取中位数，单位为秒。主程序单元包含编译和链接。总耗时不含发布和重启。

| 编辑位置                                                                                    | runtime 前端 | runtime 代码生成 | runtime 合计 | 主程序单元 | 完整增量构建 |
| ------------------------------------------------------------------------------------------- | -----------: | ---------------: | -----------: | ---------: | -----------: |
| [Git 图分页上限](../crates/app-server/src/server/request_processors/git.rs)                 |         4.42 |            56.12 |        60.54 |       6.39 |        67.37 |
| [Language 目标文件字节上限](../crates/app-server/src/server/request_processors/language.rs) |         4.41 |            59.53 |        63.87 |       7.08 |        72.05 |
| [Agent 工具结果预览字节数](../crates/app-server/src/server/request_processors/agent.rs)     |         4.29 |             0.85 |         5.10 |       2.95 |         8.71 |

九次均重编 runtime、宿主库和主程序。对照增量缓存中的文件时间、摘要和符号，Git 和 Language 的改动都会改写同一个约 10.7 MiB 的目标文件，包含 `dispatch_request` 和 `git_graph` 等符号。Agent 预览的改动命中了包含 `preview_tool_results` 的约 38 KiB 目标文件。该观察可用于选择[下一步拆分试验](app-server-extension-audit.md#p2-完成后的拆分判断)，不能把整段代码生成时间归给单个函数。

#### 2026-12-26 账号用量规则独立更新

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离副本预热宿主和[四个用量程序](#独立更新账号用量规则)。本地测试凭据和 HTTP 响应替身覆盖五条路径。Desktop 的 `watchAppServer` 监听源码，真实 app-server 通过同一条 stdio 连接处理 `account/rateLimits/read`。

| 改动                     | 依次读回的值，含还原                              | 保存至发布 | 保存至首次读回 |
| ------------------------ | ------------------------------------------------- | ---------: | -------------: |
| ChatGPT 主窗口重置时间   | 2000000001、2000000002、2000000003、2000000000 秒 |    1.125 s |        1.443 s |
| Kimi 五小时窗口长度      | 18001、18002、18003、18000 秒                     |    1.337 s |        1.656 s |
| GLM Coding Plan 毫秒转换 | 1790553601、1790553602、1790553603、1790553600 秒 |    1.753 s |        2.073 s |
| GLM Start Plan 用量取整  | 27%、28%、29%、26%                                |    1.720 s |        2.037 s |
| SuperGrok 小数用量       | 13.125%、14.125%、15.125%、12.125%                |    1.336 s |        1.699 s |

各行取三次改动的中位数，另测一次还原。计时包含监听防抖，截止于发布完成或新值读回，后续复核不计时。20 次保存均只编译和发布所属程序，另外四条路径的完整结果不变，还原后程序摘要回到基线。每次再用 Cargo 联合构建宿主和四个程序，只有对应程序标为非 `fresh`。宿主二进制、`ash-app-server-runtime` 的 rlib 和宿主发布指针的 SHA-256、大小、修改时间始终不变。宿主 PID 始终为 `93599`，监听器未触发重启。

另用发行包目录布局逐条读取十次，预热后的 RPC 中位数为 10.95–12.51 ms，不含外网耗时。五条路径均拒绝不匹配的账号。Kimi 转换期间退出登录，在途读取返回 `AccountChanged`。程序缺失、版本或供应商不符、夹带账号字段、超长输出和超时均被拒绝，其他供应商仍可读取。超时及连接异常中断后，转换子进程均已退出。

另一次在途测试让 Kimi 旧版暂停返回，期间连续发布两个版本，两次新读取各自命中新版本。恢复在途调用后仍读到旧值，随后旧版被回收。错误基线和损坏摘要均未替换在用版本。

#### 2026-12-26 听写和语音会话规则独立更新

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离副本预热宿主和[两个规则程序](#独立更新听写和语音会话规则)，用 Desktop 的 `watchAppServer` 监听源码。全程使用同一条 stdio 连接、本地模型替身、真实 LiveKit 房间和仓库的 AudioHost 测试程序，未使用麦克风或外部模型服务。

| 改动                       | RPC 核对结果                                  | 保存至发布 | 保存至核对完成 |
| -------------------------- | --------------------------------------------- | ---------: | -------------: |
| xAI 增加中文并更换模型     | 选项包含 `zh`，旧模型被拒绝                   |    1.347 s |        1.631 s |
| 恢复语言表和模型           | 启动时拒绝 `zh`                               |    1.350 s |        1.370 s |
| 替换听写清理指令并缩小预算 | 模型收到新指令和 4096 个输出 token 的上限     |    1.248 s |        1.598 s |
| 恢复清理规则               | 模型收到原指令和 8192 个输出 token 的上限     |    1.325 s |        1.337 s |
| 隐藏语音连接               | 选项为空，现有通话保持连接                    |    1.311 s |        1.588 s |
| 恢复语音连接               | 选项恢复 `openai`                             |    1.309 s |        1.326 s |
| 替换语音助手指令           | 第 1 个会话保持连接，重用启动操作 ID 仍被拒绝 |    1.431 s |        1.703 s |
| 恢复语音助手指令           | 第 2 个会话保持连接                           |    1.323 s |        1.340 s |

八次发布各自只编译 `ash-dictation-policy` 或 `ash-voice-policy`。每轮另用 Cargo 联编 `-p ash-app-server -p ash-dictation-policy -p ash-voice-policy`，确认只有对应规则程序失效。App Server PID 始终为 `56683`，主版本指针未更新，宿主可执行文件和 runtime 库的 SHA-256、大小及修改时间均未变化。恢复后两个规则程序的版本均回到初始值。

最后两行计时截止于现有通话状态核对，不含另启会话或 Cargo 复核。第 2 个会话实际收到新指令，第 3 个收到原指令。用旧 `mediaEpoch` 停止新会话被拒绝，三次正常停止后累计用量依次为 500、1000、1500 ms。

另一次隔离测试中，两种规则各连续查询六次，每种仅导出一次，标准输入为空，未继承宿主的配置目录变量。摘要损坏或基线不符的发布未替换已选版本。更换账号对应的转写协议或突破历史条数上限都会被宿主拒绝。规则异常期间已连接的通话仍能停止并记录用量，修复后选项恢复。

#### 2026-12-26 connectors 操作规则独立更新

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离工作区预热宿主和[独立发布](#独立更新连接器操作规则)，用 Desktop 的 `watchAppServer` 监听源码。通过持续的 stdio 连接安装并授权本地 MCP 测试插件，先测未连接状态，再用隔离的测试令牌连接。只在临时副本改规则，每轮以首个 `connector/list` 响应核对结果。

| 改动                                             | 列表中的可用操作  | 保存至发布 | 保存至 RPC 返回 |
| ------------------------------------------------ | ----------------- | ---------: | --------------: |
| `connector_dto` 暂时隐藏令牌入口                 | 空                |    1.825 s |         2.453 s |
| 恢复令牌入口                                     | `connectApiToken` |    2.159 s |         2.165 s |
| `oauth_connected_actions` 暂时让令牌连接显示刷新 | `refreshOAuth`    |    1.381 s |         1.998 s |
| 恢复断开操作                                     | `disconnect`      |    1.523 s |         1.529 s |

四轮均只重编 `ash-connectors-catalog`。每次发布后再联编 `-p ash-app-server -p ash-app-tools-verdict -p ash-connectors-catalog`，确认 Cargo 只有规则程序失效。复核时间不计入表中。App Server PID 始终为 `36339`，主版本指针、宿主二进制和 runtime 库的内容及修改时间均未变化。每次改规则前后，除 `availableActions` 外的连接器字段和快照版本均相同。另启一个隔离开发包复测相同四次改动，App Server PID 始终为 `36781`，编译范围和操作列表与表中一致。

同一令牌连接即使显示刷新，调用 `connector/oauth/refresh` 仍返回 `ConnectorOAuthUnavailable`。未初始化、附加伪造调用方字段、快照过期和连接版本错误均被拒绝。断连返回 `deleted`，重试清理返回 `alreadyAbsent`。另用临时程序确认连续读取八次只导出一次，标准输入为空，未继承宿主配置目录变量。

#### 2026-12-26 app-tools 比较判决规则独立更新

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。在隔离工作区预热宿主和[独立发布](#独立更新比较判决规则)后，使用真实 Desktop 监听器、隔离开发包和一条持续的 stdio 连接。每次只改 `validate_comparison_verdict` 的文本长度上限。回环模型在新会话中先调用 `read_attempt_comparison`，再通过 `complete_attempt_comparison` 提交同一份判决，其中 `comparison` 长度为 41 个 UTF-16 单元。

| 上限         | 保存至发布 | 保存至会话完成 | 判决 |
| ------------ | ---------: | -------------: | ---- |
| 40           |    1.838 s |        2.258 s | 拒绝 |
| 41           |    1.121 s |        1.551 s | 通过 |
| 39           |    1.346 s |        1.962 s | 拒绝 |
| 1000（恢复） |    1.333 s |        1.798 s | 通过 |

四次发布的 Cargo 记录均只有 `ash-app-tools-verdict` 重编。每轮再联编 `-p ash-app-server -p ash-app-tools-verdict` 复核依赖失效范围，也只有校验器重编。复核时间不计入表中。App Server PID 始终为 `13277`，主版本指针未写入，宿主二进制和 `ash_app_server_runtime` 库的 SHA-256、大小及修改时间均未变化。恢复规则后的校验器版本与初始版本一致。

同一模型响应里连续提交两次时，只有第一次成功。未读先交、替代证据、缺失或重复清单均被拒绝。错误的候选编号和无效 JSON 不影响后续合法提交。另用临时程序验证了文件缺失、输出异常、非零退出和超时均拒绝提交。开发发布与基础包不匹配或摘要损坏时，运行中的宿主继续使用上一个有效版本。

#### 2026-12-26 GitHub 同步与 PR 写操作独立更新

在 Apple M2 Max、macOS arm64、`dev-small`、12 jobs 的隔离工作区里，先联编 `ash-app-server` 和 `ash-github-extension` 并预热独立发布，再启动 Desktop 的 `watchAppServer`。首次接入包含契约变更，需要重编宿主。下表记录修正提交前取消分类后，预热状态下的四次保存。实测期间还有其他构建并行运行，单次耗时只用于核对切换过程。

用同一个 App Server stdio 连接轮询。临时扩展通过离线 `github/share/link` 探针调用真实的同步和合并处理器，HTTP 使用内存夹具。探针返回游标、合并结果、模拟 PUT 次数和扩展进程号。没有登录 GitHub 或操作线上 PR。各步对同一个固定时间戳和 `mergeable=false` 的模拟 PR 重新发起请求。

| 单次保存                     | 发布耗时（秒） | 结果可见（秒） |  游标（毫秒） | 模拟 PUT 次数 | 扩展 PID |
| ---------------------------- | -------------: | -------------: | ------------: | ------------: | -------: |
| 同步重叠从 120 秒调到 121 秒 |          3.073 |          4.122 | 1767225599000 |             1 |    85525 |
| 合并前额外拒绝不可合并的 PR  |          4.939 |          5.764 | 1767225599000 |             0 |    85695 |
| 恢复原同步规则               |          3.125 |          3.841 | 1767225600000 |             0 |    85790 |
| 恢复原合并规则               |          4.777 |          5.805 | 1767225600000 |             1 |    85904 |

四次保存均走 `mode=extension`。每轮发布的 218 条 Cargo 消息中，只有 GitHub 扩展库和可执行目标重新编译。App Server PID 始终为 `85375`，主发布指针、宿主程序和 runtime rlib 的修改时间与内容均未变。移除临时探针后，原连接返回正常分享链接。随后联编两个包，942 条消息中仍只有这两个扩展目标失效。真实通道的读写顺序、权限和失败分类由[独立进程测试](../extensions/github/tests/runtime.rs)验证。

修正取消分类前的首轮验证还在每次保存后联编两个包，四次结果都只重编扩展，宿主 PID 保持 `69935`。保存到可见耗时依次为 7.193、11.057、9.209、19.543 秒。两轮是独立实验，机器负载和检查间隔不同。

#### 2026-12-26 语言服务独立发布

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`。使用隔离的 Desktop 开发包、临时扩展源码、实际文件监听器和一条持续的 stdio RPC 连接。先打开两份文档，再交替保存各三次。计时包含监听防抖。可用时间还包含新服务启动、工作区分析和首次正确返回未保存文档的 `language/hover`。同时有其他编译任务，时间仅供参考。

| 改动                  | 保存到发布（毫秒） | 中位数 | 保存到可用（毫秒） | 中位数 |
| --------------------- | ------------------ | -----: | ------------------ | -----: |
| Rust 初始化映射和选项 | 715 / 417 / 403    |    417 | 2931 / 2561 / 2529 |   2561 |
| TypeScript 入口       | 972 / 852 / 822    |    852 | 1490 / 1340 / 1335 |   1340 |

- 实际 `rust-analyzer 1.97.1` 收到的 `initialize` 请求在两组配置之间切换。启用映射时保留用户的 `checkOnSave`，关闭时只收到扩展设置的 `cargo.allTargets`。TypeScript 使用三个不同的入口脚本，各自记录实际启动路径并加载同一官方语言服务。
- 六次保存均只发布对应扩展，监听器未调用 Cargo、rustc 或宿主构建回调。App Server PID 始终为 `12367`，主指针、运行中的可执行文件和 Cargo 目录中主程序与 runtime 库的文件标识、大小、修改时间均保持不变。每次仅目标语言服务 PID 改变，另一服务持续可用。
- 另用回显初始化参数的 Rust 测试服务重复六次交替保存，App Server PID 始终为 `11171`。Rust 和 TypeScript 保存到可用的中位数分别为 529 和 1402 毫秒。该组 Rust 数据不含真实工作区分析。两组均验证开发更新路径，不代表冷编译提速。

另在普通 Desktop 发布目录复测去重与故障恢复。重复保存保持原指针和语言进程。分别破坏已发布的配置、入口脚本后，运行中服务继续返回旧版结果，再发布有效版本即可切换。全程使用同一进程（PID `16395`）。`ash-app-server.d` 包含两包的语法查询文件，不含两份 `package.json` 或 `server.mjs`。

**单独检查 Cargo 依赖。** 在工作区预热 `./scripts/.venv/bin/python -B scripts/cargo.py build --offline --locked --profile dev-small --jobs 12 --message-format=json-render-diagnostics -p ash-app-server`。依次做无改动对照、只更新时间戳的 Rust 清单、TypeScript 清单和 `server.mjs`。四次均有 0 个目标需要重建，主程序与 runtime 库的 SHA-256、大小和修改时间一致。显式调用 Cargo 可能替换顶层可执行文件的 inode，判断重编以 Cargo 的 `fresh` 标记和产物摘要为准。逐次结果保存在 `.build/build-health/language-extension-p1-2/measurements.json`。

#### 2026-12-26 GitHub 工具目录独立发布

在 Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs 下，每轮改动 `github_pr_read` 的描述。预热后执行 `./scripts/.venv/bin/python -B scripts/cargo.py build --offline --locked --profile dev-small --jobs 12 --message-format=json-render-diagnostics -p ash-app-server -p ash-github-extension`，按 Cargo 的 `fresh` 标志检查失效范围。

| 联合构建   | 三次编辑耗时（秒）     | 中位数（秒） | 重新编译或链接的目标    |
| ---------- | ---------------------- | -----------: | ----------------------- |
| 迁移前     | 10.486 / 9.130 / 9.148 |        9.148 | runtime、宿主库和主程序 |
| 迁移后首测 | 3.061 / 3.930 / 4.806  |        3.930 | 仅 GitHub 扩展程序      |
| 迁移后复测 | 2.224 / 1.985 / 1.966  |        1.985 | 仅 GitHub 扩展程序      |

迁移前通过旧构建脚本的 `ASH_GITHUB_TOOL_CATALOG` 指向工具目录的临时副本。迁移后使用基于 `11ac4b6f21` 的隔离源码和 Cargo 输出目录，主程序的依赖记录不再包含 `extensions/github/`。测量时有其他构建和包缓存锁等待，时间仅供参考。

**扩展单包对照。** 在 `11ac4b6f21` 的临时检出目录依次运行基线和候选版本的 `just bench-build ash-github-extension --profile dev-small --jobs 12 --source extensions/github/src/main.rs`，各场景三轮。冷构建、无改动、只触碰 Rust 入口的耗时中位数分别为 49.110 → 37.086、1.205 → 1.285、1.382 → 1.357 秒，峰值 RSS 中位数分别为 746.8 → 754.6、194.3 → 194.3、194.9 → 194.8 MiB。同期其他编译任务的负载变化较大，单包数据只用于记录构建成本。目录编辑的失效范围见上表。

**离线导出。** 用 `export-built-in-tools` 示例导出，按原序取出 16 个 GitHub 工具。迁移前后所有描述、参数顺序、约束和输出内容逐项一致。

**持续连接验证。** 真实 Desktop 监听器、隔离的开发包和一条持续的 stdio 连接。每组先预热[独立发布](#独立更新-github-工具目录)，在同一进程中连续保存 3 次新描述，再发布不支持的目录版本、只修改分页上限、恢复原文。记录保存至发布，以及保存至收到通知且 `agent/tools/read` 返回新文案的耗时。

| 进程 PID | 保存至发布（秒）      | 保存至 RPC 可见（秒） |
| -------- | --------------------- | --------------------- |
| 49442    | 3.469 / 5.023 / 5.529 | 3.947 / 5.084 / 6.109 |
| 54109    | 2.183 / 2.152 / 2.311 | 2.978 / 2.153 / 2.371 |

两组的无效版本均被宿主拒绝，原连接继续读到第三次的描述。分页上限从 10000 改为 9234 后，`extensions/toolDetails` 返回新值，收到 `agent/tools/changed` 和 `extensions/changed`。每组六次发布期间主进程 PID、主程序和 runtime 库的文件标识、时间、大小及宿主发布指针均保持不变。

**权限与多客户端。** 在 PID 53246 上用两条已认证 WebSocket 连接禁用 GitHub，修改同一工具描述。两端的权限页均只有该工具的定义摘要变化，Agent 仍看不到 GitHub 工具。重新启用后两端均看到新描述，旧摘要提交的权限变更返回 `PluginRevisionConflict`。恢复原文后摘要也恢复。API Provider 保持未启动。未启动 Electron，也未向 GitHub 发送请求。

#### 2026-12-26 内置编辑器扩展的独立构建与热更新

适用范围见[独立更新内置 Rust 编辑器扩展](#独立更新内置-rust-编辑器扩展)。Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`。基线为 `5545a86496`。测试用的返回值和激活标记均已移除。

**单包对照。** 运行 `just bench-build ash-git-extension --profile dev-small --jobs 12 --source extensions/git/src/commands.rs`，每种场景各三轮。基线与候选版本的环境、输入、源码和锁文件摘要均一致。冷构建、无改动、仅触碰时间戳的中位数分别从 15.277、0.758、1.479 秒变为 15.581、0.749、1.432 秒。对应的峰值 RSS 中位数从 678.7、185.7、271.2 MiB 变为 675.1、186.9、271.3 MiB。程序均为 6,767,424 字节。单包耗时接近，主要收益来自减少重编目标。报告位于 `.build/build-health/` 下的 `ash-git-extension-dev-small-5uv6bt6f` 与 `ash-git-extension-dev-small-mo9hu9jb`。

**Git 试点。** 在 `extensions/git/src/commands.rs` 的 `git.refresh` 中为一个专用测试参数临时返回不同标记。预热后运行 `./scripts/.venv/bin/python -B scripts/cargo.py build --offline --locked --profile dev-small --jobs 12 --message-format=json-render-diagnostics -p ash-app-server -p ash-git-extension`，取命令墙钟时间和 Cargo 的 `fresh` 字段。

| 联合构建 | 三次编辑耗时（秒）     | 中位数 | 重新编译或链接的目标                             |
| -------- | ---------------------- | -----: | ------------------------------------------------ |
| 改造前   | 10.806 / 9.995 / 9.488 |  9.995 | Git 库与程序、App Server runtime、宿主库与主程序 |
| Git 试点 | 6.742 / 5.115 / 5.039  |  5.115 | Git 库与程序                                     |

期间有其他提交和缓存清理，耗时仅供参考。独立发布另测三次，使用真实 Desktop 监听器、隔离的开发包和一条持续的 stdio 连接。App Server PID 保持 49934。保存至发布分别为 4.861、4.709、4.201 秒，保存至收到新命令结果为 5.510、5.539、5.004 秒。三个旧实例调用均返回 `ExtensionHostStale`。

**推广复测。** 隔离源码和 Cargo 输出目录，预热后逐包修改 Rust 实现，各一次，8 jobs。用真实 App Server、开发监听器和两条已认证的 WebSocket 连接，收到 `extensionHost/changed` 后按原激活事件调用 `extensionHost/activate`。两条连接模拟窗口客户端，未启动 Electron 界面。并行工作会影响计时，此表只验证流程。

| 扩展                       | 保存到发布（秒） | 保存到验证完成（秒） | 验证内容                                     |
| -------------------------- | ---------------: | -------------------: | -------------------------------------------- |
| Git                        |            5.664 |                6.468 | 两个窗口收到新命令结果，旧调用失效           |
| Markdown Math              |            1.808 |                2.232 | 按能力激活共享实例                           |
| Markdown Language Features |            2.625 |                3.320 | 按 Markdown 语言激活                         |
| Remote SSH                 |            1.795 |                2.638 | 解析同一 authority，返回新连接名             |
| JavaScript Debug           |            2.823 |                3.651 | 按 Node 调试激活，另核对适配器和自动附加资源 |
| LLDB                       |            3.129 |                3.624 | 按 LLDB 调试激活                             |
| Server Ready               |            2.087 |                2.625 | 按调试启动事件激活                           |

七次更新中，App Server PID 始终为 96762。主程序和 runtime 库的 inode、修改时间、长度及主发布指针内容保持不变。两条连接都收到新版本，其他扩展的激活代次和生命周期不变。除 Git 外的六个新进程均输出了各自的激活标记。复测未建立真实 SSH 连接或启动调试目标。两份 Cargo `.d` 记录均不含七个扩展目录。Bazel 的生产 `compile_data` 移除了对应输入，七份清单仅列入单测运行数据。

#### 2026-12-11 Windows Desktop 整包冷构建

在 Windows 11 x64、Core i5-12600KF、64 GiB 内存、Rust 1.99.1 和 12 个 Cargo jobs 下，使用两个位于同一磁盘的检出。两组的外层 Node 为 24.21.0，pnpm 脚本使用 Node 24.22.3。基线为 `c733430d07`，候选在同一提交上应用会话性能改动和 MCP 依赖边界修复，并通过 `ASH_AWS_LC_ARTIFACT` 复用静态库。每组从空构建输出串行运行，复用已安装的 pnpm 依赖、相同的 Electron 和其他锁定原生输入。保留操作系统文件缓存。

| 阶段                       | 基线（秒） | 候选（秒） |
| -------------------------- | ---------: | ---------: |
| `pnpm run prepare:desktop` |     238.87 |     191.77 |
| `pnpm run prepare:backend` |     507.80 |     555.12 |
| `pnpm run build`           |      48.15 |      68.41 |
| 合计                       |     794.81 |     815.30 |

两组均产出可运行的 Desktop 开发包。该对的总墙钟增加 20.49 秒，资源准备缩短 47.09 秒，后端准备增加 47.32 秒，最后的 `build` 增加 20.26 秒。后端三组 Cargo 用时合计约缩短 4 秒，后端其余工作增加约 51 秒。`build` 的增量中约 16.66 秒来自 Desktop 原生辅助程序的 Cargo 构建，约 2 秒来自 Vite。每组一次的结果只反映该次构建。原始命令结果与构建日志位于 `.build/perf-pair-20261211/`。

同一对输入按基线、候选／候选、基线／基线、候选复测三对，每次使用新的 Cargo 和 Desktop 输出目录。整包中位数为 782.32 → 633.83 秒，逐对减少 123.38、166.38、70.48 秒。`prepare:desktop`、`prepare:backend` 和 `build` 的配对差值中位数分别为 −43.48、−74.09、−5.81 秒。

后两对记录构建计划、应用包组装和发布的分段耗时。主 Cargo 结束后，构建计划单次读取并哈希源码耗时 33.11 秒，当时新写入的构建脚本输出已使该构建组无法复用。四次开发包组装中的首次文件摘要读取为 22.44–26.39 秒。原始分段日志、Cargo timings 路径和冷构建汇总位于 `.build/desktop-cold-retest-20261211/`。

#### 2026-12-12 Windows 后端准备与打包复测

已无法复用的构建组只记录依赖发现结果，跳过源码摘要。组装使用同一次遍历取得的文件摘要填写组件和全包清单。校验重新从磁盘读取文件，并复用该次读取的摘要核对两份清单。单次摘要遍历并发读取文件，最多使用八个工作线程。包存储在发布前按完整清单独立核对每个文件的 SHA-256。

两组共同使用上一轮候选的 Rust 和 Renderer 源码、预编译 AWS-LC、已校验的 JavaScript 调试器归档和 12 个 Cargo jobs。每轮新建构建输出目录并保留锁定输入，交替跑两对 Windows 开发整包。表中为各组中位数。

| 指标                    | 修复前（秒） | 修复后（秒） |
| ----------------------- | -----------: | -----------: |
| 主 Cargo 后记录构建计划 |        10.60 |         1.67 |
| 组装时首次文件摘要      |        22.71 |         5.77 |
| 开发包组装与发布        |        43.14 |        17.55 |
| 整包构建                |       603.79 |       622.70 |

两对整包墙钟分别增加 50.36 秒和缩短 12.55 秒。主 Cargo 图均包含 1162 个单元，两个检出的主 Cargo 实测为 294.5／297.8 秒和 332／330.4 秒。文件摘要和发布阶段在两对中均缩短。

将修复切换到第二对基线使用的同一绝对路径后再冷构建一次。整包为 623.12 → 557.80 秒，后端准备为 412.73 → 366.25 秒。后端主 Cargo 为 297.8 → 295.2 秒，构建计划记录为 18.55 → 1.47 秒，开发包组装与发布为 43.76 → 16.97 秒。`prepare:desktop` 同次波动了 20.71 秒，单次同路径的整包差值包含该波动。原始数据见 `.build/desktop-cold-retest-20261211/` 的 `fixed-*` 和 `same-path-*`。

#### 2026-12-08 App Server 独立构建关键路径

在 Apple M2 Max、macOS arm64、Rust 1.99.1 和 12 个 jobs 下，用 `just bench-build ash-app-server --profile dev-small --jobs 12` 测量默认功能集。三轮各使用空 Cargo 输出目录，复用锁定依赖下载和已准备的原生输入。基线冷构建为 144.70／143.38／143.24 秒，无改动重跑中位数为 2.01 秒，触碰宿主源码为 3.50 秒。测量范围是 App Server 单程序，排除完整 Desktop 打包和窗口启动。

Cargo timings 中，`aws-lc-sys` 原生构建中位数 61.85 秒，位于 `rustls`、`reqwest` 和 App Server runtime 的依赖链。尾部 `ash-app-server-runtime` 用时 39.36 秒。`ash-state` 为 32.41 秒，`ash-app-server-protocol` 为 30.37 秒，均与其他单元并行。三个冷缓存样本各执行 871 个 Cargo 单元。

真实 Rust 编辑用独立的预热阶段，依次改变请求队列上限、diff 行号转换和薄宿主错误输出，每类三次。基线中位数分别为 7.05、3.65、3.44 秒。diff 和薄宿主样本的可执行文件编译与链接约 2.11 秒。另一次改变协议错误消息实现耗时 43.52 秒，触发协议、daemon、diff、runtime 和宿主编译，其中正常 Cargo 构建占 23.80 秒，其余时间包含协议生成及入口准备。

共享 JSONL 请求循环的类型擦除试验减少了约 70 KiB 产物，请求队列编辑中位数为 7.05 → 6.97 秒，冷构建中位数为 143.38 → 147.16 秒，试验改动已撤回。两批构建间 HEAD 增加了标题栏和前端测试提交，Rust 锁文件保持一致，冷构建差值仅为观察结果。协议准备在输入和产物摘要匹配时验证并复用已发布的源码清单。十组交替热缓存测量中，该阶段中位数从 218.95 降至 108.00 毫秒。源码清单丢失或内容损坏时从已验证的输入恢复。该收益仅覆盖协议准备缓存命中。

Zed 将开发构建与宿主编译参数对齐以共享单元，Ash 的对应单位图从 871 降至 867，四个差额均为构建脚本执行。Codex 在 CI 使用 sccache，Ash 的 Rust CI 已使用同类缓存。当前 Xcode 27.2 SDK 的 TAPI 文件包含 Rust 随附的 Mach-O LLD 无法解析的目标标记；本轮使用 Apple 系统链接器。参考 [Zed 开发 profile](https://github.com/zed-industries/zed/blob/971f1868e3/Cargo.toml) 和 [Codex Rust CI](https://github.com/openai/codex/blob/0192da5b9b/.github/workflows/rust-ci-full.yml)。

Python 构建脚本、协议准备回归和 TypeScript 协议检查通过。重建后的 App Server 通过真实 stdio 初始化、diff RPC 和 EOF 退出，协议哈希一致。报告和采样脚本位于 `.build/build-health/app-server-bottlenecks-20261208/`。冷编译的逐轮 Cargo timings 保存在 `.build/build-health/ash-app-server-dev-small-t05914bi/` 和 `.build/build-health/ash-app-server-dev-small-ahhn89_4/`。

#### 2026-12-08 PDF worker 独立构建

`ash-pdf-worker` 独立链接 PDFium 和批注实现。`ash-pdf` 保留文档快照、取消和 worker 生命周期。Desktop 开发监听器对纯 worker 源文件变更只发布当前 App Server 代次的 PDF worker。App Server 的所有权和发布指针继续通过普通后端流程管理。

macOS arm64、Rust 1.99.1、`dev-small` 下，`ash-app-server` 的唯一正常依赖包版本数从 701 降为 675。真实 Electron 双窗口验证中，一次 PDF 渲染代码保存仅重编 `ash-pdf-worker`，Cargo 用时 1.52 秒，监听器构建与发布用时 1.88 秒，Agents 中打开另一份 PDF 并显示新版文字共用时 3.82 秒。App Server PID 和两个窗口的页面实例均保持。该样本覆盖热缓存的 worker 编辑。

合并 PDF 数据类型和内部进程协议后，PDF 后端收敛为 `ash-pdf` 与 `ash-pdf-worker` 两个 crate。App Server 显式启用 `ash-pdf/runtime`，独立构建协议生成器或 worker 时使用默认的轻量依赖。相同目标下，App Server 正常依赖进一步降到 674，独立协议和 worker 的依赖包数量保持 173 和 117。用合并后的开发包复测双窗口，保存原生渲染代码只重编 `ash-pdf-worker`，Cargo 用时 1.51 秒，Agents 显示新版结果用时 3.81 秒。原始日志位于 `.build/build-health/pdf-crate-consolidation/`。

直接 App Server RPC 以同一千页 PDF 的第一页交替测量四次，八次输出的 PNG SHA-256 一致。首屏返回后 worker RSS 中位数为 20.77 → 19.04 MiB。复测的 worker 进程峰值物理内存中位数为 10.34 → 7.02 MiB，PNG 指纹一致。两轮拆分后样本均出现首个 worker 启动长尾，分别为 3.24 秒和 0.96 秒。其余拆分后首屏样本为 39–42 毫秒，拆分前为 36–49 毫秒。原始样本和双窗口日志位于 `.build/build-health/pdf-worker-split.8UhzSB/`。

#### 2026-12-08 Code TUI 调试构建

CodeLLDB 的 F5 准备任务向 `ci-test` 的 Cargo 构建请求 `ash-cli --bin ash`。此前调整已移除第二套服务二进制的构建请求。现在 F5 编译完成后直接选择协议匹配的已发布 `dev-small` 运行时，缺少兼容包时才准备后端。修改后端实现后，可用 `pnpm prepare:backend:web` 发布供下次调试使用的运行时。

macOS arm64、Rust 1.99.1、同一已准备运行时下，仅触碰 TUI 源文件时间戳后，准备任务前后各一轮为 6.00 秒和 5.04 秒，两轮实际均只编译了 `ash-tui` 和 `ash-cli`。无改动重跑的热样本分别是 2.10／2.12 秒和 2.51／1.88 秒。测量不含调试器启动，未作冷构建或实际源码编辑的多轮对照，不能据此推断普遍提速。

自动清理曾回收整个 `dev-small` profile，随后 F5 准备运行时需要重编依赖。两个独立 Cargo profile 的复现中，先预热产物，再编辑终端程序并触发超预算清理。调整清理策略前，三轮均重编终端和后端程序。调整后，三轮均只重编终端程序。复现只检验 Cargo 产物复用，不用于估算 Ash 的构建耗时。

F5 改为按协议选择已发布包后，在同一台 macOS 主机上连续两次运行实际前置任务，用时 1.82 秒和 1.64 秒。当时完整后端准备的源码缓存键已失效，两轮均复用同一个兼容后端包，没有编译 Rust crate。用时不含调试器启动。

</details>

### 2026 年 11 月后端构建对照

<details>
<summary>查看2026 年 11 月后端构建对照记录</summary>

#### 2026-11-26 Desktop 后端协议依赖复用

Desktop 开发构建将 App Server 和 Remote Server 放入同一个 Cargo 功能组，共用 daemon 和协议依赖。Cargo 继续按依赖判断各个程序是否需要重编译，音视频宿主仍分别构建。

在 Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small` 和 12 个 jobs 下，使用相同的已预热缓存副本交替对照三轮。每轮只清理独立缓存中的 `ash-app-server-protocol` 产物，复用已生成的协议元数据。耗时覆盖开发后端的功能组选择、编译和产物校验。

| 场景                     | 分组构建中位数 | 同组构建中位数 |
| ------------------------ | -------------: | -------------: |
| 协议及其受影响的后端重建 |       53.61 秒 |       30.08 秒 |
| 无源码改动重跑           |        4.66 秒 |        3.10 秒 |

协议重建的六次样本分别为 51.77／54.60／53.61 秒和 30.08／29.29／31.17 秒。Cargo timings 显示每轮协议库从两个约 20 秒的编译单元降至一个。最大 RSS 中位数为 2.14 GiB 和 2.14 GiB。App Server 程序均为 243.53 MiB，开发版 Remote Server 从 7.12 MiB 增至 7.86 MiB。只清理 App Server 宿主产物的对照中，两组的 Remote Server 程序均命中缓存。

真实 Desktop 启动和 Remote Server 的受管 stdio 握手与会话列表查询通过。完整冷构建、实际 Rust 源码编辑和其他平台尚无三轮对照数据。原始样本与 Cargo timings 位于 `.build/build-health/desktop-cargo-groups-20261126/`。

#### 2026-11-26 Desktop 开发后端冷构建基线

在 Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small` 和 12 个 jobs 下，从空 Cargo 输出目录构建全部 22 个开发后端程序，覆盖本地开发包组装与代次发布。已下载的锁定依赖、原生资源和预生成协议继续复用。单次构建用时 316.94 秒，四组 Cargo 调用合计 306.11 秒，占 96.6%。最大单进程 RSS 为 4.55 GiB。测量范围为 Desktop 开发后端。

| 构建阶段                       |      耗时 |
| ------------------------------ | --------: |
| 核心组                         | 217.16 秒 |
| LiveKit 客户端                 |  55.29 秒 |
| 实时语音识别                   |  24.64 秒 |
| 本地语音宿主                   |   9.03 秒 |
| 其余准备、产物检查、组包和发布 |  10.83 秒 |

核心组的尾部由 `ash-app-server-runtime` 的 59.51 秒编译和 App Server 可执行目标的 3.37 秒构建组成。runtime 中的 Rust 前端处理为 36.11 秒，代码生成为 23.40 秒。同期的 `mxc-sdk` 与 `ash-core` 分别耗时 55.34 和 44.60 秒，两者在核心组结束前已完成。

`aws-lc-sys` 原生构建分别在核心组和 LiveKit 组运行 96.06 和 32.96 秒。LiveKit 组的 Rustls 和 RTC 编译等待第二次原生构建。两组使用相同的 AWS-LC 版本与 features，构建脚本的 `cc` 和 `cmake` 指纹因传递依赖 `libc` 的 `extra_traits` feature 不同而分叉，两个静态库的 SHA-256 相同。

用本次发布的程序通过了受管 stdio 握手和会话列表查询。原始日志、四份 Cargo timings、阶段耗时与原生构建指纹位于 `.build/build-health/desktop-cold-20261126/`。

#### 2026-11-26 macOS 开发后端复用 AWS-LC

Apple Silicon 的 `dev-small` 宿主构建将 Code Mode 加入 LiveKit 和实时语音的 Cargo 特性解析范围，使两组与核心组使用相同的 AWS-LC 构建依赖。各组仍通过 `--bin` 选择自己的可执行目标。Code Mode 和 V8 在核心组编译。开发构建计划将构建命令的生成代码纳入缓存键。

沿用 M2 Max、Rust 1.99.1、12 个 jobs 和空 Cargo 输出目录测量 22 个程序。Cargo timings 确认 AWS-LC 原生构建从两次降至一次，静态库的 SHA-256 与基线一致。整轮为 316.94 → 383.50 秒。核心组的构建命令与 979 个编译单元一致，耗时为 217.16 → 279.78 秒，复测期间观察到并行前端测试。单轮整包时间差不足以归因于这项改动。最大单进程 RSS 为 4.55 → 3.96 GiB。

从同一份已完成的核心组与本地语音宿主产物恢复缓存，交替执行两组 LiveKit 命令各两次。旧命令为 57.56／59.82 秒，各执行一次 AWS-LC 构建。采用复用后为 42.18／53.26 秒，均未执行 AWS-LC 构建。LiveKit 阶段中位数从 58.69 降至 47.72 秒，缩短 10.97 秒。这个对照覆盖单独的 LiveKit 阶段。

冷构建产物通过受管 Remote stdio 会话列表、LiveKit 宿主握手以及 Code Mode 的 V8 执行验证。原始日志、Cargo timings 与对照记录位于 `.build/build-health/desktop-aws-lc-20261126/`。

#### 2026-11-26 开发后端按需准备媒体

该轮试验从 Desktop 与完整 Web 的开发后端准备中暂时移除了三组媒体可执行程序，组包前只等待核心 Cargo 组。

在 M2 Max、Rust 1.99.1、`dev-small` 和 12 个 jobs 下，从空 Cargo 目录准备默认 Desktop 后端，19 个可执行目标的总耗时为 258.73 秒，核心 Cargo 组为 246.91 秒，最大单进程 RSS 为 3.83 GiB。已有协议和锁定外部输入继续复用。

用同一 Cargo 缓存和开发包仓库启用媒体时，19 个核心目标全部命中缓存。首次编译三组媒体耗时合计 93.72 秒，本地语音宿主、LiveKit 客户端和实时语音识别分别为 10.70、53.38 和 29.65 秒。包含组包与发布的媒体准备总耗时为 104.39 秒。

默认产物通过受管 Remote stdio 会话查询。启用媒体的开发包通过 LiveKit 握手，随后关闭媒体时重新选择了核心开发包。各阶段的日志与 Cargo timings 位于 `.build/build-health/desktop-optional-media-20261126/`。

#### 2026-11-26 App Server runtime 代码生成

Rust 编译器自分析显示，`ash-app-server-runtime` 的 LLVM 优化与目标文件生成共耗时 24.84 秒，泛型实例收集 9.45 秒，类型检查 8.18 秒，库归档 0.37 秒。开发构建仅将该包在 `dev-small` 下的优化级别从 `s` 调到 `z`，代码生成单元从 256 调到 512。

在 M2 Max、macOS arm64、Rust 1.99.1 和 12 个 jobs 下，使用真实核心组的 19 个可执行目标。定向对照各三轮，每轮仅清理独立 Cargo 缓存中的 runtime 包，保留依赖产物。核心组耗时中位数从 53.43 降至 50.45 秒，runtime 从 49.46 降至 46.12 秒，其中代码生成从 25.66 降至 23.43 秒。核心组最大单进程 RSS 中位数从 4.56 降至 4.38 GiB。无改动调用为 0.84 → 0.68 秒，各一轮。只更新 runtime 源文件时间戳的三轮复测中位数为 7.42 → 7.84 秒，覆盖 Cargo 的重编译判断。

App Server 产物从 243.53 降至 239.89 MiB，`__eh_frame` 从 14.16 降至 12.43 MiB。零级优化的探索样本用时 34.20 秒，产物增至 318.34 MiB，`__eh_frame` 为 19.42 MiB，超过 macOS 的 16 MiB 偏移预算。一级优化三轮的核心组中位数为 53.53 秒。

在相同工具链和目标下，从空 Cargo 输出目录重新准备默认 Desktop 后端，继续复用下载的依赖、原生资源和预生成协议。与上一轮相比，含组包和发布的总耗时为 258.73 → 250.70 秒，核心 Cargo 组为 246.91 → 239.76 秒，runtime 为 71.59 → 57.72 秒。两轮均构建 979 个 Cargo 单元，最大单进程 RSS 为 3.83 → 4.50 GiB。冷构建前后各一轮，Rust 依赖调度会影响各阶段的耗时；定向对照用于判断该配置的收益。

本轮冷构建产物通过 Remote 受管 stdio 初始化、协议哈希校验和会话列表查询。编译器诊断、原始样本、Cargo timings 与构建报告位于 `.build/build-health/server-runtime-20261126/`。

#### 2026-11-26 默认开发媒体共用 Cargo 构建组

Desktop 和完整 Web 的开发后端默认准备本地语音宿主、LiveKit 客户端和实时语音识别。宿主 `dev-small` 构建将这三个可执行目标交给同一次 Cargo 调用，核心组继续隔离媒体的 `host` features。Apple Silicon 上媒体组沿用 Code Mode 的特性解析根，复用核心组的 AWS-LC 原生产物。

在 M2 Max、macOS arm64、Rust 1.99.1 和 12 个 jobs 下，串行基线显式启用全部媒体。两轮均从独立空 Cargo 目录开始，包含冷协议导出、全部 22 个可执行目标、Desktop 开发包组装和代次发布。预下载的依赖与原生资源继续复用。基线由正式入口触发协议导出，候选在同一阶段显式执行相同的冷导出命令并校验已发布协议。

| Desktop 开发后端              | 媒体分三组 |  媒体同组 |
| ----------------------------- | ---------: | --------: |
| 完整冷构建                    |  420.32 秒 | 369.16 秒 |
| 核心 Cargo 组                 |  259.96 秒 | 238.59 秒 |
| 媒体 Cargo 阶段               |   77.05 秒 |  49.33 秒 |
| 媒体阶段实际编译的 Cargo 单元 |        315 |       219 |

媒体阶段缩短 27.72 秒。两轮核心组使用相同的构建命令并编译 898 个单元，核心组的单轮波动也影响总耗时。两轮均只执行一次 AWS-LC 原生编译，静态库 SHA-256 相同。全轮最大单进程 RSS 为 4.01 → 4.58 GiB，三个媒体程序合计增大 0.74 MiB。

Desktop 冷构建产物与复用该 Cargo 目录准备的 Web 开发包均通过三个媒体进程的握手与退出检查。Desktop 产物通过受管 Remote stdio 会话查询，Web 产物通过本地浏览器会话认证。Web 两个 Cargo 组均命中缓存。报告、Cargo timings 和验证日志位于 `.build/build-health/desktop-full-media-20261126/`。

#### 2026-11-26 核心与媒体联合构建

设备、RTC 和推理实现分别由 `ash-audio-host`、`ash-livekit-host` 和 `ash-recognizer-host` 构建，App Server 继续使用原有三个客户端库。Desktop 和完整 Web 的默认开发准备将核心和三个独立程序交给同一次 `cargo build`。Windows 后端监听器可在媒体组编译时预加载 App Server，沿用分组构建。

在同一台 M2 Max 上沿用上一轮的 Rust 1.99.1、`dev-small`、12 个 jobs 和冷协议导出。两轮分别从空 Cargo 目录构建 22 个目标，包含 Desktop 后端组包和代次发布，复用锁定下载资源。核心与媒体构建调用从两次合为一次。

| Desktop 开发后端      |  两组串行 |  同组构建 |
| --------------------- | --------: | --------: |
| 完整冷构建            | 369.16 秒 | 316.32 秒 |
| 后端 Cargo 构建       | 287.92 秒 | 238.64 秒 |
| 实际编译的 Cargo 单元 |      1117 |       992 |

联合 Cargo 调用开始后，三个媒体程序在第 193.34 至 200.90 秒之间完成，同期 App Server runtime 在第 168.33 至 235.05 秒编译。两轮均只构建一次 AWS-LC，静态库 SHA-256 一致。最大单进程 RSS 为 4.58 → 4.39 GiB。App Server 产物增大约 0.06 MiB，三个媒体程序合计增大约 0.18 MiB。以上各一轮。

直接合并旧包时，App Server 的编译图从 899 个单元扩大到 1032 个，纳入 WebRTC、设备音频和 Sherpa ONNX。拆分进程包后，联合编译图中的 App Server 分支为 900 个单元，媒体实现留在各自分支。原始日志、Cargo timings 与产物验证位于 `.build/build-health/joint-core-media-20261126/`。

macOS 冷构建产物及复用产物的 Web 开发包均通过三种媒体进程的握手和退出检查。Desktop 的受管 Remote stdio 查询、Web 的本地浏览器会话认证及真实回环 LiveKit 的四项房间测试通过。联合 Cargo 依赖图在 Windows 与 Linux 的 x64、arm64 目标上也通过媒体分支及 AWS-LC 单实例检查。音频输入枚举在本机的前后两份产物上均返回 CoreAudio 错误 560947818。

#### 2026-11-13：macOS corgi 兼容性试验

在 Apple M2 Max（12 核、32 GiB）、macOS arm64、Rust 1.99.1 上试用 corgi 0.1.106，目标为 `ash-app-server` 的默认功能集、`dev-small` 和 8 个 jobs。工具使用上游发布包并核验 SHA-256；Rust、Clang 和 SDK 使用本机工具链。试验未接入默认构建入口。

原版 corgi 在读取根 `.cargo/config.toml` 时拒绝 `env.RUSTY_V8_MIRROR` 的 `{ value, relative = true }` 写法；临时改为字符串后，又拒绝 `target.x86_64-pc-windows-msvc.linker`，即使本次目标是 macOS。包级 `corgi.toml` 配合 `-C crates/app-server-host` 也被 Corgi project root 与 Cargo workspace root 的一致性检查拒绝。当前版本不能直接使用 Ash 的现有配置，不能把临时覆盖共享配置作为常驻入口。

后续探测仅临时覆盖 macOS 有效的 Cargo 配置，并声明包级资源、SQL 迁移、跨包语法查询、协议 metadata、锁定校验值的语法库工具和构建提交号。显式原生工具链还需提供 Xcode 的 `usr` 目录，单独指定 Clang 无法启动链接器。最初放在 checkout 内的 corgi store 使缓存自身路径触发产物路径检测，该轮无效；改用仓库外独立 store 后，原生依赖未再出现该误报。

最后一次探测的 857 个构建动作中，848 个成功、8 个因依赖失败跳过、1 个在协作契约包的 `ts-rs` 派生处失败；完整 App Server 未构建完成。工作区业务源码在探测期间发生变化，报错字段随后已被修改，不能据此判定 corgi 的编译兼容性缺陷。未建立匹配的 Cargo/corgi 性能基线，未验证跨 worktree 复用、分支切换、真实源码编辑、测试结果缓存或 Desktop 自举，不给出提速结论。

本轮结论为暂不接入 corgi 0.1.106；原有 Cargo 配置和构建入口保留。临时配置与独立缓存已清理，工具校验信息、探测配置、复现脚本、日志及结构化报告位于 `.build/build-health/corgi-20261113/`，汇总为 `summary.json`。后续试验需先解决 Cargo 配置支持，并固定源码输入再建立性能对照。

#### 2026-11-02：Desktop 后端依赖查询与功能组复用

Desktop 增量后端入口在 `.build/desktop/dev/app-server/build-plan.json` 保存成功的依赖查询和四个 Cargo 功能组的输入记录；发布与普通 CLI 构建不使用此缓存。清单、锁文件、Cargo 配置、环境、目标、profile 或工具链身份变化时重新查询。功能组复用会检查本地包文件集合和内容、Cargo dep-info、build.rs 声明的外部输入及产物身份；共享内容校验只在同一次请求内复用，运行 Cargo 后重新校验。源码增删、内容修改、产物缺失和未知输入状态会交给 Cargo；失败或中断不保留可复用记录。原有核心与三个音视频组的包集合、features 和编译参数保持不变，缓存校验与发布期间持有原有 Cargo 缓存租约。

在 Windows x64、Rust/Cargo 1.99.1、`dev-small`、既有增量产物上，交替测量关闭上述复用的基线与候选各三次。测量调用实际 `build_development_server(protocol_prepared=True)`，仅把代次发布重定向到独立目录，包含外部输入准备、编译、内容校验和发布，不包含 watcher 防抖、Desktop 重连或 UI 就绪。

| 场景                  | 基线中位数 | 候选中位数 | 判断           |
| --------------------- | ---------: | ---------: | -------------- |
| 无源码改动            |    7.06 秒 |    3.91 秒 | 缩短约 45%     |
| 修改 Exec Server 源码 |   19.06 秒 |   19.80 秒 | 未证明稳定提速 |

源码编辑将 `crates/exec-server/src/main.rs` 的失败退出码依次改为 2、3、4，两组使用相同编辑并在每次采样前恢复和预热；运行新代次的实际程序，确认退出码与编辑一致。候选避免了依赖查询和未受影响的三个音视频 Cargo 组，但内容校验与发布成本抵消了编辑样本中的收益，不能将无改动结果外推为日常编辑或完整 Desktop 提速。Exec Server 程序大小均为 13,421,568 字节。未测空编译缓存、RSS 或其他平台；首次建立记录及配置失效需要完整构建检查并额外采集输入，不计入预热结果。

此前未包含内容摘要的原型、扩展源码诊断、混入包缓存锁等待或仅更新时间戳的系列均保留，但不合并到上述结果。原始样本、脚本与验证日志位于 `.build/build-health/dev-build-selection-20261102/`，最终数值取 `summary.json`（`optimized-paired.json` 中受包缓存锁等待影响的一对编辑样本，由 `supplement.json` 的干净配对样本替换）；测量用 Rust 源码已恢复原字节。相关 Python 定向回归通过；完整脚本与 Desktop 验证的结果及限制见该目录报告。

#### 2026-11-01：Zig 与默认工具链的完整 Rust 开发后端对照

在 Apple M2 Max（12 核、32 GiB）、macOS arm64、Rust 1.99.1、`dev-small`、12 个 Cargo jobs 下，比较默认 Apple Clang／系统链接器与 Zig 0.16.0。测量调用 Desktop 实际的 `development_binary_inputs` 和 `build_binaries`，覆盖全部 21 个 Rust 程序，保留核心、音频、LiveKit、识别器四组 features 隔离。锁定依赖预先获取，构建离线执行；协议、V8 和语音库等固定原生资源预先准备。范围不包含前端 TypeScript、Go LiveKit 源码、V8 源码编译、打包发布或窗口重连。

Zig 组同时设置 C/C++ 编译器和 Rust 链接器，Rust 前端及 LLVM 后端保持不变。直接传入 `zig cc` 最初因 Apple 的 `arm64-apple-macosx` 目标名及 ARM CPU 参数失败，正式样本改用 `cargo-zigbuild 0.24.0` 的参数适配器，源码固定为 `2ffd80658c96b5ff971085dd509e58e5b441f1c8`。未修改仓库工具链或 profile。Git 构建身份固定，按 Rust、Cargo 和实际构建脚本内容校验输入；检测并排除其他 Rust 实际编译，版本／目标查询与源码编译分开识别。

下面的冷构建使用独立空 Cargo 输出目录，保留编译器缓存；Zig 的 C++ 标准库缓存先初始化，原生 C 对象缓存可以跨轮复用。这是“Cargo 产物冷、编译器缓存保留”的结果，不代表清空所有缓存后的首次构建。Zig 原生工具链缓存尚未就绪的两轮完整构建另记为 492.51／459.97 秒，不纳入下表。正式冷构建为默认组第 3／4／5 轮和 Zig 第 4／5／6 轮，各三次。下表均为包含真实四组构建入口的耗时中位数：

| 场景                              | 默认工具链 |       Zig | 耗时变化 |
| --------------------------------- | ---------: | --------: | -------: |
| 空 Cargo 输出目录，编译器缓存保留 |  381.73 秒 | 259.99 秒 |   -31.9% |
| 无改动重跑                        |    2.94 秒 |   3.02 秒 |    +2.9% |
| 只触碰宿主库源码时间戳            |    5.66 秒 |   9.24 秒 |   +63.2% |
| 实际修改 App Server runtime       |    9.08 秒 |  12.13 秒 |   +33.5% |
| 恢复 runtime 原始源码后重编译     |    8.46 秒 |  11.04 秒 |   +30.5% |

真实编辑把 `crates/app-server/src/server/request_dispatch.rs` 的 `REQUEST_CAPACITY` 从 64 分别改为 65／66／67，每次恢复原文，两组使用相同改动。65 的样本在各自第 3 轮缓存中、67 已恢复后补测，两组缓存历史匹配。实际编辑均只重编 runtime、宿主库和宿主程序；时间戳样本触碰 `crates/app-server-host/src/lib.rs`，仅重编宿主库和程序；无改动样本均未重新编译。默认实际编辑三次为 11.58／9.08／8.22 秒，Zig 为 11.85／12.48／12.13 秒；结果只覆盖这处小改动。

冷构建原始三轮为默认 290.83／394.30／381.73 秒、Zig 280.00／256.15／259.99 秒。当前开发机仍有非 Rust 桌面负载，默认组波动明显，不能把中位数差值当作所有机器或所有编辑的固定收益。Cargo timings 中，核心组 AWS-LC 原生构建的中位数为 125.49 → 87.84 秒，SQLite 原生构建为 25.14 → 1.50 秒，支持原生编译缓存参与冷构建收益的判断；这些单元并行执行，不能相加推算总耗时。未单独计时链接器进程，也未证明 Rust 前端或 LLVM 代码生成本身变快。

冷构建最大单进程 RSS 中位数为默认 4084.6 MiB、Zig 4277.5 MiB，不是所有并行进程内存之和；21 个程序的总文件大小中位数为 399.23 → 398.86 MiB。30 个正式样本均核对全部 21 个程序的产物记录，12 次 App Server 版本、stdio 初始化、实际 diff RPC 和 EOF 退出验证通过，diff 结果一致。运行验证使用已准备的开发资源包，后期通过共享包租约防止并发发布回收验证资源；初期参数适配、资源准备和干扰检测记录与正式样本分开保存。

本次观察到保留 Zig 缓存后的空 Cargo 目录构建提速，但常规 Rust 小改动的增量构建回退，继续保留当前默认工具链。未测其他平台、发布构建或运行性能。实验源码已恢复，临时编译目录与工具构建已清理，共享 Cargo 缓存保留。汇总、逐轮 CSV、工具链与输入快照、Cargo 日志／timings、验证记录和复现脚本位于 `.build/build-health/zig-full-20261101/`，入口为 `summary.json`、`comparison.csv`、`verification.json` 和 `timing-analysis.json`。

#### 2026-11-01：macOS 常规开发构建的 Cranelift 评估

本机 macOS arm64、32 GiB 内存使用固定的 `nightly-2026-10-31`（rustc 1.101.0-nightly，`92b5b8c87`）分别测试 LLVM 和 `rustc-codegen-cranelift-preview`，未修改仓库固定的 Rust 1.99.1 或默认 profile。完整 `ash-app-server` 的 `dev-small` 构建在链接 AWS-LC 时失败，出现 `__aws_lc_0_45_0_*` 未定义符号；该轮还有另一个开发构建并发运行，因此耗时不用于性能比较。

锁定的 `aws-lc-sys 0.45.0` 仅通过 `CARGO_ENCODED_RUSTFLAGS` 识别 Cranelift，经 Cargo profile 选择后端没有触发兼容分支。其 `AWS_LC_SYS_NO_U1_BINDINGS=1` 开关可选择另一套绑定，但本轮未用它重新验证完整 App Server。独立 C/Rust 探针复现了 `link_name` 中 `\u{1}` 前缀的链接差异。另一个探针在相同 nightly、显式 `panic=unwind` 下，LLVM 能通过 `catch_unwind` 捕获 panic，Cranelift 则以 101 退出；上游也明确列出 [macOS 不支持 panic 展开](https://github.com/rust-lang/rustc_codegen_cranelift#not-yet-supported)。这会影响 Code Mode 的 panic 恢复和开发动态模块的展开契约，不能只以编译成功判断可替换性。

可完成构建的 `ash-app-server-protocol` 默认功能集通过 `just bench-build ash-app-server-protocol --profile dev-small --jobs 12` 各测三轮，使用相同提交、锁文件、Rust 输入、nightly、目标和 profile，并为每轮分配独立输出目录。依赖预先获取，构建离线执行；LLVM 与 Cranelift 通过 `CARGO_PROFILE_DEV_SMALL_CODEGEN_BACKEND` 选择，启用 `CARGO_UNSTABLE_CODEGEN_BACKEND`。为避免触碰源码触发另一个构建，测量期间暂停 Rust 监听器，结束后已恢复。以下是包含仓库 Cargo 包装入口的耗时中位数：

| 场景                           |     LLVM | Cranelift | 耗时变化 |
| ------------------------------ | -------: | --------: | -------: |
| 独立空输出目录构建             | 77.14 秒 |  90.69 秒 |   +17.6% |
| 无改动重跑                     |  2.28 秒 |   5.04 秒 |  +121.6% |
| 只触碰协议库源码时间戳后重编译 |  9.47 秒 |  13.03 秒 |   +37.6% |

无改动样本均未重新编译，触碰样本均只重编协议库。冷构建范围为 LLVM 72.00–83.57 秒、Cranelift 89.28–112.55 秒；最大 RSS 中位数为 2069 → 1904 MiB，是 `time` 的单进程最大值，不是编译进程总内存。首轮协议库 `.rlib` 大小为 31718712 → 32517848 字节。额外测试了过程宏与 build script 使用 LLVM、其余使用 Cranelift 的混合方案，但期间 HEAD 和其他 Rust 输入发生变化，被基准工具拒绝，整组不用于加速结论。

当前开发会话仍有其他编辑器、文件监听器及 App Server 的 CPU 负载，因此数字只代表该会话，不能推广为固定回退幅度。本次没有证明常规开发构建提速，完整后端也没有可运行的 Cranelift 对照；保留默认 LLVM。这些协议包结果不代表真实功能编辑、带调试信息的 `dev` profile、完整 Desktop 启动或其他平台。原始报告分别为 `.build/build-health/ash-app-server-protocol-dev-small-1fw7epwv/report.json` 与 `.build/build-health/ash-app-server-protocol-dev-small-yeca1grp/report.json`；复现环境、探针、被排除的样本及汇总位于 `.build/build-health/cranelift-20261101/`。实验编译目录和临时安装的工具链已清理，共享 Cargo 缓存保留。

#### 2026-10-30：App Server 避免无源码变化的重建

macOS 对 `Cargo.lock` 的访问或加锁会产生原生 `change` 通知；监听器原先只在 Windows 过滤访问通知，因此一次后端构建可能通过再次访问锁文件触发下一次构建。现在所有平台按 inode、大小、mtime 和 ctime 去重，继续识别保留大小与 mtime 的真实写入，并处理重命名、删除和不可读输入。真实监听场景中，三次只读 Cargo metadata 命令产生 26 个锁文件通知，未触发后端构建；随后触碰宿主源码时间戳只触发一次构建，没有继续自触发。日志和结果见下述目录中的 `watch-scenario.log` 与 `watch-scenario.json`；下述计时只覆盖身份依赖调整，不包含监听修复的额外收益。

App Server runtime 原先直接依赖 `ash-build-identity`，因此只有 Git commit 更新时也会重编整个 runtime。现在产品宿主通过既有 `BuildInfo` 契约传入身份，独立启动、内嵌服务和 managed 目录共用该身份；版本输出、诊断及反馈继续返回编译时的 provenance。依赖检查禁止 runtime 直接或间接引入 Git 身份包。

在 macOS arm64、Rust 1.99.1、`dev-small`、默认 Cargo 并发和已有缓存下，交替设置两个实际提交的 `ASH_BUILD_COMMIT`，各测三轮真实 Desktop 后端构建与 generation 发布，复用已准备的协议。仅身份变化的中位数为 9.26 → 5.63 秒，减少约 39%；修改前每轮重编 runtime，修改后只重编身份包、App Server 宿主和 Remote Server。无改动重跑为 2.95 → 2.83 秒，均没有编译单元失效，不将这点差异解释为稳定提速。身份变化时最大 RSS 中位数为 1718 → 1398 MiB；这是 `time` 的单进程最大值，不是所有编译进程内存之和。App Server 程序为 236096432 → 236092528 字节。

此结果覆盖 Git 身份更新后的后端准备阶段，不包含协议生成、前端或窗口启动，也不代表真实 Rust 功能编辑或其他平台的提速。未调整优化、LTO、codegen units、增量编译或发布配置。初次复测受到独立后端监听子进程干扰，整组样本已排除；原始日志、Cargo timings、测量脚本及汇总位于 `.build/build-health/app-server-identity-20261030/`，有效对照为 `baseline.json` 与 `isolated.json`。

另以 `just bench-build ash-app-server --profile dev-small --jobs 12 --source crates/app-server-host/src/lib.rs` 对默认功能集执行三轮独立空输出目录构建，新版本冷构建、无改动和宿主源码时间戳触碰的中位数分别为 175.43、2.15 和 3.70 秒。无改动样本为 2.15／1.98／8.36 秒，均没有重编译，保留该波动；触碰样本只重编宿主。旧版这组包级基线采样时，独立后端监听进程未完整暂停，因此不据此给出冷构建提速结论。两组报告分别为 `.build/build-health/ash-app-server-dev-small-wpcc7d5w/report.json` 和 `.build/build-health/ash-app-server-dev-small-93kljy1u/report.json`，临时编译目录已由测量入口清理。

#### 2026-10-29：macOS 开发包避免相同 LiveKit 产物使缓存失效

以下测量针对迁移前的 macOS 源码构建路径。当前开发包消费独立仓库发布的锁定预编译产物，不再执行 Go 构建。

当时源码构建 LiveKit 后无条件替换缓存程序；连续三次产物 SHA-256 相同，但 mtime 每次变化，导致开发包的第二层输入摘要失效。修复通过既有内容校验发布函数保留相同产物，继续执行 Go 构建、锁定源码校验及最终二进制比较；新产物或损坏的缓存仍会替换。

在 macOS arm64、Rust 1.99.1、Go 1.27.1、`dev-small` 和已有编译缓存下，每轮只触碰 `third_party/livekit/README.md` 的时间戳，再执行 `scripts/.venv/bin/python -B build/prepare.py`，令源码摘要失效但不改变包内资源。修改前耗时为 10.87／8.38／8.21 秒，修改后为 4.58／6.00／5.56 秒，中位数 8.38 → 5.56 秒，减少约 34%。六轮均无 Rust 编译，修改前三轮重新组装开发包，修改后三轮均复用同一包且 LiveKit mtime 不变。此结果只覆盖源码扫描失效而实际打包输入未变的准备阶段，不代表真实 Rust 功能编辑、冷编译或完整窗口启动提速；其他平台未测。日志与测量脚本位于 `.build/build-health/startup-20261029/`。

同日继续消除 LiveKit 的重复链接：Go 仅在输出文件已存在且 build ID 匹配时复用可执行文件，原先每次使用空临时目录，因此即使编译缓存齐全也会重新链接。现在先按上次成功构建的完整 SHA-256 校验缓存程序，再复制到临时输出路径；每次仍执行 Go，让其判断源码、工具链、目标和选项变化。每个目标的构建与校验记录发布使用同一文件锁；缺失、损坏或不匹配的记录不复用，失败不替换上一版本。同时，开发包准备向二进制构建传递已完成的协议准备结果，避免再次检查同一协议；音视频宿主继续使用独立 Cargo feature 组。

在相同 macOS arm64 与工具链下，LiveKit 准备三轮为 3.211／1.743／1.733 秒，建立新校验记录后为 0.499／0.487／0.527 秒，中位数 1.743 → 0.499 秒，减少约 71%，产物 SHA-256 相同。首次建立记录的 3.676 秒单列，不计入复用样本。完整开发包准备的复测遇到并发 Cargo 锁等待和源码编译，已排除，不能据此宣称完整启动提速。真实 Go fixture 验证了源码与 CGO 选项变化重建、保留 build ID 的二进制损坏修复，以及失败保留上一产物和记录；相关 Python 测试 39 项通过，1 项 Windows 专用测试跳过。原始样本、被排除的日志及脚本位于 `.build/build-health/startup-20261029-followup/`。

</details>

### 2026 年 10 月构建与启动对照

<details>
<summary>查看2026 年 10 月构建与启动对照记录</summary>

#### 2026-10-22：客户端测试依赖成本

在 macOS arm64、24 GiB 内存、Rust 1.99.1、`ci-test`、4 个 Cargo jobs 下，在实施拆分前，比较 `ash-app-server-client` 的 47 项测试与忽略目录中的轻量原型。原型保留协议、通知、trace、stdio 和事件通道的 32 项原有测试，隔离另 15 项内嵌 App Server 契约测试及其依赖；测量阶段未修改正式客户端源码或 manifest。第三方依赖沿用同一份锁定版本。两组交替测量各三轮，以下为中位数。

| 场景                                      |       拆分前测试 |         轻量原型 |
| ----------------------------------------- | ---------------: | ---------------: |
| 独立空输出目录编译测试程序，`--no-run`    |        328.48 秒 |         85.35 秒 |
| 修改同一个 MockTransport 单测后编译       |          2.73 秒 |          1.41 秒 |
| 触碰服务端源码时间戳后编译                |          4.62 秒 |          0.59 秒 |
| 已缓存、无源码改动的编译，`--no-run`      |          0.88 秒 |          0.54 秒 |
| 已缓存，通过 `just test` 运行同一个单测   |          2.06 秒 |          0.56 秒 |
| 已缓存，通过 `just test` 运行各自全部测试 | 7.19 秒（47 项） | 0.77 秒（32 项） |
| 测试可执行程序体积                        |       211.12 MiB |        11.32 MiB |

冷编译范围分别为 323.73–364.53 秒与 84.06–86.44 秒，使用新建的独立 Cargo 输出目录，保留系统和依赖源码缓存，不清空共享 `ci-test` 产物。`time` 报告的最大 RSS 中位数为 3170 与 2022 MiB，不是所有并发编译进程的内存总和。单测编辑将返回错误请求 ID 从 2 改为 3，编译日志确认两组都只重编客户端，并运行同一断言；每轮随后恢复原内容。服务端样本只改变时间戳，现有测试重编 runtime、host 和 client，原型没有编译单元失效；这不代表真实服务端功能编辑的重编译耗时。

一次原始无改动样本被同期 UI 提交触发的 Git 构建标识更新干扰，未用于上述缓存比较。缓存命令复测固定 `ASH_BUILD_COMMIT`，三轮均确认没有发生编译；同期提交未改变 Rust 或 Cargo 输入。`just test` 的现有依赖图还会准备文件监听、Markdown Math、LLDB、Code Mode 和 managed lifecycle 辅助程序，其准备成本计入实际命令行，未计入 `--no-run` 编译行。

结果支持为客户端提供独立的轻量测试入口，收益主要是减少冷编译依赖和避开服务端测试的运行成本；缓存充分时的纯编译差距较小。15 项服务端契约测试仍须保留，不能将原型数据解释为完整回归、产品构建或其他平台提速。拆分前 47 项和原型 32 项测试均实际通过。原始日志、Cargo timings、逐轮数据、原型与脚本位于 `.build/client-test-cost/`，汇总为 `summary.json`、`report.json` 和 `warm-commands.json`；普通客户端构建的三轮背景测量另见 `.build/build-health/ash-app-server-client-ci-test-gt2380ts/report.json`。

随后将 32 项轻量测试保留在 `ash-app-server-client`，15 项内嵌服务端契约测试迁入仅含测试的 `ash-app-server-client-tests`。客户端不再通过无条件 `dev-dependencies` 或 `cfg(test)` 启用服务端实现；契约测试显式启用既有 `in-process` feature。`just test ash-app-server-client --lib` 使用 217 个本机依赖包，`just verify ash-app-server-client --lib` 通过既有 `test-packages` 配置执行两组测试，CI 的 `stdio-lifecycle` 作业显式运行契约测试包。Bazel 为该测试包提供单独的 feature 客户端目标。macOS arm64 上完整验证的 32 + 15 项测试、两个包的全目标 warning 检查、`just dependencies`（234 成员、89 项已审核多版本）和脚本测试（217 项，1 项按平台跳过）通过；Bazel 仅验证目标加载和直接依赖查询，未运行其编译或其他操作系统。上述计时仍是拆分前与原型的对照，未重新测量最终拆分后的完整冷编译成本。

#### macOS arm64 开发构建（2026-10-01～16）

以下仅保留能说明当前构建选择的测量。条件均为 macOS arm64、Rust 1.98.0、`dev-small`、12 个任务、三轮中位数；不能作为其他机器或当前版本的耗时预算。

| 场景                     | 已验证结果                                                                                             | 范围与代价                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| 2026-10-05，协议依赖拆分 | 队列、通话、协作、任务交付类型移入契约 crate 后，协议包空输出构建 43.50 → 32.26 秒，编译单元 255 → 174 | 热构建没有明显变化；完整产品仍需要执行、图片和 SQLite，未证明完整产品冷构建提速 |
| 2026-10-01，实际协议编辑 | schema 按需启用、协议包优化级别降为 0 后，`just build-code` 重编译 14.10 → 8.74 秒                     | 开发 CLI 程序约增大 11%；冷构建波动较大，未给出稳定提速比例                     |

2026-10-07，在同一 macOS arm64、Rust 1.98.0、12 个任务和已缓存依赖条件下，协议生成器从 `dev` 改用 `dev-small`：三轮触碰协议库源码时间戳后，生成阶段的中位数从 12.96 降到 7.35 秒；无改动重跑为 0.93 与 0.99 秒。生成器程序从 17.9 增至 23.1 MB，不进入产品包。此结果覆盖协议生成阶段，不代表完整桌面构建或实际协议字段编辑提速，也没有证明冷构建收益。

同日，在相同条件下，Electron 后端监听器根据 Cargo 的协议生成器依赖图跳过普通业务源码保存时的协议生成。三轮触碰 `crates/app-server/src/server/operations.rs` 后，从文件变更到后端构建成功的中位数从 6.02 降到 4.95 秒，约减少 18%。两组均使用已缓存的 `dev-small` 产物，包含 250 毫秒防抖及首次依赖图查询，App Server 与 Remote Server 均实际重编译。测量期间暂停另一个源码监听器，完成后恢复；有并发构建或锁等待的早期数据已排除。此结果覆盖后端监听器的时间戳触碰重编译，不代表真实功能编辑、冷构建或完整桌面启动提速。

2026-10-16，修复 Desktop 监听器已准备协议、但底层二进制构建仍重复准备的问题。监听器调用 `build/desktop/develop.py --protocol-prepared`，直接构建默认仍检查协议；协议依赖变更、生成失败重试和构建期间的新保存仍由监听器处理。相同 macOS arm64、Rust 1.98.0、`dev-small` 热缓存下，交替运行默认与已准备路径各三次：无改动阶段中位数为 1.77 → 1.63 秒，触碰上述业务源码后的中位数为 8.48 → 8.32 秒，两条路径均确认 App Server 与 Remote Server 实际重编译。触碰构建最大 RSS 中位数均约 1850 MiB，产物 generation 相同。结果波动大于这次耗时差，尚不能证明稳定的增量编译提速；此测量只覆盖监听器调用的后端构建阶段，不包含防抖、首次依赖发现，也未测量真实功能编辑、冷构建或其他平台。原始命令、逐轮日志和测量脚本在 `.build/perf-desktop-20261016/build-paired.json` 及同目录下。

同日，`dev-small` 显式设置 `lto = "off"`，关闭默认 `false` 仍执行的 crate 内 ThinLTO；其余优化级别、CGU、增量编译和发布 profile 保持原设置。在同一工具链、12 个任务和热缓存下，分别三次修改 `operations.rs` 的 `instructions-init-v1` 版本值，监听器调用的完整后端构建与 generation 发布阶段中位数为 16.07 → 8.17 秒，约减少 49%；最大 RSS 中位数为 1821 → 1635 MiB。Cargo timings 中 App Server 的代码生成从约 8.6 降至 0.5 秒，App Server 和 Remote Server 均实际重编译。无改动中位数为 1.69 → 1.72 秒。计时不含监听器防抖、首次依赖发现、前端构建或应用重启，未证明所有业务编辑或其他平台的同等收益。单独限制提示词函数内联、降低 App Server 优化级别和移动指令选择逻辑的候选均未显示足够收益，未保留。

同一提交和依赖锁定下，另用 `just bench-build ash-app-server --profile dev-small --jobs 12 --source crates/app-server/src/server/operations.rs` 在隔离输出目录各跑三轮。默认功能集的首次构建中位数为 202.36 → 170.25 秒，约减少 16%；无改动为 2.35 → 2.34 秒，时间戳触碰为 6.83 → 6.66 秒。候选触碰的三次耗时为 6.54、12.08、6.66 秒，保留全部样本，不将这组波动解释为稳定提速。首次构建最大 RSS 中位数为 3943 → 4150 MiB，增加约 5%；触碰构建为 1851 → 1648 MiB。原始报告分别在 `.build/build-health/ash-app-server-dev-small-el3s_mak/report.json` 和 `.build/build-health/ash-app-server-dev-small-ga8z7go5/report.json`。这里的首次构建只清空独立输出目录，保留系统缓存，不代表整个 Desktop 首次构建。

此开发配置有体积代价：Desktop 构建的 App Server 为 221.29 → 246.11 MiB，Remote Server 为 166.03 → 176.10 MiB。在相同 Desktop 产物、隔离用户目录和 8 个各 4000 行的 TypeScript 文件下，实测两个后端 generation，均通过 30 次构建目录写入及 24 次编辑器打开/关闭断言：后端空闲 RSS 为 166.3 → 169.6 MiB，关闭编辑器后为 169.6 → 171.9 MiB；打开文件中位数为 137.3 → 138.6 毫秒，编辑阶段后端累计 CPU 为 1.76 → 1.98 秒。这是一次受控场景对比，不代表正式包占用或所有运行时负载都无回归。构建原始命令、Cargo timings、逐轮数据及运行场景保存在 `.build/perf-incremental-20261016/`，汇总为 `build-summary.json` 和 `runtime-summary.json`。

工具库补齐没有证明产品构建提速；参数库拆分、过程宏优化与此前构建依赖 profile 对齐候选均未证明收益，未保留。原始测量保存在 `.build/build-health/`；已提交的详细记录可从本文 Git 历史查阅。

#### 2026-10-17：Windows x64 release 体积 A/B

在 Windows 11 x64、i5-12600KF、64 GiB 内存、Rust 1.98.0 / LLVM 22.1.8 上，以 8 个 Cargo jobs 比较四组独立配置。构建目标是 `x86_64-pc-windows-msvc` 的 19 个后端可执行文件，包含 `ash-voice-host/host`；使用锁定依赖、离线构建和独立 Cargo 输出目录，保留共享缓存。所有有效 A/B 使用同一份生产源码：`7dee9da39e6d` 加 Git 处理器的 `self.context.git_runtime_service()` 编译修复。

候选参考 Zed 的官方 [体积优化提交](https://github.com/zed-industries/zed/commit/976ab33fb4b262155f518713019e0a8e7b788c9e)；其 [Linux 链接优化提交](https://github.com/zed-industries/zed/commit/d6b7f24b7b864a32893766445927bce5cff83552) 的平台参数不属于这轮 Windows 实验。四组分别为原 release、仅 `codegen-units = 1`、仅 `lto = "thin"`、选择性 `opt-level = "z"`，没有测量参数叠加组合。

选择性 `z` 将工作区设为 `z`、非工作区依赖设为 3，并将 `ash-diff`、`ash-file-search`、`ash-syntax`、`ash-language`、`ash-model-tokenizer`、`ash-code-mode-runtime`、`ash-v8-runtime`、`ash-realtime-voice`、`ash-voice-agent`、`ash-voice-host`、`ash-livekit-client`、`ash-screen-capture`、`ash-utils-image` 保留为 3。

下表的 MB 为十进制；不含 PDB 等 companion symbols。后端包采用 Desktop 使用的 `host-provided-node` 形式。桌面安装器使用正常 Inno Setup 6.7.3 流程生成，均为未签名的本地测量制品。四组复用完全相同的 Electron 44.4.5、前端及 addon 文件，逐文件摘要确认差异只来自后端程序和对应包元数据；压缩包的百分比不能直接用于另带独立 Node 的分发包。

| 配置       | 19 个后端 exe 总计 MB |    后端 tar.gz MB | 完整桌面安装器 MB |
| ---------- | --------------------: | ----------------: | ----------------: |
| 原 release |                513.31 |            198.78 |            241.49 |
| CGU=1      |      477.49（−6.98%） |  189.61（−4.61%） |  238.42（−1.27%） |
| ThinLTO    |      504.69（−1.68%） |  195.47（−1.66%） |  241.29（−0.08%） |
| 选择性 z   |     457.74（−10.83%） | 178.09（−10.41%） |  229.75（−4.86%） |

CGU=1 的完整桌面目录从 1,075.31 MB 降至 1,039.29 MB，减少 36.02 MB（3.35%）；完整安装器只减少 3.07 MB。可执行文件、安装目录和压缩下载制品的降幅不能互相代替。

运行比较使用真实组包中的 App Server stdio RPC，独立用户目录，交错轮换四组顺序共 9 轮。每轮预热后分别执行 64 次稀疏 diff、64 次密集 diff、16 次完整语法解析、64 次增量语法解析、32 次文件搜索，并校验各组结果指纹一致。负载为 5,000 行稀疏 diff、1,200 行密集 diff、500 个 TypeScript 函数和 4,096 个工作区文件。

下表基线为各轮请求中位数的中位数；变化为同轮配对比值的中位数，正数表示耗时增加。因此变化百分比不等于两个总体中位数直接相除。

| RPC 场景     | 基线 ms | CGU=1 变化 | ThinLTO 变化 | 选择性 z 变化 |
| ------------ | ------: | ---------: | -----------: | ------------: |
| 稀疏 diff    |  31.330 |     −1.98% |       −2.38% |        +3.61% |
| 密集 diff    |  22.473 |     +2.58% |       +0.41% |        +1.01% |
| 完整语法解析 |  28.728 |     −1.20% |       −4.43% |        +6.87% |
| 增量语法解析 |  20.630 |     +1.63% |       −1.21% |       +13.98% |
| 文件搜索     |   1.394 |     −2.24% |       +0.46% |       +12.54% |

CGU=1 未发现稳定的运行回退，但不能将未显著的差异视为严格等效：例如密集 diff 的配对 bootstrap 95% 区间为 −22.36%～+17.43%。选择性 z 的文件搜索区间为 +5.73%～+17.81%，增量语法解析区间为 −7.50%～+27.05%。启动对比仅使用第 2～9 轮：预热后的基线中位数为 882.90 ms，CGU=1 的配对变化为 +1.46%，区间包含零。首轮因基线已做过校准、其他程序首次运行而条件不同，保留原始记录但不用于归因；这轮没有证明首次安装启动的变化。

补查各轮均值和 P95 后，CGU=1 的配对变化范围分别为 −3.45%～+3.56% 和 −2.17%～+2.66%；五个 P95 区间均包含零。各轮 P95 使用原始请求样本的 nearest-rank 分位数，详细区间与逐轮变化保留在 `analysis.json`，不能把小样本的尾延迟结果视为严格等效证明。

另用现有 `time_context_benchmark` 补测 ContextInput、ContextPlanner、ContextAssembler 和 JSON 序列化，16/128 个工具、普通/时间后缀四个场景，每次预热 100 次、采样 1,000 次，共交错重复 5 轮。CGU=1 的配对 P50 变化为 −6.45%～−0.78%；选择性 z 为 +25.79%～+37.38%。例如 128 个工具的普通场景，五轮 P50 的中位数为基线 270.5 μs、CGU=1 268.4 μs、ThinLTO 254.7 μs、选择性 z 371.2 μs。原 `instruction_benchmark_composition` 在基线就因请求指令不一致触发断言，没有弱化该断言或将失败运行纳入性能数据。

应用内存只测 App Server 自身峰值 RSS，中位数为基线 326.23 MiB、CGU=1 323.70 MiB、ThinLTO 326.39 MiB、选择性 z 327.13 MiB；不能据此宣称整个应用或进程树的内存收益。CPU 原始值只包含服务进程，并受 Windows 计时粒度限制，零值不表示整个操作没有 CPU 开销。本轮没有测量远程模型、语音、GPU、CLI/TUI 或其他平台的运行性能。

基线与 CGU=1 各确认三次空输出目录、无改动重跑和时间戳触碰构建。基线使用 trial 2/3/4，CGU=1 使用 trial 1/2/3；六组源码指纹一致，各配置的 19 个 exe 逐个大小完全一致。日志审计确认所有无改动样本的 Rust 编译产物均为 `fresh`，所有触碰样本均实际重编译 App Server 库。下表为三次中位数，提交内存为 Windows Job Object 的整个构建进程树峰值，**不是 RSS**。

| 构建场景   | 基线秒 | CGU=1 秒 | 壁钟变化 | 基线 / CGU=1 提交峰值 GiB |
| ---------- | -----: | -------: | -------: | ------------------------: |
| 空输出目录 |  763.5 |  1,008.5 |  +32.08% |              7.22 / 11.54 |
| 无改动重跑 |    4.4 |      9.3 | +111.32% |               0.21 / 0.21 |
| 触碰重编译 |  150.9 |    505.2 | +234.76% |              7.13 / 10.69 |

无改动重跑测的是完整构建入口，三次范围分别为基线 4.3～10.1 秒、CGU=1 4.3～13.3 秒；两组都没有重编译 Rust 单元，不能将这部分差异归因为 LLVM 代码生成。首轮 Cargo timings 显示，CGU=1 的触碰成本主要在 App Server 库编译阶段（约 140→486 秒），ThinLTO 主要在最终 bin 构建阶段；ThinLTO 的单次触碰构建为 559.5 秒，选择性 z 为 96.7 秒。后两组只有一次构建样本，没有据此宣称稳定的构建加速。

最终采用 Windows x64 后端 release 组包的 CGU=1，以发布构建成本换取 6.98% 的后端 exe 体积收益，保留优化级别 3 和 LTO 默认值。选择性 z 的当前范围有可重复的负载回退，暂不采用；ThinLTO 的主要两个 exe 略增、完整安装器只减少约 0.20 MB，也不采用。本轮结论不代表完整发布 CI 的时间或其他目标的表现。

落地验证通过：`just verify ash-app-server --lib --filter git_runtime::tests` 完成 check、48 项 Git 回归和全目标 warning 检查；`just test-python build scripts` 运行 217+192 项测试，13 项按条件跳过；Python lint、改动文件格式与 `git diff --check` 通过。Git 测试补齐现有处理器调用，并在临时仓库固定 `core.autocrlf=false`，隔离开发者换行偏好，保留原有内容断言。这些测试夹具修改不进入 release 程序。

正常 `build/release/symbols.py build-update-host` 入口实际构建通过，编译清单记录了 CGU=1 命令覆盖及优化级别 3，实际 PE/PDB 配对收集通过。额外复用现有优化程序的源码行、内联帧和错误构建拒绝断言，在平台支持的符号参数上仅添加 CGU=1，也通过。原始日志、安装器和二进制快照保留，独立 Cargo 目标与 4,096 文件临时工作区已清理；共享 `.build/cargo` 保留。复测应新建报告目录并使用记录的源码，避免覆盖本轮归档。

原始日志、Cargo timings、逐轮 JSON、PE section 大小、结果指纹和测量脚本保存在 `.build/build-health/release-ab-20261017/`。关键文件为 `analysis.json`、`build-summary.json`、`runtime-raw.json`、`core-runtime-raw.json`、`package-sizes.json`、`desktop-sizes.json` 和各配置的 `trial-*/report.json`。最初编译失败后恢复的基线 trial 1 标记为 `recovery`，不能充当空输出目录构建样本；失败和校准日志也保留在该目录。

#### 2026-10-18：Windows x64 Rust 保存到 Desktop 可用

在 Windows 11 x64、i5-12600KF、64 GiB 内存、Rust 1.98.0 / LLVM 22.1.8 上，比较默认 MSVC `link.exe` 与 Rust 自带的 `rust-lld`。两组均使用 `dev-small`、默认 16 个 Cargo jobs、相同 features、静态 CRT、8 MiB 栈预留与正常进程优先级。源码固定为 `25aa6b15e62a4bf394d8bcf236b6bdc74c7df315` 加本轮相同的工作区重连修复；Rust/Cargo/构建输入及该前端修复的摘要为 `27892018c6a484730167d2713b312f716f4e1b01b9fa91dcb358d47e84b61190`，测量脚本摘要为 `db3656918173a4dda952e6eb039831daa449718bd46d48c3d086defed63b8d89`。

每组先预热全部 21 个开发后端程序，再在真实 Electron 窗口中连续保存三次 `crates/app-server/src/server/request_processors/diff.rs`：将输入大小上限依次增加 1、2、3 字节。计时从写入源码前开始，经过实际 Rust watcher、250 毫秒防抖、四组 Cargo 构建、运行代次发布与后端重连，直到界面能搜索到刚更新的独立工作区文件中的准确文本。每次要求运行代次和 Renderer 初始化次数增加；结束后恢复原始源码并重新构建。Cargo timings 确认每次只重编译 App Server 库及二进制，其余程序复用。基线保留共享 `.build/cargo`；候选使用独立输出目录预热，未清除共享缓存。

| 指标（三次中位数）                   |    MSVC |     LLD |           变化 |
| ------------------------------------ | ------: | ------: | -------------: |
| 保存 Rust → 界面完成新内容搜索       | 45.25 s | 42.13 s |      缩短 6.9% |
| 保存 Rust → 新运行代次发布           | 30.34 s | 26.77 s |     缩短 11.8% |
| 实际链接进程存活时间                 |  6.90 s |  3.07 s |     缩短 55.5% |
| 无源码改动的后端构建、检查与发布入口 | 10.84 s | 10.71 s | 未证明稳定收益 |

完整可用时间的原始三轮为 MSVC `45.62 / 45.25 / 44.43 s`，LLD `61.89 / 41.74 / 42.13 s`。LLD 第一轮在 Cargo 编译开始前出现额外等待，原因未定位，仍计入结果；因此不能承诺每轮都更快。正常两轮的收益主要来自链接，App Server 库编译仍约 7.5 秒，后端发布后的重连和工作区就绪仍约 14–16 秒。Cargo 的二进制编译单元含 Rust 编译和链接，未直接当作纯链接时间；表中链接时间来自 Win32 进程创建与退出时间，且仅跟踪实际 watcher 的子进程。

真实验证同时发现：热重启后的新连接未重新绑定工作区目录，协议就绪后搜索仍返回 `SearchUnavailable`。现有 Renderer 工作区 owner 现在在本地重连后重新执行原初始化流程，复用已保存授权；已有双窗口重启 smoke 增加了新内容搜索断言。上述两组均包含同一修复，45.25 → 42.13 秒只比较链接器，不能当作修复前失败流程的可用时间。

21 个 exe 总体积为 `356,505,088 → 355,358,208` 字节，App Server 为 `168,174,080 → 168,060,928` 字节。逐个对照 PE 架构、程序属性、子系统、DLL 安全标志与栈预留/提交大小，结果一致；LLD 的两个优化 PE/PDB 夹具测试验证源码行、内联帧和错误构建拒绝。无改动样本全部为 Cargo fresh，Windows Job Object 整个构建进程树的峰值提交内存中位数为 `201.38 / 200.05 MiB`，不是 RSS，也不能据此宣称编辑构建或应用内存改善。

上述链接器比较仅为 Windows x64 选择 LLD，保留开发 profile 与其他平台参数。没有冷构建加速、Mac/Linux/ARM64 性能或完整发布 CI 的结论。Unix `just bench-build` 依赖 `/usr/bin/time`，本轮使用独立 Windows 观测脚本；早期源码版本变动、缓存修复、失败验证和预热均保留日志并排除在上述六个有效样本之外。原始逐轮 JSON、Cargo timings、链接进程记录、PE 对照、测试日志和脚本在 `.build/perf-win-edit-20261018/`，主要入口为 `summary.json`、`baseline-edit-ready.json`、`lld-edit-ready.json`、`baseline-linkers.json`、`lld-linkers.json`、`timing-summary.json` 与 `scope.md`。

#### Windows x64 开发准备与后端恢复（2026-10-18，第二轮）

继续使用同一台 Windows 11 x64、i5-12600KF、64 GiB、Rust 1.98.0、`dev-small`、默认 16 个编译任务和正常优先级；两组均使用仓库配置的 LLD 和普通 `.build/cargo`。HEAD 为 `25aa6b15e62a4bf394d8bcf236b6bdc74c7df315`。预热后，通过同一个真实 Rust watcher 修改 App Server 的 diff 输入上限，构建全部 21 个程序，等待已有窗口完成新后端初始化，并从外部修改的工作区文件中搜索到精确的新内容。计时从写入 Rust 源码之前开始，包含冻结文件、加载预热、发布和恢复；没有把加载成本移到计时之外。每组内部的源码和 HEAD 都有稳定性校验，没有其他 Rust 构建争用。

| 指标                                    |    仅 LLD 的基线 |     本轮最终结果 |             变化 |
| --------------------------------------- | ---------------: | ---------------: | ---------------: |
| 保存 Rust → 完成新内容搜索，五次中位数  |          42.15 s |          29.10 s |       缩短 31.0% |
| 保存 Rust → 新代次发布，五次中位数      |          25.15 s |          23.06 s |        缩短 8.3% |
| 新代次发布 → 完成新内容搜索，五次中位数 |          17.09 s |           5.99 s |       缩短 64.9% |
| 实际链接进程，五次中位数                |           2.83 s |           2.88 s | 没有链接加速结论 |
| 无源码改动的完整后端入口，三次中位数    |           9.97 s |           7.48 s |       缩短 25.0% |
| 其中 Cargo 依赖图查询，三次中位数       | 3.66 s，四次查询 | 1.13 s，一次查询 |       缩短 69.1% |

完整可用时间的基线五次为 `42.65 / 42.15 / 40.30 / 40.68 / 43.50 s`；候选五次为 `29.10 / 29.80 / 29.91 / 28.89 / 29.05 s`。基线原第五次在发布目录重命名时遇到 `WinError 5`，该失败保留，另补测一次相同的小幅源码修改；五次成功样本来自六次尝试。最终候选五次全部成功，且每次只重编译了预期的 App Server 单元。各阶段分别取中位数，因此不能直接把表中阶段中位数相加。最初 MSVC 的 45.25 秒是上一组历史测量；本轮直接对照的是新采集的 42.15 秒 LLD 基线。

剩余耗时的证据和实际改动：

- 构建入口原来为四个功能组分别查询依赖、准备外部库。现在只为外部输入解析一次并集，实际 Cargo 编译仍分四组，保持设备、语音推理功能与 App Server 的依赖隔离。外部库准备本身仍约 1.17 秒，主要节省来自重复依赖查询，不能把它表述为编译器优化。
- 真窗口计时发现，旧后端停止约 2 秒，新后端启动约 13 秒；其中 `Command::spawn` 单独占约 9–11 秒，协议探活不到 1 秒。对 exe 副本追加不改变代码的 PE 尾部标记后，三次首次加载为 `11.03 / 8.71 / 8.92 s`，同一文件紧接着再次加载为约 `4–5 ms`。同文件的硬链接也能立即加载。该实验定位到 Windows 新映像的首次加载；没有据此断言具体安全组件，也没有关闭或更改系统防护。
- Windows 开发入口在核心功能组完成后，把新 App Server 冻结到现有不可变对象仓库，用私有硬链接保护它免于回收，并在后台执行不打开后端或用户配置的 `--version`。媒体程序构建和资源发布与这次加载重叠；正式代次直接链接同一个对象，避免预热后再复制出另一个文件。加载期间持有操作系统文件租约；构建被终止后，后续发布能回收遗留的临时链接和无引用对象。Cargo 的可变输出没有被硬链接，声明式资源仍是单链接副本。初步直接预热 Cargo 输出的方案出现过 `29–53 s` 长尾，已拒绝，原始结果保留在 `round2-final-*`；上表仅使用最终同文件方案的完整五次结果 `round2-frozen-*`。
- Windows 本地 socket 改用就绪通知，消除读写固定睡眠与监听轮询的额外延迟；超时和维护时限仍由原 owner 保持。Main 只允许最新的连接获取请求附加端口，过期请求不能在长重启后再替换新连接。发布目录仅对 Windows 短暂共享或访问错误做有限重试，失败时保留旧指针。

这些改动留在同一套代码中：公共构建流程与连接生命周期共享；Windows 的 socket 适配、映像预加载和 x64 链接器配置按平台选择，不维护 Windows/macOS/Linux 分支。没有冷构建、macOS/Linux 或 ARM64 的性能结论，也没有新的编辑构建 RSS 结论。当前核心 Cargo 组构建仍约 13 秒，其中链接进程约 2.9 秒，是后续时间下限的一部分。

补充租约回收验证期间，工作区 HEAD 更新至 `131825f93b0fd9bf3e37ef9b075808a5a474b1cf`。跨越这次更新、触发大量依赖重建而超时的 `round2-pinned-*` 没有有效样本，予以排除。在当前代码完成全部 21 个后端程序与前端构建、恢复缓存后，同一脚本重新完成五次编辑：`28.03 / 27.60 / 27.90 / 30.34 / 30.18 s`，中位数 `28.03 s`。这五次单独作为当前版本验证，不与上表同一 HEAD 的前后对照混合，也不据此计算新的加速比例。

回归验证包括 Windows `ash-uds` 的 5 项、transport 的 21 项、daemon 的 48 项测试及对应检查和 warnings；修改的 Python 构建模块 19 项测试、scripts 的 196 项测试（7 项跳过）；当前版本 Main 2,684 文件、Renderer 4,203 文件、automation 2,871 文件的类型检查，以及格式和 diff 检查。没有完整 build Python 测试套件通过的结论。Rust 定向验证在对照阶段完成，当前 HEAD 另完成正常全部后端构建。

双窗口开发运行时 smoke 在对照阶段连续三次通过；当前 HEAD 首次验证又发现 Agents 启动时语言服务间接解析宿主服务，早于 context keys 注册而失败，已把语言服务的创建移到该窗口 context keys 注册之后。修复后连续三次全部通过（`44.7 / 43.1 / 46.1 s` 为整个测试时间），日志 `final-head-smoke-fixed.log`。启动超时保持 30 秒、整个测试上限保持 120 秒；验证两窗口连接代次准确增长一次、订阅不重复、草稿保留、重启后精确搜索新文件内容和旧运行时代次回收，没有通过增加超时规避失败。

原始样本、同一测量脚本的 SHA-256、各组源码指纹、失败日志与阶段统计见 `.build/perf-win-edit-20261018/round2-summary.json`、`round2-baseline-edit-ready.json`、`round2-baseline-extra-edit-ready.json`、`round2-frozen-edit-ready.json`、`final-head-edit-ready.json` 和 `round2-*-phases.json`。`round2-final-pe.json` 和 `final-head-pe.json` 对照了全部 21 个程序的 PE 架构、安全标志、子系统和 8 MiB 栈预留，均保持一致。不把预热、失败尝试或临时诊断计入成功样本。

#### Windows x64 剩余编辑等待与外部实践核对（2026-10-18，第三轮）

目标是继续缩短 Rust 保存到已有窗口能搜索新内容的完整时间，尝试达到 15 秒。机器、Rust 1.98.0、LLD、`dev-small`、16 jobs、普通优先级、正常共享缓存和全部 21 个后端程序与第二轮一致；本轮 HEAD 固定为 `131825f93b0fd9bf3e37ef9b075808a5a474b1cf`。不把第二轮旧 HEAD 的 29.10 秒直接作为新候选的对照。

交替对照仍使用真实 Electron、实际 watcher、实际 Rust 常量编辑和重连后的新文件精确搜索。每个样本采用此前未编译过的常量值，记录不同 exe 的 SHA-256；固定其余源码、HEAD 和测量脚本，检查没有 Cargo 锁等待、每次只有一个 App Server 链接。`edit-ready-round3.mjs` 的 SHA-256 为 `6ea3055d4a736cfe8e170974ae47bf4bf8d2d7d3e7a07cf1067777ec9b906f2d`。预热与恢复源码后的重建不算成功样本。没有通过删共享缓存、提高优先级、关闭安全防护或放宽 smoke 超时制造收益。

先核对公开项目的实际源码，而非把其设置视作通用最优值。以下链接为本次检索时的上游分支状态，后续可能变化：

| 参考                                                                                                                                                                          | 查到的具体做法                                                                                                                                           | 对本轮的约束与判断                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex Cargo profiles](https://github.com/openai/codex/blob/main/codex-rs/Cargo.toml) 与[组包说明](https://github.com/openai/codex/blob/main/scripts/codex_package/README.md) | `dev-small` 使用零级优化、关闭调试信息并剥离符号；组包可接受已经构建的入口和辅助程序，避免再次构建。                                                     | Ash 已使用单独开发 profile 和复用产物；App Server 零级优化仍须测量完整循环，其较大 exe 可能抵消编译收益。                                                                                                                       |
| [Zed Cargo profiles](https://github.com/zed-industries/zed/blob/main/Cargo.toml)                                                                                              | 开发模式启用增量编译、16 CGU、有限调试信息；显式对齐 build-override，并选择性优化过程宏。                                                                | Ash 的增量编译已启用，开发模式关闭调试信息，且已有 16 CGU 与 App Server 256 CGU 的选择性设置。当前编辑仅重编译 App Server 库和 bin，不存在每次重编译数百构建依赖的证据；此前构建依赖 profile 对齐也未证明收益。                 |
| [Warp Cargo profiles](https://github.com/warpdotdev/warp/blob/master/Cargo.toml) 与[开发入口](https://github.com/warpdotdev/warp/blob/master/script/run)                      | 开发模式减少调试信息并选择性优化热点依赖；若干本地服务开关从 Cargo features 移至环境变量；Windows/Linux 直接 `cargo run`，macOS 分派至 App bundle 脚本。 | 核查运行配置是否不必要地改变编译图。Ash 的四个功能组是隔离语音/设备宿主依赖，不应为减少命令数合并；本轮日志只出现一次 App Server 重编译和链接。共用源码与入口，平台差异放在 target 配置和平台实现中，无须维护三个操作系统分支。 |
| [Warp 的 WASM 体积优化](https://www.warp.dev/blog/reducing-wasm-binary-size)                                                                                                  | 调整编译选项并异步加载资源，针对浏览器首次下载和加载成本。                                                                                               | 这是 WASM 发布场景，不证明 Windows Rust 编辑循环提速；不能据此给开发 profile 加 LTO。                                                                                                                                           |
| [Claude Code 官方仓库](https://github.com/anthropics/claude-code)                                                                                                             | 提供安装、插件和问题报告入口。                                                                                                                           | 本次没有取得可核验的内部 Rust 开发构建流程，不能把产品响应速度当作大型 Rust 项目的编译证据。X 定向检索未取得可用的相关原始帖子，未用二手转述补结论。                                                                            |

[sccache 官方限制](https://github.com/mozilla/sccache#rust)说明增量编译 crate 与需要链接的可执行目标不能缓存，因此没有为这个热编辑场景关闭增量编译来强行启用缓存。[Cranelift 官方支持说明](https://github.com/rust-lang/rustc_codegen_cranelift#not-yet-supported)显示 Windows x64 已支持，但 Windows panic 展开仍不支持；没有将 Ash 的默认工具链改成 nightly 或改变 panic 行为。[Microsoft Dev Drive](https://learn.microsoft.com/windows/dev-drive/)支持把 Rust 缓存与构建输出放到专用开发卷；其 Defender performance mode 要求实时保护开启且仅适用于 Dev Drive。这是后续主机存储实验的候选，本轮未创建卷、迁移 checkout 或修改安全配置，也没有测得其收益。

诊断记录显示，App Server 库一次耗时约 10.74 秒，其中前端约 6.37 秒、代码生成约 4.37 秒；bin 单元约 5.23 秒，包含编译和链接，不能全部算作链接。冻结不可变 exe 约 0.3 秒。新字节 exe 的首次 `--version` 加载在同一个慢诊断中达 15.21 秒，与后三个 Cargo 功能组和资源复制重叠。资源共 2,197 个文件、23.7 MB，一次慢样本复制耗时 10.84 秒，发布锁内回收旧代次耗时 4.41 秒；后续安静样本复制约 1.9 秒、回收约 0.45 秒。这些是诊断样本，不是可以相加得到的稳定时间下限，也不据此把 Windows 首次映像加载延迟归因于特定安全组件。

| 候选                                                                | 原始完整时间（秒）                                     | 结果                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------- |
| Windows App Server 零级优化                                         | 34.93 / 34.24 / 33.95                                  | exe 从约 168.3 MB 增至 196.7 MB，未保留。                             |
| 一级优化，同时提前准备资源、移出锁内回收，交替三对                  | 基线 31.26 / 31.36 / 31.40；候选 32.66 / 32.89 / 31.76 | 中位数 31.36 → 32.66 秒，回退，未保留。                               |
| 保持原优化级别，提前准备资源、4 worker 复制、移出锁内回收，交替三对 | 基线 32.80 / 30.63 / 29.92；候选 30.60 / 30.37 / 30.47 | 中位数 30.63 → 30.47 秒，仅约 0.16 秒，未证明足够稳定的收益，未保留。 |
| RPC JSON 编解码类型擦除，交替三对                                   | 基线 31.51 / 32.94 / 32.60；候选 33.95 / 34.53 / 34.42 | 中位数 32.60 → 34.42 秒，慢约 5.6%，未保留。                          |

原始 COFF 符号分析发现 App Server 库含 61,169 个函数 section，其中 23,709 个符号名包含 Serde；按函数 section 计的机器码分别约 21.66 MB、6.67 MB。这只能定位泛型生成代码的调查方向，不等于这些时间和字节全部属于 JSON 编解码。[Cargo 对泛型实例化位置的说明](https://doc.rust-lang.org/cargo/reference/profiles.html#overrides-and-generics)也说明，只优化提供泛型的依赖不一定改变消费 crate 的生成成本。因此另测了通过 [erased-serde](https://github.com/dtolnay/erased-serde)共享 RPC JSON 编解码的候选。只擦除编码的探索样本为 44.42 / 29.81 / 32.00 秒；同时擦除编解码的探索样本为 28.88 / 27.67 / 27.58 秒，但这个优势在上表交替三对中没有复现。已恢复全部五个原文件，撤回新依赖、lockfile 和 RPC 修改，没有为不足的收益承担新的动态分派成本。

资源并行候选的发布前中位数为 24.30 → 23.12 秒，但发布后完成搜索为 6.33 → 7.25 秒，完整时间只改善约 0.16 秒；无改动入口为 8.40 → 8.71 秒。不能把发布前的局部节省单独当作开发体验收益。Serde 对照的发布前中位数为 26.52 → 28.51 秒，发布后为 6.17 → 5.91 秒，实际链接为 2.55 → 2.94 秒。本轮各阶段均来自对应的完整样本，不把不同样本的中位数相加作为一个真实样本。

本轮没有保留新的运行时或 Cargo 优化，15 秒目标未达到；恢复此前第二轮实现。后续若要继续明显缩短等待，需要实测缩小业务编辑所失效的编译单元，或改变主机文件/映像加载路径的成本，不能仅凭其他项目的参数承诺减半。不要为这个目标另建 Windows/macOS/Linux 源码分支；共享的构建图与业务边界调整可共用，链接器和必要系统适配按目标选择。

恢复后正常全部 21 个后端程序构建通过，相关 Python 测试 19 项通过；双窗口重启 smoke 再次通过（用例 53.6 秒，整个运行 54.2 秒），启动超时仍为 30 秒、用例上限仍为 120 秒。21 个 exe 的 PE 架构、程序属性、安全标志、子系统及 8 MiB 栈预留与先前基线一致，App Server 为 168,309,760 字节。最后确认没有本轮 watcher、测量 Node/Python 或 Cargo/rustc 进程；没有清除共享编译缓存。证据为 `round3-final-normal.log`、`round3-final-python.log`、`round3-final-smoke.log`、`round3-final-pe.json` 和 `round3-rollback.json`。发现一个候选遗留的资源暂存目录（bin 为空），自动审批拒绝删除，已保留，不能报告全部暂存目录清理完成。

同文件重复启动的映像缓存探针显示，已知内容新副本首次运行约 2.46 秒，同文件重复运行约 0.034 秒；在同一文件末尾改动无害 PE 尾部字节后首次运行仍达 7.84 / 11.76 秒。相同新字节的另一副本约 2.48 秒。因此未采用覆盖同一 exe 文件以复用加载缓存的方案。原始五次探索基线为 33.89 / 65.65 / 58.31 / 53.90 / 65.05 秒，存在未解释的长尾，且最后一轮与本次发起的 Windows 性能计数器查询重叠；另一次探索候选最后一轮与小型 rustc 参数探针重叠。这些日志完整保留，均未拿来宣称配对加速。

全部本轮脚本、失败/探索日志、Cargo timings、COFF 分析、映像探针和逐轮摘要位于 `.build/perf-win-edit-20261018/round3-*`。汇总为 `round3-summary.json`；三组交替候选的主体数据分别为 `round3-pair-*-edit-ready.json`、`round3-final-pair-*-edit-ready.json` 和 `round3-erased-pair-*-edit-ready.json`。仅测 Windows x64 热编辑场景；没有新冷构建、全应用 RSS 或其他平台的性能结论。

#### Windows x64 单独一级优化复测（2026-10-18，第四轮）

在 HEAD `0ef650faaf2e7965821cd6278399991185e94a75`，继续使用同一台 Windows x64、Rust 1.98.0、LLD、`dev-small`、默认 16 jobs、普通优先级和共享 `.build/cargo`。第三轮的一级优化与资源流程一起测量；本轮只在 `[profile.dev-small.package.ash-app-server]` 增加 `opt-level = 1`，不叠加其他构建或运行时改动。原设置继承该包的 `opt-level = "s"`。

先完成当前源码的正常后端与前端准备，再按原参数三次、候选三次、恢复原参数三次的顺序测量。沿用第三轮同一个 `edit-ready-round3.mjs`，SHA-256 仍为 `6ea3055d4a736cfe8e170974ae47bf4bf8d2d7d3e7a07cf1067777ec9b906f2d`；通过真实 Rust watcher 分别把 diff 输入上限增加 821–823、901–903、831–833 字节，每次使用未编译过的值。计时包含源码保存、四组 Cargo、发布、已有窗口重连和准确的新内容搜索。每次均只有一个 App Server 重编译和一次链接，没有 Cargo 锁等待；前后基线的构建输入指纹完全相同。预热和恢复源码后的构建不计入样本。

| 配置             | 完整可用时间，三次原始秒数 | 完整中位数 | 发布前中位数 | 发布后中位数 | 核心 Cargo 组中位数 | 链接中位数 |
| ---------------- | -------------------------- | ---------: | -----------: | -----------: | ------------------: | ---------: |
| 原参数，候选之前 | 32.06 / 31.79 / 29.28      |    31.79 s |      23.96 s |       7.84 s |             13.45 s |     3.03 s |
| 只改一级优化     | 67.34 / 29.53 / 29.16      |    29.53 s |      23.84 s |       6.18 s |             13.66 s |     3.11 s |
| 恢复原参数       | 36.98 / 29.71 / 32.05      |    32.05 s |      24.44 s |       5.88 s |             14.00 s |     3.11 s |

核心 Cargo 组包含 App Server 编译、链接及同组的其他程序检查，不能当作纯 Rust 前端或纯代码生成时间。各阶段分别取中位数，不能相加当作一个完整样本。候选的完整中位数较低，但范围重叠，原参数也能达到 29 秒左右；发布前和核心 Cargo 组没有相应的明显改善，候选另有一次未解释的 67.34 秒长尾。该长尾保留在全部统计中，没有剔除。这个三组探索对照不足以证明稳定的完整循环收益，也不用于宣称确定的回退百分比。候选 exe 为 171,922,432 字节，原参数为 168,318,976 字节，增加约 2.14%。本轮撤回一级优化，保留第二轮实现；15 秒目标仍未达到。

两次准备失败单独保留：首次启动与前端重建重叠，HTML 尚未生成；随后一次因先使用 `--protocol-prepared`、再生成当前前端协议，后端仍返回旧 schema hash。均无有效编辑样本。改用正常 `build/desktop/develop.py` 准备后，当前协议一致，九次正式编辑全部完成。不能把这些准备失败、预热或恢复构建纳入性能结果。

本机卷清点均为 NTFS，没有 Dev Drive；未创建卷、迁移检出或修改安全设置。源码检查仍显示主库同时包含请求适配与宿主装配；把一个小适配器移入上游 crate 仍可能触发主库重编译，不能仅凭拆分文件或增加 crate 宣称缩小完整失效路径。领域边界调整及 Dev Drive 仍无本轮性能结论；没有新的冷构建、RSS、其他平台或发布性能结论。

源码常量和 `Cargo.toml` 均已逐字恢复，恢复时保留新的文件修改时间。最终正常全部 21 个后端程序构建通过；`pnpm run build` 完成 Main 2,685 文件和 Renderer 4,205 文件类型检查及正常前端构建。`pnpm run smoketest-no-compile test/smoke/areas/windows/development-runtime.spec.ts --grep 'Rust publication reconnects Workbench and Agents once' --max-failures=1` 通过，1 项用例 57.2 秒，整个运行 57.9 秒；保持原有启动和测试超时，验证双窗口重连、订阅、草稿、新内容搜索和旧代次回收。全部生产候选已撤回，没有新增测试实现；本轮验证使用已有重启场景覆盖恢复后的正常行为。

原始九次结果、相同测量脚本、源码与构建输入指纹、逐次链接进程和 watcher 日志在 `.build/perf-win-edit-20261018/round4-*`；汇总为 `round4-summary.json`，最终构建和 smoke 为 `round4-final-normal.log`、`round4-final-smoke.log`。确认无本轮 watcher、测量或 Rust 构建进程。旧资源暂存目录及五个测量临时目录的删除被自动审批策略阻止，均保留，准确路径见 `round4-cleanup.json`；不能报告清理完成。共享编译缓存未清除。

#### Windows x64 按 diff 领域缩小编译失效范围（2026-10-18，第五轮）

本轮固定 HEAD `0ef650faaf2e7965821cd6278399991185e94a75`，继续使用同一台 Windows x64、Rust 1.98.0、LLD、`dev-small`、默认 16 jobs、普通优先级及共享 `.build/cargo`。没有调整现有 profile 参数；新包继承拆分前 App Server 的相同包级覆盖，保持优化、调试信息、增量编译、panic 和代码生成单元设置。第三方依赖版本及校验和没有变化。

选取现有无状态 diff 请求适配边界：算法仍归 `ash-diff`，JSON 参数解码、512 KiB 单侧输入预算、UTF-16 范围适配和协议错误映射移至 `ash-app-server-diff`。仅把实现移到上游包仍使原 App Server 主库重编译，完整循环没有改善。因此让原目录 `crates/app-server` 编译为 `ash-app-server-runtime`，保留服务、连接、目录准入、队列和状态的所有权；新增 `crates/app-server-host` 作为薄装配入口，以无状态函数指针传入具体 diff 实现。产品包、可执行文件名称及 `open_app_server*`／`run` 入口签名保持原样；直接构造底层 `AppServer::new` 的调用者须显式提供处理函数。产品入口及其原有进程测试移动到 host 包。运行时仅在测试依赖中引用具体适配器，正常依赖图不再包含它。

测量继续使用真实 Rust watcher、四组 Cargo、全部 21 个后端程序、实际代次发布、已有 Electron 窗口重连和新文件内容的精确搜索。计时从写入 Rust 源码前开始，不以编译结束或进程启动代替可用。沿用第三轮脚本，仅增加 `ASH_PERF_SOURCE` 以选择移动后的适配器；`edit-ready-round5.mjs` 的 SHA-256 为 `e827cedf8b6060ee94ee51387c59ebd8ccb4faef6ac5cfec75ea071ae3f4fbc7`。依次测量三组，每组使用此前未编译过的输入上限值（分别增加 1001–1003、1101–1103、1201–1203 字节）；每次确认新的 exe SHA-256、一次链接、无 Cargo 锁等待、组内源码输入指纹不变。源码在退出时恢复，并保留新的修改时间；准备与恢复构建不计入样本。

| 编译依赖方向                       | 完整可用时间，三次原始秒数 | 完整中位数 | 发布前中位数 | 发布后中位数 | 核心 Cargo 组中位数 | 链接中位数 |
| ---------------------------------- | -------------------------- | ---------: | -----------: | -----------: | ------------------: | ---------: |
| 原 App Server 主库                 | 46.14 / 29.97 / 29.76      |    29.97 s |      24.03 s |       5.95 s |             13.92 s |     3.08 s |
| 主库依赖独立 diff 适配器           | 30.84 / 30.21 / 32.16      |    30.84 s |      24.41 s |       6.43 s |             14.22 s |     3.11 s |
| 薄入口并列装配运行时与 diff 适配器 | 25.63 / 24.92 / 25.27      |    25.27 s |      17.14 s |       8.34 s |              6.86 s |     3.03 s |
| 最终源码与构建引用同步后复测       | 25.40 / 31.21 / 24.96      |    25.40 s |      16.99 s |       8.14 s |              6.80 s |     3.00 s |

依赖倒转组和最终复测的 watcher 日志都只编译 `ash-app-server-diff` 和薄 `ash-app-server`，没有编译 `ash-app-server-runtime`。倒转后的完整中位数较本轮基线缩短约 15.7%；最终源码复测中位数为 25.40 秒，较本轮基线缩短约 15.2%，核心 Cargo 组为 6.80 秒。链接仍约 3 秒，未明显改善。发布后的等待增大，不能用核心编译节省量代替完整体验收益，也不能相加各阶段中位数。基线的 46.14 秒长尾保留；这是顺序预热样本组的测量，不是冷构建或严格交替配对实验。该结果仅覆盖 diff 适配器的真实业务编辑，不能推广为所有 App Server 业务修改都会达到 25 秒。

最终复测使用同一个测量脚本及新的输入上限值（增加 1301–1303 字节），源码输入指纹为 `c45b48470b37302c67926b38965e6b28237e968fc68179f8a721d1f0cae48fc3`。测量前所有 Rust 校验进程已退出，先完成正常后端准备，未改前端或测量期间的其他构建输入。第二次的 31.21 秒完整长尾也保留：发布前 16.88 秒，发布后 14.33 秒，不能把这一差值归因于 Rust 编译。三次均没有缓存回收或 Cargo 锁等待，均有不同 exe SHA-256 和一次链接。退出后输入上限恢复为 512 KiB，再次正常构建全部 21 个后端程序并发布通过，证据为 `round5-final-normal.log`。

15 秒目标仍未达到；它是沿用 TODO 的体验目标，不是测量推导的性能下限。本轮保留经过实际失效日志与完整循环支持的领域边界调整，并按用户要求停止继续试验。其余仍处于共享运行时的业务编辑尚无相同收益结论；若后续重新开启，需根据链接、发布、新映像加载和重连的实测成本选择方向。本轮没有创建卷、迁移检出、改变安全设置或增加测试超时，没有新的冷构建、全应用 RSS、其他操作系统或发布性能结论。

原始样本、逐次源码指纹、链接进程、Cargo timings、watcher 日志和阶段统计保留在 `.build/perf-win-edit-20261018/round5-*`，汇总为 `round5-summary.json`。组内输入指纹分别为 `4855d908c14dfb330f251b536add946c9f76ff9d375b16d1a958d8e0e93c7d57`、`2cddf87f1f1ab5da9bdc21dad62f9ef281df5d826c136ce92be4900e9f6ccfc0`、`b891db48a57681999fb24a676c6a7959136e7e78602fa89efc5c476a18ea5302`。后续同步了默认构建入口、Bazel／CI／测试工具引用和依赖约束，清理无调用者的测试依赖并补充回归；不把这些校验工作计作额外性能收益。

验证使用仓库现有包装命令：`just verify ash-app-server-diff --lib` 的 3 项适配器测试、`just verify ash-app-server-runtime --lib --filter diff_operations` 的 2 项分派回归、协议包 3 项依赖图回归，以及产品入口 stdio／WebSocket／schema 的 6 项测试全部通过。`just test-processes ash-app-server --test managed_lifecycle --test managed_initialize` 的 11 项真实托管进程测试通过。运行时、适配器、产品、App Server Client 和 Remote Server 的相关 check／警告检查通过；没有用无测试匹配的命令代替执行证据。

依赖检查覆盖 220 个 workspace 成员、87 项已审核多版本包，`just dependencies` 通过。包更名后的依赖约束继续禁止 daemon 反向依赖共享运行时，以及 Core 契约或 Code Mode 客户端越过原有实现边界。测试包装器继续为运行时单元测试准备 Markdown Math 和 LLDB 辅助程序。`just test-python scripts` 最终 197 项通过（跳过 7 项）；首次脚本套件因缺新包 Bazel 注册失败、首次调用方编译因 Remote 两处测试缺 `read_access` 失败，均已修复并重跑相应验证。Bazel BUILD 注册与 CLI 二进制标签已同步，注册测试通过；本机没有 Bazel／Bazelisk，未执行 Bazel query 或构建，不宣称该路径已通过。

目录运行时回归执行 12 项，11 项通过；`ide_windows_are_discovered_across_real_profile_directory_runtimes` 失败。该测试与未修改的 IDE 处理逻辑混用了 Windows 普通路径和标准库 `canonicalize` 的 verbatim 路径：初次根预期断言失败，诊断性修正预期后仍被现有 `validate_context` 拒绝为 `InvalidParams`。两处试探性测试修改均撤回，没有为构建优化扩展修改 IDE 授权逻辑；该轮失败不计作通过，日志 `round5-runtime-registry*.log` 保留，后续独立修复见下段。一次错误的 `just test --filter` 调用被 Cargo 参数解析拒绝，随后使用位置过滤器执行了上述 12 项测试，也未把参数失败计作测试通过。

2026-10-18 在源码基线 `ff00a9e3063613ddde2dc6226aaaa9a86addd983` 上独立修复 IDE 路径一致性：上下文校验与策略过滤沿用目录 owner 的 `dunce::canonicalize`，原始文件名仅用 `dunce::simplified` 统一可安全转换的 Windows 前缀，仍同时检查原始相对路径与解析后目标的读取策略。测试根预期改为 `Dir::canonical_path`，跨目录回归同时断言选区、打开标签与脏文件。Windows 11 build 22631／x64 上先复现原始断言失败，再运行 `just verify ash-app-server-runtime --lib --filter ::ide`：14 项 IDE 回归、生产 check 与全目标零 warning 检查通过，覆盖普通／verbatim 路径、目录外拒绝和 denied buffers；Unix 专属符号链接回归保留但本机未运行。正常库构建 `python -B scripts/cargo.py build -p ash-app-server-runtime --lib --profile ci-test` 也通过。日志为 `.build/ide-context-baseline.log`、`.build/ide-context-verify.log` 与 `.build/ide-context-build.log`；这项正确性修复不计入开发循环的性能收益。

验证期间，仓库现有缓存预算自动回收了 14.56 GiB 空闲缓存（`round5-runtime-registry-fixed.log`）；没有手动清理共享缓存。正常全部后端构建随后重新确认了开发产物，这段测试验证和准备耗时不计入编辑样本。另在复核日志时确认，基线首个 46.14 秒样本包含正常预算自动回收 1.69 GiB 的耗时，已完整保留，没有扣除；其余两次基线约 29.97／29.76 秒。该维护事件使首个样本的负载不完全匹配，不能把顺序样本的百分比解释为严格受控或冷构建收益。

正常全部 21 个后端程序的 PE 架构、程序属性、安全标志、子系统和 8 MiB 栈预留与既有 LLD 基线一致（`round5-final-pe.json`）；App Server 为 168,348,672 字节。最后确认输入上限已恢复，无本轮 watcher、测量或 Cargo／rustc 进程。诊断与测量临时目录保留，没有绕过此前的自动删除审批拒绝。

#### App Server 启动模型迁移保留历史按需加载（2026-10-19）

源码复核发现，App Server 的旧模型 provider 迁移调用 `ThreadController::list_threads()`，在每次打开目录运行时时读取全部 Thread 的完整快照；没有实际迁移时仍执行全量读取与快照克隆。这会抵消 `LocalStateRepository` 对普通历史的按需加载。

Core 现在随原有事件 batch 原子写入 `ThreadCatalogRecord.resumable_model_providers`，记录 Agent 角色、基础指令、Advisor 和未结束 Turn 的模型选择所引用的 provider。迁移先筛选轻量目录，只加载命中旧标识的 Thread，并继续通过原有 `ModelProvidersMigrated` 事件提交变更。已完成调用及其历史模型事实保持原样。

该字段是可重建的派生索引，旧目录缺失字段时从权威历史补齐；不增加全局“迁移已完成”标记，因此后来导入或新增的旧模型选择仍能被识别。目录记录格式保持兼容，补索引不改写旧事件。正常入口继续检查目录索引，不把检查移到只执行一次的构造函数中。

Windows x64 上先用 Core 回归复现原实现加载无关历史的失败，再完成 3 项 Core 迁移回归、`just verify ash-state --lib --filter model` 的 6 项回归、`just verify ash-thread-store --lib` 的 3 项回归，以及 `just verify ash-app-server-runtime --lib --filter model_provider_migration` 的初始化回归。最后一项通过实际 App Server 组合入口跨两个目录打开同一 profile，确认 24 条空闲历史保持未加载；再新增旧 provider 选择，确认只加载并迁移对应的 1 条 Thread。Core／State／Thread Store／App Server 的生产 check 与全目标 warnings 均通过；`scripts/.venv/Scripts/python.exe -B scripts/cargo.py build -p ash-app-server --bin ash-app-server --profile ci-test` 正常产品构建通过。验证摘要及源码指纹为 `.build/app-server-migration-validation.json`，后端验证与最终构建日志为 `.build/app-server-migration-*.log`。

以上是修复时的正确性验证；后续完整开发循环复测如下。

#### Windows x64 启动模型迁移修复的完整循环复测（2026-10-19）

在 `3df4938dac9ed7e40e73bf7019394595dfcf19e8` 加上上述未提交修复，暂停同检出的开发与同步任务后测量。前后仅切换 `thread_controller.rs`、`thread_reducer.rs`、`thread-store/src/store.rs` 的迁移实现，其余 Rust／构建输入保持一致。使用同一台 i5-12600KF／16 逻辑处理器、Windows 11 build 22631、Rust 1.98.0、LLD、`dev-small`、默认 16 jobs、普通优先级和共享 `.build/cargo`，没有清理共享缓存或修改系统安全设置。

每个版本先正常预热全部后端，再分别在空 profile 和历史 profile 连续尝试 5 次。历史种子由真实 Core／SQLite 写入：100 条 Thread、2,000 个已完成 Turn、10,100 个事件、16,384,000 字节回答文本，数据库 47,869,952 字节；目录派生索引已经存在，测量不包含旧目录首次补索引。各组从同一种子独立复制，初次启动与首次搜索不计入热编辑时间。

通过真实 `build/desktop/watch-app-server.ts --skip-initial` 保存 diff 输入上限的新常量值，计时从写源码开始，包含四组 Cargo、代次发布、已有 Electron 窗口重连及准确的新文件内容搜索。只看到 `ash.appServer.initialized` 不算可用：搜索必须返回且高亮本次唯一 token。搜索仍沿用原有 30 秒断言，失败保留，未增加产品或测试超时。

| 场景           | 修复前原始完整秒数                    | 修复后原始完整秒数                    | 成功样本中位数  | 成功次数，前 → 后 |
| -------------- | ------------------------------------- | ------------------------------------- | --------------- | ----------------- |
| 空资料库       | 20.71 / 19.84 / 20.26 / 20.06 / 19.66 | 20.64 / 20.22 / 19.57 / 19.80 / 19.65 | 20.06 → 19.80 s | 5/5 → 5/5         |
| 100 条历史会话 | 23.39 / 21.34 / 22.27 / 失败 / 失败   | 20.69 / 21.15 / 21.83 / 21.16 / 20.63 | 22.27 → 21.15 s | 3/5 → 5/5         |

空库中位数仅缩短 0.26 秒（1.3%），范围重叠，未证明明显收益。历史场景的成功样本中位数缩短 1.12 秒（5.0%）；这只能说明本轮有小幅改善，不能用 3 个成功基线样本和 5 个成功候选样本推导稳定的总体延迟或失败率改善。两个基线失败分别在保存后 49.76／49.60 秒结束：后端约 19.8 秒已初始化，随后搜索在原有 30 秒断言内持续返回 `SearchUnavailable`，没有将失败时间当作可用时间。

| 阶段中位数           | 空库，前 → 后   | 历史，前 → 后   |
| -------------------- | --------------- | --------------- |
| 保存至发布           | 14.05 → 13.81 s | 13.81 → 13.73 s |
| 发布至完成新内容搜索 | 6.05 → 5.97 s   | 8.46 → 7.43 s   |
| 核心 Cargo 组        | 5.59 → 5.48 s   | 5.55 → 5.49 s   |
| 实际链接             | 2.45 → 2.45 s   | 2.50 → 2.42 s   |

阶段各自取中位数，不能相加当作一个实际样本。20 次均只重编译 `ash-app-server-diff` 与薄 `ash-app-server`，每次一个链接、不同 exe SHA-256，无 Cargo 锁等待、缓存预算回收或额外源码变动。核心编译基本未变；本次修复的观测收益主要出现在历史场景的发布后恢复阶段。修复后距离 15 秒仍差空库 4.80 秒、历史 6.15 秒，即还需缩短当前完整时间约 24.2%／29.1%。这不是测量推导的性能下限，也不是所有 Rust 业务编辑的结果。

历史组仍有独立的请求准入问题：修复前日志出现 21 次请求上限错误及 2 次工作区恢复失败；修复后虽 5 次搜索均通过，仍有 18 次请求上限错误。`AppServerProtocolClient.requestRaw` 在 pending 达到 128 时立即拒绝，`rendererApi` 的工作区恢复会记录这类失败。本次未修改客户端准入或恢复逻辑，不能宣称该问题已解决；后续应复测历史恢复时的请求调度与工作区恢复可靠性。

为防其他前端构建改变对照，测量使用 `.build/pm21` 的编译前端副本，2,810 个文件前后 SHA-256 一致；真实 Rust 源码、watcher、Cargo 缓存与发布目录仍在本检出。两版都临时固定 `ASH_BUILD_COMMIT` 为同一源码提交，避免 `.git/packed-refs` 更新时间单独触发 build-identity 重编译，未更改编译参数。正常结束后撤去该变量，恢复三个修复文件及 512 KiB 输入上限并保留新修改时间，正常全部 21 个后端程序构建与发布通过。当前前端完整构建也通过。

证据位于 `.build/perf-win-edit-20261019-migration/`：`q2-summary.json`、`q2-diagnostics-summary.json`、`q2-progress.json`、`q2-*-edit-ready.json`、watcher 日志、链接进程与 Cargo timings。汇总核对了同一 HEAD、测量脚本、组内源码指纹、归一化输入指纹、种子及前端副本。`edit-ready-q2.mjs` SHA-256 为 `12e16bdb6f53e3bf7401dd3b1a35cc55962728250c525e692543cc30a9206cab`；归一化输入为 `128e784cca53c4c39394d93885c58d4492e3902dfeb23d9839a43e525b9c22fe`。先测基线再测候选，样本量有限，未进行交替随机实验或冷构建／RSS／其他平台测量。

此前的 `candidate-*`、`v2-*`、`retry*`、`frozen-*`、`quiet-*` 尝试均保留。它们分别受到 Git refs 更新、Cargo 锁、前端重建或外部 rebase 的影响，其中 `quiet-*` 在候选空库第 4 次被输入守卫中止；没有将这些组混入本次匹配对照，也没有把不同源码上此前约 25 秒的结果当作本次修复基线。

</details>

### Rust 热更新与增量构建实验

<details>
<summary>查看Rust 热更新与增量构建实验记录</summary>

#### 2026-10-21：Windows x64 Rust 模块热更新原型

在当前检出 `937af130ec21b2c9a213250ce165eee722c078f2` 加本轮修改、同一台 i5-12600KF Windows x64 上验证 `ash-build`。使用固定 Rust 1.98.0、LLD、现有静态 CRT 和 `dev-small` 参数；正式宿主与开发模块均由官方 Cargo/rustc 构建。没有接入 ra-jit 的分析或代码生成核心，没有函数级编译结论。

预热后分别修改 diff 输入上限的常量，每次使用新值。对照通过正常 `scripts/cargo.py` 重建启用 `rust-live` feature 的 App Server，但进程不设置模块目录，再启动 stdio RPC 并确认新上限生效；候选调用模块构建入口，在同一个运行中的 stdio App Server 上确认相同种类的行为变化，同时验证 Unicode UTF-16 范围保持一致。两边各做一次校准后记录三次有效样本，所有长尾保留：

| 路径                      | 保存至新规则生效，三次秒数 |  中位数 | 构建入口耗时中位数 |
| ------------------------- | -------------------------- | ------: | -----------------: |
| 宿主重建与 stdio 进程重启 | 79.07 / 14.99 / 18.19      | 18.19 s |             6.93 s |
| 模块增量构建与原进程装载  | 3.98 / 4.10 / 3.99         |  3.99 s |             3.99 s |

上述构建入口耗时包含包装器、Cargo 和链接，不是纯 rustc 时间。79.07 秒样本中构建入口占 67.70 秒，其长尾原因未定位。候选先测、对照后测，各自的原生依赖图均已预热，未进行随机交替配对，不能用这一组小样本承诺稳定加速比例。对照日志每次仅重编译 diff 适配器和薄 App Server，候选仅重编译适配器与动态模块；完整宿主首次准备和模块首次准备不计入热编辑样本。没有清理共享 Cargo 缓存或改变系统安全设置。

另通过真实 `watchAppServer` 路径分别保存一次输入上限修改和一次 `zero_based_line_index` 函数体修改，从落盘到原 stdio 进程返回新规则／新行号分别为 5.02 秒和 6.08 秒，PID 各自保持不变，宿主未重建或重启。它们是单次功能验收，不能充当稳定延迟上限；也不是 Electron 窗口的完整交互测量。第一轮 watcher 验收失败后定位到 Windows Python 启动器继承正在读取的 stdin 管道而阻塞；后台构建关闭 stdin 后上述两个场景通过，首次失败日志保留。

模块路径实际触发了 rustc 的 E0382 借用检查错误，确认发布指针不变且上一最新规则仍可调用。原生 DLL 回归覆盖并发旧调用跨越替换、ABI 不匹配、校验和损坏、非法／过大／缺失清单和 panic 边界；领域适配器回归核对 JSON ABI 的返回结果与错误。试验常量、函数体和错误源码均已恢复，正常模块及宿主恢复构建通过。此次没有冷构建、RSS、发布构建、其他系统或完整 Electron 窗口的性能结论。

原始计时、构建日志、stdio 日志、PID 和源文件摘要在 `.build/build-health/rust-live-20261021/`，主记录为 `results.json`、`watcher-result.json` 与 `function-watcher-result.json`。复现实验脚本为 `.build/ash-build-eval.py`、`.build/ash-build-watch-eval.mjs` 和 `.build/ash-build-function-watch-eval.mjs`；运行前应使用新的输出目录，避免覆盖本轮证据。

Windows 本机验证通过：`just verify ash-dev-build --lib` 与 `just verify ash-app-server-diff-live --lib` 共执行 4 项 Rust 回归，并完成各自 check／warnings；正常 `scripts/cargo.py build --locked -p ash-app-server --bin ash-app-server --profile dev-small --features rust-live --target x86_64-pc-windows-msvc` 构建通过，`just rust-warnings ash-app-server --profile dev-small --features rust-live --target x86_64-pc-windows-msvc` 全目标检查通过。`node --test build/desktop/appServer.test.ts` 的 26 项回归、`python -B -m unittest build.desktop.test_live build.lib.test_package_binaries build.desktop.test_develop` 的 23 项回归通过；`just test-python scripts` 运行 202 项、跳过 7 项，通过。构建工具 TypeScript 143 文件检查、`just dependencies`（230 个 workspace 成员、85 项已审核多版本）、改动文件格式和 `git diff --check` 均通过；未执行 Bazel 构建。最终源码摘要、二进制摘要和实际重编译单元另存 `validation.json`。

#### 2026-10-21：Windows x64 标量叶函数编译原型

在上述模块原型之后，增加 `zero_based_line_index(usize) -> usize` 的受限函数路径。此处对照为当前实现的完整模块构建，两边均使用同一个运行中的 stdio App Server；不与上一节的重建／重启宿主结果拼接比较。代码基于 `937af130ec21b2c9a213250ce165eee722c078f2` 加本次工作区修改；Windows x64、i5-12600KF、rustc 1.98.0、LLD、静态 CRT 和 `dev-small` 配置保持一致。函数 crate 复制 diff 包的 `opt-level = "s"` 和 `codegen-units = 256`，没有通过关闭检查或降低优化来制造差异。

两条路径预热后，交替三组“函数、模块”保存。每次修改同一函数的 `saturating_sub` 参数为新值，通过九行 diff 的实际行号验证效果，而非仅检查发布日志。顺序固定，未随机化；测量期间无其他 Rust 构建，未清理共享缓存，正常缓存预算维护发生在预热之前。记录从源码写入到实际 RPC 返回新结果的时间，包含 Python 入口、工具准备、Cargo 和装载：

| 当前路径               | 三次秒数           | 中位数 |
| ---------------------- | ------------------ | -----: |
| 提取并单独编译叶函数   | 2.93 / 2.87 / 2.79 | 2.87 s |
| 增量构建完整 diff 模块 | 3.99 / 3.97 / 4.11 | 3.99 s |

函数路径的 Cargo 日志只重编译 `ash-live-function`，完整模块的 `current.json` 字节保持不变；模块路径实际重编译 diff 适配器及其 cdylib。两边始终使用 PID 32500。单独通过实际 `watchAppServer` 保存一次函数体修改，落盘到新结果为 3.71 秒，PID 32052 保持不变；该单次数据包含 watcher 防抖，不能当作稳定上限。没有测量完整 Electron 窗口、RSS、冷构建、其他系统或通用 Rust 函数的性能。

真实边界验证同时覆盖：函数内类型错误 E0308 不改变函数或模块指针，上一函数仍可调用；函数运行时除零 panic 被 DLL 捕获，整份 diff 回到当前完整模块的原生投影；加入局部绑定后选取完整模块构建。所有受控源码均恢复，并重新发布原始模块。原始样本、逐次构建日志、服务日志、脚本及摘要在 `.build/build-health/rust-functions-final-20261021/`，主记录为 `results.json`、`function-watcher-result.json` 与 `validation.json`；早期测量另保留于 `.build/build-health/rust-functions-20261021/`。

本轮 Windows 验证：`just verify ash-dev-build --lib --features compiler`、`just verify ash-app-server-diff --lib`、`just verify ash-app-server-diff-live --lib` 合计 10 项 Rust 回归，并完成各包 check／warnings；正常 App Server 构建及其 `dev-small`／`rust-live` 全目标 warnings 检查通过。watcher 26 项、Python 构建 24 项、脚本 202 项（7 项跳过）通过；构建工具 TypeScript 143 文件、依赖检查、Ruff、改动文件格式与 `git diff --check` 通过。Bazel 仅同步了源资源及编译器 feature 声明，未运行其构建。当前函数选择器仍不是语义数据库；一般 Rust 的宏展开、单态化、依赖／布局失效和常驻 JIT 留在根 `TODO.md`。

#### 2026-10-21：未修改 RA 接入常驻函数构建与热更新

`ash-build` 已通过独立 JSON 进程接入未修改的 `ra_ap_* = 0.0.358`。常驻 watcher 会话按当前修订查询函数、类型、原生标量布局、调用解析和 MIR，再由 Cargo/rustc 编译已注册的 `zero_based_line_index(usize) -> usize`。运行中的 diff 请求按既有 C ABI 选择新函数 DLL。工具链、优化、LLD、静态 CRT 和正确性检查均保留；未增加 Cranelift 后端或修改上游 RA。协议、准入、失效及退出规则见 [Rust 分析桥接](rust-analysis.md#ash-build-构建会话)。

在同一台 Windows x64 i5-12600KF、Rust 1.98.0、`dev-small` 上，对同一函数的减量参数逐次换新值，通过真实 60 行 stdio diff 的所有行号验证行为。五轮轮换函数／模块顺序，后面三轮加入正常宿主重建与重启；所有路径均先预热，正常重启复用同一个已初始化的 `ASH_HOME`。计时从落盘前到新 RPC 结果返回，未计入独立准备，未触碰共享缓存。函数和模块路径始终使用同一 PID 33664，函数路径始终复用编译器 PID 9868；函数分析修订从 2 连续增加到 6，报告源文件摘要逐次与磁盘一致。

| 路径                          | Cargo 编译／链接中位数 | 落盘至新 RPC 结果的全部样本        | 全流程中位数 |
| ----------------------------- | ---------------------: | ---------------------------------- | -----------: |
| 正常宿主重建与 stdio 重启     |                 5.28 s | 18.33 / 15.92 / 18.08 s            |      18.08 s |
| 完整 diff 模块热更新          |                 1.53 s | 4.18 / 4.14 / 4.42 / 4.33 / 4.17 s |       4.18 s |
| RA 准入后单独编译函数并热更新 |                 0.27 s | 1.20 / 1.00 / 1.09 / 1.05 / 1.20 s |       1.09 s |

Cargo 列取对应日志的 `Finished` 时间：普通路径实际重编译 diff 和薄宿主，模块路径重编译 diff 和 cdylib，函数路径只重编译生成的 `ash-live-function`。它们的输入范围不同，不是更换 rustc 后端的对照。普通构建入口（含包装器）中位数为 7.03 秒；函数分析请求中位数为 7.10 毫秒，完整函数路径仍需约 1.09 秒。各阶段分别取中位数，不能直接相加。全流程相对模块约为 3.8 倍、相对重建／重启约为 16.6 倍；后一个差异包含免重启的收益，不全部来自编译。接入前独立三对基线为函数 2.90 秒、模块 4.51 秒，先后测量，仅用于解释常驻工具减少启动成本，不作为随机受控因果实验。

另从真实 `watchAppServer` 验证连续四次保存：首次 22.54 秒，之后 2.02 / 1.35 / 1.42 秒，预热后中位数 1.42 秒。包含 250 毫秒防抖和 RPC 轮询，四次均未重建／重启宿主，只启动一次分析会话；PID 32608。这个场景使用 stdio 宿主及实际文件 watcher，没有启动 Electron 窗口。

主配对测量后又关闭了 Cargo 子进程继承的 stdin，避免它与常驻服务竞争构建协议管道。最终代码重新通过上述 Rust 验证，并执行三次独立的真实函数更新：1.61 / 1.23 / 1.39 秒，中位数 1.39 秒，同一后端进程返回新结果；记录为 `.build/build-health/rust-bridge-finalcheck-20261021/`。此复核没有同时重测模块和宿主，不能把差异归因为 stdin 改动或混入主配对样本。当前观察应理解为预热后的函数路径约 1.1～1.4 秒，不能承诺每次固定 1.09 秒。

新建分析会话并不便宜：匹配组的工具／工作区准备为 6.08 秒，首次函数请求 16.02 秒（其中分析 13.95 秒），合计约 22.10 秒。预热后的 RA `WorkingSet64` 瞬时约 1.98 GiB、私有提交约 2.02 GiB；这是单独 RA 进程的观测，不是进程树或峰值 RSS。此版本适合作为可选编译实验，不能据此认定它能减少整个应用的内存。首次完整宿主准备、下载和冷构建未纳入性能结论。`just bench-build` 在本机明确拒绝运行，因为 `/usr/bin/time` RSS 入口只支持 macOS／Linux；保留拒绝日志，没有伪造包级 clean／unchanged／touch 或 RSS 样本。

实际故障验收确认：类型错误保留模块和函数的两个指针；除零 panic 回到当前完整模块的原生投影；局部绑定回退模块构建；主动终止 RA 后本次走 Cargo 模块，下一次重新加载桥接并恢复函数路径；EOF 退出编译会话及 RA 子进程。受控源码均恢复为原 SHA-256 `8e3f03bf1f7a6d5686b535087f913a0202c660264a1757ebc15219acb08379c4`，原始模块和正常宿主恢复构建通过。

原始匹配样本、Cargo／分析／服务日志、逐次报告和脚本在 `.build/build-health/rust-bridge-matched-20261021/`；此前使用每次独立用户目录的对照保留在 `.build/build-health/rust-bridge-integrated-20261021/`，其 `watcher-results.json` 保存上述连续保存场景。接入前基线为 `.build/build-health/rust-bridge-before-20261021/`。不同组没有混合计算中位数，首次加载及全部长尾保留。正常回归为 `just verify ash-dev-build --lib --features compiler` 的 6 项测试及 check／全目标 warnings、30 项 Node 构建／watcher 回归、29 项 Python 构建相关回归、202 项脚本测试（7 项跳过）、145 文件 TypeScript 检查及改动文件格式检查。未执行其他操作系统、Bazel、发布或完整 Electron 交互性能验证。

本地 ra-jit 参考固定在干净检出 `49bdeab6b9c6b23bf2f4b9734da3f046b6fe6092`，没有修改它。其编译器将自有 `hir-ty-codegen` 挂入 vendored RA 的 MIR 模块，包含完整 codegen、实例／依赖失效和可执行文件补丁；我们的桥接暂只消费分析结果并保留 rustc。上游 [公开基准](https://github.com/indexable-inc/ra-jit/blob/49bdeab6b9c6b23bf2f4b9734da3f046b6fe6092/docs/benchmarks.md) 中，单函数修改为 48～325 毫秒，但使用 EPYC／Linux、Rust 1.99 和其他项目，不能把其倍数直接套给 Ash。[真实 den 应用记录](https://github.com/indexable-inc/ra-jit/blob/49bdeab6b9c6b23bf2f4b9734da3f046b6fe6092/docs/live.md#in-den) 则将保存到补丁的 1.0～1.5 秒与补丁应用的 0.4～0.6 毫秒分开，说明“应用补丁耗时”不能当作完整编辑循环。

该版本的 [Windows 平台说明](https://github.com/indexable-inc/ra-jit/blob/49bdeab6b9c6b23bf2f4b9734da3f046b6fe6092/docs/platforms.md#windows-x86-64-msvc) 已有 COFF 和 PE 文件补丁，`cargo ra-jit` 在 Windows 仍交回 Cargo，运行中热修改使用 macOS Mach API。本机也只有 Rust 1.98／stable，没有为了对照改动 Ash 工具链或安装 1.99，因此未声称完成 Windows 上与 ra-jit 同项目的对跑。若继续追求几十毫秒，需要验证独立的 MIR→Cranelift、实例／符号桥接、依赖／布局失效以及 Windows 代码发布边界；当前约 7 毫秒的分析查询说明分析不是预热后的主要耗时，但不能推导完整 JIT 的速度上限。

#### 2026-10-21：公开 RA 语义、自有 MIR 与 Cranelift 百毫秒热更新

在同一 Windows x64 i5-12600KF、Rust 1.98.0 和检出上，接通未修改 `ra_ap_* = 0.0.358` 的公开语义 API → 自有标量控制流 MIR → Cranelift 0.135.1 → 可执行映射。RA 的 MIR `Operand.kind` 为私有字段，没有把 debug 文本当 IR；完整上游 MIR 导出仍有接口缺口。局部绑定、分支、循环、整数转换、短路逻辑和同文件直接调用已进入普通标量函数路径，具体范围见 [标量 MIR 边界](rust-analysis.md#标量-mir-与本机代码边界)。宿主不链接 RA 或 Cranelift。

每次先对精确源函数图执行 `rustc --emit=metadata`，再做独立代码生成；发布前重查磁盘快照。Cranelift 使用无优化快速生成，Rustc 对照仍继承 `dev-small` 中 diff 包的 `opt-level = "s"`、256 CGU 和既有链接设置。两者是开发工作流比较，包含消除 Cargo／系统链接的收益，不能当作同优化等级的编译器后端对跑，也没有运行时等速结论。没有跳过 rustc 检查、清理共享缓存、关闭系统安全设置或替换工具链。

预热后六轮交替 Rustc／Cranelift 的先后顺序，逐次修改同一行号函数的减量参数；每次通过真实 60 行 stdio diff 的全部行号确认生效。始终使用 App Server PID 8604、编译器 PID 34224，模块指针不变，函数镜像在 Rustc DLL 与 Cranelift 代码间互换；每次核对分析修订、磁盘源摘要和镜像 SHA-256。随后在函数体中加入局部变量、`while` 和一个同文件 helper 调用，完整建立一次基线，再测五次函数更新。采样期间没有并行 Rust 构建。

| 路径                                | 落盘到新 RPC 的全部样本（毫秒）        |  中位数 |
| ----------------------------------- | -------------------------------------- | ------: |
| Rustc 提取叶函数、Cargo 链接        | 1069 / 1107 / 1926 / 997 / 1038 / 1013 | 1054 ms |
| Cranelift 标量叶函数                | 112 / 136 / 171 / 153 / 139 / 132      |  137 ms |
| Cranelift 局部变量、循环、helper 图 | 164 / 140 / 132 / 138 / 148            |  140 ms |

此匹配组的叶函数完整循环约快 7.7 倍；Rustc 的 1926 毫秒长尾保留。Cranelift 叶函数的分析、rustc 校验、代码生成、发布中位数分别约 12.55／78.72／3.13／14.84 毫秒；普通标量函数分别约 14.14／69.68／2.63／14.68 毫秒。各阶段分别取中位数，不直接相加。普通标量函数组没有匹配的单函数 Rustc 提取基线，不能沿用叶函数倍数。此前正常宿主重建／重启的 18.08 秒属于另一组历史数据，本轮没有重测，不能拼成新的端到端加速倍数。

真实 `watchAppServer` 路径保持现有 250 毫秒防抖。首轮暴露目录查询顺带执行完整协议准备、引出协议源文件通知并排队重建的问题，后续保存因此退回 4～5 秒；失败记录完整保留在 `.build/build-health/rust-cranelift-watcher-20261021/` 和 `rust-cranelift-watch-diagnostic-20261021/`。将 `--source-directories` 改为只查询 Cargo 图，协议准备仍由原有准备／契约保存入口负责。修复后在新目录重测相同的普通函数场景：首次 32.24 秒，后续 434／405／376／427／409 毫秒，中位数 **409 毫秒**。六次均为函数发布，只启动一个分析会话，没有模块发布、宿主重建或重启，PID 34732 不变。这是实际文件 watcher + stdio 宿主，未启动 Electron 窗口。

毫秒级结果只适用于预热后的受支持标量图。直接配对组新建工具／工作区会话为 6.33 秒，首次函数分析／构建请求为 26.32 秒，合计约 32.65 秒；完整模块发布后的下一次分析请求也为 28.38 秒。首次加载、冷构建和内存问题没有被 Cranelift 消除。本轮没有重新采集 RSS／冷构建；Windows `bench-build` 不支持 `/usr/bin/time` RSS 的既有边界继续适用。

独立小工作区将含多次循环、continue／break、局部遮蔽、短路逻辑、窄整数与有符号转换、嵌套调用及求值顺序的普通函数图交给真实 RA 进程，通过 CLI 生成／执行 Cranelift 代码，五组输入逐项与正常 rustc 可执行文件输出一致。最初探针误用 LF 字符串偏移选择 CRLF 落盘文件中的函数，按实际字节偏移修正后通过；没有把这一探针错误归因于 ABI。原始脚本、rustc 对照和 IR 位于 `.build/build-health/rust-cranelift-source-20261021/`。

故障验收通过：不可变局部重赋值被 rustc E0384 拒绝，模块／函数指针均不变；本机除零返回失败状态，整份 diff 回到完整模块投影；修改 helper 本体使上下文失效并重建模块；不支持的数组／索引走 Cargo。镜像回归还覆盖旧映射保持可调用、错误目标／入口、校验和和损坏清单拒绝。所有临时函数体和 helper 已恢复为原 SHA-256 `8e3f03bf1f7a6d5686b535087f913a0202c660264a1757ebc15219acb08379c4`，原始模块恢复构建通过。

直接配对证据为 `.build/build-health/rust-cranelift-matched-20261021/results.json`、逐次响应、worker／服务日志及 `probe.py`；最终 watcher 证据为 `.build/build-health/rust-cranelift-watcher-final-20261021/watcher-results.json`、日志和 `watcher-probe.mjs`。本机通过 `just verify ash-rust-build-ir --profile ci-test --lib`、`just verify ash-rust-analysis --profile ci-test`、`just verify ash-dev-build --profile ci-test --features compiler --lib` 和 `just verify ash-app-server-diff-live --profile ci-test --lib`，合计 21 项 Rust 测试及对应 check／warnings；无 compiler feature 的 runtime warnings 也通过。协议工具 17 项、Node 构建／watcher 30 项、仓库脚本 202 项（7 跳过）通过；依赖检查为 232 成员／89 项已审核多版本。未运行 Bazel、其他系统或完整 Electron 交互性能验证。

本地 ra-jit 仍是未修改的 `49bdeab6b9c6b23bf2f4b9734da3f046b6fe6092`。我们的 137～140 毫秒受控标量编辑已经处于其公开单函数 48～325 毫秒的量级，但项目、硬件、平台、优化与能力覆盖不同，不能据此宣称追平或超过。ra-jit 覆盖泛型实例、跨 crate 依赖和可执行文件补丁；Ash 当前只热替换一个明确注册的 C ABI 入口，helper 本体仍保守重建，无非标量对象、drop、一般单态化和跨文件失效。下一阶段瓶颈先是 rustc 校验与首次语义加载，能力缺口仍需逐项补齐。

#### 2026-10-21：同 crate 跨文件依赖失效与真实业务函数

继续使用未修改的 RA 0.0.358、Rust 1.98.0、Cranelift 0.135.1 和同一 Windows x64 主机。标量 IR 升至 2，记录函数／常量／模块声明的准确源码、library 根与检查模式；支持同 crate 跨文件调用、别名、模块同名函数、字面量标量常量及 unsigned `div_ceil`。分析前批量覆盖源码，图摘要按源文件失效；共享依赖更新可原子替换多个入口，完全无关的源文件变化可直接复用代码。具体协议与限制见 [分析桥接](rust-analysis.md#多入口依赖失效与执行验证)。

模块语义需要保留原 Cargo owner 的检查上下文：新图执行 `cargo check --locked --offline --package <owner> --lib --profile dev-small`，没有用扁平化函数文本冒充原 crate。编译器核对分析的 library 目标、全部依赖文本、构建配置及发布前的磁盘快照。条件编译暂保守退回 Cargo，`#[cfg(test)]` 测试模块除外；尚未绑定完整 artifact feature／cfg 配置。源文件或配置集合变化会重载 RA。机器码与 MIR 均按摘要不可变保存，多个入口共用一个发布指针；原 owner 检查失败时整组旧入口继续可调用。

真实业务验证选用 `ash-utils-string` 的既有 `approx_bytes_for_tokens` 与 `approx_tokens_from_byte_count`，修改两者共享的 `APPROX_BYTES_PER_TOKEN`，使用含 0、最大 usize 和临界值的 12 个输入，共 24 个结果，逐项比较正常 Cargo 消费者、JIT 和独立整数运算预期。两个函数来自同一实际源文件；跨文件调用另由下方 App Server 和多模块 fixture 验证。JIT 在 `ash-build --serve-functions` 标量宿主执行这些真实函数，没有自动替换 App Server 所有 token 预算调用。

对照的 Cargo 消费者直接依赖实际 `ash-utils-string`，复制根 lockfile 并核对外部依赖版本，使用相同工具链、target 和 `dev-small` 参数。每个 backend 在每轮计时前都先回到原常量 4 并预热，再分别执行相同的 5／6／7 修改；三轮交替先后顺序，测量时没有其他 Rust 构建。每次验证两个图均失效、MIR／机器码摘要及快照与落盘源码一致。

| 路径                       | 保存到 24 个新结果的全部样本 |  中位数 |
| -------------------------- | ---------------------------- | ------: |
| Cargo 编译并启动正常消费者 | 1848 / 1681 / 1733 ms        | 1733 ms |
| 常驻 Cranelift 标量宿主    | 854 / 894 / 843 ms           |  854 ms |

这组完整循环约快 2.03 倍，但 **Cargo 纯构建中位数 844 ms，JIT build 请求中位数 847 ms，编译时间基本持平**。完整循环的收益主要来自避免正常消费者进程启动，不是 Cranelift 后端本身快了两倍。JIT 的分析、Cargo check、代码生成与镜像阶段中位数分别为 9.18／828.74／4.46 ms；保留的 Cargo 检查支配本轮成本。首次图构建 7.65 秒，其中分析 6.78 秒，不属于热更新样本。修复 profile 优先级、配置守卫及 Windows 路径后的该组三轮为最终确认；此前独立六轮为 Cargo 1668 ms／JIT 854 ms，没有合并两组样本或择优删除长尾。

App Server 验证将既有 `zero_based_line_index` 本体暂移到另一个源文件的 `pub(super)` helper，保持原业务行为，随后只编辑该 helper。预热后五次保存到真实 60 行 stdio diff RPC 的全部新行号为 1096／1096／1072／1088／1085 ms，中位数 **1088 ms**；原 App Server PID 4988、编译器 PID 19788 不变，完整模块指针不变，图含两个函数且 helper 引用都在注册图内。分析、owner check、代码生成、发布阶段中位数为 7.59／1041.27／1.45／10.11 ms。随后同宿主五次完整模块更新为 2740／3146／2787／2523／2730 ms，中位数 **2740 ms**。两组按阶段顺序测量，没有交替配对，不据此给出精确加速倍数；本轮也没有重新测 Electron watcher 的 250 ms 防抖。

此场景工具准备 6.64 秒，首次分析／更新请求 15.39 秒，其中分析 14.26 秒。首次 owner check 的未预热失败探测曾耗 36.21 秒，单独保留在 `rust-cross-file-appserver-final-20261021`，不放入预热样本。最初的 Windows 快照反斜杠／语义图正斜杠不一致导致错误退回模块，修复后增加真实快照路径回归。另一探针因默认 GBK 读取包含 UTF-8 的 baseline 失败，显式指定编码后重新完整验收；失败目录未删除。

故障与失效验证通过：跨文件 helper 的 E0384 保留模块和函数指针，旧 RPC 结果不变；恢复合法 helper 后可继续更新；添加注册图外的第二个真实原生调用者后，helper 修改转为完整模块发布。多模块双入口 fixture 验证共享 helper／跨文件常量同时使两个入口失效，无关模块修改复用两份代码（5.54 ms），配置变化重建全部入口，条件导入被拒绝而旧入口保留，EOF 结束全部子进程。fixture 的小图 warm 更新约 138～140 ms，只说明桥接链路可达到该量级，不能代替真实业务包的 Cargo check 成本。

全部业务实验源码已恢复：diff SHA-256 为 `8e3f03bf1f7a6d5686b535087f913a0202c660264a1757ebc15219acb08379c4`，token 源码为 `c8e813907f1a71e720ca2e97668a13af0e2c7b0a6cd2275c5caa65090e5e6144`；临时跨文件 helper 已移除，原始模块和正常业务消费者恢复构建通过。最终业务证据在 `.build/build-health/rust-cross-file-business-final3-20261021/`，此前六轮在 `rust-cross-file-business-complete-20261021/`；App Server 完整证据在 `rust-cross-file-appserver-complete-20261021/`，多模块失效证据在 `rust-cross-file-session-complete-20261021/`，各目录包含脚本、结果、日志及相关 MIR／清单。

验证通过 `just verify ash-rust-build-ir --profile ci-test --lib`（4 项）、`just verify ash-rust-analysis --profile ci-test`（6 项）、`just verify ash-dev-build --profile ci-test --features compiler --lib`（16 项）、`just verify ash-utils-string --profile ci-test --lib`（12 项），包含相应 check／warnings；不启用 compiler 的 `ash-dev-build` runtime warnings 也通过。`just dependencies` 为 232 成员／89 项已审核多版本，`just test-python scripts` 为 202 项、7 跳过。Rust 与文档定向格式及 `git diff --check` 通过。未重新测 RSS、其他系统、Bazel 或完整 Electron UI。

当前交付扩大到同 crate 的闭合标量图和注册入口依赖更新。跨 crate、非标量对象、drop、单态化、完整 cfg 配置及一般业务函数自动插桩仍未实现。继续优化应先解决原 owner 检查和首次语义加载成本，不能为取得几十毫秒而直接省略 rustc 正确性检查。

#### 2026-10-21：复用 Cargo 检查上下文的百毫秒业务热更新

沿用同一 Windows x64、Rust 1.98.0、未修改 RA 0.0.358、Cranelift 和 `dev-small`，优化原 owner 检查的调度成本。诊断中交替修改真实 `ash-utils-string` 共享常量，Cargo 检查为 912／856／802 ms；从 Cargo 捕获的原始完整 crate rustc 命令为 84／100／88 ms。两者都检查原模块树和外部依赖，后者仅把 metadata／incremental 输出改到私有目录。此诊断不包含代码生成或业务执行，也没有将其冒充完整热更新时间。

实现通过 Cargo 的 `RUSTC_WRAPPER` 记录成功 library 检查的真实参数及环境差异。后续依旧启动 rustc 检查完整原 crate，保留 extern／cfg／lint／profile，只复用 Cargo 已确定的上下文，避免每次重新解析、调度整个工作区。没有跳过类型／借用检查，没有用提取函数检查替代业务 crate，也没有修改 RA、工具链或正常开发 profile。复用只在当前会话有效，输出／incremental 不写回 Cargo 缓存。

复用范围先限定为无 owner build script、仅依赖 registry 的包。配置、环境、工具链安装和依赖产物均有失效守卫，registry 包完整文件集合及 build-script 产物也按内容核对；检查前后验证，同一请求的前置票据只复用一次，最多四线程并行摘要。符号链接、路径／Git 依赖、owner build script、外部跟踪输入或预算超限继续走 Cargo；Cargo 重编依赖时拒绝用旧 RA 上下文发布。边界和预算见 [完整 crate 检查](rust-analysis.md#完整-crate-检查与-cargo-上下文复用)。本轮没有通过降低正确性要求换取速度。

真实业务仍为 `approx_bytes_for_tokens` 与 `approx_tokens_from_byte_count`。最后复核使用同一常驻编译器 PID 37064、同一 RA 会话、target、依赖和 profile，三轮交替两种检查策略；每一策略先回到原常量 4 并预热，再修改相同的 5／6／7，计时直到 12 个边界输入的全部 24 个新结果返回。两组均包含依赖守卫、完整 crate 检查、图失效、代码生成、原子发布与调用，不包含工具准备、RA 首次加载或消费者进程启动。另用锁文件版本一致的正常 Cargo 业务消费者逐项核对 24 个结果，全部一致。

| 同链路检查策略                     | 保存到全部新结果的样本 |  中位数 |
| ---------------------------------- | ---------------------- | ------: |
| 强制 Cargo owner 检查              | 1140 / 1044 / 1094 ms  | 1094 ms |
| 复用 Cargo 上下文，完整 rustc 检查 | 337 / 332 / 318 ms     |  332 ms |

该匹配组完整循环约快 3.3 倍，已达到数百毫秒；不是小于 100 ms。复用路径前置分析／依赖核对、完整检查及后置守卫、代码生成／镜像阶段中位数分别为 121.26／189.92／5.96 ms，各阶段中位数不直接相加。899.83 → 189.92 ms 的检查阶段变化包含消除 Cargo 调度的收益，没有将其解释成 rustc 类型检查器本身快了五倍。强制 Cargo 对照也包含新增守卫，因此不能将该组 1094 ms 直接当作上一节约 847 ms 的旧构建请求。此前独立六轮相同并行守卫实现为 1111 → 327 ms；补齐安装身份守卫前的三轮为 1021 → 254 ms，并完成两种故障验证。各组完整保留，不合并或择优删除长尾；更早的串行／重复核对实现为 1299 → 542 ms，显示守卫自身也需优化。

最后复核的首次 build 为 6.99 秒（其中分析 6.18 秒）；首次真正捕获检查命令的 owner 编辑为 917 ms。Cargo 已 fresh 时不会伪造一份命令，会继续用 Cargo，直到实际 owner 检查发生。另三轮的故障场景中，修改 manifest 后重新加载／检查为 7.54 秒，明确返回 `check_backend: cargo` 并使两个入口重编。这些冷成本均不计入预热样本。

故障验证包括：目标函数不可变局部重赋值报 E0384；未进入标量图的 `location.rs` 中加入错误返回类型报 E0308，两者均保留整个发布指针和两个旧入口；配置变化转回 Cargo；单元回归在前置票据形成后改变依赖内容，确认后置守卫拒绝结果；还验证等长文件内容变化、新增文件、缺失配置新建、工具链安装变化和输出隔离。新检查没有因源码图命中缓存而略过完整 crate 检查。

业务测量仍在标量执行宿主中，没有自动替换 App Server 的 token 预算调用。App Server 包含路径依赖，因此本轮不宣称其跨文件更新达到该速度；单独复核运行中 diff 更新、错误保留和图外调用者模块回退，不能拿该复核的一次采样作为新性能基准。首次复核因依赖实际重编而保守退回模块，保存了这次结果；预热后完整复核通过，始终为同一 App Server／编译器 PID。实际修改过的业务源文件和 manifest 均恢复原字节；正常 owner 检查恢复通过。

验证通过 `just verify ash-dev-build --profile ci-test --features compiler --lib`（19 项）、`just verify ash-utils-string --profile ci-test --lib`（12 项）及其 check／warnings；无 compiler feature 的 runtime warnings 也通过。正常 `dev-small` 编译器构建通过；`just dependencies` 为 232 成员／89 项已审核多版本，`just test-python scripts` 为 202 项、7 跳过。Rust／文档定向格式和 `git diff --check` 通过。

证据位于 `.build/build-health/rust-owner-check-diagnostic-20261021/`、`rust-owner-check-business-20261021/`（串行守卫六轮）、`rust-owner-check-business-parallel-20261021/`（并行六轮）、`rust-owner-check-business-final-20261021/`（三轮及故障验证）、`rust-owner-check-business-confirm-20261021/`（最终三轮及正常 Cargo oracle）和 `rust-owner-check-appserver-final-20261021/`，包含脚本、每次响应、完整检查日志、MIR 和镜像清单。Windows 既有基准入口依赖 `/usr/bin/time`，本轮使用真实编辑循环分阶段计时，没有重测 RSS、冷构建或清理共享缓存，也未验证其他平台或完整 Electron UI。

#### 2026-10-21：路径依赖检查复用与 App Server 真实热更新

将上述完整 crate 检查上下文复用扩展到 App Server 的真实路径／Git 依赖图，仍使用 Windows x64、Rust 1.98.0、未修改的 RA 0.0.358、Cranelift 和原 `dev-small`。首次成功 Cargo 检查建立上下文；后续每次启动原完整 library 的 rustc 检查，保留原 extern／cfg／lint／profile，检查前后都读取依赖内容。路径／Git 包跟踪完整文件集合，registry 读取 rustc dep-info 的实际源码闭包；依赖产物、manifest／锁文件、build-script 声明的外部输入及生成目录、native search 目录都参与守卫。实际链路跟踪约 3999 个路径（含缺失配置），每次读取约 357.1 MiB，预算为 16384 个依赖路径／512 MiB。边界见 [完整 crate 检查](rust-analysis.md#完整-crate-检查与-cargo-上下文复用)。

诊断发现排序后按连续片分给线程，会把大产物集中在一个线程；改为最多四线程交错处理元数据和内容，并为每个线程复用 256 KiB 缓冲区，减少 Windows 上反复提交大块内存的成本。没有缓存摘要或改成仅核对 mtime，依赖仍在检查前后完整读取。另修复两处实际链路问题：消费排队批次时取消已被消费保存对应的剩余 timer；Windows 的访问时间通知按文件身份、长度、mtime／ctime 去重，rename／删除／读取失败继续交给构建。实机确认等长写入后恢复 mtime，状态变更时间仍变化；回归覆盖这种编辑，不把只读 RA 扫描误判成整后端源码修改。完整模块的镜像加载验证及函数基线复核均在原子发布前完成，避免 RPC 先看到新模块、随后才报告基线失败。

实际场景把 diff 的 `zero_based_line_index` 委托给独占的跨文件 helper，交替修改其减数，运行真正的 `watchAppServer → LiveBuilder → live.py --serve → ash-build → ash-rust-analysis → Cranelift → 运行中 App Server`。每次保存后轮询真实 `diff/compute`，直到全部 60 行结果符合新减数。保留原 250 ms debounce；计时从文件写入到全部 RPC 新结果，包含检查、代码生成及运行中替换，排除工具准备和首次加载。返回新结果后再等待该次发布完成，避免下一次编辑干扰前一次测量。

| 相同函数编辑、保存至全部 RPC 新结果 | 五次样本                            |  中位数 |
| ----------------------------------- | ----------------------------------- | ------: |
| 原 Cargo owner 检查                 | 1394 / 1394 / 1381 / 1370 / 1361 ms | 1381 ms |
| 路径依赖守卫＋原完整 rustc 检查     | 754 / 789 / 749 / 770 / 750 ms      |  754 ms |

这两组是同机、相同工具链／目标／profile／编辑内容的前后独立会话，约快 1.83 倍，耗时下降约 45.4%，已达到数百毫秒，尚未小于 100 ms。后组 App Server PID 38296、编译器 PID 42600、RA PID 36940 在预热样本中均不变，没有模块或整后端重建。候选每次仍执行约 714 MiB 的两遍依赖内容读取；典型单遍枚举约 10–13 ms，读取／摘要约 136–158 ms，完整检查连同两遍守卫约 454–497 ms，生成机器码约 1.3–1.5 ms。阶段范围用于定位，不直接相加中位数。另一组直接请求编译器并调用常驻真实 App Server 的实测为 501 / 472 / 472 / 481 / 531 ms，中位数 481 ms，包含全部 60 行 RPC 结果，排除 watcher 的 250 ms 等待；这是独立会话，不是从总数减去 debounce 得到的数值。

该组首次保存至 RPC 为 23.71 秒，包含准备及首次语义加载，不计入 warm 样本。真正依赖或协议构建输入改变时，必须重新交给 Cargo、发布完整模块并退休旧分析上下文；下一次语义加载仍有秒级成本。百毫秒结果只覆盖已预热的注册入口及同 crate 独占标量图，路径依赖自身修改不因此获得跨 crate 的 JIT 代码生成；owner build script、一般泛型／非标量／drop 和准确 artifact cfg 绑定仍在已有缺口内。

故障场景在真实常驻 App Server 中验证：helper 不可变局部重赋值报 E0384；路径依赖 `ash-diff` 中加入错误返回类型报 E0308；两者均保留模块／函数发布指针及旧 RPC 结果。恢复后可继续更新；合法路径依赖变化和协议包声明的 `../../.build/protocol/metadata.json` 变化转为完整模块发布，后续重新加载分析后恢复函数更新。实验源码和协议元数据按原字节恢复，临时 helper 删除，正常模块恢复构建通过。

Rust `just verify ash-dev-build --features compiler` 为 22 项并通过 check／全目标 warnings；不启用 compiler feature 的 runtime warnings 也通过。App Server watcher、LiveBuilder 和源码归属定向测试 39 项通过，build TypeScript 为 145 文件无错误；脚本测试 202 项、7 跳过。排队 timer 回归已确认去掉修复时失败。全量 `pnpm --dir build run test:prepared` 首次为 233 项、200 通过、6 失败、27 跳过，另观察到导出 SDK 的 示例编辑器类型错误、Windows Host watcher 多余失败通知、Electron 生命周期退出等待及符号链接 EPERM。已补 live builder fixture 和后端 Python 清单；当时的定向结果不表示全量通过；macOS 整套回归补验见下文，Windows 补验见后续 [Windows 构建工具全量复核](#2026-10-21windows-构建工具全量复核)。

2026-10-20 在当前 macOS 检出复核上述失败所属的四个文件：`node --test build/builtin/editorClients.test.ts build/desktop/host.test.ts build/desktop/launch/electron.test.ts build/testRunners.test.ts`，22 项全部通过，无失败或跳过，用时 15.94 秒。包括仓库外 示例编辑器SDK 类型检查、Host watch、两种 profile 的 Electron 启停和符号链接 fixture；Electron 使用受控 Node 进程替身，没有启动真实 Electron 窗口。该次未修改实现，也未重跑全量或 Windows；不能单独据此关闭验证缺口。日志为 `/tmp/ash-rust-todo-review-20261020.log`。

2026-10-21，在当前 macOS arm64 检出 `a66ebb32a` 加本轮修改上完成本机整套补验。`pnpm --dir build run test:prepared` 首跑为 236 项、214 通过、6 失败、16 跳过；最终为 220 通过、0 失败、16 跳过，用时 16.04 秒。修复包括：独立 TS 作者测试从 PATH 定位 npm，兼容 pnpm 自带的无 npm Node；恢复测试夹具补齐当前 view catalog；示例编辑器场景收集遵守 disconnected browser 与 connected editor 的实际目标；CSS 竞态 fixture 用轮询消除原生事件合并对断言的影响。

Host 的真实监听缺口也在本机复现：递归目录事件漏收文件内容写入，延迟到达的初始条目又可能造成空编译。现按原有源码／协议／本地化根预先注册文件监听，以自适应目录时间戳轮询发现增删；同一待编译批次只发布一次未就绪。现有 Host／Electron 回归覆盖生成输入、正常与失败保存、编译中排队、配置修改、缓存排除与进程回收，并补新增文件、修改、删除和失败编译实际读取无效源码的断言。`pnpm build` 正常 Desktop 构建通过；build 146 文件、Renderer 4446 文件、automation 2994 文件类型检查通过。这里只确认行为，不宣称监听性能收益。

最终日志及本轮 patch／构建摘要保存在 `.build/local-acceptance-20261021/validation.json`。16 项跳过涉及独立 示例编辑器原生开发宿主、Windows 特有行为、浏览器调试器 F5、Windows 进程及显式启用的产品取消场景，均不算通过；该次 macOS 结果不覆盖 Windows 与远端完整 CI；Windows 已在后续本机复核中补验。Electron launcher 的构建工具测试使用受控 Node 替身；另一次真实 Desktop 冷启动及进程重启通过，范围见 [语法会话](editor-architecture.md#语法会话与主题样式)。

最终 watcher 证据位于 `.build/build-health/rust-path-check-watcher-verified-20261021/`，基线在 `rust-path-check-watcher-baseline-20261021/`；包含全部样本、测量二进制摘要、PID、日志和脚本。早期 `candidate`、`final`、`buffered`、`confirm` 轮次保留了不均衡摘要开销、混入冷依赖重编、基线发布顺序及 Windows 访问通知误触发等失败，均未纳入上述 warm 对比；其中误触发的普通后端构建还遇到运行中扩展可执行文件的 Windows 占用，未停止用户的运行进程或删除该产物。`trace` 的中间实现为 1291 ms，未计作最终结果。直接调用与失效证据位于 `rust-path-check-appserver-20261021/` 和 `rust-path-check-appserver-final-20261021/`。没有清空共享缓存、修改 RA／工具链或降低正确性检查，也未验证其他平台、RSS、Bazel 或完整 Electron UI。

#### 2026-11-02：macOS App Server Subsecond 实验

在 Apple M2 Max、macOS 27.0.1、Rust 1.99.1、`dev-small` 和 `dx`／Subsecond 0.7.10 上，用 `8b54353751` 的隔离源码副本启动真实受管 App Server。实验通过 Ash daemon carrier 发送 `diff/compute`，从保存到 RPC 返回全部 60 行的预期新结果计时。Subsecond 使用 `dx` 文件监听。现有模块路径在保存后直接调用 `ash-build`，省去 Desktop watcher 的防抖。两组各自预热、顺序测量。现有 Cranelift 机器码装载器在本机 arm64 不可用，Windows 的函数热更新样本单独保留。

| 编辑            | 路径         | 保存到新 RPC 结果的样本（毫秒）         | 中位数 |
| --------------- | ------------ | --------------------------------------- | ------ |
| 叶函数行号减数  | Ash 完整模块 | 1383 / 1210 / 1248 / 1411 / 1363 / 1251 | 1307   |
| 叶函数行号减数  | Subsecond    | 932 / 946 / 972 / 973 / 947 / 974       | 959.5  |
| UTF-16 范围投影 | Ash 完整模块 | 1778 / 1242 / 1835                      | 1778   |
| UTF-16 范围投影 | Subsecond    | 966 / 924 / 1019                        | 966    |

成功样本中 Ash 模块宿主 PID 6212 和 Subsecond 宿主 PID 9308 分别保持不变。原 workspace 的首次保存报 `Missing rustc args for replay: 'ash_app_server_client_tests'`。缩小 workspace 图后，同包 lib/bin 遇到 E0460。成功配置将纯二进制入口独立出来，把 diff 声明为直接依赖，并关闭实验 profile 的符号剥离。进程内接收只在 `--managed` 入口启动。此前同一可执行文件派生的 `--ash-process-session-guard` 也注册到了 `dx`，后续补丁记录为成功，但主进程持续返回第一版补丁结果。仅注册主进程后，连续修改全部通过。

运行命令、失败日志、二进制摘要和 RPC 样本保存在 `.build/build-health/subsecond-spike/`。实验覆盖两种同步 diff 编辑。通用间接依赖与 async 执行中状态仍需独立验证。

同机使用 `pnpm dev:subsecond` 启动 Desktop 后，再通过同一 profile 的 daemon carrier 发起真实 `diff/compute` RPC。三次行号减数保存分别用时 3758、1508、1155 毫秒，60 行的索引全部符合各版预期，App Server PID 32246 和 Electron 进程均保留。故意写入类型错误时，热补丁和普通编译都报错，PID 32246 继续返回上一次补丁的全部结果。恢复源码后，正常发布预检并切换到新代次，PID 35372 返回全部基线结果，Electron 保持原进程。首次隔离构建约 191 秒。Desktop 实测和前述编译器对比采用不同入口，样本单独记录在 `.build/build-health/subsecond-rollout/`。

后续修正了可恢复的编译失败。Rust 确认是 adapter 源码错误时，watcher 保留现有补丁并继续监听。实机验证中，错误保存后仍由 PID 38588 返回上一版的全部 60 行结果。修复后约 1201 毫秒，同一个 PID 返回了新版的全部结果，Electron 也保持原进程。补丁装载错误、超时和其他文件修改仍走普通发布。结果保存在 `.build/build-health/subsecond-recovery/`。

#### 2026-11-02 Desktop 普通 Rust 发布复测

App Server 预检确认候选可完成初始化后，临时后端清理与真实 profile 的切换并行。预检失败的候选先清理，旧连接继续服务。发布指针按 100 毫秒间隔轮询，由代次和租约合并重复通知。

用同一组真实 Cargo 消息交替重建四个构建组的依赖记录。五次样本中位数从 2207 降至 1797 毫秒，两版产生的依赖记录逐项一致。Desktop smoke 验证 B 启动失败时 A 继续服务，C 预检成功后，一个留在 Renderer 的搜索 RPC 经 A 返回，再由 C 处理下一次搜索。另一个场景验证 Workbench 和 Agents 一起重连，保留编辑中的草稿。Subsecond 独立会话的退出复测用时 1234 毫秒，确认受管后端已停止。

在同一台 Apple Silicon Mac 上，以已连接的 Agents 窗口测试普通 watcher，顺序修改 diff 行号投影五次。每次都核对新 PID、运行目录、同一 Electron 实例和真实 RPC 的全部 60 行结果。对照已经包含依赖记录优化和 100 毫秒轮询，差异为预检清理与切换从串行改为并行。

| 实测阶段           | 串行清理样本（毫秒）                  | 并行清理样本（毫秒）                  | 中位数        |
| ------------------ | ------------------------------------- | ------------------------------------- | ------------- |
| 保存至新版 RPC     | 24124 / 22022 / 18655 / 22191 / 17642 | 17339 / 19262 / 17226 / 17036 / 17525 | 22022 → 17339 |
| 发布后的预检与重连 | 10037 / 9644 / 8091 / 10503 / 7982    | 6103 / 8360 / 7402 / 6268 / 7846      | 9644 → 7402   |

结果保存在 `.build/build-health/desktop-reload/`。普通发布仍包含 Rust 编译、运行目录生成和协议预检，测量样本与 Subsecond 进程内补丁分开。

#### 2026-11-02 Desktop 构建组缓存复测

Rust watcher 每次保存会生成不同的诊断文件路径。发布入口在计算 Cargo 缓存键前消费该路径，发布记录仍带有对应的构建 ID 和触发文件。Cargo 在不同 feature 组之间重新链接 build-script 路径时，只有元数据变化的脚本通过 SHA-256 内容校验后才可复用。回归验证了内容相同的替换可以复用，保留 mtime 但修改脚本内容会要求 Cargo 重新构建。

同一台 Apple Silicon Mac、同一 Agents profile 和前一轮相同的五次 diff 修改。首轮保存建立缓存，接下来四次每次只运行 App Server 所在的 Cargo 构建组，复用 voice host、LiveKit 和 realtime voice 产物。五次都验证新进程的运行目录及真实 RPC 的全部 60 行，Electron 实例保持不变。

| 实测阶段       | 本轮样本（毫秒）                      | 上轮至本轮中位数（毫秒） |
| -------------- | ------------------------------------- | ------------------------ |
| 保存至新版 RPC | 19108 / 16011 / 14188 / 14207 / 13947 | 17339 → 14207            |
| 构建与发布     | 11795 / 7213 / 6440 / 6957 / 7634     | 10469 → 7213             |

原始样本在 `.build/build-health/desktop-reload/aliases-results.jsonl`。

#### 2026-11-02 Desktop 重连与预检清理

上一轮从保存到新版 RPC 的中位数是 14207 毫秒。构建与发布占 7213 毫秒，发布后的切换占 6991 毫秒。切换中的候选预检为 2542 毫秒，从旧连接停止到 Renderer 开始重连为 4110 毫秒。后者同时等待真实 profile 的后端切换和临时预检进程退出。

现在真实 profile 切换完成就释放 Renderer 重连屏障。临时 profile 继续清理，同一轮发布仍保留候选租约，并在清理完毕后才处理下一次切换。

同机、同一 Agents profile、同一普通 watcher 连续保存五次 diff 修改。每次检查新后端 PID、运行代次及真实 RPC 全部 60 行结果，Electron 全程保留同一个实例。

| 阶段                 | 本轮样本（毫秒）                      | 上轮至本轮中位数（毫秒） |
| -------------------- | ------------------------------------- | ------------------------ |
| 旧连接停止至开始重连 | 1497 / 1386 / 1428 / 1206 / 1310      | 4110 → 1386              |
| 发布后的预检与重连   | 4682 / 4563 / 5440 / 4375 / 4487      | 6991 → 4563              |
| 保存至新版 RPC       | 17725 / 12627 / 12457 / 10706 / 10497 | 14207 → 12457            |

本轮构建与发布中位数为 6775 毫秒。原始记录保存在 `.build/build-health/desktop-reload/reconnect-results.jsonl`。

#### 2026-11-02 Desktop Cargo 构建阶段复测

对普通发布入口按阶段计时。两次热缓存 diff 保存的 Cargo 进程分别用时 3107、3006 毫秒，依赖记录用时 861、941 毫秒，打包发布用时 1112、1152 毫秒。单独对同类编辑记录 rustc 阶段时，最终二进制的原生链接用时 773、747 毫秒。诊断运行使用编译器包装器，阶段数字不与普通 watcher 的端到端样本混算。

近期编辑导致构建产物无法登记为可复用时，开发构建计划现在保留 Cargo 已发现的依赖。下次只复用 Cargo 标为 fresh 且文件身份未变化的依赖记录。实际编译照常进行，产物可复用性仍需要完整采集和验证。

同样的两次热缓存计时中，依赖记录降至 458、458 毫秒，Cargo 为 3041、2966 毫秒，打包发布为 1223、1079 毫秒。普通 Desktop watcher 共验证五次真实 Rust 保存，每次均匹配新版 App Server PID、发布代次和全部 60 行 RPC 结果，Electron 全程只启动一次。排除两次建立记录的保存，与上轮相同的后三次编辑相比，构建与发布的中位数从 5961 降至 5446 毫秒，保存至新版 RPC 从 10706 变为 10998 毫秒。这组三次热缓存样本没有测出端到端提速。原始分段和 RPC 样本分别保存在 `.build/build-health/build-phases/` 和 `.build/build-health/desktop-reload/discovery-results.jsonl`。

</details>

### 2026-10-21：Windows 构建工具全量复核

<details>
<summary>查看2026-10-21：Windows 构建工具全量复核记录</summary>

在当前 Windows 11 x64、build 22631 的普通权限进程中，以 `b2cbfdac794596616d6ed024085978b442dd5539` 加本轮修改验收，Node 为仓库固定的 `v24.21.0`。首先对原待办的四个文件复跑，22 项中 15 通过、5 失败、2 跳过，确认 SDK 导出、Host watcher、两种 Electron profile 和文件符号链接 fixture 均仍有失败。全量检查又暴露了 npm 定位、启动恢复 fixture 和 示例编辑器场景收集的旧接线问题。

SDK 导出现在按相对路径识别并复制声明文件，避免 Windows 路径分隔符造成 `marked.d.ts` 等依赖遗漏；仓库外 示例编辑器类型检查验证了完整导出链。独立 TS 作者安装测试从 pnpm 提供的原 Node 路径定位 npm，避免把 `node_modules/.bin` 中的 Node 硬链接当作完整安装目录。所有安装仍只使用离线本地归档。

Host watcher 合并同一待处理批次的失效通知，Windows 按文件身份、大小、mtime／ctime 排除重复读取通知。保留 mtime 的内容修改与上次编译完成的输入快照比较，必要时才绕过 TS7 的 mtime 增量门禁；回归同时验证普通修改不重编无变化的 preload，以及等长修改恢复 mtime 后仍产生新输出。Electron fixture 在 Windows 验证原进程退出，不等待不会执行的 POSIX 信号处理器，并由既有 `ProcessRun` 收尾；Windows 进程回收测试持有原生进程句柄，避免把复用后的 PID 算作残留。链接拒绝用例在 Windows 使用普通权限可创建的 junction，保留 Unix 文件符号链接覆盖。启动恢复 fixture 补齐当前查询接口，CI 收集断言改为当前宿主实际支持的场景，没有靠跳过失败测试消项。

最终 `pnpm --dir test/scenario compile`、构建工具 146 文件类型检查和 10 个修改文件的格式检查通过；`pnpm --dir build run test:prepared` 为 **236 项、209 通过、0 失败、27 跳过**，跳过项受平台或显式启用条件限制，不计作通过。`pnpm run build:host` 正常构建通过，随后执行：

```powershell
pnpm run smoketest-no-compile test/smoke/areas/windows/home.spec.ts --grep 'Desktop development startup opens Agents with prepared runtime resources' --output .build/build-tools-acceptance-20261021/desktop-startup
```

该真实 Electron／App Server 启动及打开 Agents 窗口场景为 **1 passed (22.6s)**。Host 使用本轮构建的 `.build/desktop/main/src/main.js`，Renderer 复用未修改的已准备产物，后端使用 `host-provided-node/dev-small` 开发包 `3a85f92b9d35183f2203e04428aebc69faaa185d9974fbbc686f1882cd033886`。测试命令已退出，检查时没有本轮 Host／Electron fixture 残留进程。本项已从根 TODO 移除；结论仅覆盖本机 Windows，不代表其他平台或远端 CI 全绿。

随后检出更新至 `f274d7a8f`，合并上游文件监听和目录成员轮询改动，Windows 保留原生内容事件以检测恢复 mtime 的保存；npm 定位同时保留原 Node 路径和 PATH 回退。合并后的全量构建测试再次为 **236 项、209 passed、27 skipped、0 failed**，build 146 文件类型检查及三处合并代码格式检查通过。Host 回归新增文件增删步骤后，Windows 单跑约 17 秒、全量并发约 35 秒，测试截止时间调整为 60 秒，全部行为断言保留。正常 Desktop 重建及 automation 3003 文件检查通过；复核日志在 `.build/process-recovery-windows-20261021/build-merge-final.log`、`build-merge-typecheck.log` 和 `preparation-merged.log`。

证据位于 `.build/build-tools-acceptance-20261021/`：`source.diff`、`runtime.json`、`focused-initial.log`、`full.log`、`full-fixed.log`、最终 `full-final.log`、`host-build.log` 及 `desktop-startup-final.log`。修正前失败、诊断探针和首次启动命令零匹配的选择记录均保留，未计入最终通过结果。

</details>
