# Desktop 前端启动测量

本页分别记录安装准备、进程冷启动、复用后端和源码开发启动。进程冷启动停止应用及其后端，但保留操作系统文件缓存；全新配置的首次装包和源码构建等待单独计量。历史数据按日期、产物及观察方式读取，不能直接比较不同场景的耗时。

Windows Setup 在安装阶段执行 `prepare-desktop`，默认准备 `%USERPROFILE%\.ash`，也支持安装进程的 `ASH_HOME`。Desktop 默认读取同一目录。连接时已有选中包便直接复用；没有选中包才进入首次安装兜底。因此，新建测试 `ASH_HOME` 会绕过默认配置中已完成的安装准备，不能代表日常配置的进程冷启动。

## 如何复测

Desktop Code 和 Agents 窗口的命令面板提供「启动性能」「导出启动性能报告」和「报告启动性能问题」。报告读取当前窗口已有的 Renderer 标记，不等待终端或扩展宿主。问题报告只在勾选「附带启动性能数据」后包含同一格式的摘要。跨进程诊断和多次启动对照继续使用下面的 trace。

报告按耗时列出阻塞启动和阻塞恢复的 Workbench contribution。每行只计同步构造，不包括构造发起的异步任务或后续恢复回调。

### Code 与 Agents 启动回归

使用准备好的同一检出构建采样。每轮启动已授权的隔离配置，Code 恢复已提交 Git 工作区中的 `main.ts` 并验证可编辑，Agents 等待预置会话出现在历史列表。Agents 另计从点击会话到已保存目标显示的首开耗时。每种场景采五次，样本之间退出 Electron 并停止 App Server，不清操作系统文件缓存。准备配置和种子数据不计入测量。

```sh
pnpm run pretest:smoke:desktop
ASH_DESKTOP_STARTUP_READINESS=1 pnpm run smoketest-no-compile test/smoke/areas/windows/desktop-startup-readiness.spec.ts --output .build/startup-readiness/baseline
python3 scripts/desktop_startup_trace.py <基线目录中的报告.json> <候选目录中的报告.json>
```

候选运行使用不同的 `--output`，保留两个 `desktop-startup-readiness.json`。比较输出保留各样本、失败和中位数，拒绝不同环境或配置的报告，不设耗时门禁。可用时间从测试发起启动算起，外壳和恢复时间从当前窗口开始导航算起，两个时钟不能相减。

采样开始和结束时分别核对 Renderer、Main 入口和 App Server 的产物标识。避免同时重建所用产物，也可用 `ASH_SMOKE_DESKTOP_DIRECTORY` 指向同一检出的已准备产物快照。

### 跨进程启动追踪

在仓库根目录构建并运行：

```sh
ASH_DESKTOP_STARTUP_TRACE=1 pnpm run pretest:smoke:desktop
ASH_DESKTOP_STARTUP_TRACE=1 pnpm run smoketest-no-compile test/smoke/areas/windows/desktop-startup-trace.spec.ts
python3 scripts/desktop_startup_trace.py <基线报告.json> <候选报告.json>
```

准备脚本需要支持 `tomllib` 的 Python。启动标记由源码对应阶段的 owner 发出；`ASH_DESKTOP_STARTUP_TRACE=1` 在构建时让 `build/desktop/vite/desktopStartupTracePlugin.ts` 校验这些标记未丢失，运行时开启 Main 连接诊断。插件不重写源码。报告记录后端和渲染产物编号，写入 `.build/startup-trace/desktop-*/desktop-startup-trace.json`，测试也会附加同一文件。每个构建测量四组，每组五次：新配置与首次授权、已授权但后端停止、复用运行中的后端、仅 UI。配置目录每次重新创建；操作系统文件缓存不清空。

`readyMs` 从 Playwright 发起启动请求计时，到工作台可用为止，包含 Electron 启动、窗口创建、授权操作和测试轮询。渲染进程中的 `responseEndMs` 与 `ash.*` 标记共用该窗口的 Performance 时间轴，可以比较脚本执行、连接和 Workbench 创建；两个时钟不能相减。报告还保留各次原始值与错误，比较脚本只给描述性中位数，不设置耗时门禁。Main 的校验、carrier 创建、端口交付、首个写入／回传和初始化确认使用 Main 自己的 Performance 时间轴，以端口 nonce 与 Renderer 关联；只比较各进程内部时长，不跨进程相减时间戳。首个载荷回传包含 carrier 和协议握手，不能解释成 Rust 初始化函数耗时。Renderer 的三个端口阶段 mark 使用当前 lease nonce 后缀，只保留当前 lease；替换、acquire 失败或 dispose 会清理本 lease 的名称，晚到确认不会重新生成旧 mark，也不会清理并行 transport 的记录。采集器只归一化这三个名称，保留原 nonce 和 startTimeMs，报告格式及计时起止点保持不变。

开启诊断时，每个本地 carrier 在创建时获得独立追踪 ID；Main 将实际子进程 PID 与 Renderer 当前端口 nonce 配对，Rust 在私有 connection prelude 中把该 ID 和 carrier PID 传给 managed 后端。健康 probe 使用独立的 `probe` scope，实际连接使用 `connection` scope。Rust 只记录本进程 `Instant` 时长、固定阶段名及进程身份；作用域结束包含错误返回，不单凭记录存在判断成功。关闭诊断时不发送该额外字段，普通连接的 prelude 不变。该诊断应使用本检出准备的匹配包，旧后端可能拒绝它不认识的诊断字段。

报告增加 `rust` 样本与 `rustClock` 条件。采集器从 Main 已有的脱敏 carrier 诊断和 managed 日志读取有界结构，按同一追踪 ID／carrier PID 配对；不同 ID、PID、nonce 或缺少阶段会使比较不完整。用于定位日志的额外健康查询发生在启动和首次功能操作全部计量之后，避免诊断查询提前预热首次功能；旧配对批次的日志查询位于首用前，比较时必须保持报告中的首用条件一致。Rust 的选择、哈希、probe、目录打开和 initialize 有嵌套关系，不能相加或与 Main 时间戳直接相减。

就绪之后，场景再从 Explorer 打开合成 `main.ts`，核对实际编辑器正文，随后点击标题栏命令搜索、输入 `>` 打开命令面板并核对可见选项。报告单独保留这两个首次使用的观察时长；仅 UI 组没有可用后端，因此只测命令面板。用 `ASH_DESKTOP_STARTUP_PROFILE=1` 另跑同一命令，每组单独采一次并保存首秒 Chromium CPU trace（含 V8 CPU samples）；诊断整批不能与无 profile 批次混比。静态依赖的字节数与文件清单在构建的 `build-metrics.json` 中，报告保存摘要和连同 `build-assets.json` 的组合哈希。

## 2026-09-27 基线

macOS arm64，本机正式构建；报告为 `.build/startup-trace/desktop-2026-09-28T02-14-04-284Z-7671/desktop-startup-trace.json`。二十次启动均成功。

| 场景             | 发起启动到可用的中位数 |
| ---------------- | ---------------------: |
| 新配置、首次授权 |                 870 ms |
| 已授权、后端停止 |                 740 ms |
| 已授权、复用后端 |                 638 ms |
| 仅 UI            |                 559 ms |

复用后端的渲染进程中位数：页面响应结束到 `DesktopMain.open()` 约 95.5 ms；获取连接端口约 37.6 ms；端口获取后完成协议初始化约 19.0 ms；初始化后完成工作区设置约 15.8 ms；Workbench 创建约 84.2 ms。Workbench 内部的服务、外壳、可见视图恢复分别约 21、17.3、43 ms。诊断性细分显示，可见聊天视图约占恢复阶段 30 ms，其中输入编辑器约 23 ms。这些阶段位于同一窗口时间轴，但各中位数来自不同样本，不应直接相加成总耗时。

新配置样本中，协议初始化后的工作区设置阶段约 136 ms，包含首次授权与后续请求。它说明新用户启动体验，但不能拿来评估纯前端的脚本优化。

## 2026-09-27 聊天输入框优化

`ChatInputEditor` 原来会给每个聊天标签装载整个代码编辑器扩展集合。现在只装载占位提示和聊天命令、技能补全所需的扩展。测量构建在相同机器上各启动 20 次，四组聊天输入框创建阶段的中位数从 23.8–25.5 ms 降至 18.1–19.2 ms；Workbench 创建阶段从 76.8–88.1 ms 降至 68.9–78.7 ms。端到端中位数四组均下降 11–34 ms，但它还包含进程、连接和测试轮询的波动，不能把整段下降都归因于输入框。

保留的界面验证覆盖输入、补全、键盘焦点、尺寸和占位提示。测量时额外加入的聊天组件细分打点在确认耗时后已从构建插件移除。

## 后续测量入口

入口加载与连接往返的剩余调查见 [Desktop 启动性能 TODO](../TODO.md#desktop-启动性能--todo)。聊天输入框扩展缩减已经完成；输入框是首屏可交互内容，不能通过提前报告就绪隐藏创建时间。新增优化均使用上面的四组样本、首个功能使用成本和相关输入／焦点回归共同判断。

本次试过让模式贡献与连接并行，以及在连接时加载 Workbench 模块。两次试验都未在复用后端与仅 UI 场景得到稳定的端到端收益，因而没有保留。后续改动以这些场景的重复测量和对应功能测试为准。

## 2026-10-18 入口与连接复测

本轮补齐了同一端口 nonce 的 Renderer／Main 记录，以及就绪之后的首次功能断言；没有凭静态大小拆包，也没有修改连接顺序。最终有效报告为 `.build/startup-trace/desktop-2026-10-18T20-55-55-455Z-65841/desktop-startup-trace.json`：四组各五次，20 次启动、15 次实际文件打开和20 次命令面板打开全部成功；复用组的 daemon PID 不变。首次授权仍由 Playwright 点击真实信任按钮，独立留在 fresh 组。

环境为 macOS arm64、Darwin 27.0.0、Apple M5／10 个逻辑核；开发构建使用 Electron 44.4.5／Chromium 152.0.7977.130，Playwright runner 使用 Node 24.21.0。后端为 `sha256:14c7a0dd270d7205e710c9d9a148bccd0f27590a6217bf3e97df9aff67dd84d5`，最终 renderer 清单组合哈希为 `sha256:c222d0b631dee7ab690ef78e2f6e03c2ef1c6cfa09979d78cb14ca81f128d406`。源码基于 `b1005bb5667957ad4df3071385503674e7a74412` 加未提交变更，完整 tracked diff 的 SHA-256 是 `7c7b4e7c5f0f87bd6068f45318f9d13042c0c05c0467e868f306a406f3a69e49`；具体编译结果以产物清单为准。采样期间其它测量和重型构建串行，但外部 VS Code Plugin 进程仍占约一个核，因此以下是当前环境的描述性基线，不能与九月数据直接作优化归因。

| 场景             | 启动到可用的五次原值（ms）   | 中位数（ms） | 首次文件打开（ms） | 首次命令面板（ms） |
| ---------------- | ---------------------------- | -----------: | -----------------: | -----------------: |
| 新配置、首次授权 | 2076、1816、1847、1778、1815 |         1816 |               70.9 |              128.4 |
| 已授权、后端停止 | 1422、1414、1443、1398、1389 |         1414 |               61.8 |              123.8 |
| 已授权、复用后端 | 862、907、854、879、835      |          862 |               63.0 |              125.1 |
| 仅 UI            | 704、686、675、715、676      |          686 |                  — |               89.7 |

首次功能时间是 Playwright 操作到独立 DOM 断言的观察时长，包含自动等待和输入处理，不能解释成纯模块加载 CPU。

同一窗口的阶段中位数如下；每列分别取中位数，不应把这些值相加构造一个虚拟样本。

| 场景             | responseEnd → open（ms） | 贡献加载（ms） | 端口获取（ms） | 端口后初始化（ms） | 初始化后工作区设置（ms） | Workbench 创建（ms） |
| ---------------- | -----------------------: | -------------: | -------------: | -----------------: | -----------------------: | -------------------: |
| 新配置、首次授权 |                    176.1 |          114.9 |            1.5 |              529.3 |                    393.7 |                169.9 |
| 已授权、后端停止 |                    185.9 |          106.0 |            1.4 |              520.7 |                     35.0 |                160.2 |
| 已授权、复用后端 |                    174.2 |          106.0 |            1.3 |                3.1 |                      2.7 |                165.9 |
| 仅 UI            |                    174.6 |          107.4 |            0.7 |                  — |                        — |                109.1 |

Main 的同 nonce 记录将慢等待进一步隔离出来：三组连接的 validate 中位数均为0.13 ms，carrier 就绪后端口交付约0.36–0.37 ms；首个写入到首个回传，新配置／停止后端分别为527.7／519.1 ms，复用后端仅1.7 ms。首个回传之后完成 Main 初始化确认约0.9–1.3 ms。carrier 在 acquire 前已由启动 owner 创建，因此报告要求 `carrier-ready`，不把缺少当前 acquire 内的 `launch` 误判成没有启动进程。数据将下一轮冷启动调查指向 carrier／后端；它尚未分开 Rust daemon 的选择、probe、目录 runtime 打开与 App Server initialize，不能直接删除兼容性校验或某次请求。

### 构建清单与 CPU 证据

最终 Desktop Workbench 入口静态依赖为 **1,349,127 B／62 个 JS chunk**，其中 localization 命名的 catalog 与消息 chunk 共1,181,898 B（87.6%），同时包含英语和中文。首屏还会动态加载贡献模块，故这个静态总量既不是首屏全部传输量，也不是每个模块的执行成本。完整清单保存于 `.build/investigations/desktop-startup-2026-10-18/build-metrics-final.json` 和 `build-assets-final.json`。

另一次独立诊断在 `.build/startup-trace/desktop-2026-10-18T20-48-33-040Z-50613/` 留下四个首秒 trace，共记录四组 Renderer V8 CPU samples。贡献加载阶段分别为125.8、138.5、125.2、118.5 ms；可归到 JS 函数的采样 self time 约43.6–45.7 ms，另有66.1–78.4 ms 的 `(program)` 样本，不能把整段间隔都归入某个 JS 函数。每个 trace 的模块编译事件累计约11–12 ms；首秒诊断有 profile 开销，且新配置／停止后端组未覆盖完整 Workbench 创建。复用／仅 UI 两个完整创建区间的 JS 函数采样 self time 分别约166／128 ms，热点分布于已有编辑器配置、merge、实例化和布局所在的共享 chunk；没有得出一个可安全推迟且已证实收益的模块切片。解析结果及分析脚本位于 `.build/investigations/desktop-startup-2026-10-18/`。

### 失败记录与后续范围

早期诊断中有一次把预建 carrier 当作缺少 launch，另一次错误地用 Electron `contentTracing.stopRecording` 停止 Chromium 的启动 trace；两者是测量入口问题，已经修正。后续4 次 CPU 诊断及一个被停止的无 profile 批次，在就绪之后的 F1 命令面板入口失败；CPU 文件只用于分析已经发生的首秒启动，整批不计入有效启动／首用基线。首批 F1 成功与后来失败的报告源码 revision 均为 `d7485e6e5`，不能归因于某个并发提交，具体 F1 原因仍未定位。最终批次使用产品现有标题栏命令搜索按钮，完成同一命令面板的真实打开与选项断言；这不构成 F1 回归通过。

本轮没有可归因的启动优化前后收益，也未修改模块加载和后端兼容性契约。当时留下的两项工作为选定语言资源的加载生命周期和冷连接内部 Rust 阶段配对；后者现由本页的连接配对诊断承接。候选继续覆盖四组和首次功能成本，通过数据决定是否保留实现。比较脚本已防止把 profile 批次混入无 profile 对照，并把 nonce 不匹配的 Main 阶段判为不完整。Python 比较回归12 项、Main／automation 类型检查、prepared Desktop 构建和最终真实 Desktop 场景均通过；所有本次测试拥有的窗口及后端已退出。

提交前的生命周期复核另补15 项 MessagePort transport 单测，覆盖20 轮重连后的 mark 数量有界、并行 transport 独立释放和晚到 initialized 确认；原取消、错误、ACK 和端口释放用例也全部通过。一次独立合成 Desktop 场景核对当前 lease 恰有三个私有 mark、与 Main 的 nonce 一致，以及归一化前后的每个 startTimeMs／detail 完全相等；该验证不作新性能对照，原20 个有效样本保留。证据位于 `.build/ash-playwright-mcp/evidence/startup-marks-lifecycle-2026-10-18T21-08-13-877Z/`。

### 2026-10-18 F1 本机复核

新增真实 macOS Electron 回归使用隔离 profile、UI-only 模式和显式激活的原生窗口。先确认原生窗口及 document 都有焦点，再发送真实 F1；命令输入必须获得焦点、值为 `>` 且命令选项可见，Escape 关闭后恢复之前的焦点。此入口没有点击标题栏，也没有直接执行命令。最终单个回归通过（1.3s），automation 类型检查通过；日志 `.build/todo-round2-f1-final.log` 和 `.build/todo-round2-f1-automation-check.log`。

调查另记录了名义 hidden／active 两组的原生窗口可见性、focusable、焦点与实际 F1 keydown。两组在按键前都实际可见、有焦点，按键均到达并成功打开命令面板，因此没有形成真正隐藏窗口的对照，不能将旧失败归因为隐藏模式。独立 JSON、截图、原始视频和诊断脚本保存在 `.build/investigations/desktop-f1-2026-10-18/`；观察性对照没有加入长期回归。

本次未重跑四组启动性能采样、未复现历史 F1 失败，也未修改快捷键分发或启动入口。新的实窗回归只证明当前原生焦点前置条件下的行为；旧失败的原因继续保留在根 TODO。

```sh
pnpm run test:smoke:ui:no-compile test/smoke/areas/windows/desktop-command-palette.spec.ts --max-failures=1
```

## 2026-10-20 文件监听启动阻塞修复

macOS arm64 在隔离 HOME、空 Codex home 和新 profile 下打开当前 Ash 仓库，旧准备包在 45 秒内没有返回 `initialize`；同目录的监听探针在 root 注册处超过 20 秒。临时阶段记录进一步确认 App Server 已进入 `FileSystemWatcher` 的 root 注册，尚未返回。证据为 `.build/agenthost-closeout/{baseline-probe,baseline-watcher,baseline-instrumented}.json`，不把 daemon endpoint ready 当作协议初始化完成。

原生 FSEvents helper 已有期限，但失败后的 `PollWatcher::watch` 会同步建立递归内容基线；仓库中的大体积构建产物使这一步阻塞目录 runtime。`FileSystemWatcher` 的启动超时随后仍会 join 该线程，不能约束这段等待。本次保持原 initialize deadline，将 macOS 轮询也放入可终止的私有 helper：控制线程接受有界、可合并的完整 root 快照，扫描完成后发送 rescan。重扫先核对实际注册路径；合并快照保留重绑标记，root 的 inode／纳秒时间检查覆盖秒级目录时间不变的快速替换。接口、匹配和回收契约见 [file-watcher](../crates/file-watcher/README.md)。

协议就绪后立即关闭隔离实例还暴露了后台源码扫描的 join 等待。目录 refresh worker 现向源码遍历和准备传递取消，退出前保留最后一份完整索引；不通过分离线程绕过资源释放。共享 App Server、每 Renderer 连接和领域 owner 不变，helper 不加载配置或凭据。

当前源码通过 `pnpm prepare:backend` 的 `dev-small` 正常构建，验证使用选中的准备包 `d9899a30a0ec12ffc241ed2221b696128c995566331f63591128e221c3e13a7a`。验证使用隔离实例，未手动重启用户进程。相同仓库的五个新 profile 全部初始化成功并以退出码 0 结束：initialize 为 2.303、2.928、2.596、1.643、2.077 秒，中位数 2.303 秒；收到正常 EOF 后退出为 2.455、1.315、1.358、1.075、1.039 秒，中位数 1.315 秒。这是独立进程协议响应和退出的观察区间，不是完整 Workbench 启动时长；原始数据见 `.build/agenthost-closeout/initialize-samples.json`。

真实 Electron 另外通过准备包启动并打开 Agents、停后端后重开已授权工作区、复用选中包 daemon 三个场景，命令为 `pnpm run smoketest-no-compile test/smoke/areas/windows/home.spec.ts --grep 'Desktop development startup opens Agents|Desktop reopens an authorized workspace|Desktop reuses a daemon'`，完整日志 `.build/agenthost-closeout/desktop-smoke-verified-host.log`。监听的删除／重建两场景在修正后连续五次通过；同时间戳替换和阻塞扫描期间的更新／回收另有确定性回归。旧失败日志保留，未以重复运行掩盖失败。

本次不归因系统 `fseventsd` 长期高 CPU，也不把这些隔离验证当作完整外部账号目录或旧窗口收尾弹窗的现场因果证明。

## 2026-10-20 Rust 启动阶段配对

本轮只补连接诊断和采集，不修改启动顺序、校验、超时或模块装载。有效报告为
`.build/startup-trace/desktop-2026-10-21T02-36-04-038Z-68294/desktop-startup-trace.json`，
以 2026-10-20 本地日期记录。macOS arm64／Darwin 27.0.0、Apple M2 Max／12 核；后端为正常
`dev-small` 的 host-provided-node 包 `sha256:4f69228593b86e9ddda43219b538b848d12ee109a8c4c22992bb2372a3382670`，
实际后端文件 231,952,528 B，Renderer 清单组合为
`sha256:d99baaa59d8e3d8f52a44079a6e900976879925575a79f4614c66d0a4c691456`。
源码为 `be148189e` 加本轮及并发未提交改动；包清单和 `.build/startup-trace/rust-pairing-20261020/manifest.json` 中的文件摘要标识实际验证来源。
这与 10 月 18 日的机器、产物和前端体积均不同，不把两批时间差当作优化收益。

四组各五次，20 次启动、15 次实际文件打开、20 次命令面板打开全部成功；复用组 daemon PID 不变。
每个后端样本均验证 Renderer nonce → Main carrier PID → Rust 追踪 ID 的唯一配对，
并分别断言 probe 与实际连接的目录打开、initialize 阶段。UI-only 不产生 Rust 记录。

| 场景             | 启动到可用五次原值（ms）     | 中位数（ms） | Main 首写→首回传中位数（ms） |
| ---------------- | ---------------------------- | -----------: | ---------------------------: |
| 新配置、首次授权 | 4593、3987、3457、3030、3046 |         3457 |                       1647.2 |
| 已授权、后端停止 | 2730、3082、2798、2876、3826 |         2876 |                       1619.5 |
| 已授权、复用后端 | 1384、1380、1247、1294、1299 |         1299 |                          2.7 |
| 仅 UI            | 975、1011、1069、1051、969   |         1011 |                            — |

以下是同连接配对后的 Rust 本进程时长中位数，单位 ms。每行独立取中位数，且作用域嵌套，禁止相加；
Main 首写发生时 carrier 可能已完成部分选择／哈希工作，也不能拿这些数反推跨进程开始时间。

| 阶段及 owner                                   |   新配置 | 停止后端 | 复用后端 |
| ---------------------------------------------- | -------: | -------: | -------: |
| carrier 获取生命周期操作锁                     |    0.570 |    0.235 |    0.273 |
| carrier 读取后端文件并计算 SHA-256             |  221.320 |  138.757 |  210.551 |
| carrier ensure-selected 全段                   | 1381.433 | 1471.976 |  222.317 |
| carrier daemon probe 往返                      | 1031.648 | 1108.583 |    1.463 |
| managed 启动到 endpoint bind 返回              |  219.847 |  158.926 |        — |
| managed 自身可执行文件 SHA-256（包含于上一行） |  134.741 |  125.845 |        — |
| 服务端 probe scope 的目录打开                  | 1030.783 | 1107.623 |    0.315 |
| 服务端 probe scope 的 initialize 函数          |    0.088 |    0.074 |    0.051 |
| 服务端实际连接的目录打开                       |  556.447 |  362.258 |    0.243 |
| 服务端实际连接的 initialize 函数               |    1.106 |    1.877 |    2.016 |

当前慢等待主要落在冷目录运行时准备：probe 没有目录 root，实际连接有 root，在 registry 中是不同的目录 key；
probe 的目录打开约覆盖了整个 probe 往返，而 initialize 函数本身很短。
SHA 对这个 232 MB 开发可执行文件有可测成本，但复用组同样执行文件哈希；复用组约 2.7 ms 的首写→回传并不代表其启动链没有做哈希。
这组证据支持旧报告中“冷运行时准备远慢于复用”的调查方向，没有重现旧机器／旧产物的精确 520 ms，
也没有复现或归因用户的所有启动故障。目录准备内部的 IO／扩展成本还需在选择优化时继续细分。

首次采集保存在 `.build/startup-trace/desktop-2026-10-21T02-33-00-155Z-59190/`：
20 次窗口均到达就绪，但采集器的阶段名正则不接受 `executable-sha256` 中的数字，15 个后端样本因此报采集错误并跳过首次功能操作；
不能将该批算作完整验收或产品故障。修正规则后使用同一准备包重跑上面的四组；失败报告及比较器的不完整判断均保留。

验证包括 `just verify ash-app-server-daemon`（59 项）、
`just verify ash-app-server-runtime --filter managed::registry::tests`（16 项）、
`just test ash-app-server-runtime --profile ci-test initialize_is_required_and_request_ids_are_connection_unique`（1 项），
以及 launcher 单元文件 4 项、Python scripts 207 项（1 skipped，配对比较文件 14 项）、automation 2,993 文件类型检查、
正常 `pnpm run pretest:smoke:desktop` 和真实四组启动场景。
初次误用 `--filter startup_tests` 没有匹配用例，verify 明确失败，随后改用实际模块路径完成上面的 16 项；零用例不计通过。
比较脚本对有效报告的自校验完整通过，仅证明配对和完整性，不构成前后优化对照。
所有本次测试的 Electron 窗口和后端均已退出。

## 握手与构建身份

当前 Ash 的可执行文件 SHA-256 用于识别后端代次和验证包摘要，协议 `schemaHash` 用于要求生成契约完全一致；它们不是同一个检查。前者的文件读取与哈希成本可由 `executable-sha256` 阶段观察，后者在真实 initialize 后比较协议身份；支持下述轻量握手时，carrier 也会提前检查 control response 中的协议身份。Git 历史中，可执行文件哈希来自 2026-09-12 的 `6ec4d6c8ea`，严格 schema 一致检查来自 2026-10-06 的 `335b42c9ea`；本轮没有新增或放宽这些检查。

以下为 2026-10-20 对本地只读源码和项目官方来源的对照，不表示 Ash 已迁移握手协议：

| 项目入口                                                                                                                                                                   | 已有机制                                                                                              | 对 Ash 的启发                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [VS Code Remote Server](https://github.com/microsoft/vscode/blob/72e9539ed6b7115bae67de36810bf10c3cb0ba47/src/vs/server/node/remoteExtensionHostAgentServer.ts)            | 认证／签名握手；两端都有 commit 时要求相等                                                            | 同产品内部后端可绑定明确构建，避免复用旧产物；构建身份与认证各自有目的。   |
| [VS Code Agent Host](https://github.com/microsoft/vscode/blob/72e9539ed6b7115bae67de36810bf10c3cb0ba47/src/vs/platform/agentHost/common/state/protocol/common/commands.ts) | 客户端提交协议版本列表，服务端选兼容版本；不兼容返回专门错误和支持列表；实现名称／版本另行记录        | 独立升级的多客户端服务可采用协议协商及分域能力契约，但须维护实际兼容基线。 |
| [Zed Remote](https://github.com/zed-industries/zed/blob/9f63850f7affbd57772a4f99554d4fd333b50a6f/crates/remote/src/remote_client.rs)                                       | 远端二进制按渠道／版本部署；重连使用新的握手消息 ID，只接受对应 ACK，握手确认不退休尚需回放的业务消息 | 将后端代次、当前连接握手及业务回放确认分开；迟到确认不能恢复旧连接。       |
| [MCP 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)                                                                                   | initialize 协商协议和能力，客户端随后发送 initialized；各阶段限制允许的消息                           | 就绪状态应对应已经完成的协议步骤；endpoint 可连接不等于业务初始化完成。    |

Ash 当前随产品一起生成的客户端仍使用严格 schema 一致契约。若后续允许前后端独立升级，可评估协议版本协商和关键能力版本；替换前需覆盖新增／缺失字段、旧客户端与新后端、反向组合，以及权限／模型参数不会被旧端静默忽略的行为。包完整性检查仍有独立用途。当前反复启动故障的原因须由具体失败阶段判断，不能由“有 SHA”或别的项目用了哪种握手直接推导。

## 2026-10-20 轻量连接握手

carrier 现在使用私有 control response 中可选的 `connectionContract` 判断是否允许 Agent 连接，
校验进程记录、包代次、协议 major 与 schema 后直接交付真实连接，不再为健康检查先创建一个无目录 runtime。
该契约由 App Server 在 profile registry 创建成功后发布；历史已转移的 profile 明确发布 execution-only。
它不宣告目录能力或 initialized 状态，真实客户端仍须完成 initialize 和必需能力检查后才能就绪。
旧后端不含该字段时回退完整 probe；显式 `start`、`version`、Web 生命周期及 Execution 连接仍保留原检查。
包 SHA、严格 schema 一致、超时、停止及失败启动回收语义均保留，没有引入公开协议版本协商。

同机、同 Renderer 与协议的四组对照保存在 `.build/startup-trace/light-handshake-20261020/`：
`baseline.json` 对应 `desktop-2026-10-21T03-18-32-814Z-61729`，
`candidate.json` 对应 `desktop-2026-10-21T03-23-34-138Z-69771`，完整比较为 `comparison.txt`。
两批均使用 macOS arm64／Apple M2 Max／12 核及正常 `dev-small` 包，Renderer 清单组合均为
`sha256:6f461dc833d75d63683994e392d4021492648e41e01878574066a925815492fb`，
协议为 major 10／`sha256:50adbe16528286d868af29e9b81e06fdd5a9ff11f3b50ff9cd2e2761c411e0c8`。
基线包为 `sha256:b45270edd2a4c693b971794c70f092c67e374cae251f0ce1db37673560892d46`（232,053,136 B），
候选包为 `sha256:7efa877389c2bfae845520d69a7b940bd213d84bf290af58e0c0b2ae42b2f444`（232,054,064 B）。

为排除期间并行协议变更，匹配基线也从候选源码构建，仅在 control response 构造处过滤掉可选契约，
使 carrier 走旧的完整 initialize probe；准备包后即逐字恢复生产源码，再启动不可变基线包。
`candidate-managed.rs`、`legacy-managed.rs`、`mode-variants.json` 和准备日志保留了这个唯一行为差异。
启动时的 Git diff 已是恢复后的源码，不能单靠该 diff 标识基线编译输入；以这两份源码及实际包摘要为准。
更早的探索基线因协议／Renderer 不同，仅保存为 `exploratory-baseline.json`，不参与收益比较。
两批顺序执行、没有清空系统文件缓存，首次授权仍包含真实信任按钮操作；以下是描述性结果。

| 场景             | 基线五次启动原值（ms）       | 候选五次启动原值（ms）       | 基线中位数（ms） | 候选中位数（ms） |
| ---------------- | ---------------------------- | ---------------------------- | ---------------: | ---------------: |
| 新配置、首次授权 | 3083、3547、3083、3365、3065 | 6021、3097、3099、2973、3053 |             3083 |             3097 |
| 已授权、后端停止 | 2834、2915、2888、2883、2943 | 2683、2673、2649、2427、2427 |             2888 |             2649 |
| 已授权、复用后端 | 1179、1180、1175、1167、1177 | 1165、1216、1294、1213、1170 |             1177 |             1213 |
| 仅 UI            | 945、914、916、934、915      | 935、908、928、904、908      |              916 |              908 |

每批 20 次启动、15 次文件正文断言及 20 次命令面板断言全部通过，复用组 daemon PID 不变。
基线 15 个后端样本全部走 initialize probe，候选全部走 control 检查，且均无 probe scope 的目录打开或 initialize。
采集器验证同一 nonce／carrier PID／trace ID，并仍要求真实连接的两个阶段；缺记录、混入 probe 或失败样本都会使对照不完整。
额外的日志定位健康查询已移至所有首次功能计时之后，两批保持一致，不以诊断查询预热首次功能。

| 同连接的阶段中位数（ms）           | 新配置基线 | 新配置候选 | 停止后端基线 | 停止后端候选 |
| ---------------------------------- | ---------: | ---------: | -----------: | -----------: |
| carrier ensure-selected            |     1410.9 |      349.5 |       1609.8 |        358.3 |
| carrier daemon-probe／control 检查 |     1062.6 |      0.037 |       1266.5 |        0.037 |
| 服务端 probe 目录打开              |     1061.7 |     未执行 |       1265.4 |       未执行 |
| 服务端真实连接目录打开             |      336.2 |     1296.3 |        357.3 |       1375.2 |
| Main 首写→首回传                   |     1471.3 |     1436.6 |       1667.4 |       1423.7 |

这些区间有嵌套，各列独立取中位数，不能相加。原 probe 也预热了真实连接使用的共享资源，因此省掉约一秒 probe
并未带来同等端到端收益：停止后端组快 239 ms（8.3%），首次授权基本持平，复用组慢 36 ms，UI-only 快 8 ms。
候选第一个新配置样本的 6021 ms 原值完整保留；其中 daemon-start 为 1917.5 ms、ensure-selected 为 2045.0 ms，
真实目录打开为 1296.3 ms。当前记录未解释 daemon-start 的额外等待，不剔除此样本或据此宣称启动长尾已修复。
首次文件打开中位数三组为 95.2→95.2、87.7→86.8、86.4→89.5 ms；
命令面板四组为 151.5→159.4、152.7→154.7、158.3→152.6、108.7→111.1 ms。
保留改动的依据是取消重复无目录 runtime 和停止后端场景的实测收益；它不证明用户反复启动故障的根因已消除。

验证通过 `just verify ash-app-server-daemon`（63 项）、
`just verify ash-app-server --test managed_lifecycle`（8 项）和
`just verify ash-app-server-runtime --filter managed::registry::tests`（16 项），各自的检查及警告检查也通过。
新增回归覆盖无需 listener 的 control 准入、错误 major／schema、execution-only、旧后端回退及完整 probe 缺能力拒绝。
Python scripts 208 项（1 skipped，其中比较文件 15 项）、automation／Renderer 类型检查与本轮 20 文件格式检查通过。
真实 Ash Desktop 另通过打开 Agents、后端停止后重开已授权工作区、复用选中包 daemon 三项；
Windows 专属跨包代次替换在 macOS 跳过，不计通过。

常规 `pretest:smoke:desktop` 首跑被并行设置修改的中文翻译校验
`Unknown translation: zh-CN/ash.settings/chrome.searchResults` 阻塞；
本轮使用正常 `prepare:backend` 和现有生成资源上的 `build/desktop/build.ts all --prepared` 完成相同产物的对照，
不将该结果写成常规前端完整准备通过。首轮 daemon 检查还被并行 `ModelInvocationTiming` 类型未注册阻塞，
其 owner 补齐注册后重验通过；随后新增 socket 测试因 accept 继承非阻塞状态首败，修正测试 fixture 后 63 项全部通过。
首败、修正复验及最终日志均保留在上述证据目录，不以重复运行掩盖失败。

## 2026-10-20 开发自动重载等待诊断

用户将反复出现的“等待／重新打开”提示明确为保存代码后的开发自动重载，恢复独立调查。
该提示有两个入口：Electron 的原生 `unresponsive` 事件，以及 Main 发出关闭／重载请求后 30 秒仍未收到回复。
原先两者均只写 `Window is unresponsive`，旧日志不能区分来源。
本机三个开发会话的同名记录之前均有约 30 秒的 `initialize` 请求超时，但该先后关系不足以证明是同一个生命周期缺陷；
旧记录不含待处理的重载 token 或关闭参与者，仍保留待办，不归因于包 SHA。

当前在原有 owner 上补齐诊断，不改变保存顺序、veto、重试或恢复期限：

- Main 的关闭超时记录包含 window ID、原始 token、reason 和本进程单调时钟等待时长；选择继续等待仍沿用同一 token 和起点。
- 原生窗口日志用 `renderer-unresponsive`／`shutdown-timeout` 区分来源。
- Renderer 接收请求与发送完成时记录 token／reason。生命周期每 10 秒记录尚未完成的 veto、普通 join 和最终捕获标签；已完成的操作不列入，成功、失败及对象释放均清理诊断计时器。

隔离配置、合成文本文件和离线凭证下，真实 Vite／Electron 先完成 5 次直接完整重载，
随后通过保存自有临时 TS 模块触发真实 HMR invalidate → page reload，另完成 5 次。
两个批次都断言未保存正文仍在、原窗口收到各自的关闭请求且没有恢复弹窗；并非用户故障的复现成功。
保存批次另核对 token 1–5 各有接收与发送完成的两条持久日志，关闭阶段在同一窗口日志内为 6、8、5、5、6 ms。
整轮观察时长为 2714、2562、3055、14801、3296 ms，完整保留 14.8 秒样本；
该次关闭阶段仅 5 ms，其余等待仍含文件监听、Vite、页面装载及自动化观察，尚未细分，不把它计作关闭保存阻塞。

证据位于 `.build/ash-playwright-mcp/dev-reload-investigation/`：
`2026-10-21T03-49-18.888Z/` 是直接完整重载批次，
`2026-10-21T03-57-03.765Z/` 是含新诊断的真实保存批次，保留原始 trace、WebM、截图、控制台、请求及窗口日志；
这里的 WebM 是原始录制，没有另制字幕视频。两个批次还出现 code-intelligence 文档同步的 `InvalidParams` 控制台错误，
原值保留，未将上述关闭／内容断言当作所有编辑器功能无错误的验收。
本轮没有修改用户 profile、停止已有开发实例或改动生产文件来制造保存事件；临时 TS 模块由试验独占。

定向单元检查覆盖 Main 生命周期 15 项、CodeWindow 24 项（另 2 项 Windows DPI 用例在 macOS 跳过）和 Renderer 生命周期 22 项。
新增诊断回归先因测试订阅未显式释放触发 leak 检查，补齐 fixture 释放后该文件 22 项通过；首败日志保留。
正常 `node build/desktop/build.ts host`、当前 Renderer 类型检查及 8 个变更文件的格式检查通过；
真实保存批次使用该 Main 和 Vite 直接装载当前 Renderer 源码，后端使用本检出当时选中的开发准备包；该诊断批次不作为后端性能对照。
现有 `development-renderer.spec.ts --grep 'shutdown timeout \(workbench\)'` 的真实 Electron 超时恢复用例另通过一次（33.7 秒）：
故意丢弃旧 Renderer 的关闭投递，验证 30 秒提示、继续等待、重新打开新原生窗口及旧窗口退出；这是受控恢复覆盖，不是用户故障的自然复现。
所有本轮试验窗口、Vite server 和隔离后端均已退出，临时 profile 与合成工作区已回收。

## 2026-10-21 后端发布与页面重载重叠

继续沿用户怀疑的后端保存路径检查，确认了两个可独立复现的问题，没有新增 SHA 校验或放宽构建身份、协议与 lease 检查。

`DevelopmentAppServerReloader` 原先以原生目录 `fs.watch` 监听原子替换的 `current.json`。
本机真实发布两次均没有触发重连，单独的原子替换探针也未收到任何事件；新增默认 watcher 回归在旧实现上 5 秒失败。
现改为对这个小指针每 250 ms 做 `watchFile` stat 轮询，沿用 200 ms 防抖、指针解码、Rust lease 及 profile 唯一重启 owner。
重复发布相同 generation 不重启；Workbench 和 Agents 的实际载体一起停止、只重启一次 daemon，再分别初始化并恢复订阅和目录权限。

另一个受控真实窗口场景在旧实现上稳定失败：保留一个未保存文件，使用正常发布器选择新 generation，
仅延迟实际 carrier stop 的完成通知，在这个窗口发起页面重载，再放行后端替换。
旧 Renderer 收到真实 reload token 后，关闭前备份向 stopped 连接发出请求并失败，Main 显示
`The window could not close because its state was not saved.`；后端约 5 秒后虽已 ready，导航仍被取消，自动化最终 30 秒超时。
这次捕获属于主动保存失败，没有 10 秒 pending 警告或 Main 的 30 秒关闭握手超时。

修复由原有 owner 承担：协议 client 新增有界的初始化等待，使用现有 request timeout（Desktop 默认 30 秒），
ready、到期或 client dispose 时释放等待项与计时器；不会启动连接恢复或改变协议状态。
备份 adapter 在发出操作前等待该 client ready，关闭前 flush 与最终捕获随后沿用原流程。
已发出的写入若丢失回复仍返回原失败，不自动重放，expected revision、冲突和保存失败 veto 保持有效。
单元回归还覆盖仅获取传输但尚未初始化、等待到期后仍可连接、已 stopped 的 client 释放，以及写入丢回复后重连不重放。

本轮使用 macOS arm64、本检出正常 `node build/desktop/build.ts all` 的 Main 与 Renderer，以及既有已准备 Rust generation
`b58b3cb417de89e4eaa38211633dea1386f51a64ac7cffdd04786af8076c4854`。
测试以独占 marker 将这些实际二进制重新发布到隔离 generation store，走真实指针替换、daemon restart、端口和协议初始化；
没有执行一次新的 Rust 源码编译，不能据此给出 Rust 保存到可用的构建延迟结论。
全部 profile、工作区及正文均为独占合成数据，未操作用户开发实例。

首败、修复前源码、原子替换探针、各轮窗口日志、控制台、截图和构建／源码摘要保存在
`.build/ash-playwright-mcp/backend-reload-20261021/`。
正常 Desktop 构建、协议／备份定向单元 70 项、发布监听 11 项、自动化类型与 7 个文件格式检查通过。
最终真实窗口两个场景各重复 5 轮，10 项全部通过（3.6 分钟）：双窗口场景保留 Agents 草稿、确认 daemon PID 改变、
各自只恢复一次目录订阅，并通过真实工作区搜索验证目录权限；重叠重载场景确认未保存正文恢复、daemon PID 改变、
选中 runtime 正确且没有关闭错误提示。完整日志、报告与逐次关闭 token 记录在证据目录的 `final-smoke/`。
对应命令为：

```sh
pnpm test:unit:prepared --run src/ash/platform/agentHost/test/browser/appServerProtocolClient.test.ts --run src/ash/platform/backup/test/browser/appServerBackupService.test.ts
pnpm test:unit:prepared --run src/ash/platform/app-server-daemon/test/electron-main/developmentAppServerReloader.test.ts
node build/desktop/build.ts all
pnpm exec bun check -p test/automation/tsconfig.json --all
pnpm run smoketest-no-compile test/smoke/areas/windows/development-runtime.spec.ts --grep 'Rust publication' --repeat-each=5 --max-failures=1
```

上述定向检查不代表完整仓库或 Windows／Linux 验证通过。
期间仍记录到 debug storage 在 stopped／initializing 状态轮询的错误、语言服务／配置的 `InvalidParams`；本次关闭与内容断言不覆盖这些错误。

旧日志里的三次同名提示没有记录触发来源。
截至 10 月 21 日，旧会话仍缺带来源、token 和 pending 标签的配对记录。后来捕获的保存确认误报见[窗口退出与重载验收](#2026-12-01-macos-窗口退出与重载验收)。

## 2026-10-21 macOS Sessions 启动退出补验

本机 arm64 在 `9402110a6`、Node 24.21.0、Ash 0.1.0／Electron 44.4.5 上执行
`pnpm run pretest:smoke:desktop`，重建当前后端、Main 和 Renderer 后运行：

```sh
pnpm run test:smoke:desktop:no-compile test/smoke/areas/windows/font-cache.spec.ts --grep 'Desktop migrates'
```

自动恢复 Agents 变体通过迁移、原文归档、字体与布局恢复断言。第二次启动的 window-2 日志显示，
退出请求在 `1792590845268` ms 到达，`Agents restored` 在 `1792590845274` ms 完成，
退出完成回执在 `1792590845298` ms 发出；这一轮实际覆盖了恢复与退出重叠，没有记录旧 `IPC connection closed`。
日志另有既有 `debug.storage` 不可用错误，不能把该结果表述为没有任何错误。

同批单窗口变体在第二次启动后的 `session.quit()` 超过 10 秒，测试驱动终止了该进程树，
所以整条命令是 1 通过／1 失败。该进程的 Renderer 已发退出完成回执、Main 的 App Server 载体也已 stopped，
现有日志无法说明余下退出阶段为何停留，不能将其归因到旧存储 RPC。仅定向重跑
`--grep 'auto-restore Agents: false'` 后 1 项通过；首败仍保留，未通过增加等待、过滤错误或修改退出逻辑消项。

证据保存在 `.build/local-todo-retirement/{first,retry}-test-results/` 与对应 `*-smoke.log`。
10 月 21 日收尾时保留了退出停留待办。后续原生采样和实窗验收见[窗口退出与重载验收](#2026-12-01-macos-窗口退出与重载验收)。

### 2026-10-29 macOS 退出有界复测

本检出 `3d1fee43f` 加当时工作树修改、macOS arm64、Node 24.21.0、Electron 44.4.5，重新运行正常后端和 Desktop 准备，再执行：

```sh
pnpm run test:smoke:desktop:no-compile test/smoke/areas/windows/font-cache.spec.ts --grep 'Desktop migrates' --repeat-each=5 --max-failures=1 --output=.build/macos-todo-20261029/startup-quit-results --reporter=list
```

单窗口与自动恢复 Agents 各 5 轮，10/10 通过（2.2 分钟）；每轮三次启动均完成正常退出，迁移、原文归档、字体和布局恢复断言通过，保留的窗口日志没有 error 记录或旧 `IPC connection closed`。
自动恢复变体第二次启动的退出请求分别晚于 `Agents restored` 5、6、4、11、5 ms，因此这组没有再次命中恢复尚未完成时退出的时序，也没有复现 10 月 21 日的退出停留，不能据此关闭根因待办。
准备日志、逐次窗口日志和独立时序汇总在 `.build/macos-todo-20261029/{prepare.log,startup-quit.log,startup-quit-results/,startup-quit-analysis.json}`；随后另一批格式变更导致构建身份变化，已另存第二次准备日志，不混写本批来源。

## 2026-12-01 macOS 窗口退出与重载验收

**开发重载期间的保存确认误报已修复。** 11 月 13 日的开发记录中，Main 对窗口 2 的 reload token 2 在 30.0 秒和 63.1 秒报告 `shutdown-timeout`。同一 PID 的 Renderer 每 10 秒仍报告正在等待 `Sessions unsaved files`。12 月 1 日的 Ash 实窗复现了同一条链：保持未保存文件的确认框打开，旧版在 30.002 秒误报。现在 Renderer 在现有的参与者诊断周期内用原 token 报告仍在等待。修复后的实窗跨过 40 秒仍可取消，草稿正文完整。旧会话中三次 `initialize` 超时与提示之间的因果关系仍未知。

**macOS 继续等待后退出已修复。** 在最后一个窗口延迟收到退出请求时，旧版在弹出恢复框时清除了应用退出意图。选择“继续等待”后，原窗口收到请求并正常关闭，Main 仍在运行。现在继续等待保留退出意图，选择重新打开才在启动替代窗口前取消退出。实窗分别验证迟到回执后进程以 0 退出，以及重新打开后替代窗口可用。

**macOS 单窗口第二次启动后的退出停留已完成实窗验收。** 用 10 月 21 日首败留存的单窗口状态和已迁移存储启动，在 Workbench 就绪后阻塞配置目录监听线程并退出。修复前，Renderer 已回执，App Server 连接已停止，Main 已关闭日志并触发 Electron 的 `quit` 事件。进程外采样显示 Main 卡在 Node 的 `Worker::JoinThread`，10.02 秒后由测试终止。macOS 现使用独立的 Electron utility process 承载原生文件监听。相同阻塞下 3 轮 Main 均在 103–225 毫秒内正常退出，持久化数据和原文归档完整。另一个实窗用例暂停整个监听进程，验证 Main 正常退出并回收该进程。

10 月 21 日上午的 PID 90379 只留下 Renderer 回执和连接停止记录。当天另一次失败采到了 Main 在 `FSWatcher.close → uv__fsevents_close` 等待的原生栈，还有一次记录到窗口关闭后键盘布局监听器的 `close` 一直没有返回。用首败原始 v1 数据及当时版本的迁移和监听代码回放 16 轮，均正常退出。上午首败的精确卡点仍未知。同日采样见 `.build/connection-close/validation.json`。

Main 等待窗口或服务超过 3 秒会记录阶段、窗口 ID 或未完成服务。单窗口重启测试等待 Main 超过 4 秒会从进程外采样，并保留 PID、退出码或信号。人为阻塞到原有 10 秒期限时，测试仍失败，报告留有原生栈和终止信号。11 月的存储断链与操作锁修复见 `.build/shutdown-ipc-fix/result.json`。

VS Code 1.148.0 在关闭热退出的隔离配置中，保存确认停留 32 秒后仍可取消，正文保留。随后选择保存并退出，进程退出码为 0。本地 VS Code 源码 `8a54d5abd3a` 的 Main 等待 Renderer 的 veto 与收尾回执，窗口负责处理 Electron 原生无响应。Ash 另保留连续 30 秒收不到回应时的恢复入口。本轮限时阻塞 Renderer 未触发 Chromium 原生无响应事件。实测误报来自关闭握手超时。

本次使用 macOS 27.0.1 arm64、Electron 44.4.5 和 Node 24.22.3。重载与退出回执修复在 Ash `bb7cae1117` 工作树验证，116 项定向单测和 11 项实窗回归通过。监听进程修复在 `e24c318ea3` 工作树验证，14 项不同的实窗回归通过，其中双窗口发布重连用例经单独复跑通过。11 月现场位于 `.build/arkdown/docs-selfhost/user-data/logs/20261113T202843490-637d062a-be1e-b95c-8eb5-6f556014e91b/`。实窗首败、复验和 VS Code 对照见 `.build/desktop-window-acceptance-20261201/result.json`。监听阻塞对照、原生采样和逐进程退出计时见 `.build/desktop-window-acceptance-20261201/quit-followup/result.json`。

## 2026-11-06 Windows 首文件编辑验收

此前移除 Snapshot 启动激活的 Windows 打包对照中，工作台恢复中位数从 1329 降至 1164 毫秒，首次编辑生效从 1530 升至 1660 毫秒，侧栏恢复等待从 351 降至 137 毫秒。原始数据位于 `.build/startup-memory-20261106/desktop-snapshot-native-timed-ab.json`。

`bd00f5e926` 将启动请求指定的文件和该文件的草稿恢复提前到批量恢复之前。Windows 11 23H2 x64 上重新准备后端和 Desktop 后，真实窗口的首文件定位、草稿恢复、再次编辑及落盘测试各通过 3 轮，共 6/6 通过。另一个隔离场景用 `--goto` 启动，在渲染端同一时钟上记录目标编辑器就绪为 2031.5 毫秒、侧栏开始恢复为 2130.0 毫秒、窗格恢复完成为 2234.4 毫秒。场景验证了启动文件焦点、键盘输入、保存后的磁盘内容，以及从 Explorer 打开第二个文件。上述时间用于验证当前启动顺序；Windows 打包版的同机性能对照仍归入首文件与首次保存尾段测量。

测试日志位于 `.build/todo-local-acceptance-20261106/{startup-smoke,startup-file-scenario}.log`。场景报告、截图、录像和 trace 位于 `.build/ash-playwright-mcp/evidence/todo-local-windows-startup-file-2026-11-06T12-57-40-764Z/`。

## 2026-11-14 安装准备与进程冷启动复核

Windows 11 22631、i5-12600KF。本机旧安装版的后端标识为 `eca59fc5…`，实测不支持 `prepare-desktop`；当前源码 `943c0a12fa` 加本地包复制和 Host watch 改动，独立打包后的后端标识为 `4c701126…`。两者均为 `dev-small`，Electron 44.4.5。当前包使用测试 Remote catalog 绑定，只验证本地启动；没有替换日常安装或验证更新、Remote 功能。

当前包先执行与 Setup 相同的 `prepare-desktop --profile … --electron …`，耗时 7.77 秒，之后才启动窗口。旧安装版没有此命令，先用一次未计入冷启动样本的窗口启动完成安装及授权，该轮工作台就绪为 37.72 秒。当前包预置后的首次窗口就绪为 5.49 秒，也作为 seed 排除。

之后各五轮使用已有授权配置，每轮关闭应用并停止 managed 后端。两组共十轮均完成首文件编辑和落盘；选中清单内容、清单序号和后端文件时间保持不变，没有遗留安装 staging。

| 产物           | 工作台就绪中位数 | 首次确认落盘中位数 |
| -------------- | ---------------: | -----------------: |
| 本机旧安装版   |         4.167 秒 |           4.350 秒 |
| 当前源码打包版 |         1.659 秒 |           1.930 秒 |

这组使用现有 `launchPackagedDesktop`，包含完整工作台等待，且 helper 关闭 GPU。它验证当前产物及已准备配置的行为，不是最早接受原生输入的测量，也不是仅针对本轮局部改动的因果 A/B。源码的历史优化、旧安装产物和配置准备状态不能混为一组。

另用同一 CDP 键盘、DOM 和 5 ms 磁盘观察器，对当前 Ash 与本机 VS Code 1.146.0 各跑五轮交替启动。保留正常 GPU 参数，使用已有配置，停止 Ash 后端，不清系统文件缓存；两者均开启 CDP 焦点模拟，VS Code 禁用用户扩展。每轮输入均以实际文件字节确认，seed 排除。

| 应用            | 观察到编辑生效中位数 | 首次确认落盘中位数 |
| --------------- | -------------------: | -----------------: |
| 当前 Ash 打包版 |             2.016 秒 |           2.086 秒 |
| 本机 VS Code    |             1.997 秒 |           2.081 秒 |

该文本场景属于同一量级，不能外推到大仓库、扩展负载或系统文件缓存清空后的启动。CDP 连接、观察和点击成本均计入，不代表最早接受原生键盘的时间。它与上一组的观察条件不同，不能据此判断 GPU 的性能影响。

统一原生探针未完成：VS Code 测试窗口无法获得前台，未发送输入；Zed seed 曾成功落盘，但随后冷启动轮未观察到输入落盘，没有形成有效对照。不得将这些失败或历史 Zed 探针与 CDP 数据合并排名。

原始数据和可复跑脚本位于 `.build/startup-investigation/`：`prepared-cold.json`、`prepared-cold.spec.ts`、`electron-first-input.json`、`electron-first-input.cjs`。失败诊断保存在同目录的 `*-failure.json`、`native-first-input.json` 和 `zed-native-current.json`。早期文本断言未处理空尾行／渲染空格，以及试图复用 runner 已清理的临时目录，均不计有效样本。

### 后续启动 CPU 诊断

当前打包版在预置、授权和 seed 完成后，停止后端，采集一次五秒 Chromium CPU／timeline trace，并验证首文件编辑及实际落盘。采集前已停止所有本轮清理 Python 进程并确认数量为零。原先外层命令退出后子进程仍在清理的重叠采集单独保留，不作为阶段耗时依据。

以下为同一 Renderer 时钟上的带采样诊断，包含 profiling 和 Playwright 观察开销，helper 关闭 GPU；不是新的无采样冷启动基准，也不代表这些时间都可省去。

| 阶段                               | 单次观察 |
| ---------------------------------- | -------: |
| Workbench 构造                     | 188 毫秒 |
| 外壳就绪到首文件目标打开           | 393 毫秒 |
| 首文件目标打开到后续编辑器恢复就绪 |  88 毫秒 |
| 编辑器恢复到整个 Workbench 恢复    | 119 毫秒 |

构造阶段的同步 layout 约 40 毫秒、style 更新约 17 毫秒，采样热点包含 `updateActivityBarVisibility` 和 `setTitleProjection`。这些事件和调用栈具有包含关系，不相加估算收益。贡献加载在此轮耗时约 350 毫秒，但早于 API 就绪约 87 毫秒；它与连接及其他任务并行，不能把整段耗时当作可直接省去的启动等待。

现有可比较结果只覆盖 Code 简单文本。继续优化前，基线还需覆盖默认 Agent 窗口、会话历史和真实 Git 工作区，保持产物、授权和后端冷暖条件一致，再决定以下切片的优先级。

候选切片如下：

- 首文件目前先等 `targetLayoutReady`，再做 URI 规范化、备份读取和编辑器打开。先拆分这些等待，再验证只读数据准备能否在目录授权完成后与配置／布局准备重叠；保持备份优先、失效取消及工作区切换契约。小文本绕过完整编辑器声明和首文件优先恢复已存在，不再增加等价通路。
- 初始 Sidebar、Activity Bar 和标题投影中的 DOM 状态变更，能否合并到现有首轮布局；后续交互的即时几何、键盘焦点和隐藏视图恢复仍按原契约验证。

首文件目标的 `startup-target-ready` 早于后续 `editor-ready`。候选继续通过实际输入和磁盘字节确认收益，不能仅比较较晚的恢复 mark。原始 trace、独立分析和实际编辑验收分别位于 `.build/startup-investigation/current-startup-trace.json`、`current-startup-profile-analysis.json` 和 `startup-profile.json`；重叠采集以 `*-cleanup-overlap.json` 标识。尚无上述两个切片的优化前后收益。

本轮另清理 139 处闲置历史包（100 处 Desktop、39 处后端）及一个旧测试安装器，磁盘可用空间增加约 49.1 GB。包内存在硬链接，可用空间变化也包含同期系统活动，因此不以逻辑文件大小估算实际释放量。现用开发包、回滚包、当前启动对照包和原始报告保留；三个保留包共 8,171 个文件的 SHA-256 校验通过，开发清单保持不变，清理进程和退休目录日志均已退出或清空。清单与校验结果位于 `.build/startup-investigation/package-cleanup-{plan,result,verification,process-verification}.json`。日常安装与用户配置未修改；磁盘清理本身没有形成新的启动提速对照。

### 第二轮启动优化与回切验证

首文件 URI／草稿准备提前的试改在各三次进程冷启动中，外壳到目标打开的中位耗时为 258.7 → 253.1 毫秒，整体编辑和落盘没有稳定收益，已回退。

本轮保留 Sidebar 和 Auxiliary Bar 的布局改动：标题／选择器变化直接布局 Composite，移除底层并不使用的外层 Part 宽高读取。活动视图仍同步读取实际内容区尺寸；焦点恢复、隐藏和重新显示的逻辑保持原有契约。改动没有新增尺寸缓存或延迟交互布局。

相同 Electron 和 Rust 后端包仅替换 Renderer，并更新所有变化前端文件的应用摘要。采用已有授权、停后端、保留系统文件缓存的条件，Code 简单文本按原版 → 改动版 → 回切原版顺序各采三次，seed 排除：

| 指标             |  原版 A | 改动版 B | 回切原版 A |
| ---------------- | ------: | -------: | ---------: |
| 构造中位耗时     |  150 ms |   124 ms |     141 ms |
| 工作台就绪中位数 | 1.806 s |  1.807 s |    1.966 s |
| 首次落盘中位数   | 2.045 s |  2.142 s |    2.194 s |

这组 helper 关闭 GPU，包含完整工作台和测试观察等待。构造切片减少约 17～26 毫秒，但整体启动和首次保存未显示稳定改善。三轮样本不足以给出完整冷启动保证。

另在原版和改动版各采一次相同五秒 CPU trace，构造为 185.85 → 136.27 毫秒；其中 Layout 为 44.97 → 23.25 毫秒，UpdateLayoutTree 为 18.64 → 8.22 毫秒，两类事件各从 11 次减到 10 次。它们具有包含关系，不相加估算收益；采样开销也不混入上表。

Agent 基线使用正常 GPU、CDP 焦点模拟和已有授权。每轮先确认默认 Chat 外壳恢复，再切换到 Code 并输入合成草稿，不发送模型请求。A／B／A 各三次均恢复了前一轮草稿并确认新输入生效；B 的外壳中位数约 2.143 秒，切换后输入约 2.621 秒，但回切原版输入降到约 2.539 秒，因此不认定 Agent 整体提速。这不覆盖已发送会话的长历史恢复。

Git fixture 使用真实索引和 40 个合成 TypeScript 文件。原版三次冷启动通过。改动版使用 CDP `Browser.close` 时，首次启动与补跑的首个计时轮分别以 `0x80000003` 退出。回切原版并复用失败配置后，三次计时及退出通过。改动版使用产品“关闭窗口”快捷键时，首次启动和三次冷启动均完成编辑、保存和零退出码验收。[Git 冷启动的关闭握手复核](#git-冷启动的关闭握手复核)

Sidebar 和 Auxiliary Bar 布局改动通过定向验收。Renderer 构建、21 项布局／选择器测试、两项真实 Desktop 首文件定位与草稿恢复后编辑落盘测试、自动化 3,728 文件类型检查均通过。Activity Bar 自动隐藏 smoke 在两版均因 `reloadWorkbench` 后沿用旧页面的 Explorer Locator 失败。改为从当前页面查找 Explorer 后，两版均通过原有断言。

2026-12-04 在 macOS Ash 开发构建 `b33a5943af` 上复跑，Activity Bar 自动隐藏和重载、区域导航、视图显隐和焦点、侧栏溢出菜单四项 smoke 均通过。

原始数据、失败、回切和聚合脚本位于 `.build/startup-investigation/next-*.json`、`next-*.spec.ts`、`next-agent.cjs` 与 `analyze-next.cjs`；主要汇总为 `next-analysis.json`。本轮只改本检出的前端及定向 smoke，日常安装未替换。对照包恢复原始 Renderer，当前 `.build/desktop/renderer` 保留已验收的改动版。

#### Git 冷启动的关闭握手复核

**功能验收通过。** Git 工作区首文件编辑、保存和退出在 Windows 重建包通过 20/20 轮，在 macOS 开发构建通过 6/6 轮。Windows 样本包含 5 次首次启动和 15 次后端已停止的冷启动。

2026-12-03 在 macOS arm64 的 Ash 开发构建（检出 `b33a5943af`，Electron 44.4.5）上，使用含 40 个已提交 TypeScript 文件的 Git 仓库。首次授权后，两种入口交替各跑三轮，复用同一配置，每轮启动前后端均已停止。每轮先输入并核对落盘字节，再记录 Main 发出的请求、Renderer 回执与窗口关闭事件。

| 入口                 | Main 实测事件顺序                                                          | 三轮结果                                                   |
| -------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| CDP `Browser.close`  | `before-quit` → `prepare-quit` → 同一窗口和 token 的 `complete` → `closed` | Main 均自行退出，退出码 0                                  |
| 产品“关闭窗口”快捷键 | `prepare-close` → 同一窗口和 token 的 `complete` → `closed`                | 窗口均关闭。macOS 保留应用，探针随后请求退出，退出码均为 0 |

Electron 44.4.5 收到 `Browser.close` 后在 UI 线程调用 `Browser::Quit()`。产品动作先关闭目标窗口。Windows 上最后一个窗口关闭后，Ash 再请求应用退出。[Electron 入口](https://github.com/electron/electron/blob/v44.4.5/shell/browser/ui/devtools_manager_delegate.cc#L125-L135)

在原 Windows 验证机上，使用留存原版的 Electron、Main 和 Rust 后端，按当时的源码与构建输入重建改动版 Renderer。重新计算 Renderer 的逐文件校验值后，应用清单 SHA-256 与 11 月 14 日失败包完全一致（`843a81f05021d9b9769dd4cf33a8de9d35d5757c69db27e7d501ffdb7270aa38`）。原失败配置的 Git 索引及日志文件已缺失，复跑按原脚本新建工作区，将 40 个 TypeScript 文件和首文件加入暂存区。每批含一次首次启动和三次后端已停止的冷启动。每轮在真实编辑器内输入、保存并核对落盘，后三轮另核对后端安装代次。

| Windows 入口与环境                       | 通过轮数 | 退出证据                                                                             |
| ---------------------------------------- | -------: | ------------------------------------------------------------------------------------ |
| 交互桌面，CDP，无调试器                  |      8/8 | 两批 Main 退出码均为 0                                                               |
| 交互桌面，产品“关闭窗口”快捷键           |      4/4 | Renderer 收到 `windowClose` 并发出同一 token 的完成回执，Main 退出码均为 0           |
| 交互桌面和 SSH 会话，CDP，启动时附加 CDB |   各 4/4 | Renderer 收到 `quit` 并发出同一 token 的完成回执，CDB 记录到 `RtlExitUserProcess(0)` |

11 月 14 日的两轮异常均发生在保存成功后，Main 最后一条日志均为后端连接从 `ready` 转为 `stopped`。复核未再出现 `0x80000003`。原配置和 Windows 诊断记录缺少对应的异常栈，触发点未知。若再次出现，采集 Main 异常转储并与同轮关闭回执对齐。原失败批次排除在性能样本之外。

macOS 逐轮日志位于 `.build/startup-investigation/git-close-20261203/run-lmijWe/`。同级 `original/` 保留 Windows 历史失败记录，`windows/acceptance.json` 汇总本次逐轮结果，`windows/historical-native-*.cdb.log` 保留交互桌面 Main 的原生退出栈。

#### 2026-12-04 Git 冷启动同批对照与 SCM 首用

Windows 在原验证机上复用同一 Electron 44.4.5、Main 和 `dev-small` Rust 后端，只替换 Renderer。两个包各用独立的已授权配置，打开同一个含 40 个 TypeScript 文件的 Git 工作区。每个包先启动一次建立配置，再采六轮，每对交换先后顺序。每轮停后端，保留系统文件缓存，使用关闭 GPU 的同一测试驱动。12 轮正式样本均保留后端安装代次，核对保存字节，并通过产品快捷键退出，Main 退出码均为 0。

| 指标           |  原版中位数 | 布局改动版中位数 | 同对差值中位数 |
| -------------- | ----------: | ---------------: | -------------: |
| Workbench 构造 |  106.0 毫秒 |        92.9 毫秒 |     −14.4 毫秒 |
| 工作台就绪     | 2087.8 毫秒 |      2138.3 毫秒 |     +57.2 毫秒 |
| 首次编辑生效   | 2201.1 毫秒 |      2237.0 毫秒 |     +55.6 毫秒 |
| 首次确认落盘   | 2270.8 毫秒 |      2295.6 毫秒 |     +10.6 毫秒 |

构造在六对中的五对缩短。工作台就绪、首次输入和首次落盘的样本区间均重叠，未观察到稳定的整段启动提速。输入和落盘计时包含测试驱动开销。

macOS 开发构建 `b33a5943af` 上对照一个根仓库与根仓库加五个子仓库。每仓有一个已提交后修改的文件，交替各三轮，每轮新进程和独立测试配置。测试驱动返回就绪后立即点击 SCM，距 Renderer 的 `workbench.restored` 标记 65–92 毫秒。单仓首个变更出现中位数 364 毫秒（358–383），六仓为 879 毫秒（872–891），六仓列表完整出现中位数 883 毫秒。各轮均核对根仓库中的变更，Main 退出码均为 0。录屏预跑在恢复后约 1.1 秒才点击，后台 Git 已有额外准备时间，预跑时长单独保存。

VS Code 在 Git 扩展内并行启动工作区、可见编辑器和子目录发现，并将各仓库首次 `status` 的并发限制为 5（`6643ed32141`，`extensions/git/src/model.ts`）。Zed 的工作树扫描发布仓库变更，`GitStore` 收到事件后安排扫描（`971f1868e3`，`crates/worktree/src/worktree.rs`、`crates/project/src/git_store.rs`）。Codex 的可选 Git 根目录探测共享同一目录的在途请求，最多并发 8 个，完成后释放记录（`a1604a8c05`，`codex-rs/utils/git-discovery/src/lib.rs`）。

Ash 后端已把初扫交给 watcher。另采单仓和六仓各一轮 RPC 追踪，首个 `git/repositories` 分别耗时 106 和 452 毫秒，启动 9 和 34 次 Git 子进程。六仓在它之后还依次读取六个 `git/catalog`，每次 24–26 毫秒。扩展收齐各仓库的数据后发布 SCM 快照。[Git 扩展刷新](../extensions/git/src/lib.rs)

App Server 在同一次发现内复用相同路径的成功仓库探测。扫描深度、忽略目录、子模块和工作树策略分别筛选结果。复用结果随本次发现结束释放，下一轮实际扫描重新探测。[仓库发现](../crates/app-server/src/server/git_runtime.rs)

macOS 六仓前后对照固定 Main、Renderer、扩展和资源，只替换 App Server 二进制。原版和改动版交替各五轮，均确认六个仓库、根仓库的本地变更和零码退出。首个变更中位数为 888 → 874 毫秒，样本范围重叠。另采前后各一轮 RPC 追踪，首个 `git/repositories` 减少 8 次 Git 子进程（34 → 26），同轮耗时 452 → 348 毫秒。

证据位于 `.build/startup-investigation/git-ab-20261204/`。`git-ab-dec04.json` 保存 Windows 逐轮记录，`macos-first-ready-*.json` 保存 macOS SCM 样本，`macos-rpc-{1,6}.json` 保存前期 RPC 追踪。`dedup-*.json` 保存探测复用对照、请求追踪和二进制摘要，`summary.json` 汇总中位数与区间。

#### Windows 六仓 SCM 首用验收

Windows x64 在隔离检出 `b33a5943af` 上使用 Electron 44.4.5 和 `dev-small` 后端。原版和改动版的 Main、Renderer、扩展及其余运行时文件相同，仅替换 App Server 可执行文件。每轮以独立配置打开根仓库和五个子仓库，工作台就绪后首次点击 SCM。两轮预热和五对交替正式样本均发现六个仓库，核对根仓库与第五个子仓库的实际变更，Main 均以 0 退出。改动版另通过新增第七个仓库、显示其变更、删除其 Git 元数据后恢复为六仓的验收。

正式样本中，点击 SCM 到看到首个变更的中位数为 4.209 → 6.104 秒。逐对差值中位数为 −25 毫秒，范围为 −2001 至 +1915 毫秒，样本区间重叠。另采前后各一轮 RPC 追踪，首个 `git/repositories` 的 Git 子进程从 34 降到 26。两轮的首个请求耗时分别为 1.808 和 2.668 秒。

证据位于 `.build/startup-investigation/git-scm-win-20261204/`。`windows-scm-ab.json` 保存逐轮样本，`windows-scm-live.json` 保存运行中新增与移除验证，`windows-rpc-*.json` 保存追踪，`build-provenance.json` 和 `summary.json` 保存产物摘要和统计。

### 2026-11-14 Windows 后端启动摘要复用

连接链路中，carrier 校验选中后端后，managed 子进程再次计算同一约 179 MB 文件的 SHA-256。协议 `initialize` 本身约 0.2 ms。Windows 现通过私有继承管道传递本次启动的校验结果，消除子进程的重复哈希；carrier 对后端和 Electron 的原有完整校验保留。

复用仅适用于持有安装代次租约的后端。父进程校验前打开文件并禁止写入、删除及重命名，持有句柄至子进程发布端点；子进程核对文件标识、大小、修改时间及 ChangeTime。管道创建者必须是实际存活父进程，父进程镜像须匹配该安装代次内 carrier 的完整摘要及 buildId，允许 Desktop 随包 carrier 与用户目录后端位于不同目录。父镜像同样加锁，并再次查询映像路径。未知父进程或未持有租约时保留完整哈希；已认证证明损坏时拒绝启动。证明有大小和读取时限，不写入持久缓存。

实际父进程查询使用动态加载的 `NtQueryInformationProcess`，不可用时回退 ToolHelp。管道归属由内核查询，不接受环境变量中的 PID 或摘要声明。接口契约见 [Microsoft 父进程查询文档](https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntqueryinformationprocess)和[管道创建者查询文档](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getnamedpipeserverprocessid)。

对照使用同一 Electron 44.4.5、原始比较包前端及合成文本工作区，仅替换后端；每个变体使用对应的已准备、已授权配置，启动前停止后端，保留系统文件缓存。Rust 为 `dev-small`；包内 Remote 目录使用测试绑定，不作为发布版、安装器或 Remote 验收。原版 buildId 为 `4c701126…`，最终候选为 `35ece2b0…`。

以下均为各五轮中位数。直接连接与 Desktop 输入分别采集，不相加推算收益：

| 指标                                 |     原版 |     候选 |
| ------------------------------------ | -------: | -------: |
| carrier 启动至协议初始化完成，停后端 | 559.4 ms | 422.6 ms |
| managed-bind                         | 139.9 ms |  16.4 ms |
| 已运行后端连接至初始化完成           |  55.6 ms |  58.9 ms |
| Renderer acquire 至 initialized      | 341.6 ms | 257.5 ms |
| 正常 GPU，首次输入观察               |  2.070 s |  1.753 s |
| 正常 GPU，首次落盘确认               |  2.144 s |  1.860 s |

五次冷后端均命中摘要复用，认证 carrier 的中位耗时为 8.1 ms；五次暖连接均复用各自最后一个后端进程，没有再次启动。Desktop 候选先采集，随后回切原版；输入范围为原版 2.005–2.526 s、候选 1.660–2.287 s，落盘范围为 2.042–2.621 s、1.800–2.366 s。样本区间重叠，整机负载和批次变化仍影响整体差值，不能把这组中位数视为稳定的整段启动保证。CDP 输入、焦点模拟和 5 ms 磁盘观察开销包含在计时内，不代表最早原生输入时刻，也不是清空系统缓存后的启动。

正式 Desktop 对照各五轮及 seed 均验证完整保存字节、选中包未变及产品关闭窗口退出码 0。早期三个输入批次未记录原生退出码，仅作诊断，未纳入上表。另排除逐 carrier 清理误停后端的暖连接批次、仍选中旧后端的配置和较慢的 ToolHelp 原型，原始文件保留。

验证通过：81 项 daemon 库测试（另 2 项忽略），其中 13 项 Windows 证明测试覆盖文件锁、替换、时间还原、伪造／祖父管道、父镜像身份、超限／截断／超时、独立目录成功路径及未租约回退；全 target 警告检查与依赖检查通过；正常后端准备及 Desktop runtime 打包通过。真实 Ash 自托管的首文件定位、恢复草稿继续编辑保存、停止后端后重开授权工作区共 3 项通过。本轮仅执行 Windows 验证。

逐轮记录、聚合与来源哈希位于 `.build/startup-investigation/connection-analysis.{cjs,json}`，主输入数据为 `connection-input-{baseline-confirmed,candidate-return}.json`，Rust 数据为 `connection-slices-{baseline-matched,native}.json`。源码后端产物已更新，对照包恢复原版后端，改动版暂存于 `windows-proof-native-backend/`。日常安装及用户配置未替换。CDP `Browser.close` 的原生退出异常见[关闭握手复核](#git-冷启动的关闭握手复核)。

## 2026-12-04 首文件声明目录验收

### 变更前分段测量

macOS arm64，提交 `4ff38fd8cf`，Electron 44.4.5，`dev-small` 后端。预置授权后，每轮停止后端并保留系统文件缓存。测试以隐藏窗口和关闭 GPU 的配置启动，通过 CDP 编辑显式关联到文本编辑器的 `first.md`，核对可见文本、保存字节和退出码。五轮均通过。计时点仅存在于隔离构建。

| Renderer 阶段              |   中位数 |           范围 |
| -------------------------- | -------: | -------------: |
| 等待目录快照               | 126.5 ms | 116.0–132.3 ms |
| 快照交付到首批声明就绪     |  63.4 ms |   60.2–69.7 ms |
| 清单 SHA-256 校验          |   1.4 ms |     1.3–3.4 ms |
| 清单本地化，含消息资源等待 |  52.7 ms |   49.7–59.4 ms |
| 清单解析                   |   2.1 ms |     1.7–2.4 ms |
| 声明整理                   |   0.3 ms |     0.3–0.4 ms |
| 声明同步注册               |   8.8 ms |     8.6–8.9 ms |
| 当前配色资源加载与构造     |  17.8 ms |   16.9–26.9 ms |

每轮处理 53 份清单。并发清单操作按每个阶段的时间区间并集统计。主题和声明阶段并行，表中耗时有重叠。进程启动至首次观察到输入生效、首次确认落盘的中位数分别为 1.498 和 1.622 秒，包含 CDP 与观察开销。

同一 Renderer 内切换 A → B → A 时，连接和前端目录代次均为 1 → 2 → 3。各后端连接返回的目录代次都为 1。A 的 `first.md` 在文本编辑器打开，保存去除尾随空格并补换行。B 的同名文件打开 Markdown Preview，配色切到高对比度浅色，保存另一文本时保留尾随空格且未补换行。切回 A 后，三项行为恢复。10 项定向单测通过，覆盖代次发布、旧资源引用失效和清单校验。首文件定位、草稿恢复和 JSON Worker 按语言激活三项 Desktop smoke 通过。

变更前，随包 `extensions.index` 的 SHA-256 与包元数据一致，共有 40 个索引项。Markdown Preview 的声明来自完整目录中的 `ash.markdown-language-features`，工作区关联和保存规则来自 `.vscode/settings.json`。Renderer 从当前目录读取清单及本地化资源后注册声明。

逐轮数据与复跑脚本位于 `.build/startup-investigation/declarations-20261204/`。`summary.json` 汇总分段时间和目录代次，`raw-full.json` 保存原始计时，`index.json` 保存包摘要和索引检查结果。

### Renderer 声明索引复测

构建生成内置扩展清单及其消息文件的索引。Renderer 在等待 App Server 目录时加载索引，只使用包摘要和清单摘要均与当前目录匹配的条目。命中后直接将清单与消息交给原有本地化、验证和注册流程。动态扩展以及摘要不同的包继续按目录代次读取资源。工作区配置负责关联覆盖和保存规则。异步索引块约 427 kB，gzip 后约 90 kB。[扩展声明生命周期](../src/ash/workbench/services/extensions/README.md)

同机、同 Electron 和后端，仅替换 Renderer。复用前述测试方式，原版和索引版各五轮，每对交换先后顺序。十轮均检查首次输入、实际保存的字节和正常退出。索引版每轮命中 53 份清单中的 52 份，包括 Markdown Preview。JavaScript 调试扩展的实际包摘要不同，使用目录资源。

| 指标                     |      原版中位数（范围） |    索引版中位数（范围） |
| ------------------------ | ----------------------: | ----------------------: |
| 目录快照等待             | 125.5 ms（124.2–127.2） | 126.2 ms（124.6–132.9） |
| 快照交付到首批声明就绪   |    60.0 ms（58.9–62.7） |    44.7 ms（43.9–47.1） |
| 当前配色资源加载与构造   |    17.6 ms（17.0–17.9） |    18.5 ms（16.6–28.5） |
| 进程启动到首次观察到输入 |  1.520 s（1.494–1.532） |  1.486 s（1.412–1.506） |
| 进程启动到首次确认落盘   |  1.646 s（1.621–1.657） |  1.613 s（1.540–1.629） |

首批声明阶段每对减少 12.9–18.8 ms。输入及首次落盘耗时仍有区间重叠。索引版另通过同一 Renderer 的 A → B → A 验收，目录代次为 1 → 2 → 3，预览关联、配色及保存规则均随工作区更新。英文和中文定向测试覆盖已命中索引的 Markdown 选择器、编辑器标签和配置默认值，并验证摘要更换后读取新一代的本地化资源。

71 项扩展单测、5 项打包测试、6 项定向 Desktop smoke 和 1 项连接后端的 Web smoke 通过。实际中文窗口另通过索引命中、Markdown 预览标签和工作区往返。通用语言切换 smoke 独立复现既有失败：原版和索引版均在中文界面查找英文通话标签。临时改用中文标签后，两版均在空工作区搜索 Git 创建分支命令时失败。

对照汇总、原始计时、工作区往返和复跑脚本位于 `.build/startup-investigation/declarations-index-20261204/`。`comparison.json` 保存分布与配对差值，`raw-pilot2.json` 和 `raw-zh-cn.json` 分别保存英文、中文工作区往返。

## 2026-12-11 Windows 首窗可用性对照

使用[同批冷构建](build.md#2026-12-11-windows-desktop-整包冷构建)的两份产物，运行 `desktop-startup-readiness.spec.ts`。Electron 44.4.5 使用隐藏窗口并禁用 GPU。两边各采五次 Code 和五次 Agents，使用相同的合成 Git 工作区与历史数据。样本间退出 Electron、停止 App Server，保留已授权的测试配置和操作系统文件缓存。

| 指标                      | 基线中位数（ms） | 候选中位数（ms） |
| ------------------------- | ---------------: | ---------------: |
| Code 首窗可用             |           3720.2 |           3729.0 |
| Agents 首窗可用           |           3440.5 |           3441.1 |
| Code Renderer 恢复标记    |           1500.0 |           1545.9 |
| Agents Renderer 恢复标记  |           1583.2 |           1636.0 |
| Agents 点击历史到目标显示 |           2117.1 |           2123.3 |

20 个样本全部通过可用性断言，两类首窗可用时间的分布均重叠。可用时间以测试发起进程启动为起点，恢复标记以 Renderer 导航为起点。报告和逐轮数据位于 `.build/perf-pair-20261211/`。

## 2026-12-12 后端准备与打包修复后的首窗复测

沿用相同的 Electron、工作区和可用性断言。在[冷构建](build.md#2026-12-12-windows-后端准备与打包复测)产出的两份开发包之间换序复测两对。每份产物共取得十次 Code 首窗和十次 Agents 首窗样本，40 个样本均通过可用性断言。

| 指标                      | 修复前中位数（ms） | 修复后中位数（ms） |
| ------------------------- | -----------------: | -----------------: |
| Code 首窗可用             |             3706.4 |             3698.1 |
| Agents 首窗可用           |             3357.6 |             3369.6 |
| Code Renderer 恢复标记    |             1481.0 |             1482.3 |
| Agents Renderer 恢复标记  |             1532.2 |             1525.7 |
| Agents 点击历史到目标显示 |             2125.5 |             2128.1 |

两个首窗场景的样本区间均重叠。原始报告和汇总位于 `.build/desktop-cold-retest-20261211/fixed-startup-*`。
