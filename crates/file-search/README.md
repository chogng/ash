# `ash-file-search`

`ash-file-search` 在调用方已授权的目录中查找相对路径，不读取候选文件的内容。工作区如何选择磁盘扫描或 tgrep 文件清单，见[文件路径搜索](../../docs/search.md#文件路径搜索)。

## 选择查询方式

| 需求                       | 入口                      | 结果                                         |
| -------------------------- | ------------------------- | -------------------------------------------- |
| 列出文件或匹配 glob        | `Service::glob`           | 按修改时间从新到旧排列，时间相同时按路径升序 |
| 按输入文字查找最相关的路径 | `Service::fuzzy`          | 扫描当前磁盘，返回评分最高的文件             |
| 只在指定路径范围内评分     | `Service::fuzzy_filtered` | 先应用 `PathFilters`，再评分和截断           |
| 随输入变化持续更新候选     | `Service::start`          | 后台遍历一次目录，按查询版本发送结果快照     |

一次性查询的 `max_results` 可设为 1–5,000 项，遍历期间检查取消信号和 30 秒期限。结果截断时，`glob` 的 `total_matches` 和模糊查询的 `total_match_count` 仍表示截断前的匹配总数。

## 哪些路径会参与搜索

遍历时不跟随符号链接，跳过无法表示为 UTF-8 的相对路径。遇到单个条目的遍历错误时，`glob` 返回错误，模糊查询跳过该条目并继续。

| 规则                                     | glob 枚举                            | 模糊查询                                         |
| ---------------------------------------- | ------------------------------------ | ------------------------------------------------ |
| 隐藏文件                                 | 默认跳过                             | 可以匹配                                         |
| `.gitignore`                             | 在 Git 仓库中生效                    | 在普通目录中也生效                               |
| `.git`、`.ash`、`node_modules`、`target` | 按隐藏和忽略规则处理，可另设排除条件 | 遍历时跳过这些子目录，搜索根目录本身不受名称限制 |

### 组合路径过滤条件

[`GlobQuery`](src/glob.rs) 的 `scope` 可以留空，也可以指定搜索根目录下的子目录。例如，`scope` 为 `src` 时，结果仍是 `src/lib.rs`，保留相对于根目录的完整路径。

- `include_patterns` 为空时枚举符合默认规则的文件。显式包含模式可以重新纳入被忽略的文件。
- `exclude_patterns` 优先于包含模式。排除项直接填写相对模式，带 `!` 前缀会返回输入错误。
- `required_pattern` 进一步收窄结果。例如，包含 `**/*.rs` 和 `**/*.md`，同时要求 `src/**`，只会返回 `src` 下的 Rust 和 Markdown 文件。

### 读取模糊匹配结果

`fuzzy` 和 `fuzzy_filtered` 接受最多 1 KiB 的查询文本。模糊匹配忽略大小写，按完整相对路径评分。结果按分数降序排列，同分时按路径升序排列。空查询下所有路径得分相同。`PathMatch.indices` 给出从 0 开始的字符位置，用于高亮。

例如，查询 `src` 时，`docs/src-notes.md` 的高亮位置为 `[5, 6, 7]`。连续匹配的得分高于 `tests/s_r_c.rs` 中分散的匹配。

## 增量查询

[`Service::start`](src/lib.rs) 返回 `PathSearchHandle` 和快照接收端。一个句柄只遍历一个根目录。输入变化时，调用方复用句柄并调用 `update_query`。切换根目录或需要重新扫描磁盘时，调用方创建新句柄。

1. **记录查询版本。** `update_query` 返回 `query_revision`。例如输入从 `src` 变为 `sr` 再回到 `src`，第一次和第三次的文字相同，版本不同。
2. **只接收当前结果。** 调用方核对快照的 `query_revision` 和 `query`，丢弃旧快照。每份快照都包含当时排名最高的结果，界面用它替换上一份预览。
3. **等待匹配完成。** `scan_complete` 只表示目录遍历结束。当前版本的 `search_complete` 为真时，遍历和评分才都已完成。

启用 `PathSearchOptions::with_directories()` 后，空目录也可以命中。文件和目录分别进入 `matches` 和 `directory_matches`，各自应用结果上限。`scanned_file_count` 只统计文件。

丢弃句柄会通知后台任务停止，调用线程无需等待。实际用法见 [TUI 文件补全](../tui/src/thread/composer/file_search.rs)。

## 命令行

在仓库根目录运行以下命令，查看 `crates/file-search` 下与 `ranking` 最匹配的路径及高亮位置。

```sh
cargo run --quiet --profile ci-test -p ash-file-search -- -C crates/file-search --json --compute-indices --limit 1 ranking
```

CLI 等待最终快照后再输出。省略查询词时列出文件，默认最多 64 项。`--json` 将每条匹配单独写到标准输出，截断提示写到标准错误。`--compute-indices` 在 JSON 中加入 `indices` 字段。

## 验证

```sh
just verify ash-file-search --profile ci-test
```

磁盘搜索与 tgrep 共享[目录排除规则](src/discovery.rs)和[评分与高亮逻辑](src/ranking.rs)。修改这两个文件中的任意一个时，需要同步更新 [tgrep 版本锁](../../third_party/tgrep/runtime-lock.json) 中对应的 SHA-256，并运行 `just test ash-tgrep` 验证两种查询的一致性。
