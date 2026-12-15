# `ash-codebase`

`ash-codebase` 为一个已授权的 `Dir` 建立源码索引。检索时，编辑器未保存的内容优先于磁盘文件。

## 选择查询入口

| 需求                | 入口                                 | 结果                                                      |
| ------------------- | ------------------------------------ | --------------------------------------------------------- |
| 匹配路径或正文      | `Codebase::search`                   | 本地全文索引和编辑器中的候选代码块                        |
| 补充 grep 命中      | `CodebaseRetrievalService::search`   | 通过 `with_grep` 接入后，合并本地候选和经复核的 grep 命中 |
| 为 Agent 提供上下文 | `CodebaseRetrievalService::retrieve` | 经当前源码复核的片段及其来源                              |

两个 `search` 入口返回的候选都可能过期。调用方单独使用候选时，应先将 `hit.reference` 交给 [`Codebase::materialize`](src/index.rs) 复核。文件版本取决于全文，即使只改了匹配行之外的内容，旧引用也会失效。

## 如何解读检索结果

[检索服务](src/retrieval/service.rs) 可接入符号索引。启用语义检索时，本地模型和[云端增强](../../docs/codebase.md)只能选一种。`retrieve` 按各来源的排名合并候选，同一片段只返回一次，`origins` 记录命中来源。需要支持取消时，调用方使用 `retrieve_with_cancellation`。

本地全文查询或已接入的 grep 查询失败时，请求返回错误。请求成功但结果偏少时，可查看 [`degradations`](src/retrieval/types.rs)。

- 符号、本地语义或云端查询失败时，服务保留其他来源的结果。
- `CandidateVerificationFailed` 统计无法按目录、文件版本、范围和内容哈希验证的片段。
- `ContentBudgetExceeded` 记录因字节限制跳过的片段数。默认单条最多 32 KiB，合计最多 128 KiB。服务跳过超限片段，继续检查后续候选。

## 更新磁盘索引

`Codebase::open` 只打开索引，SQLite 存储由 [`ash-codebase-store`](../codebase-store/src/lib.rs) 提供。宿主先注册目录监听，再启动首次扫描，串行处理后续更新。

- `reconcile` 扫描整个目录。源码、切分策略和扫描覆盖情况都未变化时，保留原索引版本（`generation`）。
- `refresh_observed_paths` 按监听事件增量更新已有文件。遇到新文件、目录变动、忽略规则变化或索引已达容量上限时，转用 `reconcile`。
- `rebuild` 用于手动重建。全量扫描成功后始终发布新版本。

[目录监听任务](../app-server/src/server/codebase_runtime.rs) 取消扫描时保留上一份完整索引。

源码索引更新后，宿主按需调用 [`SymbolIndex::reconcile`](src/symbol/index.rs) 更新符号，或调用 [`CodebaseSemanticService::sync`](src/semantic/service.rs) 同步本地向量。本地语义查询要求向量索引匹配当前 `generation` 和 `EmbeddingIndexKey`。

### 排查文件缺失

[扫描器](src/scanner.rs) 遵循忽略规则，跳过符号链接、二进制文件和非 UTF-8 文本。扫描、路径刷新和编辑器覆盖层都排除 `.git`、`.ash`、`.build`、`node_modules` 和 `target` 子目录。`.git/info/exclude` 变化仍会触发重新扫描。

`Codebase::snapshot` 提供跳过和截断的文件数，并标明文件数量或源码总字节数是否达到上限。

## 同步编辑器修改

`synchronize_overlay` 将编辑器快照写入[内存覆盖层](src/overlay.rs)。同一路径的文字和符号查询改用编辑器内容，检索服务跳过该路径的 grep 和语义候选。已有快照时，提交更早的 `editor_revision`，或沿用同一版本更改内容或语言，都会触发 `OverlayRevisionConflict`。

保存后，宿主先刷新磁盘索引，再调用 `handoff_matching_overlays`。该方法只移除与索引内容一致的快照。如果保存后又有新修改，迟到的保存通知不会清除它们。关闭文档时，宿主调用 `close_overlay` 移除快照。

## 验证

```sh
just verify ash-codebase --profile ci-test
just test ash-codebase-store --profile ci-test
```
