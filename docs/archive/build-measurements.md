# Build measurements and validation

## 历史测量与适用范围

测量结果仅适用于记录中的源码、平台和缓存条件。复测方法见[构建测量](../build.md#构建测量)。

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

[`language_text.rs`](../../crates/app-server/src/server/request_processors/language_text.rs) 将编辑内容的合计字节数、编辑后的文档大小、保存文本和磁盘读取上限放在同一个模块。函数为同步调用，使用 `#[inline(never)]` 隔离代码生成。没有增加装箱的 Future 或异步任务。[请求处理器](../../crates/app-server/src/server/request_processors/language.rs) 继续校验目录和文档版本，持有连接锁并发布文档。目标文本优先使用请求时捕获的快照，回退到磁盘时仍通过宿主授权的文件系统读取。语言服务进程和取消仍由宿主管理。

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

[`git/graph`](../../crates/app-server/src/server/request_processors/git.rs) 的入口用 `#[inline(never)]` 和 `BoxFuture` 隔离分页实现的具体 Future 类型。[总分发器](../../crates/app-server/src/server.rs) 仍在原请求内等待结果。调度时选定的仓库、操作锁、连接游标、读授权和取消仍由宿主管理。每次图查询增加一次堆分配，轮询经过动态分发。未测量 RPC 延迟。

在 M2 Max、macOS arm64、Rust 1.99.1 的同一份隔离工作树里，先测原实现，再换入两个生产文件的差异并重新预热。两组均运行 `cargo build --locked --offline -p ash-app-server --profile dev-small --jobs 12 --timings`。每组只将 `MAX_GIT_GRAPH_PAGE_SIZE` 从 1000 依次调为 999、998、997。恢复 1000 后重编并确认下一次无改动构建全部命中缓存。首次应用拆分和恢复轮均不计入下表。

| 指标，单位为秒   | 拆分前三轮          | 拆分后三轮       | 中位数变化   |   降幅 |
| ---------------- | ------------------- | ---------------- | ------------ | -----: |
| runtime 库单元   | 61.58、61.69、62.75 | 5.55、5.59、5.72 | 61.69 → 5.59 | 90.94% |
| 其中代码生成     | 57.07、56.76、58.26 | 1.24、1.28、1.45 | 57.07 → 1.28 | 97.76% |
| 完整宿主增量构建 | 68.89、69.54、71.52 | 9.07、9.17、9.52 | 69.54 → 9.17 | 86.81% |

六次编辑均重编 runtime、宿主库和主程序，未观察到 Cargo 锁等待或并行的其他 rustc。runtime 前端中位数为 4.51 → 4.31 秒，主程序编译和链接单元为 7.12 → 2.90 秒。无改动构建中位数为 0.63 → 0.65 秒。各项单独取中位数。完整耗时不含发布和进程重启。

用 `nm` 定位含 `dispatch_request` 定义的最大目标文件，再逐轮核对增量目录中 512 个目标文件的 inode、修改时间、大小和 SHA-256。拆分前每轮改写 4 个文件，包含 10.73 MiB 的分发文件。拆分后每轮只改写包含 `GitRequestProcessor::graph_page` 的 304 KiB 文件，10.67 MiB 的分发文件和其他含 `dispatch_request` 定义的文件全部复用。恢复上限后，runtime 的 rlib 为 171.23 → 171.44 MiB，主程序为 263.18 → 263.25 MiB。

同一个拆分后缓存中，将 [Language 目标字节上限](../../crates/app-server/src/server/request_processors/language.rs) 从 10 MiB 减少 1 字节，仍改写 5 个目标文件，包含同一个 10.67 MiB 的分发文件。该轮 runtime 为 61.74 秒，完整宿主为 69.13 秒。这一轮仅用来确认[下一处试点](../research/app-server-extension-audit.md#p2-完成后的拆分判断)的失效范围。Language 尚未拆分。

另用 `just bench-build ash-app-server-runtime --profile dev-small --jobs 12 --runs 3` 单独测量。两组每轮冷构建、无改动和只改入口时间戳分别编译 930、0、1 个单元。下表保留工具输出的三轮中位数。两个版本各补测一轮，合计八轮均观察到其他 rustc 并行。单包数据只记录当时负载下的耗时和内存，排除在收益计算之外。

| 单包场景       | 拆分前墙钟时间（秒） | 拆分后墙钟时间（秒） | 拆分前峰值 RSS（GiB） | 拆分后峰值 RSS（GiB） |
| -------------- | -------------------: | -------------------: | --------------------: | --------------------: |
| 冷构建         |               277.14 |               272.43 |                  6.89 |                  6.90 |
| 无改动         |                 2.32 |                 2.32 |                  0.23 |                  0.23 |
| 只改入口时间戳 |                 6.06 |                 6.17 |                  2.15 |                  2.15 |

增量对照、符号与文件快照、单包日志和复测记录保存在本机 `.build/build-health/git-graph-20261226-q_tyxac/`。

#### 2026-12-26 产品资源独立更新与 runtime 复测

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离副本预热 `ash-app-server`。迁移前，给两份 JSON 分别追加换行，Cargo 两次都重编了 runtime、宿主库和主程序。迁移后，两个文件均已从主程序的编译依赖记录中移除。

Desktop 的 `watchAppServer` 监听[两份产品资源](../build.md#独立更新扩展推荐和离线插件清单)。同一个 app-server 通过 stdio 处理请求。各改五次，计时含监听防抖，取中位数。分别还原，再撤销测试插件许可。后续 Cargo 复核不计入读回时间。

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

| 编辑位置                                                                                       | runtime 前端 | runtime 代码生成 | runtime 合计 | 主程序单元 | 完整增量构建 |
| ---------------------------------------------------------------------------------------------- | -----------: | ---------------: | -----------: | ---------: | -----------: |
| [Git 图分页上限](../../crates/app-server/src/server/request_processors/git.rs)                 |         4.42 |            56.12 |        60.54 |       6.39 |        67.37 |
| [Language 目标文件字节上限](../../crates/app-server/src/server/request_processors/language.rs) |         4.41 |            59.53 |        63.87 |       7.08 |        72.05 |
| [Agent 工具结果预览字节数](../../crates/app-server/src/server/request_processors/agent.rs)     |         4.29 |             0.85 |         5.10 |       2.95 |         8.71 |

九次均重编 runtime、宿主库和主程序。对照增量缓存中的文件时间、摘要和符号，Git 和 Language 的改动都会改写同一个约 10.7 MiB 的目标文件，包含 `dispatch_request` 和 `git_graph` 等符号。Agent 预览的改动命中了包含 `preview_tool_results` 的约 38 KiB 目标文件。该观察可用于选择[下一步拆分试验](../research/app-server-extension-audit.md#p2-完成后的拆分判断)，不能把整段代码生成时间归给单个函数。

#### 2026-12-26 账号用量规则独立更新

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离副本预热宿主和[四个用量程序](../build.md#独立更新账号用量规则)。本地测试凭据和 HTTP 响应替身覆盖五条路径。Desktop 的 `watchAppServer` 监听源码，真实 app-server 通过同一条 stdio 连接处理 `account/rateLimits/read`。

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

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离副本预热宿主和[两个规则程序](../build.md#独立更新听写和语音会话规则)，用 Desktop 的 `watchAppServer` 监听源码。全程使用同一条 stdio 连接、本地模型替身、真实 LiveKit 房间和仓库的 AudioHost 测试程序，未使用麦克风或外部模型服务。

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

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。隔离工作区预热宿主和[独立发布](../build.md#独立更新连接器操作规则)，用 Desktop 的 `watchAppServer` 监听源码。通过持续的 stdio 连接安装并授权本地 MCP 测试插件，先测未连接状态，再用隔离的测试令牌连接。只在临时副本改规则，每轮以首个 `connector/list` 响应核对结果。

| 改动                                             | 列表中的可用操作  | 保存至发布 | 保存至 RPC 返回 |
| ------------------------------------------------ | ----------------- | ---------: | --------------: |
| `connector_dto` 暂时隐藏令牌入口                 | 空                |    1.825 s |         2.453 s |
| 恢复令牌入口                                     | `connectApiToken` |    2.159 s |         2.165 s |
| `oauth_connected_actions` 暂时让令牌连接显示刷新 | `refreshOAuth`    |    1.381 s |         1.998 s |
| 恢复断开操作                                     | `disconnect`      |    1.523 s |         1.529 s |

四轮均只重编 `ash-connectors-catalog`。每次发布后再联编 `-p ash-app-server -p ash-app-tools-verdict -p ash-connectors-catalog`，确认 Cargo 只有规则程序失效。复核时间不计入表中。App Server PID 始终为 `36339`，主版本指针、宿主二进制和 runtime 库的内容及修改时间均未变化。每次改规则前后，除 `availableActions` 外的连接器字段和快照版本均相同。另启一个隔离开发包复测相同四次改动，App Server PID 始终为 `36781`，编译范围和操作列表与表中一致。

同一令牌连接即使显示刷新，调用 `connector/oauth/refresh` 仍返回 `ConnectorOAuthUnavailable`。未初始化、附加伪造调用方字段、快照过期和连接版本错误均被拒绝。断连返回 `deleted`，重试清理返回 `alreadyAbsent`。另用临时程序确认连续读取八次只导出一次，标准输入为空，未继承宿主配置目录变量。

#### 2026-12-26 app-tools 比较判决规则独立更新

Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`、12 jobs。在隔离工作区预热宿主和[独立发布](../build.md#独立更新比较判决规则)后，使用真实 Desktop 监听器、隔离开发包和一条持续的 stdio 连接。每次只改 `validate_comparison_verdict` 的文本长度上限。回环模型在新会话中先调用 `read_attempt_comparison`，再通过 `complete_attempt_comparison` 提交同一份判决，其中 `comparison` 长度为 41 个 UTF-16 单元。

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

四次保存均走 `mode=extension`。每轮发布的 218 条 Cargo 消息中，只有 GitHub 扩展库和可执行目标重新编译。App Server PID 始终为 `85375`，主发布指针、宿主程序和 runtime rlib 的修改时间与内容均未变。移除临时探针后，原连接返回正常分享链接。随后联编两个包，942 条消息中仍只有这两个扩展目标失效。真实通道的读写顺序、权限和失败分类由[独立进程测试](../../extensions/github/tests/runtime.rs)验证。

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

**持续连接验证。** 真实 Desktop 监听器、隔离的开发包和一条持续的 stdio 连接。每组先预热[独立发布](../build.md#独立更新-github-工具目录)，在同一进程中连续保存 3 次新描述，再发布不支持的目录版本、只修改分页上限、恢复原文。记录保存至发布，以及保存至收到通知且 `agent/tools/read` 返回新文案的耗时。

| 进程 PID | 保存至发布（秒）      | 保存至 RPC 可见（秒） |
| -------- | --------------------- | --------------------- |
| 49442    | 3.469 / 5.023 / 5.529 | 3.947 / 5.084 / 6.109 |
| 54109    | 2.183 / 2.152 / 2.311 | 2.978 / 2.153 / 2.371 |

两组的无效版本均被宿主拒绝，原连接继续读到第三次的描述。分页上限从 10000 改为 9234 后，`extensions/toolDetails` 返回新值，收到 `agent/tools/changed` 和 `extensions/changed`。每组六次发布期间主进程 PID、主程序和 runtime 库的文件标识、时间、大小及宿主发布指针均保持不变。

**权限与多客户端。** 在 PID 53246 上用两条已认证 WebSocket 连接禁用 GitHub，修改同一工具描述。两端的权限页均只有该工具的定义摘要变化，Agent 仍看不到 GitHub 工具。重新启用后两端均看到新描述，旧摘要提交的权限变更返回 `PluginRevisionConflict`。恢复原文后摘要也恢复。API Provider 保持未启动。未启动 Electron，也未向 GitHub 发送请求。

#### 2026-12-26 内置编辑器扩展的独立构建与热更新

适用范围见[独立更新内置 Rust 编辑器扩展](../build.md#独立更新内置-rust-编辑器扩展)。Apple M2 Max、macOS arm64、Rust 1.99.1、`dev-small`。基线为 `5545a86496`。测试用的返回值和激活标记均已移除。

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

`ash-build` 已通过独立 JSON 进程接入未修改的 `ra_ap_* = 0.0.358`。常驻 watcher 会话按当前修订查询函数、类型、原生标量布局、调用解析和 MIR，再由 Cargo/rustc 编译已注册的 `zero_based_line_index(usize) -> usize`。运行中的 diff 请求按既有 C ABI 选择新函数 DLL。工具链、优化、LLD、静态 CRT 和正确性检查均保留；未增加 Cranelift 后端或修改上游 RA。协议、准入、失效及退出规则见 [Rust 分析桥接](../rust-analysis.md#ash-build-构建会话)。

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

在同一 Windows x64 i5-12600KF、Rust 1.98.0 和检出上，接通未修改 `ra_ap_* = 0.0.358` 的公开语义 API → 自有标量控制流 MIR → Cranelift 0.135.1 → 可执行映射。RA 的 MIR `Operand.kind` 为私有字段，没有把 debug 文本当 IR；完整上游 MIR 导出仍有接口缺口。局部绑定、分支、循环、整数转换、短路逻辑和同文件直接调用已进入普通标量函数路径，具体范围见 [标量 MIR 边界](../rust-analysis.md#标量-mir-与本机代码边界)。宿主不链接 RA 或 Cranelift。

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

继续使用未修改的 RA 0.0.358、Rust 1.98.0、Cranelift 0.135.1 和同一 Windows x64 主机。标量 IR 升至 2，记录函数／常量／模块声明的准确源码、library 根与检查模式；支持同 crate 跨文件调用、别名、模块同名函数、字面量标量常量及 unsigned `div_ceil`。分析前批量覆盖源码，图摘要按源文件失效；共享依赖更新可原子替换多个入口，完全无关的源文件变化可直接复用代码。具体协议与限制见 [分析桥接](../rust-analysis.md#多入口依赖失效与执行验证)。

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

复用范围先限定为无 owner build script、仅依赖 registry 的包。配置、环境、工具链安装和依赖产物均有失效守卫，registry 包完整文件集合及 build-script 产物也按内容核对；检查前后验证，同一请求的前置票据只复用一次，最多四线程并行摘要。符号链接、路径／Git 依赖、owner build script、外部跟踪输入或预算超限继续走 Cargo；Cargo 重编依赖时拒绝用旧 RA 上下文发布。边界和预算见 [完整 crate 检查](../rust-analysis.md#完整-crate-检查与-cargo-上下文复用)。本轮没有通过降低正确性要求换取速度。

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

将上述完整 crate 检查上下文复用扩展到 App Server 的真实路径／Git 依赖图，仍使用 Windows x64、Rust 1.98.0、未修改的 RA 0.0.358、Cranelift 和原 `dev-small`。首次成功 Cargo 检查建立上下文；后续每次启动原完整 library 的 rustc 检查，保留原 extern／cfg／lint／profile，检查前后都读取依赖内容。路径／Git 包跟踪完整文件集合，registry 读取 rustc dep-info 的实际源码闭包；依赖产物、manifest／锁文件、build-script 声明的外部输入及生成目录、native search 目录都参与守卫。实际链路跟踪约 3999 个路径（含缺失配置），每次读取约 357.1 MiB，预算为 16384 个依赖路径／512 MiB。边界见 [完整 crate 检查](../rust-analysis.md#完整-crate-检查与-cargo-上下文复用)。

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

最终日志及本轮 patch／构建摘要保存在 `.build/local-acceptance-20261021/validation.json`。16 项跳过涉及独立 示例编辑器原生开发宿主、Windows 特有行为、浏览器调试器 F5、Windows 进程及显式启用的产品取消场景，均不算通过；该次 macOS 结果不覆盖 Windows 与远端完整 CI；Windows 已在后续本机复核中补验。Electron launcher 的构建工具测试使用受控 Node 替身；另一次真实 Desktop 冷启动及进程重启通过，范围见 [语法会话](../editor-architecture.md#语法会话与主题样式)。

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
