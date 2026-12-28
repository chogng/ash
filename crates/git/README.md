# `ash-git`

> 本 README 是 Ash 本地 Git 实现的 crate-level canonical contract。它说明当前代码、关键
> private symbol、失败语义与安全修改路径。Desktop/App Server Git 产品语义见
> [`docs/git.md`](../../docs/git.md)；模型 Tool 和 approval 边界仍由 [`docs/tools/tools.md`](../../docs/tools/tools.md) 与
> [`docs/sandboxing.md`](../../docs/sandboxing.md) 维护。

`ash-git` 是 Ash 中“如何调用 Git、如何解释 Git 结果”的唯一实现 owner。完整 owner 不等于
当前已经实现完整 SCM：当前支持仓库打开、结构化状态快照、按路径查询忽略规则、本地 branch、remote、分页 commit
graph、local/remote-tracking refs、credential-free remote identity、最近 commit、revision file content、HEAD-to-working-tree 文本 Diff/增删行统计、typed
stage/unstage/discard/commit/fetch/pull/push、local branch switch、worktree inventory、linked worktree mutation、
仓库初始化、分支改名、远端分支删除、merge/rebase/cherry-pick 及继续或中止、stash、tag、remote 管理、amend/undo、部分 index 编辑、
不可变 tree/blob 操作、任务快照的有界对象包导出/导入和选定 tree delta 的重放。提交事务由本 crate 的 [`transaction`](src/transaction.rs) 模块拥有。任务包保留准确的
HEAD 与工作树对象，导入验证摘要之外的 Git 完整性和对象类型，且不修改接收目录或 index；子模块
和嵌入仓库不能由单个对象库表示，直接拒绝。持续监听、状态缓存和自动 fetch 由 [App Server GitRuntime](../app-server/src/server/git_runtime.rs) 拥有。App Server 与 Desktop 已通过 Git SCM 纵向切片消费这些能力，但该 service/protocol/UI
不属于本 crate。

## Git 版本要求

Ash 最低支持 **Git 2.40.0**，Desktop、App Server、TUI 和 Agent 共用此要求。
现有 tree replay 使用 `merge-tree --merge-base`，该选项由
[Git 2.40 引入](https://github.com/git/git/blob/v2.40.0/Documentation/RelNotes/2.40.0.txt)。
最低版本的唯一代码定义在 `GitVersion`。每个 `GitClient` 及其 clone 共享一次可取消的版本探测；
仓库查询、修改和流式 history 都在启动命令前拒绝旧版，返回包含检测版本、最低版本及升级指引的
`GitError::UnsupportedVersion`。版本探测本身允许读取旧版身份，供客户端展示本地化升级提示。
不提供旧版降级命令或手动自动暂存兼容路径。升级 Git 后重启 Ash；配置了 `git.path` 时也需更新对应路径。

## 为什么不是普通 `git utils`

本 crate 吸收了 Codex `git-utils` 中值得保留的 agent/host 侧优化，但把这些能力组织在一个明确的
Git domain owner 下，而不是建立平级的 `ash-git-utils`：

| 容易被低估的能力       | 当前实现价值                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 有界进程               | query 默认 5 秒、mutation 默认 30 秒；stdout/stderr 各自有 8 MiB 上限，达到上限后仍继续 drain child，最终返回明确错误               |
| 仓库探测并发           | 同目录正在进行的探测共享结果；整个进程最多同时执行 8 次仓库探测                                                                     |
| 非交互执行             | 禁用 terminal prompt 和 credential-manager 交互，固定 `LC_ALL=C`，避免后台调用等待 UI/input                                         |
| repository config 隔离 | 所有内部命令禁用 configured hooks；query 禁用 optional locks                                                                        |
| fsmonitor 安全与性能   | 不执行 repository-selected fsmonitor helper；仅当配置确实是 boolean true 且 Git 声明 built-in daemon capability 时保留 daemon       |
| 机器可读 status        | 使用 porcelain v2 + NUL 分隔，保留 index/worktree、rename original path、conflict、submodule 和 upstream ahead/behind               |
| 结构化 patch           | 用 enum 区分 check/apply 与 forward/reverse；区分 `AppliedWithConflicts` 和未应用的 `Rejected`，不与 spawn/timeout/输出损坏混为一谈 |
| 路径边界               | `git apply` 不启用 `--unsafe-paths`；diff header path 做排序、去重和 quoted-path 解析                                               |

因此，新增 Git 命令与解析时应扩展本 crate，而不是在 App Server、Desktop adapter 或 Tool 中直接新增
`Command::new("git")`。

## 当前所有权

| 文件                                         | 当前职责                                                                                                                    | 关键 symbol                                                                                                       |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `src/client.rs`                              | Git executable identity、process profile、timeout、bounded capture、non-interactive config，以及流式 query process 生命周期 | `GitClient`、`GitExecutionLimits`、private `GitInvocation`、`GitCommandProfile`、`GitQueryStream`、`read_bounded` |
| `src/repository.rs`                          | 仓库初始化、从已有 path 打开 working tree，解析 worktree/git/common metadata path                                           | `GitRepository`、`GitRepositoryKind`、`existing_directory`                                                        |
| `src/discovery.rs`                           | 合并进行中的仓库探测、限制并发，并随最后一个调用方取消工作                                                                  | private `Coordinator`                                                                                             |
| `src/working_copy.rs` 与 `src/working_copy/` | status、忽略规则、工作文件内容、文本 Diff、index 编辑、patch、普通 stage/unstage/discard/commit，以及 checkout 层保持       | `GitRepositorySnapshot`、`GitIndexEdit`、`GitCommitRequest`                                                       |
| `src/history.rs` 与 `src/history/`           | 提交详情、最近历史、分页图与历史内容                                                                                        | `GitGraphCursor`、`GitCommitDetails`、`GitCommitSummary`                                                          |
| `src/references.rs` 与 `src/references/`     | 分支、标签、stash、检出、整合状态、封闭操作入口与 ref CAS                                                                   | `GitCommand`、`GitIntegration`、`GitBranch`                                                                       |
| `src/remote.rs`                              | remote 清单与配置身份、fetch/pull/push、分支推送                                                                            | `GitRemote`、`GitRemoteIdentity`                                                                                  |
| `src/objects.rs` 与 `src/objects/`           | tree/blob 捕获与保留、精确文件 delta、三方重放、commit 对象、对象包完整性                                                   | `GitTreeId`、`GitTreeReplayResult`、`GitPrivateRef`、`GitPackBase`                                                |
| `src/worktree.rs`                            | Git worktree 清单、创建、锁定、修复和删除原语                                                                               | `GitWorktree`、`GitWorktreeAvailability`                                                                          |
| `src/transaction.rs`                         | 条件发布、checkout/index 分层保持与中断恢复                                                                                 | `GitTransactions`、`GitPreparedTreeCommit`                                                                        |
| `src/operation_lock.rs`                      | 按 common directory 协调目标发布与交互 Git 写入                                                                             | `repository_operation_lock`                                                                                       |
| `src/fsmonitor.rs`                           | effective config 与 built-in daemon capability 探测                                                                         | private `detect_fsmonitor_override`                                                                               |
| `src/path.rs`                                | porcelain path bytes 到 platform `PathBuf`                                                                                  | private `path_from_git_bytes`                                                                                     |
| `src/error.rs`                               | transport、timeout、limit、Git exit 和 parse failure 的稳定区分                                                             | `GitError`                                                                                                        |

所有实现 module 均为 private，`src/lib.rs` 显式导出 crate API。把 App Server repository registry、
watch subscription、operation queue 或 wire DTO 放进上述 module，意味着 ownership 已经漂移。

## 公共接口与真实调用路径

- `GitClient::system()` 捕获系统安装目录，每次操作通过 `install-context::SystemExecutables` 定位 Git；不从工作目录或环境 PATH 选择主程序。查询与配置探测使用相同安装目录生成的子进程 PATH。
- `GitClient::with_executable` 只接受调用方明确选择的绝对路径；相对路径直接返回配置错误。此入口保留调用方的子进程环境。
- `GitClient::executable()` 返回 `GitResult<PathBuf>`；系统程序不存在、不可访问或越出安装根时返回错误。
- `GitClient::clone_repository` 解析父目录后，通过原子创建空目录领取 repository name 或其 `-1` 至 `-19` 后缀，再启动 Git。并发调用和父目录别名不会领取同一目录，也不需要全局网络操作锁。失败或 future 取消仅移除空的目录预留，保留部分克隆数据。
- `GitClient::clone_repository_to` 使用调用方指定的绝对目标目录，原子领取新目录并拒绝已存在的目录。可选版本为分支、标签或完整提交 ID；提交 ID 会获取并验证，不能被同名分支替代。两种 clone 入口共用执行实现与取消生命周期，不承担插件来源或安装策略。
- 普通命令的超时覆盖等待退出、写入 stdin 和读取 stdout/stderr。输出采集直接属于当前 future，取消时同步释放，避免读写任务脱离操作生命周期。
- 仓库探测仅在同一 Tokio runtime 内，按规范化目录、Git 程序、查询 PATH 策略和执行限制合并；进程管道、计时器与 stderr task 归首次轮询的 runtime 所有，不能依赖另一个暂停的 current-thread runtime 推进。不同 runtime、程序或限制不会混用进行中的任务。
- 探测完成或全部调用方取消后立即移除记录，不缓存成功或失败结果。单个调用方取消不会中断其他调用方；排队等待不占用进程执行超时。
- Unix 普通命令与流式查询各自使用独立进程组；超时、future 取消和错误结束整个组，包括主程序退出后仍持有管道的助手。完整成功后释放组的清理责任，保留正常启动的后台后代。
- Windows 普通命令与流式查询均通过 `pty::JobObject::spawn_contained` 创建。Job 在完整操作期间存活，超时、取消或错误释放时结束进程树；成功后保留正常启动的后台后代。

```text
GitClient::open_repository
└─ GitClient::discover_repository
   └─ discovery::Coordinator → GitClient::run_query_unchecked
      └─ git rev-parse --path-format=absolute
         ├─ worktree root
         ├─ git dir
         └─ common git dir

GitClient::snapshot
├─ detect_fsmonitor_override
│  ├─ git config --null --get core.fsmonitor
│  └─ git version --build-options
└─ GitClient::run_query_with_fsmonitor
   └─ git status --porcelain=v2 --branch -z
      └─ parse_status
```

`GitClient::snapshot_paths` 复用相同的有界执行与 parser，但使用 literal repository-relative
pathspec 查询指定前缀。结果保留 HEAD，路径列表仅描述查询范围，不能作为全仓快照覆盖缓存。
窄范围查询直接禁用 fsmonitor，避免额外启动 Git 探测配置，也不会执行仓库指定的 helper；
全仓查询继续探测并使用受支持的内置 fsmonitor daemon。
App Server 的 watcher 负责合并增量，并在 HEAD、仓库身份、忽略规则或重命名匹配不确定时回退全量读取。

```text
GitClient::read_file_at_revision
└─ GitClient::run_query_unchecked
   └─ git show --no-textconv HEAD:path | :path
      ├─ present bytes
      └─ missing path → None

GitClient::check_ignore
└─ GitClient::run_query_with_stdin
   └─ git check-ignore --verbose -z --stdin
      └─ 解析规则记录，排除反向匹配与已跟踪文件

GitClient::text_diff_snapshot[_under]
├─ GitClient::snapshot
├─ optional repository-relative path-prefix filter
├─ GitClient::read_file_at_revision(Head)
├─ bounded worktree file read
└─ ash_diff::DiffDocument::from_text
   └─ GitDiffStatistics

GitClient::local_branches / remotes / recent_commits
└─ GitClient::run_query
   └─ strict parser for the command-specific output

GitClient::start_graph → GitGraphCursor::page
├─ GitClient::references
│  └─ git for-each-ref refs/heads refs/remotes refs/tags
├─ one streaming git log --single-worktree --exclude=refs/* --all --branches --remotes --tags --topo-order -z process
└─ GitClient::remotes
   └─ credential-free GitRemoteIdentity projection at the App Server boundary

GitClient::stage / unstage / discard_worktree
├─ GitPathspecSet
└─ GitClient::run_mutation
   └─ git add | restore --staged | restore --worktree

GitClient::switch_branch
├─ GitBranch from GitClient::local_branches
└─ GitClient::run_mutation
   └─ git switch -- <local-branch>

GitClient::worktrees
└─ GitClient::run_query
   └─ git worktree list --porcelain -z
      └─ GitWorktree + GitWorktreeAvailability

GitClient::commit / fetch / pull / push
└─ GitClient::run_mutation[_with_stdin]
   └─ optional add --update/--all → commit --file=- [--amend] [--signoff]
      | fetch --all --prune | pull [--rebase] --no-edit | push

GitClient::apply_patch
├─ extract_patch_paths
├─ GitClient::run_mutation_with_stdin
│  └─ git apply --recount [--check | --3way] [-R] -
└─ parse_apply_diagnostics
```

`GitRepository` 只能由 `open_repository` 构造，后续 API 依赖其中已解析的 worktree root。
`GitRepositoryKind::LinkedWorktree` 表示 per-worktree `git_dir` 与 shared `common_dir` 不同；
`Standard` 不进一步声称 repository 一定不是 submodule。

## 状态契约

`snapshot` 是一次有界 query，不是 live state。返回：

- `GitHead::Branch`、`Detached` 或 `Unborn`；
- branch upstream 与 ahead/behind；
- 每个 path 独立的 index/worktree `GitChangeStatus`；
- rename/copy 的 `original_path`；
- porcelain submodule flags；
- untracked path。

tracked status 使用 NUL-delimited porcelain-v2，Unix 上 path bytes 可保留为非 UTF-8 `PathBuf`。
branch、remote URL 和 commit subject 当前要求 UTF-8。Snapshot 按 Git 输出顺序返回；当前实现不再
额外排序，因为 rename record 的相邻 NUL payload 由 parser 顺序消费。

`snapshot` 使用 `GIT_OPTIONAL_LOCKS=0`。它是 observation，不获得阻止并发 Git mutation 的锁；
调用方不能把一次 snapshot 当作后续 mutation 的 compare-and-swap 前提。App Server
`GitRuntime` 当前使用 watcher invalidation 重新查询，并仅在 directory projection 改变时推进
revision；该 revision 仍不是 mutation CAS token。

## Graph 与 remote identity 契约

`GitClient::start_graph` 启动一次 bounded traversal：它读取 `refs/heads`、`refs/remotes` 与
`refs/tags`，跳过 symbolic remote ref（例如 `origin/HEAD`），再从这些引用和当前工作树的 HEAD
启动单个流式 `git log --topo-order`。遍历不以 `refs/stash`、内部快照引用或其他工作树的 detached
HEAD 为起点；若这些提交已被正式分支或标签引用，仍按正常提交展示。当前 detached HEAD 保留
在历史中，unborn 仓库返回空页。
`GitGraphCursor::page` 从该进程继续读取一页并额外读取一条记录计算 `GitGraph::has_more`，因此
不会为后续页重复 refs/remotes 查询或使用 `--skip` 重新扫描历史。remote branch 只有在本地已经
fetch 后才会进入 graph；graph 不执行 fetch，也不调用 GitHub API。`GitReference` 保留 branch/ref
名、object ID、local/remote/tag kind、remote name 和当前分支标记。

`GitRemote::identity` 从 fetch/push URL 解析 provider-neutral 的 host、owner 和 repository，并
丢弃 URL 中的 credential。App Server 只投影该 identity 和 remote name；raw URL、`gh` hosts 配置、
token 与 provider-specific PR/Checks 数据不属于 `ash-git` 的 graph contract。

`GitClient::commit_changes` 将一个完整 object ID 相对第一父提交投影为 `GitCommitChange`；root
commit 使用 empty-tree 语义，rename/copy 保留 original path。`GitClient::commit_file` 只读取调用方
已解析的 commit、parent 与 changed path 的有界前后内容，`GitCommitFile` 用缺失的单侧表示
added/deleted，不把 binary bytes 误称为 UTF-8。App Server 仍负责 directory prefix 过滤、重新验证
请求 path 确属该 commit，以及把 bytes 分类为 text/binary；Desktop 不拥有 Git revision 读取。

## 文本 Diff 与统计契约

`text_diff_snapshot` / `text_diff_snapshot_under` 是 Git domain 对 HEAD-to-working-tree
文本变化的权威投影。它先捕获
`GitRepositorySnapshot`，再按其中的 repository-relative changed path 读取 HEAD 与当前工作区
内容，并由 `ash-diff` 生成 `DiffDocument`。`GitTextDiff` 同时保留构建该 document 的有界
`original` / `modified` UTF-8 文本，供 App Server 投影跨进程 DTO；client 不直接依赖本 crate。
`GitDiffStatistics` 将新增行计为 addition、删除行计为 deletion；一行 replacement 同时计入一次
addition 和一次 deletion。调用方只能按 directory prefix 请求、聚合和展示这些结果，不能自行读取
Git revision 或复制统计规则。

该读取序列不是 filesystem transaction：文件可能在 status 与内容读取之间变化。binary、
非 UTF-8、symlink、非普通文件、不可读文件、任一侧超过 `GitTextDiffLimits`，或超过 diff engine
限制或单文件内容查询失败的 path 仍保留在 repository status 中，但不会进入
`GitTextDiffSnapshot::diffs` 和统计。
因此 text diff 文件数明确表示“当前可展示的文本变化数”，不冒充全部 porcelain status entry
数量。

## 变更契约

`check_ignore` 接受 repository-relative 路径，通过 NUL 分隔的 stdin 批量查询 Git。
它遵循 `.gitignore`、repository exclude 和用户全局 exclude 配置，排除反向规则及已跟踪文件。
没有忽略匹配时 Git 的 exit code 1 表示空结果；其他失败保持 query 的错误语义。
查询不递归列举忽略目录，也不把忽略文件加入 `snapshot` 的变更列表。

`GitPathspecSet` 在启动 Git 前拒绝空集合、空路径、绝对路径、`.`/`..` component 和 NUL。
`GitCommitRequest` 拒绝空白 message、NUL 和超过 64 KiB 的内容。`stage`、`unstage` 与
`discard_worktree` 只接收该 validated type，避免调用方把未经建模的 host path 直接拼进 argv。

`unstage` 在 unborn repository 使用 `git rm --cached`，其他情况使用 `git restore --staged`。
`discard_worktree` 只恢复 tracked path，不删除 untracked 内容。`GitCommitRequest::new` 默认仅提交当前 index，
不暂存工作文件。`with_tracked_changes` 先以 `add --update` 暂存已跟踪文件；`with_untracked_changes`
先以 `add --all` 暂存已跟踪及未跟踪文件，继续遵循忽略规则。已有 index 中的新增和重命名属于所有范围；
未暂存的新路径只有显式选择后才加入。未解决的 index 冲突在自动暂存之前拒绝。
`amend` 替换最后一次提交并保留父提交；`sign_off` 让 Git 根据当前仓库身份添加 `Signed-off-by`，
不创建身份，也不启用 GPG。所有组合和旧 `GitCommand::Amend` 共用同一个禁用 hooks 的执行入口。
`with_expected_head` 校验已有提交目标，并在暂存前比较实际 OID、HEAD 类型和分支名，忽略 upstream 数量。
过期目标不会执行 add 或 commit；未指定目标的旧调用继续兼容。此执行前条件依赖调用方已有的仓库操作锁，
不提供跨进程 Git 写入的原子 CAS。
Message 从 stdin 读取，成功后返回 HEAD object ID。暂存成功而创建提交失败时保留真实 index，调用方应刷新状态，
不能假设回滚。Remote mutation non-interactive；`fetch_default` 获取默认远端并 prune，`fetch` 获取全部远端并 prune，
`pull` 接受 `GitPullMode::Configured` 或 `Rebase`：前者将整合策略交给 Git 的分支及仓库/全局配置，不补默认 merge/rebase 参数；分叉且未配置策略时保留 Git 的拒绝结果。后者显式使用 `--rebase`。`pull.ff` 由 Git 处理，冲突保留进行中的 merge/rebase 状态；调用方负责发布失败后的真实 snapshot。`push` 使用 repository 当前 upstream/default。

交互式同步使用 `GitUpstreamTarget` 绑定确认时的本地分支、提交和 upstream。`pull_reviewed` 与 `push_reviewed` 共用目标校验，拒绝已变化的分支或 tracking 配置，并明确指定远端与分支执行；同步不会受默认推送远端或 refspec 配置改向。

`fetch` 未显式请求 prune 时省略命令行覆盖，保留 Git 配置；pull 的 `GitTagPolicy::Configured` 同样保留 Git 的标签跟随策略。pull 的标签覆盖拒绝由执行 owner 解析为 `GitError::TagConflict`，不要求 UI 解析 stderr。允许替换时只强制获取被拒绝的标签，并重试同一次 pull 一次，不强制更新其他标签。可能改写的 upstream 检查使用双方历史的 patch equivalence，不依赖本地 reflog。

## 补丁契约

`GitPatchRequest` 用 `GitPatchExecution` 和 `GitPatchDirection` 避免 `apply(false, true)` 一类不透明
callsite：

| Request           | Git invocation                     | Working tree            |
| ----------------- | ---------------------------------- | ----------------------- |
| `Check + Forward` | `git apply --recount --check -`    | 不修改                  |
| `Check + Reverse` | `git apply --recount --check -R -` | 不修改                  |
| `Apply + Forward` | `git apply --recount --3way -`     | 可能修改并产生 conflict |
| `Apply + Reverse` | `git apply --recount --3way -R -`  | 可能修改并产生 conflict |

成功 check 返回 `Applicable`，成功 apply 返回 `Applied`。当 Git 明确报告三方应用已经写入
conflict 时返回 `AppliedWithConflicts`；其他 nonzero exit 返回 `Rejected`。后两者都表示进程已经
启动并完成，调用方必须根据 disposition 判断 working tree 是否可能改变；spawn、stdin、timeout
或 output limit failure 返回 `GitError`。`referenced_paths` 来自 diff header；check 不会把这些
path 错称为 `applied_paths`。Diagnostics path 是对 Git 文本输出的 best-effort 分类，
`exit_code` 与 disposition 比分类集合 authoritative。

本实现不会像 Codex reverse helper 一样预先 stage existing path，因为前端 Git service 不应让
“反向应用 patch”隐式改变 index。若未来需要该 workflow，必须建模成显式 operation。

## Process、失败与取消

private `GitCommandProfile` 固定三类执行：

| Profile             |          Timeout | Optional locks | fsmonitor              |
| ------------------- | ---------------: | -------------- | ---------------------- |
| Query               |    query timeout | disabled       | explicit safe override |
| Configuration probe |    query timeout | disabled       | 不覆盖被探测值         |
| Mutation            | mutation timeout | Git 默认       | disabled               |

所有 profile 禁用 configured hooks、terminal prompts 和 color。stdout/stderr reader 在保留上限
后继续 drain，避免 child 因 pipe backpressure 卡死；最终以 `OutputLimitExceeded` 失败，不返回
截断后可能被误解析的数据。

`GitError` 保留以下边界：

- `InvalidConfiguration` / `InvalidStartPath`：spawn 前拒绝；
- `NotAWorkingTree`：`rev-parse` 明确报告不在 working tree；
- `Io` / `Runtime`：spawn、pipe、wait 或 Tokio task failure；
- `TimedOut`：child 已启动，crate 发出 kill 并等待退出；
- `OutputLimitExceeded`：child 已完成或已被完整 drain，但结果不用于 domain parsing；
- `CommandFailed`：strict query 的 nonzero Git exit；
- `IndexChanged`：部分暂存时真实内容与用户查看的比较不同，拒绝修改 index；
- `InvalidOutput`：Git success output 不满足 parser contract。

异步操作 future 拥有 Git 进程及其输出采集；调用方取消并释放 future 时，进程生命周期清理会结束子进程树。App Server 的 clone、fetch、pull、push 将连接取消信号接入这一生命周期。取消不会回滚已发生的仓库修改；仅中止后续执行。

## 集成边界

Current：

```text
Desktop / Native / TUI
  ↔ App Server git/* + git/statusChanged
  → directory-scoped GitRuntime
  → directory-scoped GitService
  → ash-git
  → system git
```

当前实时状态投影：

```text
Product client
  ↕ app-server-protocol Git commands/snapshots/events
App Server GitRuntime
  ├─ single-directory projection + revision
  ├─ ash-file-watcher invalidation hints + debounce
  ├─ operation serialization
  ├─ status deduplication + notification
  └─ ash-git
      └─ system git
```

当前 `GitService` 冻结 directory root 和 async runtime，每次 operation 重新打开仓库；成功
mutation 随后读取并返回新 snapshot。`GitRuntime` 串行化 operation、维护当前 directory
projection/revision，并把 `ash-file-watcher` hint 转换为重新查询；protocol 拥有 wire DTO；
Desktop 只展示状态和发送 intent；agent Git Tool 还必须经过
policy/approval。它们都不能复制本 crate 的 command/parsing 实现。

## 测试与修改

测试随能力放在所属模块的独立测试文件；共享真实仓库 fixture 位于 `test_support.rs`。
工作区覆盖 status、部分 index 编辑、普通提交与 patch；引用覆盖分支、stash、整合及条件更新；
历史覆盖分页起点与内容；远端使用本地 bare 仓库验证同步；对象测试覆盖选择、重命名、删除、
二进制、mode 和同文件文本合并。事务恢复、目标移动与 checkout 层保持由
[`transaction_tests.rs`](src/transaction_tests.rs) 的真实仓库测试覆盖。

测试仓库固定 `core.autocrlf=false` 与 LF，避免继承开发机全局配置；需要验证平台换行语义的测试
必须显式覆盖 repository-local config。本地 remote 测试不访问网络或用户凭据。

正常 directory 状态下运行：

```bash
just test ash-git
just rust-warnings ash-git
bazel test //crates/git:git-unit-tests
```

修改 `GitCommandProfile`、env/config override、timeout 或 capture 时同步检查所有 command family；
修改 porcelain parser 时增加 raw NUL fixture 和 live repository test；修改 patch diagnostics 时
同时保留 disposition/exit 的 authoritative 边界；新增 public operation 时更新本 README 的
当前能力与失败契约。

## 当前限制与扩展点

当前限制：

- 分支创建、删除、改名，linked worktree 创建/清理，tag、stash、remote 和整合流程已实现；强制删除与交互认证不属于当前接口；
- App Server 已有 multi-repository registry、watch、revision/event、operation serialization 和连接取消；尚无用户可见的 queue 与 progress；
- 部分 index 编辑只接受有界 UTF-8 普通文件，拒绝冲突、重命名、子模块和过期比较；
- 不支持 bare repository，`open_repository` 要求 working tree；
- patch diagnostics parser 是 best effort，不承诺复现所有 Git 版本的自然语言；
- text diff snapshot 不是原子快照，且当前只投影 UTF-8 普通文件，不表达 mode-only、binary 或
  symlink 内容变化；
- 未移植 Codex internal baseline，因为 resettable internal directory 不是用户 repository SCM；
- remote URL 当前保留 Git 配置原值，尚无 canonical repository identity API。

扩展顺序应优先保持 ownership：

1. 在本 crate 增加新的明确 typed operation 与 parser；
2. 为新增 mutation 定义 index/worktree side effect、failure 和 cancellation；
3. 在 App Server `GitRuntime` 中接入对应的调度与状态发布；
4. 最后增加对应 protocol/desktop/agent adapter。

只有出现多个独立底层 Git owner 且有稳定共享 primitive 时，才重新评估 `ash-git-utils`；当前不应
新增该 crate。

## 选定文件的不可变提交

`select_tree_changes` 从 before/after 取完整文件变化；重命名包含两侧路径，mode、删除和二进制
按 tree entry 处理。它使用独立临时 index，不读取后续工作目录正文，不修改真实 index。
`replay_tree_delta` 使用 Git 三方合并，允许同文件的互不重叠文本变化；实际重叠返回冲突路径。
文件选择与重放均拒绝把未选文件整份拷入目标。

`install_checkout_state` 要求同时提供捕获时的 index/worktree 和目标 index/worktree。
它持有真实 `index.lock`，在临时 index 校验原 index，刷新捕获的 worktree，再用 `read-tree -m -u`
执行受保护的双树检出；成功后才原子替换真实 index。并发保存或暂存使安装失败，不能用强制
恢复旧快照处理错误；进程中断或 I/O 失败可能留下部分安装，由事务 journal 保留恢复证据。

这两个接口只处理对象。Session/Thread/Turn 归属、选择版本、提交记录与进度由
[`git-turn-changes`](../../docs/chat-session-inspector.md#选择文件预览和提交) 持有；条件发布与恢复由提交事务持有。
详细能力边界见 [Git 能力划分方案](../../docs/git-capabilities.md)。

## 条件提交与恢复

`transaction` 模块把已经准备好的 Git commit 条件发布到目标分支，并在进程中断后恢复同一事务。
它复用本 crate 的类型化对象、引用和工作区接口，不知道 Session、Turn、
SQLite、工作目录归属或界面。调用方通过 `GitTransactions::new(&git)` 复用已有执行器。

| 阶段        | 保证                                                                               |
| ----------- | ---------------------------------------------------------------------------------- |
| prepare     | 固定目标 HEAD/tree、最终 tree、用户 Git identity、时间和消息，生成确切 commit 对象 |
| publish     | 检查目标与 checkout，保存 journal 和对象保留引用，以 expected HEAD CAS 发布        |
| checkout    | 分别保持原 index、未暂存和未跟踪内容；安装前再次检查版本，冲突不丢弃用户修改       |
| recover     | 复用事务身份和保留对象，恢复 checkout 或报告冲突；不盲目创建第二个 commit          |
| acknowledge | 调用方持久保存成功回执后，清理事务保留引用与 journal；重放仍可安全确认             |

提交事务要求调用方持有 `repository_operation_lock`。该锁按 Git common directory 共享，
协调不同目录指向同一仓库的操作；外部 Git 由 ref CAS、真实 index lock 和 checkout tree 比较检测。
活动 checkout 使用临时 index 的受保护双树合并安装，不执行强制 reset。最终捕获之后的保存
由 Git 安装边界再次校验；并发修改不会触发旧快照的强制恢复。
不执行仓库 commit hooks，真实发布使用仓库配置的 author/committer。三方合并所需的临时对象身份
只用于计算，不能作为用户提交身份。

journal 位于 `<common directory>/ash/commit-transactions`。发布之前保留原/目标 checkout tree
和 commit；即使 Git GC，也能恢复。checkout 安装完成标记单独持久保存，后续外部提交推进分支
不会被旧事务回滚。ref 发布后安装失败时，保留已发布 commit、原/目标 tree 引用和 journal，
统一返回 `CheckoutPending`（含冲突路径或 I/O 诊断）；不将已经发布的事务归为提交前冲突，
也不回滚 ref 或覆盖实际文件。恢复会重新校验 index 与 worktree，变化时报告
冲突并继续保留证据，也能完成仅 worktree 已安装、真实 index 尚未替换的中断事务。
调用方的数据库回执和 Git journal 各有明确职责，不能提前删除恢复信息。
已知发布后的恢复使用 `recover_published_tree_commit`：即使外部将 ref 退回旧值，也保留 journal
并报告阻塞，不能当作未发布事务删除证据或再次发布。

`commit_tree_delta` 保留给旧整轮请求的一次性存储迁移流程；新选择走
`prepare_tree_commit` → `publish_prepared_tree_commit`，确认期间目标移动必须重新预览。
未出生分支可以创建首次提交；已删除或已移动的分支、detached 目标和文件冲突返回显式结果。
