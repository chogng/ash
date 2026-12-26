# 搜索架构

内容搜索返回匹配文本和位置，文件路径搜索返回相对路径。

## 搜索入口

[App Server](../crates/app-server/src/server/environment_runtime.rs) 为每个工作区创建一个 [`ash-search` 服务](../crates/search/src/lib.rs)。主目录、其他根目录和会话目录共用该实例，各自管理授权和分页任务。增删根目录时，保留的目录和新加入的目录共用原服务。切换后端后，各目录的新查询都使用更新后的配置。

```mermaid
flowchart TD
    W[Workbench] -->|RPC| R[App Server 搜索请求处理器]
    R -->|正文、模糊路径、glob| S[ash-search]
    A[Agent 工具] -->|grep、glob| S
    S -->|内容索引与文件清单| T[ash-tgrep]
    S -->|实时正文和路径| D[ripgrep]
    S -->|路径匹配和排序| F[ash-file-search]
    U[TUI 文件补全] --> F
```

App Server 负责目录授权、配置同步、连接和协议转换。`ash-search` 根据查询方式、过滤条件和索引状态选择引擎，返回实际结果来源。

## 目录授权与搜索范围

[搜索请求处理器](../crates/app-server/src/server/request_processors/search.rs) 每次只查询一个已获 `SearchFiles` 授权的目录。工作区请求用 `dirId` 选择目录，会话请求用 `sessionId` 和路径定位已有授权。仅提供路径或改变工作目录不会扩大范围。

[Agent 本地工具](../crates/app-server/src/local_tools/suite.rs)中，`grep` 要求 `SearchFiles` 权限，`glob` 要求 `BrowseFiles` 权限。

各平台都保留 Agent 的两个独立入口。`glob` 按路径模式枚举文件，包括空文件。`grep` 查找正文，参数 `glob` 只限制搜索范围。Shell 里直接执行的命令仍由 Shell 工具处理。

[Workbench](../src/ash/workbench/services/search/common/searchService.ts) 选择工作区根目录，合并各目录的结果并应用全局上限。切换工作区时，它取消旧查询并丢弃迟到的结果。没有 App Server 的独立浏览器环境只遍历浏览器已授权的资源。宿主在启动时选择实现，连接失败不会自动切换到浏览器扫描。

## 内容搜索

[`Query`](../crates/search/src/contract.rs) 支持纯文本和正则表达式。`scope` 相对于授权目录，留空时搜索整个目录。`TextSearchMode` 表达调用方对数据时效和等待时间的要求。

| 调用方                    | 请求模式        | 行为                                                         |
| ------------------------- | --------------- | ------------------------------------------------------------ |
| 搜索面板、搜索编辑器      | `Current`       | 默认合并编辑器模型和磁盘结果                                 |
| Agent 的 `grep`           | `PreferIndexed` | 优先查就绪索引，索引准备期间或遇到可重试的准备冲突时扫描磁盘 |
| 显式指定 `indexed` 的 RPC | `WaitForIndex`  | 启用索引时等待内容索引就绪                                   |

[内容搜索服务](../crates/search/src/service.rs) 为以上请求选择引擎。单文件查询和关闭索引后的查询直接读取磁盘。索引查询的包含模式只筛选符合忽略规则的非隐藏文件，磁盘查询可以显式纳入被忽略的文件。引擎故障、超时或取消会返回错误。

[`ash-search` 的磁盘搜索模块](../crates/search/src/ripgrep.rs)默认在进程内使用 ripgrep 的 Rust 库。单文件查询、显式指定 `rg` 可执行文件或没有可用扫描线程时，服务启动 `rg --json --sort=path`。两条路径按相同规则合并每行的命中区间，发现额外记录后标记截断。

[目录扫描](../crates/search/src/ordered_scan.rs)先按路径顺序读取文件。单层目录和较早出现命中的查询保持顺序扫描，达到上限后可以提前停止。如果遍历多个目录仍无命中，扫描线程会并行遍历和读取余下文件，只对命中块排序。命中块超过结果上限加一、缓冲超过 8 MiB、出现读取错误或遇到大小写不同的忽略文件别名时，扫描器丢弃这批结果，从保留的顺序遍历位置继续。取消和超时直接结束查询。

两条路径的输出上限均为 64 MiB。进程内扫描按命中块、路径、行文本和区间的字节数计量，外部进程按 JSON 字节数计量。

`SearchResult.freshness` 标明实际来源，`Current` 表示当前文本，`Indexed` 表示索引结果。外部修改可能短暂滞后。索引结果的 `index_stats` 记录查询计划、筛选前后的候选文件数和总文件数。磁盘扫描没有这项统计。

### 未保存的文档

编辑器内容优先于同一路径的磁盘内容。即使编辑器中没有命中，也要丢弃磁盘上的旧结果。例如，删除文件中唯一的 `TODO` 后，再次搜索就不会命中它，无需先保存。

- Workbench 先搜索所选根目录内的编辑器模型，再逐个目录读盘。`extraFileResources` 可指定已经打开的工作区外文件或未命名草稿，只查询现有模型。
- Agent 的正文和文件汇总查询先校验文档路径，再按搜索范围和 glob 筛选。目录外或被过滤的文档不改变引擎选择。匹配范围内的编辑器文本只覆盖对应文件。搜索引擎在截断前排除这些路径，其余文件沿用请求的查询模式。未保存的文本不会写入共享索引。
- 混合结果的 `freshness` 反映未被覆盖的文件来源。只查一个已由编辑器覆盖的文件时，结果为 `Current`，即使编辑器文本没有命中也不会回读磁盘。

### Agent 的 grep 输出

调用方必须指定 [`output_mode`](agent-tools-spec.md#8-grep)。需要正文时传 `content`。只需路径时可用 `files_with_matches`，需要各文件命中行数时可用 `count`。两种汇总都按文件截断，最多返回 100 个文件。计数按命中行去重，截断后仅汇总已返回的文件。

索引就绪时，tgrep 直接返回路径或行数。实时汇总调用 `rg --files-with-matches` 或 `rg --count`，使用 NUL 分隔路径。两种引擎都无需先生成正文预览。

### 结果计数与替换

- Rust 按路径和行号排序，行号从 1 开始。`Match.ranges` 是相对于 `content` 的 UTF-8 字节区间，左闭右开。同一行可有多个区间。[协议适配器](../crates/app-server/src/server/request_processors/search.rs) 将其转换为 UTF-16 偏移。
- 单目录 `max_results` 限制返回的记录数，最多 5,000 条。Workbench 按 URI 和起止位置去重，同一行的两处匹配占两个名额，嵌套根目录返回的同一处匹配只计一次。
- 数量恰好达到上限时，调用方仍需检查 `limit_hit`。Workbench 保留单目录报告的截断状态，发现额外命中超出全局上限时，释放当前任务并跳过剩余目录。

[搜索视图](../src/ash/workbench/contrib/search/browser/searchView.ts) 取消查询时保留已有结果，刷新时清空结果并拒收旧批次。移除一条结果只影响当前列表，后续批次或刷新仍可能再次返回它。

界面可以缩短预览，复制和[替换](../src/ash/workbench/contrib/search/browser/replaceService.ts)使用完整数据。替换前服务校验匹配范围，拒绝已失效的修改。文件替换和撤销跳过保存时的自动格式化等操作，未命名草稿只更新内存。

## 分页与取消

[`search::Jobs`](../crates/search/src/jobs.rs) 为单个目录管理内容查询。只有启动任务的 `Owner` 能读取或取消任务。`Jobs::new_authorized` 在 `SearchFiles` 授权撤销后取消查询并拒绝后续读取。使用 `Jobs::new` 时，宿主自行管理授权。

实时扫描按路径顺序分批发布已确定的行。首批命中可以在扫描完成前读取，尚需排序的并行结果会等顺序确定后再发布。索引查询在完成时交付。客户端以末页的 `limitHit`、`freshness` 和 `error` 为准。

[单目录客户端](../src/ash/platform/search/browser/searchService.ts) 收到非空页后立即读取下一页。连续收到未完成的空页时，等待时间从 2 毫秒逐步增加到 20 毫秒。客户端通过创建任务的连接执行以下操作。协议字段和错误码见 [Directory 搜索](app-server-api.md#directory-搜索)。

1. `grep/search/start` 返回 `searchId`。创建期间取消时，客户端立即停止等待，收到迟到的 ID 后只释放一次，不再读取。
2. `grep/search/read` 每页最多读取 200 条。`afterMatch` 从 0 开始，后续使用上页的 `nextMatch`。任务仍在执行时可能返回空页，客户端需检查 `error` 和 `completed`。`completed` 表示已读到末尾，`limitHit` 表示结果被截断，两者可以同时为真。
3. `grep/search/cancel` 释放任务。正常完成、取消和读取失败都要释放。取消后丢弃迟到的批次，释放失败不会覆盖原始读取错误。

## 文件路径搜索

Quick Open 和工作区文件选择器通过 `ISearchService.fileSearch` 查询路径。[`ash-search` 的路径接口](../crates/search/src/files.rs) 统一处理模糊匹配和 glob。路径匹配无需读取文件内容。

| 请求                                   | 候选来源                                                         |
| -------------------------------------- | ---------------------------------------------------------------- |
| 无过滤条件的 `file/search/fuzzy`       | `Service::fuzzy` 等待 tgrep 文件清单，关闭索引时扫描磁盘         |
| 带包含或排除条件的 `file/search/fuzzy` | `Service::fuzzy` 在磁盘遍历时应用 `PathFilters`                  |
| `file/search/glob` 和 Agent 的 `glob`  | `Service::glob_snapshot` 优先查询 tgrep 文件清单，必要时实时扫描 |

模糊查询通过 `freshness` 返回候选来源。索引查询没有命中时返回空列表。失败和取消直接返回错误，不再扫描磁盘。

[App Server 的 `@` 补全](../crates/app-server/src/server/request_processors/input_completions.rs) 通过模糊查询获取文件，另外枚举目录以包含空目录。TUI 在本地独立运行增量补全。两者沿用各自的路径发现规则。

**先过滤，再评分和截断。** 例如，选择器要找得分最高的 10 个 Rust 文件。如果先取前 10 项再筛选 `*.rs`，其他语言的文件可能占满全部名额。

[工作区文件搜索服务](../src/ash/workbench/services/agentHost/common/agentHostFileSearchProvider.ts) 按 URI 去重，排序后应用全局上限。输入变化时，[客户端](../src/ash/platform/search/browser/fileSearchApi.ts) 用 `operationId` 取消旧请求并重新查询，过期结果不会覆盖新列表。

### 遍历与过滤

磁盘遍历不跟随符号链接，跳过非 UTF-8 路径。一次性查询的 `max_results` 为 1–5,000 项，遍历期间检查取消信号和 30 秒期限。`total_matches` 和 `total_match_count` 分别记录 glob 和模糊查询截断前的匹配总数。

| 规则                                     | glob 枚举            | 模糊查询                                   |
| ---------------------------------------- | -------------------- | ------------------------------------------ |
| 隐藏文件                                 | 默认跳过             | 可以匹配                                   |
| `.gitignore`                             | 在 Git 仓库中生效    | 在普通目录中也生效                         |
| `.git`、`.ash`、`node_modules`、`target` | 按隐藏和忽略规则处理 | 跳过这些子目录，搜索根目录本身不受名称限制 |
| 单个条目遍历失败                         | 返回错误             | 跳过该条目                                 |

[`GlobQuery`](../crates/file-search/src/glob_match.rs) 的 `scope` 可限定子目录，结果仍相对于授权根目录。例如，`scope` 为 `src` 时返回 `src/lib.rs`。文件按修改时间从新到旧排列，同一时间按路径升序排列。

- `include_patterns` 取并集，留空时使用默认规则。显式包含模式可以重新纳入被忽略的文件。
- `exclude_patterns` 优先。两组模式都填写相对路径模式，带 `!` 前缀会返回输入错误。
- `required_pattern` 进一步收窄 glob 结果。例如，包含 `**/*.rs` 和 `**/*.md`，同时要求 `src/**`，只返回 `src` 下的 Rust 和 Markdown 文件。

[tgrep 的文件清单](../third_party/tgrep/ash-runtime.patch)为每个根目录维护一张路径表。`files/fuzzy` 和 `files/page` 使用原有的文件成员标记，`files/glob` 首次使用时在同一张表里补充可见性和修改时间。这样显式包含的隐藏文件或被忽略的文件不会改变模糊查询的候选集。正文索引、路径查询共用目录注册和监听。正文尚未就绪时也可以查文件名。

Ash 写入通知和文件监听事件由同一批变更记录驱动。下一次查询更新受影响的路径和子树，忽略规则变化、事件丢失或变更过多时重新遍历。只改时间戳也会让最近一次 glob 的缓存结果失效，文件名分页游标仍然有效。外部改动可能在监听通知到达前短暂不可见。为防止遗漏，glob 还会按需复核可见性和修改时间，间隔取上次完整遍历耗时的 20 倍，最短 200 毫秒，最长 5 秒。没有 glob 请求时不做这项复核。

macOS 上，tgrep 注册原生监听最多等待 250 毫秒。超时或进程内已有 4 个未完成的注册时，该目录使用 tgrep 自带的轮询机制。

目录没有就绪的 tgrep 注册、查询需要进入已跳过的目录、索引查询失败时，[实时扫描](../crates/search/src/ripgrep.rs)重新计算全部结果。取消直接结束查询。仅有浏览权限的 Agent 不会因 glob 启动正文索引。内置扫描使用 ripgrep 的 `ignore` 遍历器，显式指定 rg 可执行文件时调用 `rg --files --null`。两种扫描与 tgrep 使用[同一份模式编译和有界排序代码](../crates/file-search/src/glob_match.rs)，都在截断前统计匹配数。

Agent 直接使用单个目录的 glob 顺序。工作区文件搜索提供程序去重后按目录顺序和路径排列，单目录也会重排。启用评分的模糊查询先比较分数。正文命中按路径和行号排列，避免不同的结果上限改变同一文件内的阅读顺序。

模糊查询接受最多 1 KiB 的文本，忽略大小写，按完整相对路径评分。结果按分数降序排列，同分时按路径升序排列。空查询下所有路径得分相同。`PathMatch.indices` 按字符从 0 计数，例如在 `docs/src-notes.md` 中查询 `src` 的高亮位置为 `[5, 6, 7]`。

### 增量查询

[TUI 文件补全](../crates/tui/src/thread/composer/file_search.rs) 通过 `ash_file_search::Service::start` 获取 `PathSearchHandle` 和快照接收端。每个句柄对应一个根目录，后台只遍历一次。切换根目录或重新扫描时，调用方创建新句柄。丢弃句柄会通知后台任务停止，无需等待。

每个增量查询句柄默认使用一个匹配线程。目录遍历按[进程内的可用额度](../crates/file-search/src/concurrency.rs)借用额外线程，遍历结束后归还。额度不足时，遍历直接在该句柄的扫描线程上执行。显式设置 `--threads` 或 `with_worker_threads` 后，遍历和匹配分别使用指定的线程数。一次性磁盘查询仍在请求线程上执行。

1. 输入变化时复用句柄，记录 `update_query` 返回的 `query_revision`。输入从 `src` 变为 `sr` 再回到 `src` 时，两次 `src` 的版本不同。
2. 仅使用版本和 `query` 都匹配的快照替换上一份预览。`scan_complete` 只表示遍历结束，`search_complete` 表示该版本的遍历和评分都已完成。

启用 `PathSearchOptions::with_directories()` 后，空目录也可命中。`matches` 和 `directory_matches` 分别应用结果上限，`scanned_file_count` 只统计文件。

### 命令行

在仓库根目录运行以下命令，可查看与 `ranking` 最匹配的路径和高亮位置。

```sh
cargo run --quiet --profile ci-test -p ash-file-search -- -C crates/file-search --json --compute-indices --limit 1 ranking
```

CLI 等待最终快照后输出。省略查询词时列出文件，默认最多 64 项。`--json` 每行输出一条匹配，`--compute-indices` 加入高亮位置，截断提示写到标准错误。

## 索引与会话

`[grep].backend` 默认为 `tgrep`，设为 `ripgrep` 可关闭索引。编辑器通过 `config/read` 和带配置版本的 `config/update` 读写 `grepBackend`。启用索引后，App Server 提交获得搜索授权的目录，[后台维护任务](../crates/search/src/maintenance.rs) 按目录去重、预热索引并释放空闲会话。更换目录或切换后端时，宿主取消原任务并重新调度。已注册的目录跳过预热，保留原来的空闲计时。

### 文件名与内容何时可查

[`ash-tgrep`](../crates/tgrep/src/lib.rs) 管理包内进程和目录会话。`Session::open` 返回后，`Session::status` 分别报告文件清单和内容索引的状态。

| 查询              | 依赖的状态    | 尚未就绪时                        |
| ----------------- | ------------- | --------------------------------- |
| `file_fuzzy`      | `files_ready` | 等待文件清单，无需等待内容索引    |
| `search`          | `ready`       | 等待内容索引，构建失败时返回错误  |
| `search_if_ready` | `ready`       | 返回 `Ok(None)`，调用方可扫描磁盘 |

文件清单还可以包含隐藏文件、二进制文件和超出内容索引大小上限的文件。即使两者都已就绪，按文件名能找到的文件也未必能按内容搜到。

单目录服务会跳过无法无损表示的文件名，例如 Unix 上含反斜杠的文件名。这样可以避免将它误认为子目录路径。共享工作树仍要求完整遍历，防止遗漏会覆盖基础索引的文件。

`search` 首次等待内容就绪最多 10 分钟，随后另有 30 秒执行查询。会话观察到内容就绪后，后续核对和查询共用 30 秒。查询期间索引失效时，重试沿用原截止时间。

### 写入何时可见

Ash 文件工具写入后，`ash-search` 通过 `Session::paths_changed` 通知会话。文件清单和内容索引分别确认变更。例如，新建文件后先按文件名搜索，只需更新文件清单，下一次索引内容查询仍要处理该写入。刷新只确认开始前取得的版本，期间新增的写入留给下次查询。待确认路径过多时，会话改为全量核对。

外部修改依赖异步监听和磁盘核对。`ready` 表示内容索引覆盖完整，不能保证已收到所有外部修改。单目录服务重启后，先核对停机期间的变化，再报告内容就绪。等待启动时只查询状态。显式重建和文件变更通知仍按原有语义刷新索引。

普通目录重开时，服务并行读取索引元数据和遍历磁盘。没有 Git 工作树、读取错误或超限文件时，文件清单可复用这次遍历，仍按文件搜索规则排除目录。遍历期间到达的写入通知会使这份清单失效。macOS 可以在原生监听启动期间使用已核对的索引。如果监听晚于首次遍历启动，服务会再核对一次，补上这段时间的变化。

### 工作树与索引重建

`ash-search` 按 `DirId` 复用会话。已有提交的 Git 仓库按工作树根目录注册。同一仓库的工作树共享服务，可以复用同一份基础索引，各自记录文件增删改和忽略规则变化。普通目录、尚无提交的仓库和工作树内的子目录使用单目录服务。

每次打开只解析一次目录身份，存储租约和会话注册使用同一份结果。共享服务在注册时固定起始提交。后续提交不会自动切换基础索引。宿主调用 `rebuild_index` 时，[`Session::rebuild`](../crates/tgrep/src/managed.rs) 读取当前 `HEAD`。提交变化时更新基础索引，提交相同时刷新检查点。

会话首次确认内容就绪后，常规查询由引擎在搜索时检查就绪状态，省去单独的状态请求。若索引再次失效，`PreferIndexed` 改为扫描磁盘，`WaitForIndex` 在原截止时间内等待核对完成。待确认的文件写入仍需先刷新。

共享会话复用已校验的视图版本和基础索引标识。其他会话切换基础索引后，引擎会拒绝旧版本请求，当前会话在原截止时间内重新查询版本并重试。连续查询同一基础索引时，如果它的访问记录仍是目录数据库的最新修订，且没有空闲记录需要清除，引擎会复用这条记录，避免重复写入 SQLite。

同一 tgrep 进程按 `catalog.sqlite` 的文件身份串行执行写事务。后台清理和工作区挂载即使使用不同连接，也会等前一笔事务提交或回滚后再写入。其他库的写入和只读快照可以并行。跨进程写入仍由 SQLite 协调。

### 释放目录与删除索引

[`ash-search` 的索引存储](../crates/search/src/index_store.rs) 管理 grep 缓存路径和跨进程租约。清理前先确认索引未被占用。

- 切换工作区时，如果旧工作区的 Git 监听仍在注册，App Server 会取消后续的仓库扫描并在后台等待注册线程退出。已开始扫描的监听线程仍同步退出。
- `suspend_idle_indexes` 只释放内容已就绪、未在构建且无人使用的空闲会话。持久化索引仍可复用。
- 移除最后一份搜索授权后，宿主先撤销目录访问。对独占且空闲的单目录会话，服务立即发送终止信号，后台等待进程退出并释放存储租约。同一目录立即加回时，新查询会等到清理完成。共享会话和在途查询仍同步释放。
- 删除工作树前，宿主调用 `release_directory`。服务拒绝该目录的新查询，等待在途搜索和已进入系统调用的读取结束，再释放租约。取消等待后，该目录恢复接收查询，其他工作树可继续使用共享服务。
- `clear_index` 清除整个仓库的索引。`InUse` 表示其他工作树或未完成的清理任务仍可能持有租约。`grep/index/disableAndDelete` 先切换配置再尝试清除缓存，调用方需分别检查两项结果。

注册中断时，`PreparedDirectory::open` 保留目录占用和存储租约，直到后台清理完成。无法确认清理结果时，适配器停止所属服务。注册或重建响应丢失时，适配器用持久化的原操作令牌查询或重放请求，避免重复提交。

如果挂载操作已明确因 `catalog-io` 写锁竞争失败，适配器会核对操作未提交、未取消、允许重试且目标未改变，再保留原租约和请求参数，换用新的操作令牌。每次挂载在原截止时间内最多尝试 4 次。

`Session::close` 失败时，`ash-search` 保留注册和存储租约供重试。[进程池](../crates/tgrep/src/process.rs) 只持有弱引用，最后一个会话和清理任务结束后即可回收进程。

### 引擎版本

Ash 使用包内的 `ash-resources/tgrep/tgrep[.exe]`，不会下载引擎或搜索系统 `PATH`。开发环境可用 `ASH_TGREP_PATH` 指定可执行文件。路径无效或版本不符时，启动失败。同一可执行文件的版本校验成功后，后续会话可复用校验结果。文件标识或时间戳变化、无法读取元数据时会重新校验。

[进程管理器](../crates/tgrep/src/process.rs)通过子进程的专用管道接收启动凭据和实例标识。共享服务还核对 Git 目录中的公开注册信息。每个请求携带凭据，客户端检查响应的实例标识，拒绝来自旧进程的结果。

[`ash-tgrep`](../crates/tgrep/src/lib.rs) 直接读取[版本锁](../third_party/tgrep/runtime-lock.json)，并校验可执行文件报告的版本。索引按版本隔离，升级后首次使用会建立新索引。源码、补丁和校验值的更新方法见[引擎构建说明](../third_party/tgrep/README.md)。

磁盘搜索与 tgrep 共享[目录排除规则](../crates/file-search/src/discovery.rs)和[评分与高亮逻辑](../crates/file-search/src/ranking.rs)。修改任一文件后，需同步更新版本锁中的 SHA-256，并运行 `just test ash-tgrep` 验证两种查询的一致性。

## 回归验证

在仓库根目录运行 `just test-search`，检查 Rust 使用方、搜索服务、App Server、前端交互、渲染进程类型和编译器警告。局部改动可按范围验证。

| 范围                                   | 命令                                                             |
| -------------------------------------- | ---------------------------------------------------------------- |
| 公共接口及直接使用者                   | `just check-search`                                              |
| Rust 搜索与 App Server 集成            | `just test-search-rust`                                          |
| 公共搜索服务与查询契约                 | `just test ash-search`                                           |
| 磁盘路径搜索与增量查询                 | `just verify ash-file-search --profile ci-test`                  |
| tgrep 真实引擎                         | `just test ash-tgrep`                                            |
| 工作区聚合、编辑器模型、搜索视图和替换 | `pnpm test:unit --runGlob 'src/ash/**/search/test/**/*.test.js'` |

Windows 的[长路径测试](../crates/tgrep/src/managed_tests.rs)检查缓存子目录超过 `MAX_PATH` 后的启动和搜索。[进程回收测试](../crates/tgrep/src/process_tests.rs)检查启动器先退出、后代仍持有输出管道时，读取线程能否读到 EOF 并保留未换行的末行。

搜索性能测试按需单独运行。

- 在 Ash 仓库根目录运行 `ASH_BENCH_ROOT="$PWD" ASH_BENCH_LAST=tsfmt.json ASH_BENCH_LINE=19 just test ash-search current_tree_benchmark -- --ignored --nocapture`，只读测量无匹配和末尾命中。测试读取指定行作为查询文本，检查唯一命中的路径和行号。其他目录可以只设置 `ASH_BENCH_ROOT` 测量无匹配。
- `just test ash-search current_search_benchmark -- --ignored --nocapture` 测量 1,024 个文件的密集命中、末尾命中和无匹配查询。
- `just test ash-app-server-runtime --lib -- agent_grep_pipeline_benchmark --ignored --nocapture` 对比有无范围外未保存文档时的 Agent 正文查询，并测量路径和计数输出。
- `just test ash-tgrep bounded_content_search_benchmark -- --ignored --nocapture` 对比 2,048 个文件的单目录和共享索引查询，校验结果顺序和截断位置。
- `just test ash-tgrep managed_cold_benchmark -- --ignored --nocapture` 测量 1 万个文件的首次查询、内容就绪时间，以及状态读取、重复查询和轮换查询的延迟分位数。
- `just test ash-tgrep managed_collection_benchmark -- --ignored --nocapture` 将单轮回收上限收紧到 8 MiB，触发大文件分段回收。测试记录回收轮次、校验页数、校验字节数和回收字节数，并检查其他工作树仍可查询。

修改打包或进程管理时，`just test-search-package --package-dir /absolute/path/to/assembled-package` 使用指定安装包启动 App Server，检查包内引擎、索引查询、分页和宿主退出后的进程回收。
