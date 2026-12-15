# `ash-grep`

Agent、Codebase 和编辑器通过 `ash-grep` 搜索已授权目录中的文件内容。宿主负责授权，[`Service`](src/service.rs) 负责执行查询和复用索引。只需要内容搜索的调用方依赖 [`Search` 接口](../grep-contract/src/lib.rs) 即可。

## 选择查询入口

需要读到外部程序刚写入的内容时，调用方请求 `Current`。允许搜索结果短暂滞后时，可以请求 `Indexed`。

`Query.scope` 相对于授权目录，留空表示整个目录。两种模式下的 glob 规则有所不同。索引查询只在符合忽略规则的非隐藏文件中筛选，磁盘查询可以用包含规则显式选中被忽略的文件。

启用索引后，两个入口对 `Indexed` 目录查询的处理不同。

| 入口                        | 内容索引尚未就绪时                         |
| --------------------------- | ------------------------------------------ |
| `Search::search`            | 等待索引就绪，适用于 Codebase 生成候选结果 |
| `Service::search_for_agent` | 直接扫描磁盘，Agent 无需等待首次构建       |

`search_for_agent` 遇到可重试的索引准备冲突时也会扫描磁盘。引擎故障、超时和取消会返回错误。

指定单个文件时，服务直接绕过索引。配置项 `[grep].backend` 默认为 `tgrep`，设为 `ripgrep` 可关闭索引。调用方从 **`SearchResult.freshness`** 读取实际使用的模式。

### 搜索未保存的文档

`Service::search_with_documents` 和 `search_for_agent` 接受编辑器文本。只要文档列表非空，本次查询就返回 `Current`，用编辑器文本替换对应文件的磁盘内容，其余文件照常读盘。未保存的文本不会进入共享索引。

例如，某个文件中唯一的 `TODO` 已在编辑器中删除。即使文件尚未保存，传入编辑器文本后搜索 `TODO` 也不会命中磁盘上的旧内容。

## 读取结果

- 内容结果按路径和行号排序。行号从 1 开始。`Match.ranges` 是相对于 `content` 的 UTF-8 字节区间，左闭右开。同一行可有多个匹配区间。
- `max_results` 对整次查询生效，最多 5,000 条。返回条数恰好达到上限时，仍需检查 `limit_hit`。
- 索引查询的 `index_stats` 记录查询计划、筛选前后的候选文件数和总文件数。磁盘扫描没有这项统计。

文件名模糊查询使用 `Service::indexed_fuzzy`。高亮位置按字符计数。关闭索引时返回 `Ok(None)`，宿主可改用磁盘查询。已执行但没有命中时，返回的 `FuzzyFileMatches.matches` 为空。

## 分页与取消

[`Jobs`](src/jobs.rs) 为单个目录管理后台查询。`Jobs::new_authorized` 跟踪 `SearchFiles` 授权，授权撤销后会取消查询并拒绝后续读取。使用 `Jobs::new` 时，宿主自行管理授权。

`start` 返回任务 ID。读取和取消都需要启动任务的 `Owner`。首次 `read` 从 0 开始，每页最多 200 条，后续读取使用上一页的 `next_match`。查询结束前可能返回空页，调用方应检查 `error` 和 `completed`。

**`completed` 表示已读到结果末尾，`limit_hit` 表示查询发生了截断。** 例如，151 行命中只保留前 150 行，按每页 100 行读取时，第二页返回 50 行，两个标记都为真。

## 释放目录与删除索引

`Service` 按 `DirId` 复用会话。同一仓库的工作树可共享存储，因此释放一个目录的会话后，仓库索引仍可能在使用中。

- `suspend_idle_indexes` 只释放内容已就绪、未在构建且无人使用的空闲会话。持久化索引仍可复用。
- 删除工作树前，宿主调用 `release_directory`。服务拒绝该目录的新查询，等待已开始的搜索结束，再释放租约。取消等待后，该目录恢复接收查询。
- `clear_index` 清除整个仓库的搜索索引。若返回 `InUse`，同仓库的其他工作树或[尚未完成的注册清理](../tgrep/README.md#取消与释放)可能仍持有租约。

## 验证

```sh
just test ash-grep -p ash-grep-contract
```

修改跨模块行为时，按[搜索回归验证](../../docs/search.md#回归验证)检查宿主与调用方。
