# 搜索架构

grep 返回匹配的文本和位置，文件搜索返回路径，Codebase 返回经过当前源码复核的代码片段。编辑器、Agent 和 Codebase 可以共用搜索服务，各自管理授权、取消和结果上限。

## 目标依赖关系

[App Server](../crates/app-server/src/server/environment_runtime.rs) 创建公共搜索服务，供编辑器、Agent 工具和 Codebase 检索使用。编辑器通过 RPC 发起请求，Rust 调用方直接使用服务接口。

```mermaid
flowchart TD
    W[Workbench] -->|RPC| R[App Server 搜索请求处理器]
    R -->|内容搜索与索引文件名查询| G[ash-grep]
    R -->|磁盘路径查询| F[ash-file-search]
    A[Agent 工具] -->|grep| G
    A -->|glob| F
    A -->|search_code| C[Codebase 检索]
    C -->|文字候选| G
    C -->|查询与复核| S[Codebase 源码与索引]
    G -->|索引查询| T[ash-tgrep]
    G -->|当前内容| D[磁盘扫描]
```

[Codebase](../crates/codebase/README.md) 管理源码版本和分块。[检索层](../crates/codebase/src/retrieval/service.rs) 通过 `grep::Search` 获取文字候选，与全文、符号和语义候选合并、去重，按字节预算返回片段。

**grep 命中只提供候选位置。** 例如，索引记录的第 20 行可能已经移到别处。检索层先把路径和行号映射到代码片段，再检查当前片段是否仍包含命中的文本。文件有未保存的修改时，检索层跳过该路径的磁盘候选，使用 Codebase 维护的编辑器内容。

## 实现状态

### 搜索范围由谁决定

App Server 的内容和文件路径查询每次只搜索一个已获 `SearchFiles` 授权的目录。工作区客户端用 `dirId` 选择目录，会话目录请求用 `sessionId` 和路径定位对应授权。仅提供路径或改变当前工作目录不会扩大搜索范围。Agent 的 [`search_code` 工具](../crates/app-server/src/codebase_retrieval_tool.rs) 另行检查 `codebase-read` 授权。

[Workbench](../src/ash/workbench/services/search/common/searchService.ts) 负责选择工作区根目录、汇总各目录结果并执行总量限制。单目录服务只处理传入的目录。工作区切换时，Workbench 取消属于旧工作区的查询，丢弃迟到的结果。

### rg 与 tgrep 的场景分工

| 调用方               | 默认选择                        | 原因                                           |
| -------------------- | ------------------------------- | ---------------------------------------------- |
| 搜索面板、搜索编辑器 | `Current`                       | 读取当前磁盘内容，并与编辑器模型合并           |
| Agent 的 `grep` 工具 | `Indexed`，索引准备期间扫描磁盘 | 重复搜索可以复用索引，首次查询也能直接获得结果 |
| Codebase 文字检索    | `Indexed`，等待索引就绪         | 通过索引缩小候选范围，再按当前源码复核         |

`Current` 目录搜索可以在进程内使用 ripgrep 的遍历和匹配库，也可以启动 rg 进程。`Indexed` 默认使用 tgrep。调用方按返回的实际模式解释结果。单文件、未保存文档和索引关闭时的选择规则见 [grep 查询入口](../crates/grep/README.md#选择查询入口)。

启用索引时，App Server 在目录获得授权后启动后台索引任务。编辑器通过 `config/read` 和带配置版本的 `config/update` 读写公共配置 `grepBackend`。切换后端影响共享服务的所有使用者。`grep/index/disableAndDelete` 还会尝试删除当前仓库的搜索缓存，配置更新成功后仍需检查删除结果。

## 工作区内容搜索

搜索面板和搜索编辑器共用 `ISearchService.textSearch`。一次查询分三步合并编辑器和磁盘内容。

1. **先查编辑器模型。** Workbench 在等待磁盘结果前，搜索所选根目录内的当前模型。调用方还可用 `extraFileResources` 指定已打开的工作区外文件或未命名草稿。这只搜索已有模型，不会额外读取工作区外的磁盘文件。
2. **逐个目录读盘。** 某个 URI 已在编辑器中搜索过时，Workbench 会丢弃它的磁盘结果，即使编辑器中没有命中。这能避免刚删除但还没保存的文字重新出现在结果中。
3. **按命中位置合并。** Workbench 按 URI 和起止位置去重。嵌套的工作区根目录可能返回同一处命中，全局只计一次。结果上限按出现次数计算，同一行的两处匹配占用两个名额。

全局结果数恰好达到上限时，仍需判断是否存在额外命中。发现超额命中后，Workbench 释放当前目录任务，跳过剩余目录。单目录服务报告的截断状态也会保留。

### 分页与取消

[单目录客户端](../src/ash/platform/search/browser/searchService.ts) 通过 `grep/search/start` 创建任务，用 `grep/search/read` 分页读取，最终调用 `grep/search/cancel` 释放任务。任务归创建它的连接所有。[App Server 协议适配器](../crates/app-server/src/server/request_processors/search.rs) 将 Rust 的 UTF-8 字节范围转换为 UTF-16 偏移，前端直接使用转换后的范围。

- 任务创建期间收到取消请求时，客户端立即停止等待。迟到的 `searchId` 仍由原请求释放一次，不再读取。
- 分页读取期间收到取消请求时，客户端丢弃迟到的批次。正常完成和读取失败也会释放任务。释放失败不会覆盖原始读取错误。

分页字段和错误码见 [Directory 搜索协议](app-server-api.md#directory-搜索)。

### 结果与替换

[搜索视图](../src/ash/workbench/contrib/search/browser/searchView.ts) 持有当前查询和已接收的结果。取消保留已有结果。刷新从空结果开始，旧请求的后续批次不能写入新结果。移除一条结果只影响当前结果集，后续批次或刷新仍可能再次返回它。

结果模型保留完整预览和匹配位置，界面可以缩短显示文本。复制和替换使用完整数据。[替换服务](../src/ash/workbench/contrib/search/browser/replaceService.ts) 在写入前校验匹配范围，拒绝已失效的替换。文件替换与撤销跳过保存时的自动格式化等操作，避免引入额外修改。未命名草稿只修改内存中的文本，不触发保存。

## 文件路径搜索

Quick Open 和工作区文件选择器通过 `ISearchService.fileSearch` 请求路径。[App Server](../crates/app-server/src/server/request_processors/search.rs) 根据查询类型选择候选来源。

| 请求                                   | 候选来源                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 无过滤条件的 `file/search/fuzzy`       | 优先复用 [tgrep 的文件清单](../crates/tgrep/README.md#文件名与内容何时可查)，关闭索引时扫描磁盘 |
| 带包含或排除条件的 `file/search/fuzzy` | [文件搜索服务](../crates/file-search/README.md) 扫描当前路径，先过滤再评分                      |
| `file/search/glob`                     | 在当前磁盘路径上匹配显式 glob                                                                   |

**先过滤，再取前 N 项。** 例如，选择器要找得分最高的 10 个 Rust 文件。如果前 10 项都是其他语言的文件，先截断再筛选 `*.rs` 就会返回空列表。

[工作区文件搜索服务](../src/ash/workbench/services/agentHost/common/agentHostFileSearchProvider.ts) 收集各根目录的候选，按 URI 去重，排序后再应用全局上限。输入变化时，新查询重新请求候选。旧请求通过对应的 `operationId` 取消，过期结果不会覆盖新列表。

没有 App Server 的独立浏览器环境只遍历浏览器已授权的资源。该实现由宿主在启动时选择，连接失败不会自动切换到浏览器扫描。

## 回归验证

在仓库根目录运行 `just test-search`，检查 Rust 使用方、搜索服务、App Server、前端交互、渲染进程类型和编译器警告。只验证部分改动时可单独运行以下命令。

```sh
# 编译公共搜索接口及其直接使用者
just check-search

# 验证 Rust 搜索能力及 App Server 集成
just test-search-rust

# 验证工作区聚合、编辑器模型、搜索视图和替换
pnpm test:unit --runGlob 'src/ash/**/search/test/**/*.test.js'
```

修改打包或进程管理时，`just test-search-package --package-dir /absolute/path/to/assembled-package` 使用指定安装包启动 App Server，检查包内引擎、索引查询、分页和宿主退出后的进程回收。
