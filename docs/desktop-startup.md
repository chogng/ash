# Desktop 前端启动测量

本页分别记录安装准备、进程冷启动、复用后端和源码开发启动。进程冷启动停止应用及其后端，但保留操作系统文件缓存；全新配置的首次装包和源码构建等待单独计量。历史数据按日期、产物及观察方式读取，不能直接比较不同场景的耗时。

Windows Setup 在安装阶段执行 `prepare-desktop`，默认准备 `%USERPROFILE%\.ash`，也支持安装进程的 `ASH_HOME`。Desktop 默认读取同一目录。连接时已有选中包便直接复用；没有选中包才进入首次安装兜底。因此，新建测试 `ASH_HOME` 会绕过默认配置中已完成的安装准备，不能代表日常配置的进程冷启动。

## 如何复测

The [window report](https://chogng.github.io/ash-docs/docs/support/troubleshooting.html#窗口启动或恢复缓慢)
reads the current renderer marks without waiting for terminals or the extension
host. Use the traces below for process boundaries and repeated measurements.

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

## Interpreting the trace

Compare the same launch mode and the same first interaction. A visible window
can still be waiting for an editor, a connection or a command. Keep the first
file and command timings alongside readiness. Track remaining investigations in
the [startup backlog](../TODO.md#desktop-启动性能--todo).

A package digest identifies the executable. The protocol schema hash checks
compatibility during initialization. Attribute failures to their recorded step
before changing either check. The [dated runs](archive/desktop-startup-measurements.md)
include the [handshake comparison](archive/desktop-startup-measurements.md#握手与构建身份),
failed experiments and platform-specific results.
