# Ash 智能体工具运行时

2026-12-11，macOS arm64。调研基线为 Ash `897ea19298`。

**八个推荐钩子直接由 Ash 执行。** 项目自己提供脚本工具链。独立的 Node.js 和 Python 用于显式选择它们的自定义钩子与智能体命令。启动、普通聊天、列出工具和添加钩子都不会下载解释器。

## 使用方法

桌面安装包带有办公和数据分析环境。首次调用时，执行主机校验并解包所需的那一组工具。**设置 → 环境 → 智能体工具** 显示当前主机的状态。诊断会重新计算文件摘要，停用保留现有文件。未随包提供工具的主机或损坏的安装均可点击 **重新安装**。确认窗口列出来源和大小，只有确认后才会联网。

| 命令         | 主要用途                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ash:python` | python-docx、openpyxl、XlsxWriter、python-pptx 读写办公文件。pypdf、pypdfium2、ReportLab 和 Pillow 处理 PDF 与图像。pandas、NumPy、SciPy、Matplotlib、DuckDB 和 PyArrow 处理表格、统计、图表、SQL 和 Parquet。                                                                                                                                    |
| `ash:node`   | 用 Node.js 执行独立脚本。                                                                                                                                                                                                                                                                                                                         |
| `ash:office` | 在受管 Node 中使用 [LibreOffice WebAssembly](https://github.com/matbeedotcom/libreoffice-document-converter) 和 [Noto Sans SC](https://github.com/notofonts/noto-cjk) 将办公文件导出为 PDF。参数依次为源文件和新的 PDF 路径。输入上限 64 MiB，输出上限 256 MiB。首次转换超过 30 秒后用新进程重试一次，重试上限 100 秒。目标文件已存在时拒绝覆盖。 |

这些名称仅适用于结构化单次命令。交互终端、`shell-session`、项目脚本、系统 PATH 和虚拟环境保持原有行为。自定义钩子通过 [runtime 声明](../../crates/hooks/README.md) 选择 Python 或 Node。缺失、停用或校验失败时，命令返回错误，不回退到其他解释器。系统没有安装 npm 或 pip 的要求。

例如，用一次 `shell-command` 调用将授权目录里的报告导出为 PDF

```json
{
  "program": "ash:office",
  "arguments": ["报告.docx", "报告.pdf"],
  "working_directory": "."
}
```

## 分发和容量

[桌面组装器](../../build/lib/agent_tools.py)和[执行主机](../../crates/package-store/src/tools.rs)读取同一份[版本清单](../../crates/package-store/src/tool-releases.json)。构建时按目标平台收集固定版本的归档，按 SHA-256 命名后放在 `ash-resources/agent-tools/`，参与桌面运行时的文件清单和构建标识计算。这里只存压缩资源。用户第一次使用某个工具时，解包后的版本会额外占用主机配置目录空间。

| 桌面目标      | 随包资源合计 | 覆盖范围                             |
| ------------- | -----------: | ------------------------------------ |
| macOS ARM64   |    295.6 MiB | 全部                                 |
| macOS x64     |    306.7 MiB | 全部                                 |
| Windows x64   |    263.9 MiB | 全部                                 |
| Windows ARM64 |    211.6 MiB | 缺少 PyArrow，用 DuckDB 读写 Parquet |

表中为发布清单中两个 ZIP 的字节数之和。未包含解包空间和最终安装器的二次压缩。Linux 主机支持在线重装，musl 平台没有 Node 和 Office 转换器，musl ARM64 也缺少 SciPy、Matplotlib、DuckDB 和 PyArrow。

[ash-agent-tools](https://github.com/chogng/ash-agent-tools) 统一维护[上游版本及摘要](https://github.com/chogng/ash-agent-tools/blob/v0.1.3/sources.lock.json)、转换器和测试。每个版本在 [GitHub Releases](https://github.com/chogng/ash-agent-tools/releases/tag/v0.1.3) 发布按平台、按运行时划分的 ZIP、`tool-releases.json` 和 `SHA256SUMS`。只有工具仓库构建时需要访问上游依赖源。

Ash [导入已发布清单](../../docs/build.md#桌面端-agent-工具)，在构建和重装时直接使用固定的标签和文件名。用户无需提供地址、登录 GitHub 或手动导入文件。确认重装后，主机只下载所选运行时的 ZIP，验证通过才解包并切换。失败时保留原选择。旧版客户端仍按原标签修复，已发布的附件必须保留。回滚时在 Ash 中恢复已验证的清单。

## 调研起点

基线版本的八个[推荐钩子](../../src/ash/workbench/contrib/chat/browser/aiCustomization/hookTemplates.ts)都由 `node -e` 包装。[执行环境](../../crates/exec-server/src/execution.rs)保留宿主的 PATH，模板没有使用产品的 Node。项目的 lint 和 test 仍可能依赖指定包管理器、Node 版本和已安装的项目依赖。原有三个内置 Git 钩子保持独立。

## 其他产品怎样交付

- **ChatGPT 桌面端 / Codex**。本机 `com.openai.codex` 应用版本为 `26.1209.22210`，包内 `Contents/Resources/cua_node/manifest.json` 声明 Node 与 `node_repl`。另有独立缓存 `~/.cache/codex-runtimes/codex-primary-runtime/runtime.json`，其版本 `26.1210.11222` 与截图吻合。[官方发布清单](https://persistent.oaistatic.com/codex-primary-runtime/latest/darwin-arm64/LATEST.json)在调研日列出 Node `24.24.0-cua.1`、Python `3.12.16`、目标平台、摘要和 277.2 MiB 压缩包。清单随发布更新。
- **工具包的成本**。本机该缓存占用约 1.25 GiB，其中 Node 及模块约 371 MiB、Python 及库约 243 MiB、原生依赖约 661 MiB。原生依赖包括 LibreOffice、Git 和 Poppler。目录还包含文档、表格、演示、PDF 和模板插件。这是整套办公工具的容量。上游 [Codex 源码](https://github.com/openai/codex/blob/24231465b3b2fe42b283303dbbe7d4765f8c9801/codex-rs/core-plugins/src/marketplace_policy.rs#L590-L616)识别该插件目录。本机独立 CLI `0.174.0` 的安装目录未见这套解释器，不能据桌面设置推断 CLI 会自动安装同一套工具。
- **Claude**。[Claude Code 使用 Bun 编译](https://bun.com/blog/bun-v1.4.1)，[安装后的可执行文件可独立启动](https://code.claude.com/docs/en/setup)。[命令钩子](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form)的直接执行模式仍按 `PATH` 找程序。[Claude Desktop 的 MCP 扩展](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)可用内置 Node。[Cowork 本地执行](https://support.claude.com/en/articles/10065433-install-claude-desktop)使用隔离虚拟机。上述机制没有给任意项目脚本提供通用 Python 环境的承诺。

## 实现边界

1. [推荐动作](../../crates/hook-actions/src/lib.rs)在现有授权目录中运行。日志仅追加选定字段，Git 摘要可缺省。通知发送到执行主机，需要该主机具有可用的桌面会话。原有可编辑命令不自动转换。声明与示例见 [Hooks](../../crates/hooks/README.md)。
2. 项目脚本只在存在时执行，优先读取 `packageManager`，再按唯一锁文件选择，最后使用 npm。冲突、未知包管理器、缺少工具分别报错。只有 lint 脚本检查失败返回拒绝。命令与日志都遵循[钩子进程策略](../../crates/hooks/docs/runtime.md)。
3. [App Server](../../crates/app-server/src/server/agent_tools.rs)只向有权限的产品宿主开放 `agentTools/list` 和 `agentTools/update`。使用现有[包存储](../build.md#开发包发布与回收)校验和发布。受管命令在[执行审核](../../crates/app-server/src/local_tools.rs)前绑定解释器绝对路径和参数，[调用状态](../../crates/app-server/src/tool_composition/executor.rs)保留租约。语言服务器的 Node 绑定、Electron 和 Code Mode 不参与选择。

## 客户端接入与生命周期

[安装器](../../crates/package-store/src/tools.rs) 分别维护 `capabilities/agent-node` 和 `capabilities/agent-python` 的选择和停用标记。
首次调用解开随包归档，确认重装后只下载选中的 ZIP。压缩上限为 256 MiB，解压上限为 2 GiB。
校验失败保留原选择，修复保留停用状态。每次调用持有租约。升级 Python 次版本须同步更新 `bin/python3.13`。

- 当前 [Provider 作用域](../../src/ash/workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.ts)决定执行主机。[设置模型](../../src/ash/sessions/contrib/preferences/browser/agentToolsSettingsModel.ts)只保存当前连接的显示快照。切换 Provider、断开连接、隐藏页面后，旧确认、旧行操作和晚到的响应都不能作用于新主机。Chat 与 Code 会话、Thread 或项目切换只在改变 Provider 时切换工具来源。目录和执行权限仍按本次 Session、Thread、Turn 的工作目录授权判断。安装按执行主机的 Profile 共享，不随项目复制。
- [客户端接口](../../src/ash/platform/agentHost/common/appServerApi.ts)和[协议适配](../../src/ash/platform/agentHost/browser/appServerApi.ts)由 [renderer 协议客户端](../../src/ash/platform/agentHost/browser/appServerProtocolClient.ts)发出请求。桌面端经 [MessagePort](../../src/ash/platform/agentHost/electron-browser/appServerMessagePortTransport.ts)、[连接中继](../../src/ash/platform/agentHost/electron-main/appServerConnectionRelay.ts)接入[启动器](../../src/ash/platform/agentHost/electron-main/appServerProcessLauncher.ts)管理的共享 App Server。每个窗口独立连接。浏览器使用现有 WebSocket。Main 不解析业务消息，未增加 CLI、扩展进程或凭据来源。
- [协议定义](../../crates/app-server-protocol/src/protocol/config.rs)与[方法注册](../../crates/app-server-protocol/src/protocol/registry.rs)生成 `.build/protocol/typescript/` 及 schema。[服务端分派](../../crates/app-server/src/server.rs)通过 `decode` 校验请求。列举参数为 `{}`，修改参数只允许 `runtime` 和 `operation`。响应返回两种工具的状态、版本、大小、固定下载源域名。普通 RPC 客户端不能管理安装。诊断只记录工具、目标版本、状态和大小。重装开始五分钟后不再发起下一次下载，单次请求最多五分钟。前端为最后一次请求和校验留出时间。关闭页面不会取消已经提交的主机操作，再次打开时重新查询。
- 工具包状态由[执行主机的包存储](../../crates/package-store/src/tools.rs)维护。TUI 可查看声明并使用已安装的运行时。缺失时显示执行错误。原来生成 Node 内联程序的模板已移除，没有需要退役的独立业务 Host。现有 `process` 配置不会自动改写。[钩子编辑器](../../src/ash/workbench/contrib/chat/browser/promptSyntax/hookActions.ts)沿用原有的编辑和保存检查，工具安装操作不读取或改写未保存的编辑器内容。
- 推荐钩子仍遵循调用方的取消与超时。结构化命令用本次调用的已审核参数执行，结束调用或清理回合时释放选定版本。执行中关闭工具会阻止新解析，已持有的租约保护当前操作。受管工具的单次命令执行上限为 180 秒，普通命令仍为 30 秒。

## 原方案的对照实验

本机直接运行仓库模板生成的参数，使用临时工作目录、合成事件和 `PATH=/usr/bin:/bin`。分别指定 Ash 开发包 Node 24.18.1 和 Electron 44.4.5 的 Node 24.21.0 模式。这里只测了子进程，未经过完整 App Server、权限和沙箱链路。

| 试验                           | 实测结果                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------- |
| 原声明直接查找 `node`          | 找不到程序，返回 `ENOENT`                                                       |
| 显式指定解释器                 | 3 个日志模板均写入预期事件                                                      |
| 项目无对应脚本                 | 4 个项目模板均正常跳过                                                          |
| 项目有对应脚本，缺少 npm       | 4 个项目模板均报 `npm ENOENT`                                                   |
| 无 `package.json` 的 lint 模板 | 交替执行，各预热 2 次后测 21 次。含进程启动的耗时中位数分别为 27.2 和 55.2 毫秒 |

另用本机 Node 和 npm 验证了 lint 成功时继续、失败时输出 `deny`。未触发真实桌面通知。

## 验证

- [v0.1.3 发布测试](https://github.com/chogng/ash-agent-tools/actions/runs/48942274192) 在 macOS ARM64、Windows x64 和 Ubuntu x64 上从同一份 Release 草稿下载归档，运行解释器、生成图表、读写 Parquet、生成三种中文 Office 文档并检查 PDF 文字。独立的 Ubuntu ARM64 虚拟机也通过相同测试。Ubuntu x64 转换表格时第一次超时，第二次成功。
- 四个桌面目标的资源组装均已校验，另用空缓存从正式发布地址取得 Windows x64 的两个 ZIP。工具包测试不覆盖桌面安装器签名和系统集成。
- 2026-12-11，macOS ARM64 临时配置通过 App Server 的重装接口从公开的 v0.1.3 下载 Python 和 Node，生成并转换中文 DOCX、XLSX、PPTX，回读 PDF 核对数字和中文。该组 6 项测试共耗时约 184 秒，包含下载、校验、解包、命令执行和清理。耗时取决于网络和主机。
- [打包测试](../../build/lib/test_agent_tools.py) 检查发布来源、导入时的附件摘要、缓存损坏和组装后的校验。真实归档来自[随包清单](../../crates/package-store/src/tool-releases.json)。
  桌面构建后将 `ASH_TEST_ARCHIVES` 指向当前平台的 `ash-resources/agent-tools/` 或 `.build/agent-tools/inputs/`，
  运行 `just test ash-package-store --features installation 'tools::' -- --include-ignored` 检查首次解包和数据分析库。
- [包存储测试](../../crates/package-store/src/tools_tests.rs) 用独立的临时配置覆盖并发首次使用、停用、校验、修复、租约、图表生成和 Parquet 往返。
- `just test ash-app-server-runtime agent_tools --lib -- --include-ignored` 会在临时配置中通过 App Server 的重装接口联网下载，使用测试执行后端创建中文 DOCX、XLSX、PPTX，导出 PDF 并提取文字核对。`just test ash-app-server --test stdio agent_tools` 独立验证推荐钩子的产品辅助入口。
- 完整安装器、Windows 桌面应用、SSH 及图形通知需要在对应环境验证。WebAssembly 导出适合预览和常用文件，复杂排版、专有字体、宏和数据透视表需要用代表性文档另行核对。
