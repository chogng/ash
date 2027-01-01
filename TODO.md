# 待办

## Windows 真机验证 · 灰度字体平滑

- [ ] 在未配置 `workbench.fontAliasing` 的 Ash 桌面版中打开「外观 → 字体」，确认「灰度字体平滑」默认关闭，终端没有独立开关。
- [ ] 开启后选择「稍后」，确认当前窗口不变。完全退出并重新启动 Ash，确认开关仍开启。对比重启前后 Agent Window、IDE 编辑器和集成终端中同一段中英文的字形边缘。
- [ ] 关闭后选择「立即重启」，确认三处均恢复系统默认渲染。若看不出差异，记录 Windows 显示缩放比例和 ClearType 状态，保留开关前后的原尺寸截图。

## Original Ash typefaces

- [ ] Design Ash Sans from scratch. Preserve the visual character of the [current families](resources/README.md#fonts) while drawing original outlines and components. Record authorship and sources for each design.
- [ ] Prototype Latin letters, digits, common symbols and 100 representative Han characters. Check mixed text, caret alignment, math symbols and tabular digits in Ash chat and spreadsheets at actual UI sizes.
- [ ] After reviewing the samples, expand to the full character set and weights across Sans, Serif and Mono. Verify ownership and licensing before replacing the bundled fonts.

## Agent Window 组件体系

[Component Explorer](test/componentFixtures/README.md) 展示真实生产组件。沿用原生 DOM、Observable 和现有控件，预览工具只进开发环境。本轮不引入 TSX。

### P0 · Component Explorer 和基础组件

- [x] 聊天错误恢复覆盖重试、切换模型、窄窗口和四种主题，验证键盘操作和场景链接。
- [x] 按用途组织目录，合并主题重复项。支持搜索组件名、场景路径和源码路径，保留 CSS 顺序检查、独立预览和可复现链接。
- [x] 从主题和图标注册表展示基础颜色、字号、间距、圆角和常用图标，标明实际值和使用名称。
- [x] 第一批接入 Button、纯图标按钮、InputBox、SearchBox、Checkbox、Switch、SelectBox、SegmentedControl、Badge。检查真实焦点、禁用、键盘操作、长文案、窄宽度和四种主题。
- [x] 提供交互式参数、重置、匹配当前参数的可复制示例、源码位置和键盘说明。单独运行截图时保持确定的默认状态。
- [x] `pnpm component-explorer:build` 生成独立静态网页和组件目录，`pnpm component-explorer:preview` 仅在本机提供访问。开发服务器保留按源文件反转 CSS 的能力。
- [x] 菜单在共享 ActionBar 根节点上明确指定网格和行间距。四种主题下反转样式表，复测菜单和两个多选下拉框的尺寸、交互与焦点。
- [x] 修正 ToolBar 和通知按钮组的对齐规则，以及 Diff 文件按钮的两端对齐规则。全量反转样式表，47 个场景、四种主题共 188 项通过。
- [x] 盘点其余控件，按生产调用方补齐组合场景。操作覆盖 ButtonWithDropdown 和工具栏，表单覆盖多行输入和单选，导航覆盖标签页和面包屑，浮层覆盖菜单、锚定浮层、对话框和提示。
- [x] 补齐头像、标签、加载指示、进度和反馈（通知、横幅、空状态、骨架屏），验证布局、分隔、滚动区域、列表行、树和虚拟列表在窄窗口中的表现。先核对现有能力，缺失时再决定是否新增控件。

### P1 · 组合、复用与开发流程

- [x] 按[组件状态和视觉规范](docs/ui-styling-ownership.md#state-and-presentation)统一按钮、输入、选择和分段控件的可用状态与变体。验证会话当前行、行内校验和进行中的操作，分别检查 Agent Window 与共享控件的主题和键盘行为。
- [x] 给高频控件补齐悬停、聚焦、禁用、加载、错误和空状态的对照预览。结合 token、键盘测试和截图审查外观，保留可独立运行的真实业务示例。
- [x] 用 Button、SearchBox、SessionRow、ToolCall 验证基础、组合和高频动态组件的开发流程。补齐 API、无障碍要求、测试入口和交互示例。
- [x] 用 SessionRow 演示 DomWidget 的根节点放置、模型所有权、局部更新、dispose 和热替换时的输入焦点与选区交接。用现有 h、autorun、derived 和 Disposable 管理节点及订阅。
- [x] 合并聊天请求状态的重复订阅，批量更新上下文键。纯文本追加跳过输入区更新。[性能回放](test/componentFixtures/README.md)记录订阅数、输入区 DOM 变更和关闭后的残留。
- [x] 从组件声明和场景生成可供 Agent 查询的索引，包含来源、变体和预览入口。把查找、复用、预览和业务验收接入 [Agent Window 设计指南](.agents/skills/agent-window-design/SKILL.md)。
- [x] 用真实会话行、多行输入和附件按钮演示长标题、运行中与中断。切换会话保留草稿和示例附件。StreamingLab 验证后台模型更新不抢焦点。
- [x] 增加消息、流式 Markdown 回放、工具分组、命令输出样本、统一 Diff 源文、审批和计划场景。覆盖折叠、失败、等待确认和取消，验证昂贵内容的延迟创建和释放。

### P1 · 性能实验与回归

- [x] 网页提供 StreamingLab。命令行用固定 Markdown、100 轮含工具和代码的历史、隐藏更新和真实键盘输入测量第二帧延迟 P95、帧间隔、挂载行数、关闭聊天后的 JS 堆。支持同机 Git 版本对照和显式回归阈值。
- [ ] 多轮测量空闲机器上的噪声，区分浏览器帧间隔与桌面实际呈现延迟，再为 CI 选择阈值。
- [x] 纯文本追加按 ID 更新虚拟列表中的回复。离屏时保留最新内容，回到可视区再渲染。回归覆盖查找通知、滚动位置、草稿焦点和重新挂载后的内容。
- [ ] 分开记录冷启动、会话切换和隐藏会话的 CPU、内存和 DOM 更新。沿 Rust、IPC、视图模型和渲染路径定位重复工作，验证前台交互优先级。

## 多根工作区

- [ ] 存在性能倒退在释放耗时方面，需要寻找一个方案去解决这个问题

## Computer Use · Windows x64 桌面验收

- [ ] 在 Windows x64 上用 Ash Desktop 选中窗口，确认本轮可连续观察。分别正常结束和中断，确认桌面服务释放窗口，下一轮需要重新选择。macOS 回归测试和 Windows x64 MSVC 测试目标的交叉编译检查已通过，当前主机无法运行 Windows 桌面进程。验收后删除本条。

## PDF 连续滚动 · 缩放验收

- [ ] **验收** · 等用户使用 MacBook Pro。当前 Mac Studio 上的 Ash 与 Edge 对照未采集到真实触控板输入。届时在两边打开同一份 PDF，用内建触控板连续三次快速放大、缩小，记录视口清晰度、锚点跟随和帧间隔。Chromium 捏合回放的连续滚动覆盖率已达到 100%，帧间隔 P95 约 7 ms。`.build/pdf-grow/verification.md` · `.build/ash-playwright-mcp/pdf-trackpad-manual.cjs`。验收后移除本条。

## Dev Container · Windows 桌面验收

- [ ] 在 Windows 上用 Ash Desktop 和 Docker Desktop 实测。打开含 Dev Container 配置的项目，切换 Docker context，再修改当前 context 的 endpoint，确认旧状态失效、菜单自动更新、旧目标状态变化不再触发探测。反复开菜单和切项目时确认没有新增 `docker info`，关闭最后一个观察窗口后确认监听释放。停止并重启 Docker Desktop，确认命名管道走 30 秒健康探测。macOS 桌面回归和 Windows GNU 交叉编译已通过，Windows 桌面尚未实测。验收后删除本条。

## CI · 远端矩阵验收

- [ ] [固定提交 `4b932cd2db` 的完整矩阵](https://github.com/chogng/ash/actions/runs/43903186720)仍有后端、macOS stdio／SSH、前端和 TUI 失败。[主线 `78f192f24f` 的运行](https://github.com/chogng/ash/actions/runs/46598950160)因 `curve25519-dalek` 安全公告中止，工作区已升级至 `5.1.0`，本机 `cargo-deny`、依赖检查及更新签名验证通过。待在包含修复的提交复跑完整矩阵。历史证据见 [CI 记录](docs/archive/ci-2026-10-08-to-11-17.md#2026-11-17-固定基线复验)。 Recheck network policy updates, command replay and shutdown, the first remote TUI frame, frontend fixtures, and the macOS stdio/SSH timeout without relaxing the assertions.

## 沙箱 · macOS 与真实 Docker 验收

- [ ] **macOS 直连 DNS 补验** · 2026-11-30 在 Mac Studio 上，`just verify ash-mxc-sandbox` 通过 37 项，`just verify ash-exec-server` 通过 132 项，覆盖文件、PTY、私有 IPC、退出码及后代回收。网络矩阵通过。2026-12-01 复查时，局域网网关的 TCP／UDP 53 查询均超时，能应答的两个公共端点仍经系统隧道。待在普通进程可直达的 TCP／UDP DNS 端点复跑。[适配器验证](crates/mxc-sandbox/README.md#验证) · `.build/todo-acceptance-20261201/network/dns-control.log`
- [ ] **真实 Docker 隔离验收** · 当前 WSL 没有 Docker daemon。到具备真实 `/var/run/docker.sock` 的 Linux 设备，先确认普通进程能读取 daemon 的 `/_ping`，再运行 `ASH_BWRAP_PATH=/usr/bin/bwrap just test ash-mxc-sandbox --test sensitive_sockets docker_daemon_is_reachable_only_outside_the_sandbox --locked -- --ignored --exact --nocapture`，确认沙箱不能连接该 socket。完整 Linux 网络矩阵按 [Linux 验证脚本](scripts/test-linux-sandbox.sh) 执行，提供可达的 `ASH_DNS_SERVER`；完成后删除本条。旧 helper 路径的 Windows PSEC／ConPTY／RPC，以及 WSL 两种文件系统、GPG 和 Linux 受管代理曾通过验收。

## Desktop · CPU 与内存占用调查

- [ ] **全量重建耗时复核** · SQL 复用后，完整重建的后端 CPU 中位数由 5.75 s 降至 1.83–2.36 s，但总耗时中位数由 11.3 s 变为 11.6–11.9 s。补充交替前后测量并拆分遍历、内容校验、语法解析和数据库写入耗时，确认波动或回退，再处理实测瓶颈；保留忽略规则、版本校验、容量限制与原子发布。证据：`.build/perf-lookups-20261114/results.json`。
- [ ] **整组进程与长期稳定性** · macOS 当前开发构建、真实 App Server 和 160 个合成 TypeScript 文件的匹配场景，在确认信任、工作区恢复与 Explorer 文件列表就绪后，整组后台 CPU 从 2.76% 单核降至 2.30%；文件监听从 0.45% 降至 0.10%，队列线程从约 0.18% 降至 0.085%。此前停在信任确认的启动样本不作为完整工作区结论。证据：`.build/cpu-idle/comparison-ready.json`、`.build/cpu-idle/report.json`。内嵌浏览器动画页隐藏 16 秒零动画帧，HTTP 心跳继续；恢复后同一页面的编辑草稿、选区和动画正常，未冻结或回收普通页面。证据：`.build/cpu-idle/browser.json`。16 项文件监听测试、11 项队列测试及前后两份构建通过。此前已处理失焦调试轮询、隐藏窗口定期保存及 browser 重复布局／无关 DOM 检查；内部验证页完成请求后冻结，按需恢复，普通页面无固定空闲回收，浏览器导航、分屏、缩放、下载和 agent 操作的定向验证通过。证据：`.build/background-idle-round2/presentation.json`、`.build/background-idle-round3/runtime-result-final.json`、`.build/background-idle-round4/overlay-results.json`。2026-11-15 已补真实双工作区、活跃 TypeScript 服务器、24 个初始标签、未保存草稿、隐藏恢复和窗口释放的约五分钟样本，16 次语义检查通过，见 `.build/local-acceptance-next/report.md`。仍缺用户真实扩展组合和多小时持续使用数据，不能据短时合成场景证明长期无增长。线程池／统一调度按线程归属、唤醒与 CPU 调用栈的实测结果决定。

按功能记录已选范围内尚未完成或缺少通过证据的工作，完成后移除。2026-10-18 以 Ash `e323c7bcb` 对照本地 VS Code `a2acc8c864a`，源码核对集中于 Terminal、Preferences、Workspace、Sessions 与 Speech／MCP App 入口的公开契约、生产调用及相关测试；其他领域按已有记录分类。上述清单审查未重跑历史验收；后续完成项以各领域的验证记录为准，不将源码存在当作行为通过。

任务标签：**可做**表示已能定位现有入口与 owner，可选择一个行为切片实施；**后端前置**表示须先闭合领域或宿主契约；**布局前置**表示须先补齐布局 owner 的位置或移动契约；**复核**表示还需确认具体消费者或复现旧问题；**验收**表示缺真实环境证据；**测量**表示先取得数据；**Ash 产品**表示独立产品需求，不能按 VS Code 是否存在来删除。可选增强统一放在文末的[发展候选（未排期）](#发展候选未排期)，不计入当前交付待办。

## Agents Window · 真实 SSH 主机验收

- [ ] **验收 · SSH 工作区信任** · 已通过本地桌面场景和远程路径的定向自动化测试。真实远程主机验收缺少可连接的 SSH 地址及允许创建临时目录的路径。取得这两项后，在隔离目录验证 SSH 工作区启动恢复、已有受限授权时重新提示并在确认后挂载，以及取消后目录未挂载。用远端目录绑定状态核对结果。

## Ash Chat · 内网分享

- [ ] **第二台实体设备验收** · 两个隔离的 Ash 桌面配置已通过内网 HTTPS 验证 `ash://share/` 打开只读快照和撤销。独立 Linux 虚拟机已验证同一测试快照在撤销前返回 `200`、撤销后返回 `404`，该虚拟机未装 Ash。当前缺少另一台已安装本次构建并可访问同一内网服务的实体设备。

## Desktop Chat · App Server 调试与采样

- [ ] **macOS 实机验收** · 用同一个本地 Ash 桌面窗口和带调试符号的 Rust App Server 验证断点、分离和 CPU 调用栈。

  2026-12-01 在 Mac Studio 已使用带符号的后端打开网络诊断报告并读取进程身份。LLDB 附加触发 macOS 调试授权检查后超时，Desktop 的 Samply 录制未生成报告。证据见 `.build/todo-acceptance-20261130/{app-server-diagnostics,app-server-cpu-final}.log`。

  1. 在 macOS 的 Terminal 中进入 Ash 仓库根目录。若缺少 Xcode Command Line Tools，先运行 `xcode-select --install`。若缺少 Samply，运行 `cargo install --locked samply`，再运行 `export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"`。从能找到 Samply 的同一个终端启动 Ash。逐条确认以下命令成功：

     ```sh
     node --version
     pnpm --version
     /usr/bin/lldb --version
     samply --version
     pnpm install --frozen-lockfile
     pnpm prepare:backend
     pnpm debug:backend
     pnpm build
     ASH_HOME="$PWD/.build/desktop/debug/profile" \
       ASH_DEV_APP_SERVER_RELOAD=1 \
       ASH_DEV_APP_SERVER_GENERATION="$PWD/.build/desktop/debug/app-server/current.json" \
       pnpm start --backend-prepared --user-data-dir="$PWD/.build/desktop/debug/user-data"
     ```

  2. 在新启动的 Ash 窗口按 `F1`，运行「网络诊断」（`Network Diagnostics`），等报告打开，确认后端已就绪。另开一个 Terminal 标签页，在仓库根目录运行 `pnpm debug:backend:status`，记下 `pid` 和 `instanceId`。
  3. 回到 Ash，运行「调试本地 App Server」（`Debug Local App Server`）。若 macOS 弹出控制 Terminal 或附加调试的授权提示，批准后继续。确认 Terminal 中的 LLDB 附加到刚才记录的 PID，然后在 LLDB 输入：

     ```text
     breakpoint set --file network.rs --line 85
     breakpoint list
     continue
     ```

     断点应解析到 `crates/app-server/src/server/request_processors/network.rs` 的 `network_targets`。如果行号随源码变动，改用该函数首个可执行语句的行号。回到 Ash 再运行一次「网络诊断」，看到 LLDB 因断点暂停后，在 LLDB 输入：

     ```text
     thread backtrace
     process detach
     quit
     ```

     保留包含 `network_targets` 和 `Process … detached` 的终端输出。确认暂停时发起的网络诊断在分离后打开新报告，再运行 `pnpm debug:backend:status`，核对 `pid` 和 `instanceId` 与附加前一致。

  4. 在同一个 Ash 窗口运行「开始录制本地 App Server CPU 样本」（`Start Local App Server CPU Recording`）。等开始通知出现后，多跑几次「网络诊断」，每次等报告返回。运行「停止录制本地 App Server CPU 样本」（`Stop Local App Server CPU Recording`），在保存对话框中把报告保存为 `~/Downloads/ash-app-server-cpu.json`，然后运行：

     ```sh
     samply load "$HOME/Downloads/ash-app-server-cpu.json"
     pnpm debug:backend:status
     ```

     `samply load` 运行期间，在打开的 Firefox Profiler 中选择刚才记录的 `ash-app-server` 进程及有样本的线程，检查 `Call Tree` 能展开多层调用栈并显示 Rust 函数名。查看完按 `Ctrl+C` 退出 `samply load`，再核对 `pid` 和 `instanceId`。断点、分离和采样均通过后，保留 LLDB 输出及 CPU JSON，再移除本条待办。

## Roadmap · Rust 运行时与 Node 退场

最终目标是让 Rust 承担产品宿主、核心执行与基础设施，移除产品对 Node 运行时的依赖。迁移以实际调用链、打包依赖和进程退出为完成条件；把 Node 文件操作包成 Rust 原生模块、改目录名或另建一套平行业务后端，都不等于 Node 退场。浏览器 JavaScript／TypeScript 与 Node 是不同运行时：界面可以继续使用浏览器能力，Rust 可逐步进入前端计算与渲染流程，不要求先整体重写 UI。

以下是已确定的发展方向，按可验证切片推进，不承诺整阶段已经实现。当前 Electron 是过渡宿主；构建工具使用 Node 与产品启动依赖 Node 分开核对。

- [ ] **产品基础设施迁入 Rust** · 沿实际消费者迁移日志、存储、文件与网络 IO、进程和后台资源管理。每个切片同时删除旧 Node owner、注册与线上消费者，覆盖启动失败、取消、重连、多窗口及退出；日志落盘不能依赖它所诊断的 App Server 业务连接。Electron 仅保留尚未迁走的宿主适配。
- [ ] **扩展与工具运行时去 Node** · 逐项核对扩展、语言服务器及 Electron run-as-Node 的消费者，将已需能力迁到 Rust、Rust/V8、浏览器 Worker 或原生程序。保留作者契约、权限、调试和资源回收语义；无法等价支持的 Node API 依赖须明确迁移或支持范围，不能通过兼容层继续隐式启动 Node。
- [ ] **Rust 产品宿主替换 Electron／Node 启动链** · 闭合窗口、浏览器嵌入、系统集成、原生 IPC、更新、打包和跨平台生命周期，再替换过渡宿主。日志等 Rust 基础模块由 Rust 宿主直接拥有；过渡期内部 helper 随之退出。验收默认产品启动与主要工作流不加载或启动 Node，不能以仍需 Electron Main 的实现宣称完成。
  - 内置浏览器按基础网页浏览验收：打开网页、站内跳转、前进／后退、刷新，以及常见网页的输入和登录。Agent 浏览器自动化和 Electron 专用调试集成不作为退场前置。外部网页使用独立的浏览视图和存储分区，与 Ash 工作台的认证及宿主 IPC 隔离。普通浏览器中的 Ash 继续走独立 Web 入口。
- [ ] **Rust 前端计算与渲染演进** · 沿真实 DOM 更新、布局、文本／差异计算和渲染调度热点选择 Rust／WASM 等切片，以匹配负载测量输入到可见更新、帧时间和内存。保持模型／编辑历史唯一 owner，覆盖 IME、选区、焦点、键盘和无障碍；现有 [WebGPU 渲染任务](#多文件审阅--webgpu) 按其独立范围验收，不把引擎 GPU 合成或 Rust 代码存在当作渲染优化完成。

## 2026-10-08 main 集成交接余项

- [ ] **并行开发** · `/team develop` 已有持久化和冻结工作树绑定，仍缺专用运行时、调度、review/check 执行、RPC/UI 和 SCM 落地。实现前该入口返回不可用。范围见 [Team 工作流](docs/workflows.md#team-workflow)。

## Rust 函数级增量编译

- [ ] **扩展 Rust 函数热更新范围**。泛型实例、布局失效、堆对象、可变借用、drop／unwind、间接调用和其他注册入口仍待实现。[App Server 依赖函数的已验收范围](docs/rust-analysis.md#app-server-依赖函数的原生调用检查)

## Desktop 跨机器验收 · TODO

- [ ] **验收** · 完成指定 Windows 主机真实 Desktop → SSH／Tailscale 全部十步、远端清理和证据 QA；同机 SSH fixture 不能替代跨机器验收。2026-10-19 已通过严格主机校验、公钥登录及原检出的 major10 Windows runtime 构建，真实冷部署一步通过；FILES 在扩展激活超时后的重连中失败，其余步骤未执行。SSH 握手／通道持续不稳定，按用户要求停止重试；待连接稳定后重跑全套并复核远端清理。失败证据保留在 `.build/ash-playwright-mcp/evidence/desktop-cross-machine-windows-major10-2026-10-19T13-46-20-671Z/report.html`，本轮未据此消项。

## AgentHost · TODO

以下新产品能力按用户决定保持独立暂缓范围。

- [ ] **新产品 · Agent SDK／Codex 续接／本地模型／独立 Web 启用**（用户决定先列缺口）：SDK 下载／重载、Codex 专属账号与配额续接、模型安装／server lifecycle、Web 启用设置／context owner 均须先闭合领域契约与生产入口；保留现有多 provider 账号和 Web transport 可用性，不新增空服务。
- [ ] **新产品 · 同步 customization 与附加宿主可选执行能力**：synced OpenPlugin／active-client 分发尚无 Ash producer 与执行策略；附加宿主尚无独立窗口 Git 扩展实例和跨宿主扩展命令契约，`pull`／`push`／`publish`／打开源代码只按真实 provider availability 提供，不能转发主窗口命令；Guardian 远端安装沿现有产品限制。现有通用 GitHub／PR、历史仓库读取、执行默认值和目录权限已按 Session scope 闭合。
- [ ] **新产品 · Cloud Sandbox**（用户决定先 TODO）：先确定服务端实例／仓库 producer、账号和凭证刷新、Session／文件权限及 Provider 归属，再实现连接、目录、模型和会话入口；当前没有对应生产 producer。
- [ ] **新产品 · Mission Control**（用户决定先 TODO）：先确定后端控制与会话事实、认证／credential delegation、共享权限及 Provider 归属，再实现环境与会话入口；不预建镜像状态或转发类。

## Sessions · TODO

- [ ] **远程与容器目录** · 已连接的 Agent Host 可以绑定其发布的目录。切换到其他目录需要远程宿主签发目标目录授权，容器 Provider 还需支持更换挂载源。

Cloud 执行环境随 Cloud Sandbox 暂缓，待确定服务端后接入目标发现和创建。

布局、工作集、Common 与 Changes 契约见 [Sessions](docs/sessions.md)。

## Chat / Speech · TODO

- [ ] **验收前置 · 上游同场景对照** · Ash 当前命令提示、补全、链接及快照已取得 86 项定向回归、2 项链接补验和 Windows Desktop 两个自托管场景的通过证据，范围见 `docs/chat.md`。Actions 的移动命令、工作区选择入口及四个内置 context 来源已完成本地迁移，128 项上下文界面回归、36 项最终定向测试和 macOS Electron 键盘流程通过。后续听写显式注册、New Chat／Helpful 命令契约与 Find 行为已通过本地定向测试，新的 New Chat ID 及附件键盘流程也通过 macOS Electron 自托管。 本轮三个诊断命令、Agent 窗口目录服务装配及日志导出共享入口已通过 IDE／Agent Window 两个 Electron/App Server 场景。本轮插件管理入口及 New Chat 的共享注册／窗口焦点委派通过 89 项定向测试和两个 Desktop 场景。只读 VS Code 源码的测试产物已由其原编译工具补齐，官方 Chromium runner 的 105 项 actions／插件入口测试通过；上游真实桌面的 Plugins 查询、重复打开、搜索焦点及未发送草稿四项语义也已补验。其内置 GitHub／Emmet／Git 扩展产物仍不齐，这组通过结果不覆盖插件安装、授权或 marketplace。Find 的匹配顺序、代码与正文高亮、循环导航、Escape 归焦及草稿保留见 [同场景验收记录](docs/research/chat-actions-alignment.md#验证边界)。剩余的双端界面验收包括 Find 的选区与换行，以及 `chatMoveActions`、`chatExecuteActions`、`chatContext`、`chatNewActions`、`chatTitleActions`、`chatSpeechToTextActions`、`chatDeveloperActions` 的输入、焦点、选区、换行与主题。
- [ ] **PromptSyntax 剩余能力（用户已确认六类均需要）** · 已实现 Skill／Agent／Instructions 的原生 schema 编辑、引用补全与跳转、正文原生文件引用补全、Quick Fix、Agent／Instructions 文件创建与角色管理、保留来源及 digest 的 Skill 执行、从当前已保存 Agent 打开草稿并正常发送，以及项目 Instructions 的审阅导入与后续加载；这些链路已有中英文 Ash 自举与定向回归。已接入用户级 Claude／Codex Instructions 导入、Agent 工具列表 CodeLens 和新聊天浮层。Claude 同步 POSIX PreToolUse 命令可审阅后导入为禁用，重复来源可识别，后端执行继续使用原 Hook 权限。本轮按 Ash 原生范围继续，第三方 harness Hook 兼容与迁移暂缓。原生剩余项包括扩展来源作者契约、模型引用的目录校验（已接入目录补全和引用格式校验）、工具集编辑、通用改写和 URL 入口。当前 Markdown 已可另存为原生 Agent 或 Instructions；逐条沿原 owner 实现并验收，不能以补文件计完成。范围与现状见 [promptSyntax 目录对应](docs/chat.md#promptsyntax-目录对应)，跨产品同场景复核仍待执行。

- [ ] **后端前置** · MCP App sampling、media context 与双向 App tools 按原 Core 权限和能力契约逐项补齐；现有 tools/call、资源、消息/context、CSP、导出、诊断和 fullscreen 保持回归，缺失 capability 不宣告。

输入、渲染、工具与语音职责及历史验证范围见 [Chat](docs/chat.md)。

## 扩展作者 SDK 与开发体验 · TODO

已采用 `@ash/sdk` / `ash.*` 自有作者契约；职责和宿主能力见[扩展架构](docs/editor-extensions.md#0-确定的产品方向)。命令、文档／配置、语言、UI、SCM、Tasks／Debug、Terminal 与 Speech 的已有作者接口及消费者已迁到统一实现，Node、可选 Rust/V8 与可信 Worker 使用同一入口。旧 `vscode` 作者模块、Open VSX 来源、VSIX 扩展安装／运行入口及旧类型依赖已删除；历史记录只保留退休识别、停用、撤权和卸载，不恢复旧授权。纯 TS 示例已通过仓库外安装／编译及真实 App Server 的 Rust 文件读取、授权、越界、取消和停用验证。Rust SDK 继续服务原生能力提供者，文档模型、dirty、撤销与 UI 保持客户端唯一所有权。

后续按[SDK 能力开放原则](docs/editor-extensions.md#sdk-能力开放原则)，从现有扩展的实际阻碍选择最小能力；[能力边界与待复核需求](docs/editor-extensions.md#现有能力与待复核需求)用于定位，不作为逐项补齐 API 的实施队列。

- [ ] **复核 · macOS 原生监听故障来源**：已取得 SIGUSR1 客户端快照，并复现、修复 Ash Rust 构建监听的根目录订阅：同一 10000 次缓存文件创建／删除，旧方案给 daemon 该客户端 10001 条事件，原生 manifest 文件监听为 0；原子保存／缺失恢复／清理回归、真实监听入口审计及开发启动已通过。尚未复现原 PID 355 的 19.3G footprint、notify 热点和注册锁等待，不能将本次订阅修复称为该长期失控的完整根因；旧内存状态已不存在。原故障再次出现时，先取 sample、客户端状态与同步文件操作，按 PID 和计数增量关联。证据及复现入口见 `.build/hmr-investigation/report.md`。
- [ ] **功能 · 文献检索扩展**：后续实现查询、元数据获取及向引用插件提供来源的工具／Skill 链路，PDF 阅读复用内置预览；作者接入遵循本节扩展 SDK 任务。Agent 结构化文档写入仍按下方 Work 文档服务契约另行实施。尚未新增检索代码或迁仓。
- [ ] **测试、打包与安装**：按用户当前要求暂停 `.ashx`，待明确恢复后实施；只读调查已确认可复用 `LocalPluginPackage`、`PluginPackageStore` 和 `PluginActivationAuthority`。计划使用带明确格式标记与内容摘要的 ZIP envelope／payload，严格解压后交同一安装 authority；普通 ZIP／改名 VSIX 拒绝，安装不自动启用或授权，也不冒充签名来源。支持已构建 TS、资源及按平台独立打包的可选原生程序；不在安装时执行构建脚本。补 CLI pack／install 与真实 `pack → install → enable/grant → TS 调 Rust → revoke/uninstall`，覆盖篡改、路径逃逸、重复／链接条目和大小限制。
- [ ] **端到端验收与文档**需以仓库外编辑器项目的已选需求逐段验证 TS 作者入口、类型检查／构建、加载／重载及正式安装／授权／撤权／卸载，覆盖中英文、能力失效和资源释放，并同步 SDK 与平台文档。`.ashx` 阶段继续等待上述暂停任务明确恢复，不以验收要求倒推新增 API。已有 [Rust SDK 导出与进程诊断验证](sdk/docs/development.md) 可供复用。完成后删除对应待办。

## Work / 通用文档 · TODO

产品范围与约束见 [Agent Window 文档工作区设计](docs/workbench.md#document-lifecycle)。

- [ ] **Ash 产品** · Agent 结构化文档编辑经统一文档服务校验模型版本／文件修订、权限和 schema，一次事务可撤销；覆盖打开和未打开资源及过期拒绝。现有 `AppServerTextDocumentHost` 仅闭合普通文本快照和 WorkspaceEdit；须先定义结构化编辑的真实 producer／领域端口及审阅行为。

## 多文件审阅 · WebGPU

- [ ] **Ash 产品 · WebGPU 渲染演进** · 沿现有 `src/ash/editor/browser/gpu/` 的 `ViewGpuContext`、字形图集和可见区渲染接入多文件审阅，先验证可见文本与差异背景这一切片。继续复用 TextModel、DiffModel 和现有虚拟布局，编辑仍进入现有完整编辑器；保留 DOM 无障碍视图、键盘选择／复制、主题与高对比度，以及设备丢失或不支持 WebGPU 时的 DOM 回退。以冻结的真实仓库代码改动对照完整编辑器，覆盖快速反向滚动、遍历全部文件、进入编辑、未保存内容、Undo／Redo、保存与 Git 刷新；分别记录输入到可见更新、帧分布、图层／绘制和 GPU 资源，明确冷暖状态。当前原生预览使用 DOM，浏览器 GPU 合成启用不代表此项已完成；本轮真实负载证据保留在 `.build/ash-playwright-mcp/multidiff-real/`。

## Desktop 启动性能 · TODO

- [ ] **Windows 首启** · Setup 已预置后端包，本地 Code 工作台已拆分协议协商和服务就绪。冷启动复用安装时的 Electron 验证结果，扩展和语言服务在启动子进程时仍校验文件摘要。打包版已授权工作区各五轮，身份检查中位数从 647 降至 347 毫秒，目录准备从 1.11 降至 0.73 秒，端口到完整初始化从 1.54 降至 0.93 秒，启动到首次保存从 5.53 降至 4.78 秒。Windows 打包已预先合并主进程模块。原生安装对照各一次，主进程应用模块加载从 4.14 降至 1.46 秒。重新编译 Setup 后的原生新安装验证中，首个窗口在 2.95 秒创建，空工作台在 8.75 秒就绪，之后打开新工作区到首次保存为 6.34 秒。后续已并行启动渲染端连接和贡献注册，并将远程 Agent Host 实现和探测移出初始加载。同一路径的打包版对照使用预置配置并逐轮重启后端，各五轮首个命令中位数从 2.22 降至 2.12 秒。新配置对照各两轮，改动后首个命令为 4.07–4.27 秒，其中端口到完整初始化为 2.57–2.66 秒。本地 F1 和原生目录选择已从完整 `initialize` 中解耦。暂停初始化时验证了选择目录，恢复后在原窗口授权和保存。新版 Setup 原生首装一轮，首窗 2.88 秒、F1 搜到打开文件夹 5.53 秒、App Server 完整初始化 8.13 秒、工作台恢复 9.16 秒。剩余工作是缩短首次开窗后的本地贡献加载和后台冷初始化。该轮贡献导入耗时 1.92 秒，端口到完整初始化耗时 3.22 秒。原始数据在 `.build/startup-trace/windows-installed-20261105/` 的 `ready-{baseline,candidate,native-install}.json`、`empty-native-{modules,bundle}-probe.json`、`empty-final-native.json`、`renderer-progressive-matched{,-fresh}.json` 和 `local-startup-native.json`。
- [ ] **评估** · 基于已采集的入口清单和四组 CPU 证据，验证选定语言资源的惰性加载生命周期；候选需比较静态 JS、首次功能成本及四组重复启动，不凭 87.6% 静态语言资源占比宣称启动收益。
- [ ] **复核** · 旧启动诊断的部分 F1 失败仍未复现、未归因。当前 macOS 激活原生窗口的 F1／命令列表／Escape 焦点恢复回归已通过；名义 hidden 对照在观测时也实际可见且有焦点，不能据此认定隐藏窗口导致旧故障。保留历史失败产物及新的焦点／键盘到达记录，继续核对旧批次的条件；范围见[启动复核](docs/archive/desktop-startup-measurements.md#2026-10-18-f1-本机复核)。

### Windows 首用基线与 Zed 对照

Windows 11 22631、i5-12600KF。Ash 使用打包 `dev-small` 和隔离配置。已授权组保留操作系统文件缓存，表中为五轮中位数，单轮和两轮另行标明。Ash 用 Playwright 观察正文和编辑焦点，再输入并核对落盘字节。Zed 1.26.2 用原生窗口输入探针，以实际保存的内容回溯首次接受输入。两种探针的开销和判定点不同，目标是达到同机 Zed 的约 0.4 秒可编辑、0.8 秒落盘量级，验收前先统一探针。

| 场景                                                                             | 发起操作到可用                                                                                                                               | 证据                                                   |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Ash 已授权本地 `.txt`，每轮停后端，编辑器与窗格解耦前 → 后                       | 首窗观察 0.442 → 0.474 秒，正文 2.518 → 2.601 秒，可编辑 2.533 → 2.655 秒，首次保存 2.759 → 2.871 秒                                         | `startup-deep-editor-gate-ab-preauthorized.json`       |
| Ash 已授权本地 `.txt`，同一目录索引构建，停后端 → 复用后端                       | 可编辑 2.705 → 2.355 秒，首次保存 2.929 → 2.581 秒                                                                                           | `startup-deep-ed-mix{,-warm-daemon}.json`              |
| Ash 已授权，普通文件夹／含 Git 工作区，同一轮目录优化后的构建                    | 首正文 2.572／4.312 秒，首次保存 2.851／4.567 秒                                                                                             | `startup-deep-directory-summary.json`                  |
| Ash 已授权普通目录，停后端，Git 同步发现 → 按需发现                              | 首正文 2.779 → 2.627 秒，可编辑 2.846 → 2.681 秒，首次保存 3.132 → 2.930 秒                                                                  | `startup-deep-git-first-use-current-ab-retry.json`     |
| Ash 已授权 Git 仓库，停后端，Git 同步发现 → 按需发现                             | 首正文 3.779 → 3.573 秒，可编辑 3.794 → 3.588 秒，首次保存 4.015 → 3.805 秒                                                                  | `startup-deep-git-first-use-current-git-ab.json`       |
| Ash 已授权本地 `.txt`，停后端，关闭编辑器恢复，完整目录等待 → 优先交付编辑器声明 | 首窗观察 0.447 → 0.442 秒，首正文 2.510 → 2.511 秒，可编辑 2.534 → 2.555 秒，首次保存 2.772 → 2.786 秒                                       | `editor-declarations-ab-summary.json`                  |
| Ash 已授权本地 `.txt`，停后端，开启编辑器恢复，完整目录等待 → 优先交付编辑器声明 | 首窗观察 0.445 → 0.436 秒，首正文 2.510 → 2.469 秒，可编辑 2.552 → 2.492 秒，首次保存 2.784 → 2.792 秒                                       | `editor-declarations-restore-ab-summary.json`          |
| Ash F1 搜到打开文件夹，打包版预置配置／新配置                                    | 预置配置 2.119 秒，新配置 4.067–4.268 秒（两轮）                                                                                             | `renderer-progressive-matched{,-fresh}.json`           |
| Ash 原生 Setup 首装空窗，两次独立单轮                                            | 首窗 2.881 秒、F1 5.531 秒、完整初始化 8.127 秒、工作台恢复 9.156 秒。另一轮空工作台 8.749 秒就绪，从已开的空窗选新工作区到首次保存 6.337 秒 | `local-startup-native.json`、`empty-final-native.json` |
| Zed 已授权本地文本，每轮退出 Zed                                                 | 首窗 0.378 秒，可编辑 0.378 秒（0.355–0.451），首次保存 0.818 秒（0.797–0.940）                                                              | `zed-native-reference.json`                            |

从源码看，Zed 的本地 `BufferStore` 直接向本地 `Worktree` 读文件，在应用后台执行器创建文本缓冲。扩展宿主启动时读已有索引，过期后在后台重建。Ash 首文件经过 Electron、carrier、managed App Server 和 Workbench 恢复。Zed 各内部阶段的实测耗时仍待采集。[Zed 本地文件路径](https://github.com/zed-industries/zed/blob/fda552edce4ab52373ebaaff168bd7417bd8010b/crates/project/src/buffer_store.rs#L690-L727) · [Zed 扩展索引](https://github.com/zed-industries/zed/blob/fda552edce4ab52373ebaaff168bd7417bd8010b/crates/extension_host/src/extension_host.rs#L410-L455)

### 首文件在等什么

以下阶段以编辑器与窗格解耦后的 `.txt` 冷后端五轮为基线，另标不同批次。端到端由测试进程计时，阶段由各自进程计时。carrier 可在 Renderer 请求端口前启动，目录及校验也有父子跨度，各行和子项分别读，不能累加成总耗时。

| 路径与归属                              | 已测到的等待                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Electron Main 和 Renderer 入口          | 首窗观察 474 毫秒（435–539），首窗到可编辑 2181 毫秒。Renderer 从 splash 到开始取端口 315 毫秒。历史原生首装单轮 Main 模块合并前后为 4.135 → 1.464 秒，另一轮首装 Renderer 本地贡献导入 1.921 秒。当前首窗前的 Windows 映像加载与 Main 执行占比待拆。                                                                                                                                                                                             |
| Renderer／Main 连接                     | 取端口 23 毫秒，有一轮 176 毫秒。端口交付到协议协商完成 261 毫秒，协商完成到初始化确认 188 毫秒，端口交付到初始化确认共 449 毫秒。原生首装单轮同一后半段为 3.225 秒。                                                                                                                                                                                                                                                                             |
| Rust carrier 与 managed App Server 启动 | 打包版 carrier 的 `connect` 入口先按安装摘要验证后端，141 毫秒。选定进程身份的 `executable-identity` 349 毫秒，包含后端 SHA-256 170 毫秒和 Electron SHA-256 171 毫秒。启动并等待 managed App Server 229 毫秒，创建进程 8 毫秒、操作锁 1.4 毫秒、daemon probe 约 0.1 毫秒。后端自己的 `managed-bind` 131 毫秒，其中发布身份前自校验约 119 毫秒。                                                                                                   |
| Rust 工作区准备和协议处理               | `directory-open` 185 毫秒，其中服务构造 36 毫秒、工作区装配 107 毫秒。Git 发现占该装配 80 毫秒，初始目录打开及授权检查约 0.7 毫秒。历史 Git 工作区对照目录打开 553 毫秒，其中 Git 发现 393 毫秒。复用后端时目录打开约 1.3 毫秒，冷后端的 `initialize` 处理约 2.5 毫秒。                                                                                                                                                                           |
| 扩展目录与 Renderer Workbench           | 初始化确认到 shell 就绪 303 毫秒，shell 到工作台完全恢复 622 毫秒。Rust 内置目录 173 毫秒。拆窗格前的配套打点显示，窗格完成后到声明目录提交仍有 350 毫秒（332–386），从工作区配置就绪算起为 255 毫秒，之后到服务贡献就绪约 43 毫秒。历史 54 包扫描中，枚举 45、文件身份与元数据校验 167、读取 55、哈希 20 毫秒，目录锁最大约 0.2 毫秒。可校验的小型索引把 Rust 目录从 311 降至 162 毫秒，同组可编辑 2.850 → 2.705 秒，首次保存 3.102 → 2.929 秒。 |
| 编辑器输入和保存                        | 拆窗格前的空草稿样本中，开始恢复编辑器到草稿恢复结束约 2 毫秒。暂停窗格的单轮仍在 2.527 秒可编辑、2.738 秒落盘，普通窗格已不再是首文件的必要等待。最新五轮可编辑到确认落盘为 223 毫秒，包含测试输入及读盘轮询，文件读写、保存前检查点和 UI 焦点尚缺各自的端到端配对。                                                                                                                                                                             |

Git 首次发现已由 watcher 或首个 Git 查询接手。使用同一 Electron、前端、carrier、协议和授权条件的打包对照，普通目录的同步 Git 发现从 91 毫秒降到约 0.06 毫秒，`directory-open` 从 204 降到 109 毫秒。小型 Git 仓库对应为 342 → 0.06、451 → 111 毫秒。Git 组从保存后打开 SCM 到看到已修改文件为 979 → 975 毫秒。两个场景每个变体各五轮，正式样本均通过。SCM 观察在首文件保存后进行。

扩展声明目录先交付已校验的编辑器关联、语言识别、配置和键位。当前配色与编辑器恢复同步，其他配色、图标、snippet 和语言配置资源在后台加载。打包版暂停扩展资源读入时，普通文本使用了工作区配色，保存时按工作区配置移除尾部空格并补齐换行。Markdown 自定义预览在完整重启后恢复未保存草稿，并在资源仍暂停时成功落盘。证据为 `editor-declarations-held-save.json`、`editor-declarations-held-draft.json`。

拆分前后使用相同的 Electron 和 Rust 二进制、授权目录、配置及硬件 GPU。每组各五轮，交替启动。关闭编辑器恢复的普通文本组中，Renderer 等扩展目录快照为 578 毫秒，之后校验、本地化与声明注册为 206 毫秒。主题启动 284 → 262 毫秒，shell 到编辑器就绪 610 → 538 毫秒。后台扩展资源耗时 436 毫秒。候选包的 carrier 可执行文件身份确认 337 毫秒，等待 managed App Server 启动 230 毫秒，工作区打开 115 毫秒，协议 `initialize` 处理 3.2 毫秒。这些计时有重叠。两组的首文件可编辑和首次落盘区间均重叠。逐轮数据为 `startup-deep-git-first-use-editor-declarations-{plain,final}-ab.json`，其中 `final` 为开启编辑器恢复组。

对照已跑过硬件／软件合成（可编辑 2701／2656 毫秒，保存 2924／2884 毫秒）、编辑器 WebGPU 开／关（2674／2730、2891／2912 毫秒），样本范围重叠。主题校验复用和小资源内联原型已撤回。小资源内联将首文件前的资源打开、读取和释放请求从 434 降到 158，可编辑却从 2632 到 2701 毫秒，首次保存从 2879 到 2908 毫秒。原始证据根目录为 `.build/startup-trace/windows-installed-20261105/`，阶段与实验汇总为 `declarative-catalog-and-zed-summary.json`、`startup-deep-directory-summary.json`、`startup-rust-gpu-ab-summary.json` 和上表的同批样本。

### 专项优化

- [ ] **Windows 首窗阶段测量** · 拆分系统加载、Main 入口及 Renderer 首批脚本的耗时。
- [ ] **首文件与首次保存尾段** · 配对记录启动文件交付、首读 RPC、编辑器构造、焦点到首个输入、备份检查点、首写 RPC 和落盘确认。分开队列等待、后端处理和测试轮询。保留曾拒绝草稿写入的 `ServerOverloaded` 样本，记录请求阶段和并发负载后复现。
- [ ] **统一基准探针** · 两个应用用同一个 Windows 输入与磁盘观察器跑同一份本地文本，记录首窗、首个被接受的键盘输入、首次落盘。Ash 另测首个 F1 命令和授权后打开目录。原生新装、新配置首次授权、已授权停后端、复用后端、Git 工作区分组，基线和候选各至少五轮，保留每轮数据和失败。2026-11-14 已完成 Ash／VS Code 各五轮 CDP 输入与落盘对照；原生对照仍受阻：VS Code 窗口无法获得前台，Zed 冷启动轮没有输入落盘证据。待在能完成原生交互的会话中复核，不与历史 Zed 探针混合排名；范围与有效样本见[安装准备复核](docs/archive/desktop-startup-measurements.md#2026-11-14-安装准备与进程冷启动复核)。

复测命令与基线见[启动测量](docs/desktop-startup.md)；新优化先证明收益，再决定是否保留。

## 数据链路性能 · TODO

测量入口与约束见[审计与测量](docs/research/ash-app-server-data-path-audit.md)。以下先量化，再决定方案，不能把隔离 microbenchmark 当成整条 Desktop 收益。

- [ ] **测量** · 量化 receive／assemble／decode／parse／schema／adapter／apply／paint 阶段、队列 bytes／elapsed 与真实 task yield；核对 ACK 跟随消费和跨进程时钟关系。
- [ ] **测量** · 把后端结果构造和 writer／producer 等待纳入资源准入测量，评估有界数据／控制输出契约与同连接队头阻塞；不靠降低既有文件上限掩盖成本。

### App Server 持续重载下的混合请求长尾

2026-12-26 在 M5、24 GiB、macOS 27.0.1 上用 ci-test 构建测量。为隔离并行改动，两组固定了逐次核验磁盘的搜索实现。合并后的搜索版本需要重新建立基线。单并发静态目录 65,536 次混合请求的 p99.9 为 2.368 ms。

| 路径                      | 新版混合请求 | 整轮 p99.9 |    分钟 p99.9 范围 | 低于 100 ms 的分钟 |
| ------------------------- | -----------: | ---------: | -----------------: | -----------------: |
| Electron 隐藏窗口         |    6,852,608 |    91.4 ms |      75.5–112.4 ms |            13 / 15 |
| Python asyncio 直连 stdio |    5,074,944 | 131.153 ms | 109.454–191.406 ms |             0 / 12 |

- [ ] **先复现共同停顿**。旧版直连诊断中，2,289 个超过 100 ms 的请求有 2,090 个在服务端写完后消耗过半时间。新版慢请求中，94.6% 在同实例同轮前后 32 个完成位置内还有其他方法一起变慢。按请求 ID 和帧末字节偏移对齐写入返回、管道可读、线程唤醒、实际上核、读取回调、解码和调用方恢复。记录线程 CPU 时间、运行队列等待、不可中断等待及采样缺口。核对跨进程时钟误差，避免把 RUNNING 采样直接算成占用 CPU。
- [ ] **拆开消费实验**。固定服务端和原客户端对照，分别替换事件循环、JSON 编解码和有界分批读取，再试独立接收线程。先前 uvloop、orjson 与分批读取同时启用且遇到外部编译，无法分摊收益。分别统计读到帧和业务调用方恢复的时间，检查是否把等待转移到下游。覆盖慢消费者、大帧碎片、取消、断开重连和响应乱序，核对内存上限及 ACK 时序。
- [ ] **跟踪配置批次**。Electron 配置读取 p99.9 仍有 110.9 ms。按批次记录生产者等槽、SQLite 版本读取、配置与 hooks 校验、凭据存储访问、结果发布及最后一个跟随者完成的时间。复盘超过 200 ms 的 95 个请求，其中配置 74 个、搜索 21 个。单独验证 64 KiB 交付阈值和 Electron 小块窗口，保留外部编辑即时可见、断开状态复核和逐请求取消语义。探针只记耗时、大小和关联编号。
- [ ] **固定验证条件**。两个独立工作区各保持 64 个在途请求，后台持续运行两个 rustc 和八组各三线程的监听测试。每轮交替执行 4,096 次普通读取和 4,096 次混合请求，混合等分文件搜索、配置读取、项目列表和工件列表。每次混合前外部修改 32 个目录共 1,024 个文件中的一个时间戳，检查总数和前 100 项完整顺序，单列旧结果比例和可见延迟。记录版本、后台完成速率和额外负载，前后各跑 65 秒同版本对照。
- [ ] **验收**。Electron 连续至少 15 分钟，原直连至少 12 分钟。两条路径整轮和每个完整分钟的混合 p99.9 均低于 100 ms，单并发混合 p99.9 保持低于 3.795 ms。按全部请求取最近秩，保留分实例、分方法吞吐、超 100 / 200 ms 次数、最大值、错误和超时。核对结果正确性与背压边界，另用固定到达率检查闭环测试遗漏的积压。

## 发展候选（未排期）

保留后续发展方向，不作为当前交付缺口或已承诺范围。选中一项后，按实际用户入口、唯一 owner、依赖和验收场景转入上面的功能待办。下表中的前置条件尚未完成，不能据此宣称已有对应能力。

| 方向                                       | 用途与进入实施的条件                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 统一诊断包导出                             | IDE 与 Agent Window 已有 [Agent Host 调试日志包](docs/chat.md#调试日志导出)，包含客户端日志、Session 所属本地／SSH 宿主的进程日志与现存轮转文件、当前会话执行证据，以及当前 Chat／子 agent 已录制的请求和响应正文。manifest 记录录制状态、范围、限额和收集问题。更广的通用诊断包仍未排期：`feedback/prepare` 的构建、活动统计、响应诊断和指标快照尚未接入该入口，新增来源须沿其 owner 的真实收集契约接入。 |
| Sessions 跨客户端审阅与 provider changeset | 当前 read marker 只属于窗口并绑定 revision。需要跨客户端 reviewed-file、transient/provider changeset、隔离或反馈评论时，先确定共享领域契约和真实消费者，不因上游身份模型不同新增 facade。                                                                                                                                                                                                                  |
| Configuration 其他契约                     | configuration variables、Remote User、缓存默认值／实验覆盖、跨 profile 规则，以及 registry／schema、typed parse/serialize、控件描述与 `ashBinding` 均按具体调用需求复核，不按上游成员表整体补齐；Rust `config.toml` 的编辑入口仍归其宿主。设置呈现与接入规则见 [Settings 接入边界](src/ash/workbench/contrib/preferences/README.md#职责归属)。                                                             |
| 托管策略强制新鲜度门禁                     | 当前生产账户映射仅 `ChatDefaultModel`；未接入 `forceRemoteSettingsRefresh`、跨重启的刷新要求或执行端门禁。若纳入企业治理，先确定 Ash 管理来源、作用域、启动／重载要求及 App Server 执行 owner，再贯通 pending／blocked／satisfied、显式恢复和跨端校验；普通网络失败不自动升级为全产品 AI 禁用，Renderer 禁用输入不作为执行端强制保证。                                                                     |

### Rust 分析缓存持久化（暂缓）

2026-10-23 用户决定先使用内存缓存，持久化留作后续工作。当前保持按需分析、默认保留已启动服务，自动闲置回收可选；实现和设置见 [Rust 语言支持](extensions/rust/README.md#analysis-cache-and-memory)。

- 引擎：从 RA 的依赖 crate 名称解析结果（DefMap）验证 Salsa 持久化，恢复输入、ID 映射和查询依赖；进程真正退出后，只重算源码变化及受影响的查询。核对文件增删、Cargo 配置、features/cfg、工具链和过程宏变化；未保存编辑仍由编辑器拥有。
- 磁盘与设置：后端统一管理跨工作区容量、最近使用时间、过期清理和读写租约；覆盖低磁盘空间、损坏及未完成写入、多窗口和手动清理。10 GiB 总量、30 天保留期只是待实测的初始建议。能力落地后再提供开关、容量和保留天数的直接输入控件。
- 验收：用真实 RA 进程退出／恢复验证补全、跳转和增量失效，记录首次请求耗时、内存峰值及磁盘占用；覆盖崩溃、版本升级和清理并发。参考 [Salsa 恢复测试](https://github.com/salsa-rs/salsa/blob/master/tests/persistence.rs)与 [gopls 分层缓存设计](https://go.dev/blog/gopls-scalability)。

## Chat · 独立后台 Shell

- [ ] VS Code 的 Detached Shell 可独立于 Agent 运行。Ash 的 `shell-session` 由原 Turn 和目录授权管理，现有后台列表覆盖这些命令。支持独立运行前，需定义跨 Turn 的授权、停止和回收契约，并验证权限撤销及连接断开。
