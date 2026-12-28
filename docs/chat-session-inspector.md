# Chat Session Inspector 与 Turn 变更账本

> 状态：已实现。本文描述 Chat 内 Session Inspector、Thread 目录绑定、Turn ChangeSet 和异步提交的当前契约。
> Session、Thread、Turn 的基础语义见 [`protocol.md`](protocol.md)，接口见
> [`app-server/api.md`](app-server/api.md)，Git 行为见 [`git.md`](git.md)。

## 快速理解

Session Inspector 始终跟随 Chat 当前选中的 `Session + Thread`，正式提供四个区块：

| 区块     | 内容                                                        |
| -------- | ----------------------------------------------------------- |
| Plan     | 当前 Thread 最近一个结构化 Plan                             |
| Threads  | 当前 Session 的父子 Thread 拓扑，可切换 Thread              |
| Activity | 当前 Thread 最近的 Turn 状态与工具数量                      |
| Changes  | 按 Turn、仓库列出的不可变 ChangeSet、提交信息与后台提交状态 |

它与 transcript 共用 `ChatWidgetModel` 已有的 `thread/read + subscribe + cursor`，不会为 Inspector
再开一条 Thread 订阅。

## Agent Debug Logs

Agent 调试日志（Agent Debug Logs）的编辑器、命令和无障碍支持由 `workbench/contrib/chat` 下的 `chatDebug` 模块提供。
后端执行证据由 Rust `rollout-trace` 提供。两个窗口都支持以下命令。

| 命令                             | ID                                                    | 行为                         |
| -------------------------------- | ----------------------------------------------------- | ---------------------------- |
| 开发人员：打开 Agent 调试日志    | `workbench.action.chat.openAgentDebugPanel`           | 打开日志首页                 |
| 显示 Agent 调试日志              | `workbench.action.chat.openAgentDebugPanelForSession` | 显示指定会话或当前对话的日志 |
| 开发人员：导入 Agent 调试日志... | `workbench.action.chat.importAgentDebugLog`           | 选择离线 JSON 文件           |
| 开发人员：导出 Agent 调试日志... | `workbench.action.chat.exportAgentDebugLog`           | 导出当前查看器中已加载的记录 |

“显示 Agent 调试日志”可传入 Session ID、日志资源 URI 或 `{ sessionId, threadId, turnId?, eventId? }`。
Turn 和事件定位必须带 Thread ID。显示命令也可接收菜单上下文 `{ sessionResource }`，第二个参数可指定日志筛选词。
会话链接包含定位参数。窗口恢复编辑器时显示日志首页，不保存上次查看的会话和筛选词。离线文件需要重新导入。

会话窗口的“显示 Agent 调试日志”按当前聊天或代码模式选择 Session 与 Thread。
命令优先从已有的 agent tree 定位最近的 Turn。尚未订阅会话时按需读取会话元数据，读取期间切换对话会取消定位。
当前模式是草稿时打开日志首页。指定目标的链接和离线导入不依赖当前选择。
首页优先列出当前会话和最近从首页打开的会话。

Agent Window 的「设置 → 助手 → Agent 调试日志」按最近活动时间列出当前 App Server 的对话，包含已归档对话。
可搜索对话并选择一行查看该对话的日志，无需先切换当前对话或开启详细记录。
Agent 调试日志也可从对话菜单或命令面板打开，按需加载完整编辑器，不注册 Activity Bar 入口。

会话窗口的辅助侧栏提供 Output 视图。运行“输出：显示输出通道”并选择 Agent，或通过通用通道命令
`workbench.action.output.show.agent` 打开。Agent 通道跟随当前聊天或代码模式选中的会话，首行显示标题与 ID。
打开草稿会清除上一段对话的输出。切换会话不会抢占其他输出通道。仅当 Agent 通道被选中且
Output 可见时，通过 `IChatDebugService` 分页读取执行事实，显示模型尝试、循环决策、工具调用、子任务、
失败、取消及已有耗时摘要；不读取请求/响应正文或关系图，也不改变记录设置。每条事件附带精确的
Agent 调试日志定位链接。有界文本缓存由 Output 拥有；隐藏或关闭停止读取，晚到结果不会覆盖新的会话。
清空保留读取游标与持久 Trace，包括跳过尚未读完的旧历史；跟随只控制滚动，不影响执行或采集。

页面逐页查找目标，命中后选中并滚动到事件；读取完成仍没有对应事实时明确显示未找到，不自动用第一条
事件替代。定位事件被全文或错误筛选隐藏时，保留它的详情并显示隐藏原因；方向键或点击仍可选择其他事件。

导出固定点击时已加载的历史、诊断与正文引用；之后的运行不会混入该捕获。执行关系按保存事件身份限定，
缺少对应事件或因果证据的节点/边排除并记录在 graph warnings；这不是后端跨存储事务快照。同一时间
只进行一次导出；切换、隐藏或关闭取消旧结果。正文读取失败保留不完整状态。连续导入以最后选择的文件
为准，旧文件晚完成或失败不能覆盖它；导入后的正文和关系直接使用文件内已保存证据，可离线复查和重导出。

编辑器打开 Session 的持久历史，按 Thread、Turn 展示事件；子 Thread 嵌套在父 Thread 下。每个 Thread 保留
自己的 sequence，不建立全局 Session 顺序。模型调用、用量、工具参数及结果、压缩、失败和取消
可以从事件详情查看。

每条助手输出显示其消息阶段；每次有效响应后的“循环决策”显示执行工具、继续生成、完成、
失败或被新输入替代，并解释停止原因与判断理由。详情保留有序阶段、工具数及输入快照序号。
这些决策属于持久执行历史，关闭详细记录仍可查看；“仅显示错误”也包含被拒绝的循环决策。
完整响应及终止前部分输出的详细正文保留消息身份和阶段，已收到的阶段不会靠正文推测。

界面通过 Chat contribution 的 `IChatDebugService` 调用 `session/trace/read` 等只读方法，复用既有 `IAgentThreadService` 连接，增量读取历史，再按现有 Thread 订阅跟随新事件。
订阅 snapshot 补齐读取与订阅之间的空窗；共享 Chat 服务传递当前 Session 的 `session/changed`，
触发读取以发现新子 Thread，编辑器不依赖 Sessions 目录服务。隐藏或关闭
编辑器释放其订阅，重开读取后续历史；迟到的请求结果不会写回已关闭或切换的编辑器。

筛选和“仅显示错误”只影响显示，导出保留全部已加载事实。导入支持评测保存的版本 3 rollout Trace，
原始 envelope、共享历史前缀和未知字段保留；正文与执行关系也随导出保存。导入／导出限制为 64 MiB。
评测命令和用例来源见 [任务评测](../test/agent-eval/README.md)。

需要查看模型请求和响应正文时，可在 IDE 或后端[配置详细记录](config.md#agent-调试日志的详细记录)。
实时会话关闭详细记录时，缓存浏览器和缺少正文的模型调用输入、输出页提供「在设置中启用」。
该按钮打开同一份 IDE 设置，保留当前开关状态。离线导入的文件不提供此入口。
详细记录仅覆盖生效后的调用，无法补录历史请求。记录只写入后端本地目录，不上传。
记录失败不会改变 Turn 的执行结果。启用后记录 Agent、上下文压缩与工具内辅助模型的每次 attempt，
包括失败重试、取消，以及终止前收到的部分输出；进程退出时仍未结束的 attempt 保留为未完成事实。

检查器默认显示概览，列出事件 ID、记录时间等字段。旧桌面会话的 `thread:desktop-session-<UUID>` 在概览中只显示 UUID。
若同一份日志中已有另一个 Thread 使用该 UUID，概览保留完整 ID。`thread:` 筛选支持显示值和完整 ID。
“原始记录”页签按需打开只读编辑器，保留存储时的完整 ID。
“输入”和“输出”页签按需读取所选正文；选择实际消息/正文区段阅读。Core 请求、附件转换后的
ModelService 请求、完整响应和终止前的部分输出分别标注。
这些是 provider-neutral 语义输入，尚不包含 provider adapter 生成的 HTTP/WebSocket 字节，也不保存
逐个 stream chunk。未启用、正文省略、存储不可用和不完整捕获都会明确显示；不能用当前上下文
推测缺失的历史请求。正文可以包含用户和工具内容，分享导出前按实际数据审阅。

“关系”页签按需读取从已保存事实归纳的入向/出向关系，连接模型 attempt、工具及结果、Code Mode cell、
运行时调用、终端操作、委派和消息投递；选择关联可以跳到源事件。关系不会改写业务历史，也不被用于
恢复执行。诊断使用捕获内独立序号，与 Thread sequence 分开。启用诊断时，显示中的编辑器每秒读一次
新增观察；隐藏或关闭会停止轮询并释放订阅。

执行结构复用可拖动分栏与虚拟树；窄布局改为上下排列。搜索保留祖先，事件短名称不重复完整 ID 和 ISO 时间。
Refresh 保留已选事件和页签；More 收纳 Import、Export 和 Help。过滤不会裁剪导出。
Tab 在搜索、执行树、详情页签与正文之间移动；上下方向键、Home 和 End 导航树，左右方向键折叠/展开；
页签由 Enter 或 Space 激活。Accessible View 从模型读取匹配事件，包含虚拟视口外的内容。
界面提供无障碍帮助、Accessible View、verbosity 设置、主题色和中文词条。

## Turn 边界

“一条消息”不自动等于一个 Turn，边界以 Core 真正开始和结束一次执行为准：

| 事件                            | Turn 语义                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| Thread 空闲时发送用户消息       | 创建新 Turn                                                                                  |
| Turn 运行中补充消息（steering） | 仍属于当前 Turn，并进入该 Turn 的摘要上下文                                                  |
| Goal 自动续跑                   | 创建新的 Turn                                                                                |
| shell Turn                      | 独立 Turn；读取范围按不透明操作保守处理                                                      |
| failed / interrupted            | 仍封存 ChangeSet，界面显示 terminal 警告                                                     |
| 子 Agent spawn                  | Git 子 Thread 从 provision 时捕获的父 worktree tree 创建；非 Git 子 Thread 复制当时的父目录  |
| Fork                            | Git Thread 从 `parentSequence` 对应的最后一个封存检查点创建；非 Git Thread 复制当时的父目录  |
| Rewind                          | Git Thread 从目标 Turn 的 before 检查点创建；非 Git Thread 没有 ChangeSet，因此不提供 Rewind |

Git Turn 开始前必须成功捕获 baseline。失败时该 Turn 不获得写工具；Turn terminal event、Hook 和执行任务
结束后才封存 after 检查点。封存失败时现场保留，提交不可用。

## Thread 目录绑定

每个 Thread 在允许执行前必须先获得持久化的独立目录绑定：

- Git 目录使用受管 linked worktree，Thread checkout 与提交目标分支分离；创建时绑定的目标分支不会随主界面切换而变化。
- 非 Git 目录使用一次性隔离目录副本，不初始化 Git，也不创建 ChangeSet；Turn Changes 只对 Git repository 可用。
- 来源目录创建 Thread 时的已有内容成为不可变初始 baseline，不属于任何 Turn。
- Session 结束后，Git Thread 只有在 ChangeSet 全部 committed 或 discarded 后才具备清理资格；非 Git Thread 没有 ChangeSet。

界面和协议只暴露 `managedWorktreeId`、`sourceDirId`、仓库/分支和 baseline 摘要，不暴露受管目录内部路径。

普通 Thread 目录绑定围绕一个来源根建立，可以包含该根中的多个嵌套 Git 仓库；Session 另外获得的独立目录不会自动进入该 Thread 的 Turn ChangeSet。每个子 Agent Thread 使用自己的受管目录绑定和 ChangeSet，不建立额外的工作尝试身份。

## Chat 变更入口

Chat 输入框上方的文件数与增删行数由后端返回。在 New Chat 中通过可选 Git 扩展读取整个工作区（多个仓库合并）；进入已创建的对话后，只读取当前 Thread 的净变更。会话零变更时隐藏入口，不回退到工作区统计。

`turnChanges/summary` 比较目录绑定的初始 baseline 与当前有效检查点，返回跨仓库的文件、统计和 revision。撤销/重做优先使用历史游标保存的精确 workspace checkpoint，不能用被保留 Turn 的完整 after tree 代替。同一文件反复修改只计算最终差异；改回起点后消失。回退后继续执行会沿新的历史路径更新汇总，旧路径的 Turn 证据继续保留但不参与汇总。提交不会清除会话历史变更。

打开入口时，`turnChanges/summaryFile` 使用相同 revision 读取 immutable blob。加载期间发生历史移动或切换对话会丢弃旧结果；捕获不可用显示重试，不显示为零。每轮 ChangeSet 的审阅和提交仍在 Changes 中进行。工作区无法按文本比较的文件保留文件计数，行数以星号和辅助说明标明覆盖范围。

## ChangeSet 状态

每个 Turn、每个捕获目标形成一个 ChangeSet。三个状态轴互不折叠：

| 状态轴         | 值                                                                                |
| -------------- | --------------------------------------------------------------------------------- |
| `captureState` | `open / sealed / incomplete / discarded`                                          |
| `messageState` | `unconfigured / queued / generating / ready / failed`                             |
| `commitState`  | `idle / partiallyCommitted / queued / committing / committed / conflict / failed` |

`open` 实时显示变化；只有归属完整的 `sealed` 文件可进入提交选择。`incomplete` 表示工具生命周期
之外的写入或未知写入结果，禁止提交。执行 failed/interrupted 与捕获完整性独立，已完整封存的变化仍可选择。

工具调用携带 Session / Thread / Turn 身份。Hook 和写工具记录执行窗口；文件监听只刷新观察结果。
归属不明明确标记，不根据文件名或共享目录差异猜测 Session。read 范围、早先 Turn 和来源 baseline
依赖是审阅提示；实际应用由选中 delta 决定，不因同一文件被多轮编辑就强制整轮提交。

[变更账本](../crates/git-turn-changes/src/lib.rs)中的 `TurnChangeSet` 是捕获证据；提交是独立的 `TurnCommitRecord`。成功记录保存精确选择，
`committedPaths` 和 Turn 提交进度由回执计算。一轮可以部分提交，已提交项仍可读取但不可重复选择。

## 选择文件、预览和提交

The [Changes workflow](https://chogng.github.io/ash-docs/docs/sourcecontrol/overview.html#按执行轮选择文件提交)
maps to the [turn changes protocol](../crates/app-server-protocol/src/protocol/turn_changes.rs).
The adapter translates generated DTOs to the shared Chat contract. Switching
sessions clears the selection and invalidates late responses.

The server rejects empty, duplicate, stale, reserved or already committed
selections. It binds each selected path to the retained evidence and revision
for that thread and repository. A path never selects arbitrary working files.
The preview freezes the target revision, message and resulting object.
Confirmation can only publish that object. A moved target requires a fresh
preview. Reusing the command ID with different arguments is a conflict.

The [Git transaction](git.md#turn-commits) can run after the client disconnects.
A replay returns the recorded receipt. Migrating older whole-turn records
expands the original selection to all captured files and preserves queued
messages and transaction identities instead of reading a newer draft.

文件变化整体选择，包括重命名两侧、删除、mode 与二进制；本次不提供行/块级 Turn 提交，也不提供
跨 Session / Thread 合并或跨仓库原子提交。二进制和超限正文不会伪装成完整文本 Diff。

## “提交上一轮，当前轮继续运行”

提交只读取已保留的不可变对象，当前 Turn 可以继续在独立 Thread checkout 写入。提交历史 A 不会
读取 B 的正文或改写 B 的目录。准备时将选中 delta 应用到目标 HEAD；确认期间目标移动要求重新预览。
同文件互不重叠的文本变化可以合并，实际重叠明确返回冲突。

If publication succeeds but its receipt is uncertain, the operation remains
in `Publishing`. Recovery resumes the same transaction. Session deletion
waits for outstanding commits so that it cannot remove recovery evidence.

封存记录保存对象库位置，Thread checkout 清理后仍能查看历史文件和提交预览。丢弃按 Thread 为单位，
无运行中 Turn、用户明确确认后，重建“初始 baseline + 精确已提交文件 delta”，再丢弃剩余记录。

Partial commits leave remaining changes protected from cleanup. Removing a
session drops its ledger and commit records. Internal `refs/ash/changes` and
`refs/ash/turn-commits` can still retain objects after removal. They are
excluded from ordinary history traversal. Budget for their storage separately.

[条件发布](../crates/git/README.md#条件提交与恢复)更新引用后，若工作目录或 index 安装失败，
`Recovering` 保留路径、错误和占用。重试使用同一提交和事务日志。
确认日志丢失后进入 `RecoveryUnavailable`，保留已发布选择的占用，但允许删除会话。
旧 Conflict 记录在启动时检查日志，有日志才尝试恢复。旧程序无法读取新增状态。
运行 `just verify git-turn-changes` 检查选择与发布，并由 [Git 与 SQLite 组合测试](../crates/state/src/sqlite/git_turn_commits_tests.rs)验证恢复。

## 提交信息

自动生成使用 `agent.commitMessageModel` 指定的 exact provider/model，不借用当前 Agent 模型。未配置或未对当前目录
授权 exact provider/model/endpoint 时，状态为 `unconfigured`；用户仍可填写 draft。

输入严格截止目标 Turn terminal 边界，只含可见用户/Agent 消息、该 Turn steering、Goal、Plan、受限工具结果摘要和
不可变 diff。Reasoning 与后续 Turn 被排除；疑似凭据所在行会在发送前替换，二进制正文不进入请求。生成结果默认要求
Conventional Commit subject，可按需带 body。

模型候选与用户 draft 分开保存。生成完成或重试不会覆盖已经编辑的 draft。最终提交只硬性校验非空、NUL 与大小；
非 Conventional 文本只由界面提示，不阻断用户提交。

## UI 与无障碍

- 大于等于 720px 时 Inspector 与 transcript 并排；更窄时为右侧可关闭抽屉。
- 抽屉支持关闭按钮和 `Escape`，关闭后焦点返回触发控件。
- Thread tree 使用 tree/treeitem 语义，异步生成与提交结果使用 status/alert 语义。
- Changes 卡片明确显示 running/sealed/incomplete、failed/interrupted、依赖、归属不明、摘要失败和提交冲突。
- 提交点击后立即进入后台状态，用户可继续发送消息和运行 Agent。

## 主要接口

- `turnChanges/summary`
- `turnChanges/summaryFile`
- `turnChanges/list`
- `turnChanges/read`
- `turnChanges/readFile`
- `turnChanges/generateMessage`
- `turnChanges/updateDraft`
- `turnChanges/prepareCommit`
- `turnChanges/readCommit`
- `turnChanges/readCommitFile`
- `turnChanges/commit`
- `turnChanges/discardThread`
- `turnChanges/changed`

所有修改请求包含 `commandId`。准备选择包含每份 ChangeSet 的 `expectedRevision`；确认使用固定的 `commitId`。相同 command/payload 会返回首次持久化的响应；相同 command 配不同
payload 会失败，不会重复执行后台任务。
