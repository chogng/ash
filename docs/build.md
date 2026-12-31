# 构建与开发

所有命令均在仓库根目录执行。首次开发先[准备环境](#构建入口)并[初始化](#初始化)，再按[Products and hosts](architecture.md#products-and-hosts)选择入口。

| 任务         | 入口                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 启动开发环境 | [桌面端和 TUI](#启动)、[前端启动与热更新](frontend.md#启动项目)、[Dev Container](#dev-containerlinux-desktopweb-与后端)                                |
| 编译或组包   | [产品与 Rust](#构建与维护)、[前端构建](#前端构建)、[共享运行包](#共享运行包)、[组包与签名](#共享包布局与发布)、[发布符号](#发布调试符号与离线崩溃解析) |
| 验证改动     | [测试](#测试)、[前端测试](#前端测试)、[提交前验证](#提交前本地验证与-ci)、[CI 检查](#ci-检查)                                                          |
| 排查构建问题 | [Electron 安装失败](#electron-安装失败)、[输出布局](#输出布局)、[清理与缓存](#清理与缓存)、[协议生成](#协议生成与复用)                                 |
| 分析耗时     | [Rust 依赖检查与构建测量](#rust-依赖检查与构建测量)、[历史记录](archive/build-measurements.md#历史测量与适用范围)                                      |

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

Changes to the [GitHub API extension](../extensions/github/README.md#api-and-automation) can ship independently once the host and extension support the same capabilities. Changes to the shared contract in `crates/github` require rebuilding the host and the affected providers together.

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

首次接入需更新宿主、开发包和监听器。在 Desktop 开发模式下单独保存下表 `usage/src/` 中的 Rust 文件，发布后的下一次 `account/rateLimits/read` 即使用新版本。也可运行 `node build/python.ts -B build/desktop/develop.py --extension-only <模块>`。手动用 Cargo 构建时，宿主和所需程序放在同一目录。发行包随包交付四个程序。见[独立更新实测](archive/build-measurements.md#2026-12-26-账号用量规则独立更新)。

| 模块        | 规则入口                                           | 程序                  | 负责的转换                                                                       |
| ----------- | -------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `chatgpt`   | [ChatGPT](../crates/chatgpt/usage/src/main.rs)     | `ash-chatgpt-usage`   | 主次窗口、重置时间、模型限制和积分余额                                           |
| `kimi`      | [Kimi](../crates/kimi/usage/src/main.rs)           | `ash-kimi-usage`      | 订阅窗口及 `provider/subscriptionQuota/read` 的 Desktop 总量、月度用量和到期时间 |
| `glm`       | [GLM](../crates/glm/usage/src/main.rs)             | `ash-glm-usage`       | 两个地区的 Coding Plan 额度和毫秒时间戳、Start Plan 计量单位和周期               |
| `supergrok` | [SuperGrok](../crates/supergrok/usage/src/main.rs) | `ash-supergrok-usage` | 小数用量、账期和以美分表示的精确余额                                             |

[账号处理器](../crates/app-server/src/server/request_processors/account.rs)通过原有登录服务和供应商客户端选择账号、读取凭据、发起请求、检查身份并处理取消。Start Plan 的有效模型筛选和访问授权仍在进程内。[宿主](../crates/app-server/src/server/account_usage.rs)只传递转换所需的套餐和用量数据，不传递账号身份、密钥、历史账单或续订授权。程序只能返回展示数据，RPC 的供应商和账号 ID 由宿主绑定。

每次读取使用[独立程序发布和租约](../crates/app-server/src/server/extension_binary.rs)。基线或摘要无效时保留已选版本。在途调用持有原版本。新进程不继承宿主环境，输入和输出各限 512 KiB。程序缺失、5 秒超时、版本或结果类型不符时返回 `AccountOperationFailed`，取消返回 `RequestCancelled`。修改[共享契约](../crates/account-usage/src/lib.rs)、进程内账号服务或 HTTP 类型仍需重编宿主。

### 独立更新扩展推荐和离线插件清单

首次接入需更新宿主、开发包和监听器。Desktop 开发模式下，保存下表任一文件会单独发布该资源。也可执行 `node build/python.ts -B build/desktop/develop.py --extension-only <名称>`。后续增量构建宿主时，两份资源会随新基线一起发布。见[热更新和编译实测](archive/build-measurements.md#2026-12-26-产品资源独立更新与-runtime-复测)。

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

实测数据见[语言服务独立发布](archive/build-measurements.md#2026-12-26-语言服务独立发布)。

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

单次纯类型检查使用锁定的 Bun 1.5.0：Renderer、Common、Protocol、Extensions、Memories、Stanza、构建工具和单元测试运行器工具均通过 `bun check -p <config> --all` 检查。Browser integration、Smoke automation 和 Scenario 的配置也都是 `noEmit`，其准备阶段使用 Bun 检查类型。现有 pnpm 入口继续准备协议、本地化等生成输入；Common 沿用配置中的增量检查，Renderer 和 Web 本地构建启用 `-i`。分层检查通过 [项目引用](../build/checker/tsconfig.layers.json) 一次检查七个环境，各自保留独立的类型声明。Bun 将增量缓存写入 Git 忽略的 `*.bun-check.tsbuildinfo`，与 TS7 的缓存分开。追加 `--force` 可强制全量检查，共享机器可用 `--threads 4` 限制并行度。对照数据见 [Bun 1.5 测量](archive/build-measurements.md#bun-15-type-check-measurements)。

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

第一阶段已接入 Cargo 发布组包、符号归档和离线工具。符号接入时，release 仅增加 `line-tables-only`、`split-debuginfo = off`、`strip = false`；macOS 发布入口覆盖为 `packed`，当时未调整优化、LTO、codegen units、开发和测试 profile。后续 Windows x64 组包优化见[历史测量](archive/build-measurements.md#rust-与产品构建)。[宿主工具验收](archive/build-measurements.md#发布符号工具验收)覆盖 macOS arm64 的真实 release 程序、内联源码行、离线 Mach-O core 加载及栈展开；Linux/Windows 与正式签名、上传流程须由发布 CI 验证。统一 panic 采集、Electron 和 JavaScript 符号属于后续阶段。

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

Windows x64 后端 release 组包在[共享可执行文件构建入口](../build/lib/package_binaries.py)显式传入 `--config profile.release.codegen-units=1`，覆盖也进入既有符号编译记录。优化级别保持 3，LTO 沿用默认值；根 Cargo release、开发/测试 profile 和直接构建的 CLI/TUI 配置保持原有职责。该覆盖只应用于 `release` 与 `x86_64-pc-windows-msvc` 的组合，详见 [Windows x64 体积对照](archive/build-measurements.md#2026-10-17windows-x64-release-体积-ab)。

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
