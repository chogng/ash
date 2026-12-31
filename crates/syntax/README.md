# `ash-syntax`

> 本 README 拥有 `ash-syntax` 当前 public/private interface、执行路径、失败语义与修改影响。
> 跨 Desktop、Native、EditorHost 和 LSP 的语言分析边界由
> [`docs/syntax-analysis.md`](../../docs/syntax-analysis.md) 拥有。

`ash-syntax` 对宿主提供有界、增量、与 presentation 无关的源码结构分析。当前实现支持
JavaScript/JSX、TypeScript/TSX、Rust、JSON/JSONC、Shell、Python、Go、HTML、CSS/SCSS/Less、
INI/Properties、Markdown、SQL、TOML、XML/DTD/XSL、YAML、Diff、Git commit/rebase/ignore 与 Starlark/bazelrc，使用 tree-sitter 保存每个打开文档的
增量 parse tree，并为精确 host revision 派生 syntax tokens、folding ranges、document symbols、parse
diagnostics，以及按需的 structural selection scopes。它不读取文件、不监听 workspace、
不持久化索引、不启动语言服务器，也不依赖 legacy editor runtime、`ash-editor`、Native paint types 或 App
Server DTO。

## 所有权与公共接口

源码语言身份与文件关联由 `ash-language` 拥有；`SyntaxLanguage::for_language` 从共享
`LanguageId` 选择本 crate 支持的解析器。没有解析器的语言仍保留原身份，不能降为纯文本身份。

| API / type                         | 当前职责                                                                                                         | 明确不做                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `SyntaxDocument`                   | 保存一个打开文档的 Rope、parser、tree、revision 与 limits                                                        | 文件加载、保存、dirty state、并发调度             |
| `ScheduledSyntaxSession`           | 合并相对已提交版本的编辑，按已接收文本校验视口坐标，区分局部视图与结构查询                                       | 持有 UI、启动工作线程或发布过期结果               |
| `SyntaxLanguage`                   | 选择 crate 内已注册且经过测试的 grammar/query 组合                                                               | 接受任意 native grammar pointer 或用户 query      |
| `DocumentRevision`                 | 绑定宿主权威文本和派生 snapshot；更新时必须单调增加                                                              | 充当磁盘 revision、Git identity 或全局 sequence   |
| `SyntaxEdit`                       | 以当前文档的 UTF-8 byte range 表达 replace/insert/delete；`apply_edits` 原子接收同一旧 revision 上的非重叠 batch | 接受编辑器 UTF-16 position 或猜测编码             |
| `SyntaxSnapshot`                   | 返回同一 revision 的 tokens、folds、symbols 与 diagnostics                                                       | 暴露 `tree_sitter::Tree`、`Node` 或跨语言统一 AST |
| `SyntaxDocument::selection_ranges` | 按一个 exact UTF-8 byte range 返回有界、innermost-first named parser scopes                                      | 把整棵 tree 放进普通 snapshot 或声称 semantic AST |
| `AnalysisLimits`                   | 限制文档和派生 collection 的资源使用                                                                             | 限制宿主队列、IPC message 或 workspace 文件数     |
| `SyntaxTokenKind`                  | 提供不含主题颜色的语言中立 highlight category                                                                    | 决定主题、foreground 或 decoration layer          |
| `DocumentSymbol`                   | 表达 tree-sitter tags query 发现的语法声明                                                                       | 类型解析、跨文件 reference、rename 或 completion  |

`SyntaxPoint.column` 和 `SyntaxRange.bytes` 都使用 UTF-8 byte offset。Desktop Stanza adapter 必须显式在
UTF-16 position 与该 contract 之间转换；Native host 可以直接使用 byte range，但仍必须
拒绝不匹配当前 EditorHost revision 的 snapshot。

## 内部接口与执行路径

| private symbol                | 精确职责                                                                   | 不能承担                                        |
| ----------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------- |
| `LanguageConfiguration::load` | 把 `SyntaxLanguage` 绑定到 grammar、highlights、tags 和 folds query        | product language detection 或动态安装 grammar   |
| Rope 的行与字符度量           | 把 byte offset 转换为 tree-sitter row/byte-column，并定位 UTF-16 code unit | Unicode display column 或 LSP position encoding |
| `collect_tokens`              | 运行 grammar highlight query、映射稳定 category 并应用结果上限             | 主题选择或编辑器 provider registration          |
| `collect_folding_ranges`      | 运行语言包 folds query，派生多行结构范围                                   | UI 折叠状态                                     |
| `collect_selection_ranges`    | 只沿 requested selection 的 named ancestor chain 收集 scopes               | 全树遍历、selection history 或 edit application |
| `collect_symbols`             | 从 tags query 的 `definition.*` 与 `name` capture 构造声明                 | workspace index lifecycle                       |
| `collect_diagnostics`         | 收集 error/missing node，并应用结果上限                                    | compiler diagnostics 或 quick fix               |

```text
SyntaxDocument::open / open_with_limits
  → validate_document_size
  → LanguageConfiguration::load
  → Rope::from_str（仅 LF 划分物理行）
  → Parser::parse_with_options（按块读取）

SyntaxDocument::apply_edit / apply_edits
  → revision / range / UTF-8 boundary / size validation
  → 缩去替换两端相同的文本；全文未变时只推进 revision
  → Rope 行/字节/字符度量
  → Tree::edit on a cheap tree clone
  → 在共享节点的 Rope fork 上 remove/insert
  → Parser::parse_with_options with the edited previous tree
  → commit Rope + tree + revision
  → SyntaxDocument::snapshot

SyntaxDocument::snapshot
  ├─ collect_tokens
  ├─ collect_folding_ranges
  ├─ collect_symbols
  └─ collect_diagnostics

SyntaxDocument::selection_ranges(exact byte range)
  → range / UTF-8 boundary validation
  → named_descendant_for_byte_range
  → bounded ancestor walk（默认最多 64 层）
```

编辑校验发生在文本修改之前。解析使用已应用 edit 的旧 tree clone；如果 tree-sitter 取消解析，
丢弃未提交的 Rope/tree fork，权威文本、revision/tree 保持不变。解析成功仍可包含可恢复的语法错误，这些
错误作为 diagnostics 返回，不会导致整次操作失败。

宿主可能为仅结构变化的 revision 提交相同全文。此时保留已有 tree、注入解析器与事实缓存；
包含局部修改的宽范围替换只把实际变化送入解析器。缩减保留 UTF-8 字符边界，并在原始 batch
通过重叠校验后执行，不改变宿主 revision 或替换结果。

grammar query 可能为父节点提供通用分类，并为子节点提供更具体分类，因此 highlight capture
可以重叠。range 顺序是确定的；consumer 应让较晚、较窄的 capture 覆盖较早 capture。各结果
collection 达到对应 `AnalysisLimits` 后停止收集，不会把仍可使用的部分 snapshot 变成错误。
即使 `max_diagnostics` 把 diagnostics 截断为零，`SyntaxSnapshot::has_errors` 仍保留准确事实。

## 测试、修改影响与当前限制

```bash
just verify ash-syntax
bazel test //crates/syntax:syntax-unit-tests
```

`src/syntax_tests.rs` 同时使用 `test/fixtures/tree-sitter/languages.json` 验证全部语言，覆盖 HTML/Markdown/Diff 注入、内嵌语言标识、括号和预览；并覆盖 Rust token/fold/symbol projection、JSON/JSONC token/fold/comment、Shell
command/operator/comment token、ECMAScript grammar、单行和多行增量编辑、revision binding、UTF-8
boundary、selection scope ordering、更新后的 Rope 行坐标、跨块 UTF-8/UTF-16、共享快照、resource limits，以及失败不修改文档。

新增 grammar 时必须同时增加 `SyntaxLanguage`、`LanguageConfiguration::load` 的 grammar/query
绑定、capture mapping 测试和语言 fixture。修改 edit coordinate contract 时必须同步检查所有
host adapter；修改 symbol category 时必须同步检查未来 workspace index schema。若 crate 开始
读取 workspace、保存数据库、选择主题或处理 LSP request，说明 ownership 已经漂移。

当前限制：

- Current：注册全部现有内置语言包的 grammar/query；资源与来源说明位于对应 `extensions/*/queries/`，Rust grammar 由本 crate 编译组合，Web 使用对应包内的 WASM。JSON 与 JSONC
  共用上游 comment-capable JSON parser，syntax snapshot 不代替 language server 的严格格式校验；
- Current：单个 edit 和同一旧 revision 上的非重叠 batch 都使用 UTF-8 byte range；宿主负责事件 coalescing；
- Current：文本由 Ropey 共享节点的 Rope 保存，普通编辑与预览只复制修改路径，不复制全文或平面行索引；parser 和 query predicate 都按块读取，符号名及跨块的单行展示需要时才构造字符串；`text()` 返回借用的只读 RopeSlice，显式转成 String 会遍历全文；
- Current：snapshot 派生为同步调用；异步 worker、debounce 与 cancellation 由产品宿主负责；
- Current：App Server 使用 connection/model-owned open/change/close session 将内置语言的完整
  analysis snapshot 投影为 UTF-16 wire DTO；共享编辑模式按视口返回 capture、内嵌语言 ID 和括号，其余 facts 按版本缓存；
- Current：App Server 的 `syntax/selectionRanges` 只为离散命令按当前 selection 返回有限 scopes；普通
  `syntax/analyze` 不携带全树 selection nodes，Stanza Smart Select 负责 revision/cancellation/stale gate；
- Current：Native `ash-editor` 已私有组合 incremental analysis 与 folding；Stanza folding/document-symbol
  provider 已接入，具体 outline presentation 仍由产品 UI 决定；
- Potential：继续增加按需 structural operations；mutation 仍由 Editor 生成 undo transaction 并验证
  revision，本 crate 不拥有 editor history。

## 视口和文档结构的按需查询

Desktop 共享会话按 UTF-8 字节数限制文档大小，上限为 20 MiB。完整快照仍默认限制为 4 MiB。
高亮按行扫描捕获边界，重叠区域优先选取模式优先级高的捕获，同级取后出现的捕获。每段文本只计算一次 UTF-16 长度。
Desktop 共享模式下，`ScheduledSyntaxSession` 分开记录已接收的文本版本和已解析的版本。
更新先校验当前 Rope 上的全部编辑，再合并为相对已解析文本的替换区间。相邻或重叠区间合并，远处的独立编辑保留各自的范围。
查询先核对已接收版本，按需解析合并后的文本。取消检查覆盖编辑、解析进度回调和提交前的边界。
取消时保留已接收的文本和替换区间，下一次查询仍从最后提交的树出发。若输入和删除完全抵消，只推进版本。
`ash-syntax::SyntaxSession` 从编辑前的 Rope 快照计算有效替换范围的 UTF-16 坐标，并为客户端已确认的修订保留增量基线。App Server 按连接管理文档句柄并投递查询结果。
解析计时累计到成功返回查询为止，包含已提交的树更新，未计入被取消的解析尝试。
App Server 通过 `viewport_document` 准备当前版本，随后由 `editor_viewport` 查询高亮与括号，括号查询复用本次高亮已准备的嵌入语言树。
高亮只查询视口并返回 UTF-16 行捕获，括号查询覆盖视口及祖先。查询使用完整文档树或经过局部校验的同版本视图。
局部截断输入可能改变跨行注释、模板字符串或嵌入语言的含义，未经验证的局部树不能标记为准确。

结构查询覆盖整个文档，已验证的局部声明从替换树读取。首次编辑保留已平移的旧树，之后的编辑继续平移这份结构基线。
`editor_facts` 在有结构请求且存在未经局部校验的树更新时比较基线和当前树的 changed ranges，并合并显式编辑范围，
避免遗漏语法形状不变的改名。跨过多个版本也只比较一次。取消后仍保留基线与待处理区间。
在一次有效编辑后，缓存用弱引用记录原结构快照。只有下一次编辑的范围和替换字节完全还原原文，
且快照仍存活时，才能直接复用原树。版本提交、坐标更新、取消检查和嵌入语言失效照常执行。
多光标编辑保留彼此独立的区间，中间未变子树直接复用，即使 parser 重新分配了它们的 node ID。不可变
`EditorFacts` 共享未变子树；每个子树仅在新建时把范围转换成相对原点的 UTF-16 坐标。
`EditorFacts::delta` 依据子树复用区间与事实数量前缀直接生成局部 splice，不重建整份
`SyntaxSnapshot`，也不复制、平移和比较整份已确认结果。单行压缩代码的边界按 UTF-16 列定位。
保留对应的 Tree/Rope，确保共享 node identity 与坐标在旧版本仍可读取；取消后已完成的
子树查询可以继续复用，新的编辑会先清理未完成版本的临时缓存。

缩进与 region 只重新分类编辑行；分类未变化时直接复用折叠结果。分类变化时从各编辑区间的前一个
检查点扫描，状态与旧检查点汇合后跳过未变间隔、保留后缀。换行会平移受影响的折叠和检查点坐标；tab size
改变需要重新分类全文。检查点限制栈深，避免深层 region 嵌套造成缓存内存平方增长。
子树引用与数量索引仍是平面序列，更新时复制轻量条目；折叠范围变化时仍会重新合并有界
折叠列表。编辑单个巨大顶层节点仍需重新查询该节点，跨越全文的缩进或 region 变化也可能
传播到 EOF。`editor_preview` 使用共享节点的 Rope/tree fork，保留持久树。
编辑器查询规则由对应 `extensions/*/queries/` 拥有；语言包的 `tree-sitter/grammars.json`
声明 highlights、tags、folds 和 injections，注册表连接语言 ID 与 Rust 查询配置。Desktop 和 Web 通过共享语法服务使用相同查询。`*.folds.scm` 使用
`@fold` 捕获结构节点，单行范围被忽略，结束于下一行行首的节点不折叠该行；同起始行优先使用
结构范围，再补缩进和 region。`*.tags.scm` 使用 `@definition.*` 与 `@name` 提供语法大纲。
HTML/Markdown 等嵌入语言的编辑器折叠和大纲复用高亮的 included-range parser，坐标保持在宿主文档中。
Git rebase、ignore、Bazelrc 等逐行格式提供大纲，不制造没有结构意义的折叠。
本 crate 编译时嵌入 Ash 查询，通过固定版本的 `ash-grammars` 绑定静态链接预编译语法库。
构建入口统一下载、校验目标平台资源；不再编译各个语法的 C 源码。详见
[`third_party/ash-grammars`](../../third_party/ash-grammars/README.md)。

## Rope 坐标与原子更新

Ropey 只启用 SIMD，不启用 unicode_lines/cr_lines，保持与 Tree-sitter 一致的 LF 行号；CRLF 中
CR 仍占 UTF-8/UTF-16 列，单独 CR 和 Unicode 分隔符不增加物理行。UTF-16 输入先用 Rope 度量定位
字符，再检查 round-trip，拒绝 surrogate pair 中间位置，不把向下取整的字符索引当作合法输入。
解析回调允许 Tree-sitter 从 UTF-8 字符内部请求原始字节，查询捕获的文本提供方可跨多个 chunk。

解析时按已解析版本的坐标降序处理合并后的编辑。解析成功后才提交新的树版本和结构缓存。预览也使用独立 Rope/tree fork，通过同一增量编辑流程生成临时结果，
不改变文档 revision、文本或 facts 缓存。Rope 代替平面行索引，避免每次编辑复制全部行起点。

后端结构处理的手动性能夹具可运行：

```sh
just test ash-app-server-runtime --lib shared_facts_latency_probe -- --ignored --nocapture
```

它在相同 profile 下分别测打开、连续改名和换行的 parse/update 与 facts 请求，覆盖 1 千、
1 万、10 万行级文件的头部、中部、末尾，并检查局部补丁大小。该测试不包含窗口绘制或 IPC；
10 万行回归另外断言局部编辑不遍历全文，Unicode/CRLF、取消、跳过版本、tab size 与结果限额
由确定性测试验证。

## P0 可视区域语法恢复

`ash-syntax` 负责版本合并、增量树、查询与缓存一致性。宿主负责队列、视口优先级和结果应用。
常规文件和大文件的停止输入至可视区域准确 P95 目标分别低于 50 ms 和 100 ms。
旧版本覆盖和输入结束后可执行的历史任务均应为零。最终全文件 token 应与同一语法的全新解析逐行一致。

原生探针强制走解析路径，单独测量文本和树编辑、解析、缓存失效、提交、前 40 行查询及后续结构请求。
`propagate` 只计结构缓存失效，`ready` 不含后续 `facts`。两者需配合阅读，延后比较仍有成本。

```sh
just test ash-syntax --lib visible_recovery_phase_probe -- --ignored --nocapture
```

macOS 对照需准备当前源码的 Ash Desktop 和安装在 /Applications 的 VS Code。驱动使用隔离配置。
VS Code 驱动依赖该版本的 TextModel 挂载入口，启动时校验入口并在输入前关闭调试器。

```sh
set -e
out=.build/editor-perf/syntax-crate
mkdir -p "$out"
for scenario in toggle identifier; do
  node scripts/editor-text-poc/tx/syntax-recovery.mjs 20 9 "$scenario" > "$out/ash-$scenario.jsonl"
  node scripts/editor-text-poc/tx/vscode-syntax-recovery.mjs 20 9 "$scenario" > "$out/vscode-$scenario.jsonl"
done
node scripts/editor-text-poc/tx/syntax-compare.mjs "$out" > "$out/report.md"
```

两个驱动打开相同的 6,343 行和 201,040 行 JavaScript。每次确认文本与版本后等待 32 ms。
首轮额外输入两键，每轮末键从 keydown 时间戳计至该版本前 24 行均报告准确。toggle 在行首交替插入和删除，
identifier 持续扩展变量名，用于检验无法复用旧版本时的成本。Ash 两种文本缓冲都使用 Rust 解析。
各列独立取 P95，不能相加。Queue 只覆盖已记录的查询等待，Parse 不含取消的尝试。
该测试比较产品的模型就绪时间。两端语法规则不同，准确标记不能验证逐 token 等价或屏幕绘制时间。

### 解析器复用审计

```sh
just test ash-syntax --lib parser_reuse_audit -- --ignored --nocapture
```

该探针只在测试中编译。固定 Tree-sitter 版本后再比较事件计数，升级时需核对原生日志格式。
第一遍关闭日志计时。第二遍传入相同文本和同一份已编辑旧树，统计解析器事件。
使用下列对照区分失效范围、语法规则和历史快照的影响。

- `unchanged_ms` 强制将原文与未编辑的旧树交还解析器，排除编辑坐标和失效标记。生产代码跳过空编辑。
- `identifier`、`continued`、`middle`、`end` 依次向首行、中部和末行的标识符追加字符。
  每次排除快照命中，并与全新解析逐节点比较类型、字段、子节点数和范围。
  两种大小的 JavaScript 平铺 const 夹具在最后一次追加后还会分批比较全文件高亮。
- 分块、var 和 TypeScript grammar 对照分别改变代码结构、声明关键字和解析规则，只测第一次追加。
  这里的 TypeScript 指语法包，Desktop 表格里的 TypeScript 指文本缓冲。
- `inverse` 通过文档更新入口提交逆向编辑。Backspace 释放历史基线，Undo/Redo 保留快照。
  这只测 crate 收到编辑后的恢复能力，宿主是否仍持有快照需要单独观察。

`tree_us` 独立重放一次 Tree::edit，`edit_us` 包含 Rope 和树编辑。两者不能相加。
`cold_ms` 是新 Parser 对同一 Rope 的完整解析，初始化和语言设置单列为 `init_us`。
`lex_bytes` 统计 ASCII 夹具的 consume 和 skip，包含重复访问，不代表去重后的字节覆盖。
`reuse` 是原生复用事件数。第一棵树存活时，`reused` 和 `new` 按公共树对应位置的节点 ID 计数，
不包含隐藏的重复规则和临时分配。结构不变时 `ranges` 可以为零，仍需保留显式文本变更。
`replaced` 统计替换的顶层结构缓存条目，`diff_ms` 单独复测结构比较，该工作已包含在 `facts_ms` 中。
RSS 来自进程级 ps 采样，含分配器保留和先前用例的内存。仅首个用例的首次采样适合估算增量。

### 查询职责与两个完成时点

`editor.rs` 管理编辑器数据、缓存生命周期和私有 `QueryInput`。一次借用绑定同版本的 Rope、树、
语法配置与修订号。视口查询从本次查询的树读取 included ranges。解析器仍由文档拥有。

- `editor/viewport.rs` 负责行着色、嵌入语言与括号。它可以读取已验证的缩进信息，不触发全局结构请求。
- `editor/structure.rs` 按需计算折叠、符号与语法错误，取消时不发布未完成的结果。
- `editor/delta.rs` 对两个不可变结构快照生成补丁。消费者只可在对应基线上应用补丁。

Interactive Recovery 从最后一次输入计至当前版本的可见着色、局部结构和交互就绪。
Desktop 对照默认只测其中的模型着色。Background Completion 从同一输入计至该版本的文档树、
符号与折叠全部就绪。按需任务未触发或缺少某一项的可观测信号时，标为未测。
语言服务提供的 Semantic Tokens、类型和诊断应单独计时。
原生审计的 `viewport_ready_ms` 和 `structure_ready_ms` 分别计至前 24 行高亮与括号返回、
后续文档结构请求完成。二者共享编辑起点，串行测量，不含 IPC、宿主交互或绘制，不能相加。

若前台接入 TextMate，应独立维护版本与行状态，
使用有效前置状态，传播至收敛。后台 Tree-sitter 和语义服务各自提交带版本的结果，
宿主应用时核对文档、版本及取消状态。旧结构不可把新文本标记为准确。
固定行数不构成语法边界。局部解析需要证明入口状态、出口状态及宿主边界仍有效，
无法证明时向可靠祖先扩大解析范围。回归测试覆盖远处一个字符令整个视口进入或退出块注释的情况。

### 按顶层语句校验局部视图

Desktop 共享会话对 JavaScript、TypeScript 的单个合并区间尝试局部校验。旧文档必须无语法错误且无嵌入规则。
语句内编辑限于一个 ASCII 标识符、属性名、类型名、十进制整数或简单字符串片段，不能触及语句首个 token。
校验范围包含完整顶层语句，支持以右花括号结束的函数、生成器和类，以及显式分号结束的单行声明、
表达式和以箭头函数或函数表达式为首个初始化值的多行变量声明。导出声明保留 export 上下文。
新旧语句各限 8192 字节。临时 Parser 使用相同语法重新解析新语句，逐节点检查
类型、语法符号、字段、子节点数量及字节边界，并与已平移坐标的完整旧树对照。

块注释可以独立校验。编辑必须完全位于原注释内部，保留两端分隔符且不增删任何换行符，
以保持自动分号插入语义。原树的完整注释叶节点已确定首次结束符的位置。JavaScript 和 TypeScript
块注释不能嵌套，新增的 `*/` 只能出现在替换内容或两侧拼接处。只检查这些字节和原树平移后的
叶节点边界。新旧编辑区间各限 8192 字节，注释总长不限。结束符后的代码可以和注释在同一行。

校验通过后，视口使用最新 Rope 和平移后的完整树查询着色与括号，名称相关谓词仍按新文本求值。
一次校验只适用于当前版本。切换编辑位置前可以直接提交已校验的树，保留原生变更标志。
后台独立校验变更，维护已确认版本的 UTF-16 编辑历史。
显式编辑范围仍会使对应顶层单元的事实失效。只有上次结构发布以来的每次树更新都通过校验，才可跳过全树比较。

### 声明形状变化

`statement_unit.rs` 处理 JavaScript、TypeScript 顶层声明内的结构修改，包括成对插入和同一声明内的多处编辑。
原声明须独占完整行。解析范围向两侧各扩展到一个完整声明或文档边界，合计最多 32 KiB。
解析器通过 included range 读取同一份 Rope，保留绝对坐标。两侧声明的类型、字段、子树和位置
必须与平移后的原树一致。中间可以替换为一条或多条有明确结束符的变量、函数、类或导出声明。
JavaScript 额外允许单行赋值前多出标识符，严格检查唯一的标识符错误或缺失分号及完整赋值。

会话用原顶层子节点序号定位替换单元，最多保留 32 个互不相邻的单元。原树只提供这些位置的边界。
视口按行划分查询范围，结构查询按相同位置合并局部符号、折叠和诊断。前文插入或删除行时同步移动后续单元。
相邻单元、跨边界修改、注入语言、未闭合注释或其他无法验证的语法都会回到原生文档解析，
最坏情况可能重读全文。选择范围和预览等要求完整原生树的操作会先合并所有待处理编辑，再构建一棵树。

### 前后台调度

App Server 为共享文档分别维护视口和结构会话，初始共享不可变 Rope 和树，各自持有解析器和缓存。
高亮与文本更新按文档顺序执行。`facts` 在文本确认后进入独立的后台队列，短暂核对版本并取走编辑日志，
随后释放前台锁，在后台重放编辑并计算结构。日志限 1024 批和 1 MiB，超出时从当前视口会话重新建立基线。
新编辑使旧结构请求失效，发布前还会核对文档句柄。相同版本和缩进宽度的消费者共享结构请求，
滚动不会中断独立的后台计算。Rust 模型的自动诊断在停键 100 ms 后启动，显式请求不受此延迟影响。

Desktop 在 Rust Native App Server 维护内置语言的文档树与结构，扩展语法可以走 WASM Worker。
`editor.textBufferBackend` 只控制文本缓冲区，默认用 TypeScript，选择 Rust 时加载文本内核的 WASM 版本。
实际语法通道看 `execution` 和 `operation`，缓冲区看回放记录的 `rust`。

当版本连续、视口已准确、没有查询在途且行尾未变时，先尝试下面两种复用，再尝试同步局部解析。
Every edit still reaches the native document and invalidates obsolete structure requests.
On a viewport miss the session sends the edit and highlight query in document FIFO order
while the remaining input listeners run. A single viewport update may follow an outstanding
background sync without waiting for its reply. Later changes coalesce. Independent structure
requests and shared document handles wait for both acknowledgements.

- `reuseKind=identifier` 依赖原生 `stableIdentifier` 标记，仅适用于无语法错误、无注入的内置 JavaScript。
  单行修改只允许 ASCII 标识符字符。变量声明名必须保留原首尾字符，以排除关键字和名称谓词变化。
  成员属性名没有拼写谓词，保留首字符时可修改末尾。相关捕获和括号同步调整 UTF-16 坐标。
- `reuseKind=inverse` 保存一次单行插入前的准确视口。下一版必须在相同偏移精确撤销该插入，
  或精确重做刚撤销的插入。按完整视口恢复捕获和括号，避免跨行注释只恢复一行。
  缓存限 8 段、256 行、4096 个捕获、512 对括号，单次插入限 8192 个 UTF-16 码元。
  版本跳跃、行尾或缩进宽度变化、视口超出原覆盖范围时失效。

### 同步局部解析

`operation=local` 表示在渲染线程重新解析编辑后的源码，不使用旧版着色结果。该通道只处理
Desktop 内置 JavaScript 的单行编辑。Rust 模块 `ash-syntax-viewport` 限定显式分号结尾的
声明、返回语句及首行的简单赋值错误恢复，也可检查完整的块注释。每个解析单元最多
1024 个 UTF-16 码元，语句限 ASCII，注释允许 Unicode。每个窗口延迟初始化一套解析器，
每次查询结束即释放临时树。解析器未就绪时，输入不等待初始化。

- `localParser=tree-sitter` 使用内置 Tree-sitter WASM 语法包及扩展查询，捕获合并与 Web Worker 共用。
- `localParser=rust` emits capture kinds and UTF-16 ranges for names, member access,
  decimal numbers and unescaped strings. An expression can join up to 16 operands with
  arithmetic, shift, bitwise, comparison, equality, `&&`, `||` and `??` operators, with up to
  16 property accesses per operand. Division requires an unambiguous left operand.
  Regular expressions, comment delimiters and incomplete operators fall back to
  the document parser. Nullish chains cannot mix with logical AND or OR without
  grouping. The bounded parser accepts neither groups nor mixed chains.
  A change of operator requires fresh shape validation.
  首次接管时，若 Rust 对旧行的解析逐项复现了原生查询的所有捕获，且新旧形态一致，就直接采用新行的解析结果。
  形态变化或错误恢复仍需本地 Tree-sitter 验证。仅紧邻版本、同一行且语句类型、捕获序列、
  关键字、运算符和引号等一致时可直接采用重新解析的结果。内置名称等仍走查询。

首次接管需要从插入操作还原旧行，并确认旧行捕获与已有结果一致。后续同一行可用上次
成功解析的原文验证替换或删除，限紧邻的上一版。非首行的声明和所有返回语句须保持开头关键字不变，
接管时分别要求原生解析标记的变量和成员属性。变量位置上的 `await` 和 `yield` 交给原生解析判定上下文。
仅文件首行允许特定的标识符错误恢复，存在下一行时要求它是完整且不受影响的声明。

块注释处理起始行中 `/*` 之后及中间行的编辑，前一版须已将该行识别为唯一的注释捕获。
从第 1 列开始的捕获可能是续行，需通过已确认的前行识别块注释上下文。前行有歧义时最多回看 14 行。
若下一行有准确的续行捕获或确认是空行，用独立的结束行校验编辑前后的片段。续行另加独立的起始行。
两次解析必须各自只得到一个完整注释，插入提前结束符、改变行分隔符等情形交给原生解析。
这样无需扫描远处的真实结束符。视口边缘缺少下一行信息时，仍可在后续 15 行内查找真实结束符。
局部结果仅发布编辑行的捕获，保留结束符后未改动的代码。
跨行编辑、注入、模板字符串或其他不明确边界均保留原生查询。局部结果不提供结构事实。

### Desktop 计时与取消审计

`syntax-recovery.mjs` 每轮以末键为准。T0、T1、T4、T5 和 T6 采用渲染进程的单调时钟。
Rust 以收到请求的 T2 为零点，记录进入可执行状态、开始执行、进入处理函数、完成树准备及结束查询的偏移。
两种时钟只在各自进程内相减。

| 时点 | 记录字段                               | 含义                                                            |
| ---- | -------------------------------------- | --------------------------------------------------------------- |
| T0   | `inputAt`                              | keydown 事件时间戳，`observedAt` 另记捕获监听器入口             |
| T1   | `query.requestedAt`                    | 创建查询，`dispatchedAt` 另记调用传输层的时间                   |
| T2   | `query.server` 的零点                  | Rust 收到请求，`admittedMs` 和 `executingMs` 区分准入和执行排队 |
| T3   | `query.server.preparedMs`              | 当前版本的视口树准备完成                                        |
| T4   | `query.receivedAt`                     | TS 收到 RPC 结果                                                |
| T5   | `query.appliedAt` 或 `reuse.appliedAt` | 模型已应用捕获与括号                                            |
| T6   | `visibleAt`                            | 全部可见行的模型高亮对当前版本准确，不含屏幕绘制                |

同步复用没有 T1 到 T4。进程内解析用 `local.requestedAt`、`local.duration` 和 `local.appliedAt`
记录开始、局部解析及应用结束，不产生高亮 RPC。线程跟踪用 `localStart`、`localEnd` 包围局部调用。
`paths` 分列重新解析、原生请求和复用，`initialInput` 单列首轮预热的第一键。
`--require-local` 检查两个文件每轮末键都执行本地新解析，首个文件在 WASM 初始化期间的正常回退也会使检查失败。
常规计时保留所有路径，通过逐版记录区分首次启动回退和目标文件的实际执行方式。
`--oracle` 在操作完成后新开独立原生会话，
用整份当前文本重新建树，对比所有可见行捕获和括号及全文符号、折叠和诊断。单独运行对照，避免干扰性能统计。
Rust 在 macOS 和 Linux 上用线程 CPU 时钟测量同步处理函数，
其余平台返回空值。`--cpu` 单独采样 Chromium 同一渲染线程上输入监听器到 T6 的墙钟和线程 CPU。
分段记录 `publish`、`update`、`request`、`reply`、`ready`，每段起点为上一个已记录标记。
其中 `request` 和 `reply` 包围渲染器的会话调用，包括请求分发、响应转换和期间运行的其他渲染线程代码。
RPC 的收发时间差与 Rust 工作可能重叠，扣除 Rust 耗时后的剩余时间也包含消息处理和队列等待。
墙钟减 CPU 包含阻塞、空闲和调度等待，无法单独归因给调度器。跟踪结果与常规 P95 分开报告。
`--timeline` 包含 `--cpu`，另按同一线程的时间戳截取请求发出到回复之间的区间。
`renderer.cpu` 中 `cursor` 包含光标操作内分发的事件，`render` 包含 DOM 和 GPU 提交调用。
`gpu` 是渲染线程提交命令的 CPU 时间。布局和绘制事件来自 Chromium，可能与上述区间嵌套，不能直接相加。
大文件的后台语言查询可用 `syntaxDocumentId` 引用同一连接已确认的文本。仅当前版本可引用，
未确认、远程会话或重连时保留内联快照。Rust 在视口锁内只克隆 Rope，锁外展开文本。
版本已过期的操作按取消处理，不重发旧文本。语言同步和存储仍发送完整快照。
`--paint` 单独关闭 GPU 加速，检查当前版本实际行文本出现在 DOM 的时刻及之后一次动画帧回调。
单键回放的 `dom` 汇总按键盘事件时间戳到目标行文本与模型版本一致计时，使用最近秩法计算 P95。
`firstMs` 记录首键，`first13P95` 覆盖前 13 键，`allP95` 包含全部按键，`steadyP95` 跳过前两键。
On a stable DOM viewport, a microtask projects text rows before the frame measures
widths, scrolls and updates the caret and overlays. GPU views submit glyphs and
hit-test geometry together in the scheduled frame. Neither path waits for syntax.
两项计时均不能证明屏幕已经显示该帧。配合 `--audit` 在计时结束后检查光标位置与可见性。
`--microtask` 按 VS Code 对照脚本的时机在内容或令牌事件之后的微任务中检查前 24 行，
另存为 `microtaskMs`。同步事件时的前 24 行和整个视口仍分别记录为 `commonMs` 和 `recoveryMs`。
`--audit` 在计时结束后并发请求两次末版结构，核对对象共享和版本，并按会话、缩进宽度、版本
检查重复完成。旧版本失效记为 `superseded`，视口抢占记为 `viewport`。

```sh
just test ash-syntax --lib binding_recovery_probe -- --ignored --nocapture
just test ash-syntax --lib function_recovery_probe -- --ignored --nocapture
just test ash-syntax --lib structure_unit_recovery_probe -- --ignored --nocapture
just test ash-syntax --lib input_recovery_probe -- --ignored --nocapture
out=.build/editor-perf/syntax-crate
mkdir -p "$out/with-facts"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 30 1 toggle --audit > "$out/ash-toggle.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 30 1 append --audit > "$out/ash-append.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 100 1 prefix --audit --microtask > "$out/ash-prefix.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 70 1 prefix --paint --audit > "$out/ash-prefix-paint.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 40 1 expression --audit --microtask > "$out/ash-expression.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 4 1 expression --oracle > "$out/verify-expression.jsonl"
node scripts/editor-text-poc/tx/vscode-syntax-recovery.mjs 100 1 prefix > "$out/vscode-prefix.jsonl"
node scripts/editor-text-poc/tx/vscode-syntax-recovery.mjs 40 1 expression > "$out/vscode-expression.jsonl"
node scripts/editor-text-poc/tx/syntax-compare.mjs "$out" --prefix --expression
node scripts/editor-text-poc/tx/syntax-recovery.mjs 3 1 literal --oracle --require-local > "$out/verify-literal.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 4 1 comment --oracle > "$out/verify-comment.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 4 1 commentCode --oracle > "$out/verify-comment-code.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 4 1 commentBody --oracle > "$out/verify-comment-body.jsonl"
for scenario in commentFar commentLong commentBody expression; do
  node scripts/editor-text-poc/tx/syntax-recovery.mjs 52 1 "$scenario" --paint --audit > "$out/paint-$scenario.jsonl"
done
node scripts/editor-text-poc/tx/syntax-recovery.mjs 4 1 commentFar --oracle > "$out/verify-comment-far.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 4 1 commentLong --oracle > "$out/verify-comment-long.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 24 1 commentCode --facts --audit > "$out/with-facts/ash-comment-code.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 20 1 prefix --timeline --audit > "$out/ash-prefix-timeline.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 10 1 prefix --cpu --audit > "$out/ash-prefix-cpu.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 20 1 toggle --facts --audit > "$out/with-facts/ash-toggle.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 2 1 toggle --overlap --audit > "$out/ash-overlap.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 20 9 identifier --facts > "$out/with-facts/ash-identifier.jsonl"
node scripts/editor-text-poc/tx/syntax-compare.mjs "$out" "$out/with-facts"
```

`commentFar` 和 `commentLong` 分别在 17 行和 2,049 行块注释的首行输入，后者结束行还含声明。
`commentBody` 在含 Unicode 字符的注释正文输入。大文件的两组长注释要求每轮末键均在本地重新解析。
原生 `input_recovery_probe` 回放这三组和 `expression` 的 54 次编辑，前两次不计入 P95。
每次编辑查询前 39 行并单独更新结构，末版与独立全文解析逐行比较捕获、括号及全文结构。

`toggle` 在首行交替插入和删除前缀，`append` 在函数体成员名末尾连续追加字符。
`prefix` 在声明前连续输入，`expression` 在函数体内 `return input.price * count + 201040;` 的
`count` 末尾连续输入。后两组每次都产生尚未查询的文本，分别报告同步复用次数和端到端延迟。
结构探针在 201040 行文件首、中、尾交替破坏和修复声明，在文件中部交替替换导出类和函数。
每组 20 次编辑都要命中局部路径，最后两个版本逐行对照冷解析，检查着色、括号、符号、折叠和诊断。
`--overlap` 在首次结构请求期间读取同版本末尾 24 行。用后台处理时长和 RPC 收发时间界定最晚开始、
最早结束时点，要求新视口在这个区间内完成。该模式改变了视口和缓存状态，单独运行。
Desktop 的 `--facts` 模式在每轮末键的可见高亮
就绪后请求同版本结构。输出 `structureMs` 从该键的 keydown 时间戳计至结构结果返回，
包含前台阶段。与不主动请求结构的默认测试分开报告。

函数体场景在第二行持续扩展返回表达式的属性名。对照使用相同的文件、光标位置和按键序列。

```sh
out=.build/editor-perf/syntax-crate/function-after
mkdir -p "$out/with-facts"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 20 9 function > "$out/ash-function.jsonl"
node scripts/editor-text-poc/tx/vscode-syntax-recovery.mjs 20 9 function > "$out/vscode-function.jsonl"
node scripts/editor-text-poc/tx/syntax-recovery.mjs 20 9 function --facts > "$out/with-facts/ash-function.jsonl"
node scripts/editor-text-poc/tx/syntax-compare.mjs "$out" "$out/with-facts" --function
```

#### Comparing the two VS Code TextMate implementations

Use a single VS Code installation and separate temporary profiles. Set
`VSCODE_INSTALL_DIR` to the directory containing `Code.exe` on Windows or
the app's `Contents` directory on macOS to override the default path.
`--textmate=js` selects JavaScript TextMate with Oniguruma WASM.
`--textmate=wasm` selects the Rust TextMate WASM implementation. The driver
sets `editor.textMateWebAssembly` in the test profile and checks the active
grammar before timing either mode. Omitting the flag preserves the default.
Ash runs the TypeScript buffer first by default. Pass `--rust-first` to
`syntax-recovery.mjs` on alternate launches to vary the buffer order.

```sh
out=.build/editor-perf/syntax-crate/textmate
mkdir -p "$out/js" "$out/wasm"
for scenario in function expression divide shift nullish optional call; do
  rounds=40 keys=1
  if [ "$scenario" = function ]; then rounds=20 keys=9; fi
  node scripts/editor-text-poc/tx/syntax-recovery.mjs "$rounds" "$keys" "$scenario" --microtask --audit > "$out/ash-$scenario.jsonl"
  for engine in js wasm; do
    node scripts/editor-text-poc/tx/vscode-syntax-recovery.mjs "$rounds" "$keys" "$scenario" --textmate="$engine" > "$out/$engine/vscode-$scenario.jsonl"
  done
done
node scripts/editor-text-poc/tx/syntax-compare.mjs "$out" --textmate-pair --function --expression --divide --shift --nullish --optional --call
```

Compare the first microtask reporting accurate tokens for lines 1–24
after the final keydown. The Ash buffer column identifies text storage.
Check the reuse, local WASM and native query counts to identify how syntax
was recovered. The expression fixtures edit `count` after `*`, `/`, `>>`
and `??` respectively. The `optional` case uses `input?.price ?? count`.
The `call` case edits `count` in `abs(count)` with the normal fallback policy.
These timings include input handling and exclude paint.
Run a separate native control on the same fixture to distinguish a change in
local coverage from the time needed for a real request. The test driver
disables the optional statement parser on that document and requires a
completed app-server query at every sampled revision.

```sh
node scripts/editor-text-poc/tx/syntax-recovery.mjs 40 1 nullish --native-only --microtask --audit > "$out/ash-native.jsonl"
```

The bounded JavaScript recognizer also accepts optional named members and
logical or bitwise negation. Calls, computed members and unparenthesized
unary bases of exponentiation still fall back. Adjacent operators share the
same capture boundaries as the editor query.

On a native miss, a renderer holding every requested row of one contiguous
viewport can supply `highlightBaseRevision` to `syntax/query`. The Rust session
can echo that revision and return just the edited row after a shape-preserving
JavaScript edit. The response always includes all viewport bracket pairs.
An unknown base, a structural edit or a missing proof produces a full result.
The client keeps previous colors available for painting and marks them
inaccurate until a matching reply arrives. Inspect `returnedRows` and
`highlightBaseRevision` on query samples to distinguish these responses.

If an early GPU frame would paint the previous revision during an outstanding
native edit, the view gives the reply a short scheduling opportunity. It
flushes on current tokens or a two-millisecond timer. Explicit rendering
and disposal cancel the pending wait. Browser timers can run late under load.

### Tree-sitter 原生工作量

以下命令在 Apple Silicon 上使用当前 Cargo 源码和 Ash 的预编译语法库。脚本只给系统临时目录内的
运行时副本加计数器，使用连续 ASCII 输入。它统计工作量，耗时以关闭日志的原生审计为准。

```sh
python3 scripts/editor-text-poc/tx/tree-sitter-work.py \
  ~/.cargo/registry/src/*/tree-sitter-0.26.11 \
  third_party/.cache/ash-grammars/0.1.1/aarch64-apple-darwin-*/lib/libash_grammars.a
```

在 201,040 条平铺声明中，重复规则规约有 201,038 次同时存在 repetition shift。
`parser.c` 跳过该移进动作，但规约按动作总数设置 fragile。边缘子树标记还会通过
`ts_subtree_summarize_children` 传播。规约、标记与下次复用遭拒分属不同事件。
多候选动作不能直接推断出多个活跃栈，也不能据此删除保护条件。

`get_changed_ranges.c` 在节点前的空白处向上寻找可见祖先。平铺声明间的换行使迭代器反复回到
有变更标记的根节点。即使最终范围为空，仍需要比较各条声明和间隔。去掉声明间换行、
每组加入真实语法块都是诊断对照，不能直接改写用户文件或据此推定任意区间可以独立解析。

#### 重复规则复用与结构比较实验

给上述命令添加 `--experiment` 可在临时副本中分别运行原始规则和实验规则。
实验只对名称含 repeat、且另一个候选动作恰好是 repetition shift 的二选一规约
取消由动作数量产生的 fragile 标记。保留多路径、解析栈版本、首叶及状态一致性检查。
`fragile`、`leaf` 和 `repeat_mismatch` 分别记录 fragile 拒绝、首叶检查失败、
已选重复子树因状态不匹配而被拆开。三者不可相加作为失效节点数。
两套规则均使用原始规则的冷解析逐节点核对。计数器影响耗时，重点比较工作量。

`proof_ms` 试测同一语法下两棵无错误、无分段输入的树是否结构相同。
共享子树直接跳过，其余检查内部符号、产生式、跨度、子节点等。无法确认时仍需原生比较。
实验始终独立调用原生比较核对，结构相同也必须保留文本编辑失效范围。
该试验依赖 Tree-sitter 内部表示，不进入产品构建。平铺声明和带语法块声明需分开报告，
后者可能让原生比较提前结束，额外的结构检查反而增加开销。

实际视口沿宿主语法确认的嵌入范围查询。嵌入解析沿用宿主取消信号，取消后不提交未完成的子树。
括号查询跳过整个根范围都在视口之外的嵌入树。多个捕获之间可能有跨区括号，因此保留中间间隔。
