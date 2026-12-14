# `ash-tgrep`

公共 [`grep`](../grep/README.md) 的 tgrep 进程与协议适配器，用于 Agent 和 Codebase 的 Indexed 内容搜索，以及共享目录的模糊文件查询。编辑器 Current 内容搜索由公共 grep 直接交给 rg。有提交的 Git worktree 共用仓库服务和不可变基础索引，各 Directory 持有独立租约；普通目录、未提交的新仓库和目录子范围使用单目录服务。索引、文件监听和差异核对由包内 tgrep 负责。

## 安装与生命周期

- 固定正式版 1.3.0 上游提交 `2cae6ca05658fe7861332f04699097fe9984acfa`，Ash 包内版本为 `1.3.0-ash.2cae6ca.1`。保留上游的托管任务调度、独立查询线程池、范围内候选筛选和无效监听事件过滤。引擎在构建时编译。公共 grep 按引擎版本隔离存储，升级后首次使用会建立新索引，旧版本目录保留。[源码和补丁校验值](../../third_party/tgrep/runtime-lock.json)
- 开发准备、发布构建与 Remote runtime 都包含 `ash-resources/tgrep/tgrep[.exe]`。查询不联网下载，不搜索系统 `PATH`。显式 `ASH_TGREP_PATH` 可指定开发 executable；覆盖路径无效时直接报错。
- `just test` / `scripts/cargo.py run` 对依赖本 crate 的开发目标准备锁定的 executable；普通产品从安装目录解析。
- 进程池按 executable 与仓库存储键协调首次启动，全局表锁只做查找；同键等待检查取消，不同仓库可并行启动。池仅保存进程弱引用，最后一个 Session 释放后不会留住进程。
- Git worktree 首次注册时启动 `tgrep serve --shared --shared-storage <目录> --shared-policy <策略> --ash-parent`，默认使用 managed v2。App Server 在工作区目录授权后后台注册，首次查询也可按需注册。从 Git common directory 的 `tgrep-daemon-v2.json` 发现服务，包内凭据辅助命令复用上游私有文件权限校验读取认证信息。每个请求携带 namespace、instance、repository 和认证，每个成功响应及 worktree 查询分别校验服务身份、root、view、version 和精确 generation。
- 每个 Session 持有独立 owner、OS guard 和 lease。申请 guard 时，只有引擎明确返回可重试且未提交的 `busy/catalog-io` 才会在原截止时间内用同一份 claim 重试。owner 准备明确绑定宿主管道，宿主异常退出时也能释放未完成的 bootstrap，等待已接收工作排空后退出服务；先持久化操作 token 与请求，再提交操作，持久化终态 receipt 后才 acknowledge。丢失响应使用同一 token 查询或重放，不用新 token 猜测是否提交。关闭先 fence owner，等待已接收工作终止和目录读取排空，再释放 guard 与宿主租约。
- 默认在线回收目标为 2 GiB，分批检查和删除，活动 generation、checkpoint、引用与宽限期对象受保护，因此这是软目标。构建工作、队列、游标与 receipt 另有预算；这些预算不是进程 RSS 上限。固定基线策略关闭 adaptive advancement；显式 `Session::rebuild` / 公共 `rebuild_index` 捕获当前 HEAD 并版本化推进，同一提交则刷新 checkpoint。v1 存储不自动导入或回收，原协议仍保留回归测试。
- 单目录服务的内容就绪还要求当前进程完成首次磁盘核对，避免重新启用索引时把旧索引的完整覆盖误当作已处理停机期间的修改；文件名查询仍不等待内容就绪。
- Git 仓库定位合并读取工作树目录、公共目录和提交。未提交仓库或路径中含换行时保留逐项查询。注册固定起始提交，已有活动 view 则显式接受其精确版本。先安装目录 observer，再由有界 worker 在后台构建内容；文件名查询不等待内容完成。注册中断仍保留原操作意图；`open_with_lifetime` 让宿主的目录占用和存储租约覆盖后台清理，确认排空或结束所属服务后才释放。无法确认清理时停止所属服务，其他查询显式收到服务退出错误。普通目录、未提交的新仓库与目录子范围继续使用单目录服务。
- 单个租约释放不影响其他使用者。删除 worktree 前，App Server 通过公共 grep 等待已开始的搜索并确认释放索引租约；引擎最后一个目录租约在仓库注册锁外等待该目录读取结束，随后重新核对并释放租约，包括取消连接后仍在执行的发现和内容核对任务。最后一个 Session 释放时回收子进程。`close` 失败时保留注册和存储租约用于重试；引擎确认重复 detach，不会重新打开已删除的 checkout。State Runtime 的索引租约和临时存储由同一仓库的活动目录注册共同持有，最后一个注册释放后回收；正常宿主退出统一清理服务；单目录服务也绑定宿主 stdin 生命周期，避免 Windows 进程退出绕过析构时留下服务。
- 注册和文件名查询各有 30 秒截止时间；首次内容搜索另允许 10 分钟准备基础索引和 worktree 核对，再开始 30 秒查询。内容初始化等待操作 receipt 或核对状态返回构建错误，不等待后台重试耗尽期限；观察到首次内容发布后，后续核对与查询共用原来的 30 秒截止时间。取消关闭连接或终止扫描子进程。v2 文件名操作自动启用连接断开检查：排队请求在读取目录前跳过，目录修复与评分协作停止，未完成的修复不发布。Git 或系统调用中的读取需等该调用返回；注册、内容核对和释放继续完成资源清理。服务退出、协议错误和超时显式返回错误。内容索引暂未就绪或查询期间被失效时，在原截止时间内核对后重试；不按错误文案判断是否重试。

## 查询与新鲜度

`Session::file_fuzzy` 在引擎自己的路径清单上评分，只传回前 N 项、分数、字符高亮和截断前的数量。
排序与高亮共用 [`file-search/src/ranking.rs`](../file-search/src/ranking.rs)，目录排除规则共用
[`discovery.rs`](../file-search/src/discovery.rs)；两份源码都按锁中的哈希注入引擎。评分不承担准入策略。
查询最多 1 KiB，结果上限 1–5,000，并检查取消、30 秒期限、目录身份和返回路径范围。
每个目录最多缓存一份评分结果，查询文本和结果上限都相同才复用。查询、路径和高亮等堆缓冲区合计超过 64 KiB 的结果不缓存。成员变化时清空，命中时仍检查待处理的变化、取消和成员版本。
managed 视图通过每个命名空间独立的只读 SQLite 连接读取已提交版本。查找、准入和返回前复核分别使用短事务，评分期间不占用数据库连接。
开始查询前确认 Ash 通知的写入；元数据、ignore 和路径清单只有引擎一个所有者，Ash 不缓存完整候选列表。
显式 glob 继续查询当前磁盘路径。

批量 `files/page` 只保留为引擎内部诊断和测试协议，每页最多 1,024 条，游标绑定目录和成员版本。
Rust 公共适配器只提供有界模糊查询；游标收集移至测试辅助模块，不向产品导出。
成员变化使旧游标显式失败，纯内容修改保留版本。
文件名视图包含符合 ignore 规则的隐藏、二进制和大文件，不等待内容索引或文件大小准入。
文件名全量遍历和子树修复只收集路径与 ignore 来源，跳过内容索引需要的文件大小、版本和可见性记录。每个遍历线程每隔 128 项检查一次连接，发布前再次检查取消和成员版本。
并行遍历在过滤前最多预读 16 项。只有完整读完且没有以点开头的条目的目录才跳过本地忽略文件和 Git 元数据探测，祖先规则继续生效。Git 对象库、日志和服务标记的常规写入不会使文件名清单失效。
普通文件变化只检查提示路径和祖先；目录变化核对子树，规则变化、提示溢出和轮询到期完整修复。
`files_ready` 与内容 `ready` 独立；文件名清单仍只驻留内存。

基础索引按 Git tree、索引格式和大小上限区分，由提交中的完整文件构建。每个 worktree 的新增、修改、删除和 ignore 变化只写入自己的 overlay；提交分支修改不会清空这些差异。overlay checkpoint 绑定精确基础索引和 worktree root，重启后先核对当前磁盘内容。managed 内容核对沿用上游受预算约束的发现与内容证据复用，仍需元数据遍历；文件名提示则保留路径和子树增量修复。v1 的细粒度内容发现优化保留在兼容路径，不能据此假设 v2 每次核对的元数据开销相同。基础索引和 checkpoint 的在线回收由引擎引用模型决定，Ash 不自行删除对象。

工作树核对直接向已获预算的缓冲区逐块读取，额外探测一个字节以识别文件增长。Unix 保持原文件句柄打开，从固定的父目录用不跟随链接的 `fstatat` 确认文件名仍指向同一普通文件，再用原句柄复核版本。Windows 保留第二次打开与句柄比对。macOS 上，所有文件都不超过 16 KiB 的批次最多用 4 个工作线程核对，减少并发打开的竞争。

索引内容查询在就绪检查后直接发给引擎。查询期间索引失效时，等待模式在原截止时间内核对并重试。引擎按路径顺序分批读取候选，命中不足时扩大下一批。每组按剩余行数提前停止，按路径顺序合并。适配器通过 `ash_max_results` 多取一行判断是否截断，直接消费响应中的匹配行。上游 `max_results` 会保留最后一个文件的全部命中。

Ash 托管的单目录服务在每分钟的自动保存检查中回收已解码的文件内容。距上次搜索至少 30 秒、没有活动连接、没有建索引或刷盘时，按最近使用顺序保留最多 1,024 个文件、8 MiB。每批最多移出 256 项，锁外释放。后续查询按需重读文件。Git 共享服务不使用这份缓存。

正向 glob 筛选遵守 ignore 规则的非隐藏文件，显式隐藏目录 scope 可查询可见子文件。公共 grep 将 Current、单文件或含未保存文档的内容查询交给 rg，不进入本适配器；Current glob 可以主动包含被忽略文件。本适配器仍保留直接扫描接口用于引擎兼容性测试。匹配文本保持完整。返回的 `index_stats` 统计本次查询的候选和总文件数，包含已处理的 Ash 写入；扫描没有索引统计。

Ash 文件工具写入后记录一份带版本的待确认路径，文件名和内容各保留自己的确认位置，只有两者都确认后才移除记录。提示最多 1,024 条、64 KiB 路径字节；任一限额溢出后改为带版本的全量核对标记，两个消费者独立确认该版本，未使用内容搜索时也不会无限累积路径。managed 单次内容提示超过工作队列上限时转为全量失效。下一次内容索引查询向所属 worktree 发送 `views.invalidate(changed, full)`，收到 `input_epoch` 并确认该 epoch 的内容就绪后推进内容确认位置；就绪重试等待核对，不重复施加变化提示；单目录服务使用 `reload`。文件名查询通过 `files/refresh(changed)` 独立确认目录元数据，不使已就绪的内容视图失效。刷新前在短锁内取得待确认版本和路径，RPC 在锁外执行；成功后只推进已捕获的版本，不误确认执行期间新增的写入。内容重建不阻塞文件名查询和写入通知。Ash 不自行扫描这些文件并拼接索引结果。共享服务监听每个 worktree；managed v2 的健康系统 watcher 按事件核对，并默认每 120 秒完整验证内容；完整验证期间继续服务已有视图，发现差异后关闭就绪并修复。显式轮询和 watcher 失败后的轮询回退按相同周期完整核对；关闭 watcher 时也关闭周期验证。旧 v1 继续在完整核对结束 120 秒后再次核对；文件名查询按引擎轮询周期核对元数据。内容索引在失效和 checkpoint 发布期间关闭内容查询。刷新确认表示指定修改已处理，不表示整个文件系统的瞬时快照。外部修改仍受异步通知时机影响，Current 明确要求读取当前内容。遍历、存储或内容读取失败返回错误。

旧 `fastRegex` 配置由 Config 迁移为 `tgrep`。旧 FRS 索引不读取；关闭并删除由 App Server 经 State Runtime 租约删除公共 grep 索引目录。

## 验证

```sh
just test ash-tgrep
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=gc.autoDetach GIT_CONFIG_VALUE_0=false just test ash-tgrep --profile ci-test --lib managed_cold_benchmark -- --ignored --nocapture
just test ash-tgrep --profile ci-test --lib bounded_content_search_benchmark -- --ignored --nocapture
just test ash-tgrep --profile ci-test --lib idle_directory_cache -- --ignored --nocapture
just test ash-app-server-runtime --lib grep
just test ash-app-server-runtime --lib grep_rpc
just test ash-install-context
just test-python build scripts
pnpm run test:build
```

`managed_cold_benchmark` 在首次索引内容查询返回后连续测量 200 轮。每轮先单独测一次视图查找，再测包含自身视图查找的文件名查询。随后轮换 `mai`、`main`、`mainr`、`mainrs` 再测 200 次，每次都重新评分。三组各自输出前 5 次耗时、P50、P95、P99 和最大值。核对计时以微秒为单位。`parent_batch_verify_us` 是批末父目录复核，已计入 `content_verification_us`。从 `parent_verify_us` 减去批末复核可得发布前复核，后者已计入 `assembly_us`。

核心测试使用锁定的真实 executable，覆盖共享与单目录服务、内容构建受阻或失败时的文件名查询、内容初始化错误及时返回、1,024 条分页、引擎与实际磁盘回退的分数、高亮、同分截断和目录准入一致性、路径增量修复与 ignore 变化、大文件、失效游标、全局上限、作用域、特殊文件名、Unicode 固定字符串和正则、即时写入、新增和删除文件、独立租约、取消后的释放重试、索引目录链接越界防护、仓库启动隔离与取消、同仓库工作树的内容刷新隔离、取消读取后的最后租约等待、注册中断恢复，路径提示数量与字节溢出、只查询文件名后的内容恢复、断开连接后的活动与排队目录修复停止，以及进程回收。managed 测试额外覆盖独立 owner、受保护对象回收、显式推进与重启复用、同 token 重放、内容阻塞期间的文件名查询与取消，以及宿主被强制终止后的 guard 恢复。

2026-10-21 Windows 11 x64 本机 `just verify ash-tgrep` 为 42 passed、2 ignored，check 与全目标 warnings 通过；两项 ignored 是手动性能测量。真实 profile 深度的缓存路径回归覆盖父目录短于 MAX_PATH、引擎存储子目录跨过该界限时的启动与查询：包含检查统一使用标准 canonicalize，避免 dunce 只对短路径去掉 `\\?\` 前缀后误判。进程回收回归同时覆盖启动器退出、后代保留输出管道及未换行末行；回收进程树后必须把读取线程的输出排空到 EOF，不能因已观察到启动器退出而丢弃结果。末行断言在恢复旧逻辑时失败，修复后通过。底层失败、负向验证和最终日志位于 `.build/process-recovery-windows-20261021/`。

2026-10-22 真实 Windows Desktop 补验覆盖 20 轮 Current UI／indexed 请求、取消与上限、仓库关闭重开、第二窗口缓存复用，以及 Main 正常退出后默认 5 分钟闲置后台的自然回收。App Server 的空闲目录缓存仍持有 Session 时不承诺随窗口退出；最后宿主回收与显式租约释放的证据见 [Windows 搜索与 MCP 生命周期验收](../../docs/mcp.md#2026-10-22-windows-搜索与-stdio-mcp-生命周期验收)。
