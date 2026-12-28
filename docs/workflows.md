# Workflow execution

The [team and dispatch guide](https://chogng.github.io/ash-docs/docs/agents/workflows.html)
covers task setup, schedules and acceptance. A workflow coordinates references
to existing sessions, [teams](teams.md), issues and automation runs. Each
owner retains its own execution history and permissions.

## Background tasks

用户直接描述需求。进入项目、打开对话和普通问答都不会创建工作流。模型根据交付物判断是否需要独立执行。短任务在当前轮次完成。需要独立历史或持续跟进的任务可调用 [`start_background_task`](../crates/ext/app-tools/src/tools/projects/tools.yaml)。普通 Chat、项目 Chat 和本机 Code 主对话都支持此路径。

[宿主](../crates/app-server/src/server/workflow_background.rs)只接受任务说明。首次调用把当前主线程登记为协调对话，后续调用复用这条记录。宿主核对发起窗口、当前轮次、工具范围和项目归属，从会话登记的目录创建独立执行会话。没有目录的对话不会因此获得目录权限。每次派发沿用主轮次的模型、审批模式和工具权限上限。相同调用按回执去重，子任务无法递归派发。

Background dispatch starts without a separate confirmation. The start
receipt acknowledges launch. Pending approvals and full results belong to
the task. The main conversation receives a summary. Background tasks do not
automatically expose the explicit workflow overview or a second recent item.

## Task links

An explicit workflow can link local Chat and Code sessions and project-bound
Symphony issues. Opening an issue uses its original detail view. The execution
session behind it does not become a second item. A link does not start a run.
Unlinking preserves the source and works even when it is unavailable. Losing
the main session does not implicitly create a replacement.

每轮主对话会读取目标、关联项目名、任务标题和当前状态。上下文限于主线程，最多 16 KiB。仅关联的会话和 Issue 不会回传消息正文。派工后的结果摘录按下文规则提供。

[本机目录](../crates/projects/src/workflows.rs)与项目共用 profile 数据库。工作流有自己的版本、命令回执和唯一主会话。重放创建命令会复用同一会话。[协议](../crates/app-server-protocol/src/protocol/workflows.rs)由 App Server 在允许访问完整 profile 的产品宿主连接上公布 `workflows` v1。[请求处理器](../crates/app-server/src/server/request_processors/workflows.rs)提供 `workflow/list` 与带 `expectedRevision` 的 `workflow/write`。提交后仅向有此能力的连接发送 `workflow/changed`，客户端重读，重连时同样重读。版本冲突时保留较新的记录。

[渲染端适配器](../src/ash/platform/workflows/browser/appServerWorkflowService.ts)使用生成的协议类型和现有连接。[Agent Window](../src/ash/sessions/contrib/workflows/browser/workflows.contribution.ts)在主对话中显示任务概览，复用会话目录和交响曲看板。创建工作流不会启动 TeamRun，任务仍由各自的原服务管理。

[桌面端测试](../test/smoke/areas/sessions/workflows.spec.ts)在独立 profile 中创建两个项目、两条已有会话和一个尚无执行会话的 Issue。测试通过宿主创建记录，从最近对话打开主对话，检查本地模型收到的上下文，再逐项打开原任务，重开窗口并解除关联。[存储测试](../crates/projects/src/project_store_tests.rs)另行覆盖数据库重开与命令重放。[概览测试](../src/ash/sessions/contrib/workflows/test/browser/workflow.test.ts)用发布前后的两个快照核对同一 Job 的显示，测试不会向 GitHub 发布内容。

## Dispatch and receipts

每个工作流有自己的协调会话。它是一条普通的 Profile 主线程，关闭窗口后没有专属模型进程常驻。在代码里，[App Server](../crates/app-server/src/server/workflow_dispatch.rs)负责跨服务协调。工作流目录和项目目录共用数据库，业务依赖从工作流指向项目、会话、团队和 Symphony。项目和 Symphony 都可以单独运行。一个项目可供多个工作流使用。

协调分两层。主对话围绕目标决定要跟进哪些任务。某项任务需要团队时，TeamRun 的负责人只协调该任务里的成员，向主对话交一份结果。已有的 [`ash-workflows` 扩展](../crates/ext/workflows/src/lib.rs)继续处理会话内的团队命令和并行执行。跨项目的关联和派工记录存放在 [`WorkflowCatalog`](../crates/projects/src/workflows.rs)，目前由 [`ProjectCoordinator`](../crates/projects/src/coordinator.rs) 提供存储入口。创建项目、直接使用团队或在看板提交 Issue 都无需先创建工作流。

本机无目录会话可以委派和等待子智能体，也可以在团队内传递消息。这些能力遵循原来的工具权限，单独加载时不附带文件和终端工具。需要读写仓库时，在确认任务时选择相应的项目目录。给主对话关联项目只提供项目信息。

| 需求                           | 路由                                                          | 结果去向                                    |
| ------------------------------ | ------------------------------------------------------------- | ------------------------------------------- |
| 查看进度、讨论方案             | 主对话直接回答                                                | 当前轮次                                    |
| 当轮可以核实的独立问题         | 工具可用时由主对话调用 `spawn_agent` 和 `wait_agent`          | 子线程经原有委托收件箱回报，同一会话内汇总  |
| 需要独立历史和后续跟进         | 新建会话，显式选择项目目录或无目录对话                        | 对应任务轮次的结果回到主对话                |
| 继续已关联的会话               | 选择原任务，空闲时开始一轮，忙时进原队列                      | 只取本次追加的结果                          |
| 需要多人分工和共享决定         | 选择 Team，在新会话固定本次 TeamRun 的负责人和成员            | 负责人汇总后回报，成员保持在该次运行里      |
| 需要排队、计划审批、审查或重试 | 向关联项目提交本地 Symphony Issue，选择维护或开发、待办或排队 | 看板负责状态，计划或结果来自 Job 对应的轮次 |

The main thread can call [`propose_workflow_task`](../crates/ext/app-tools/src/tools/projects/tools.yaml)
several times in one turn. The [host](../crates/app-server/src/server/request_processors/app_tools.rs)
checks session and thread identity and deduplicates by turn and call. A proposal
only carries a route and objective. Explicit confirmation binds the actual
execution location and team. Symphony resolves its own team at dispatch.
No proposal grants approval, publishes to GitHub or accepts a result.

完整产品宿主通过 `workflowDispatch` v1 使用 `workflow/activity`、`workflow/dispatch` 和 `workflow/dismiss`。[派工记录](../crates/projects/migrations/workflows/0002_dispatch.sql)先持久化确认参数。每一步使用派生的命令标识，结束时在一个事务中保存回执和引用。未完成请求显示「重试」，重试沿用原参数。工作流内新建目录任务时，如果同一目录已有进行中或等待输入的关联会话，需等待或改选目录。这项检查不管理工作流以外的写入。

[回报](../crates/app-server/src/server/workflow_context.rs)按来源和轮次读取。主对话中的[只读行](../src/ash/sessions/contrib/workflows/browser/workflowInbox.ts)可以打开原任务。它不会模拟用户发言，也不会自动唤醒模型。每次读取最多检查最近派工的 32 个已关联目标，每个目标只显示最后确认的派工，摘录限 1,200 字节。下一轮最多带入 6 条回报。任务执行完成只表示收到了结果。历史、工具输出、审批和验收保留在执行方。解绑后停止读取该目标，已生成的历史答复保留。

[桌面派工测试](../test/smoke/areas/sessions/workflows.spec.ts)使用本地测试模型验证子智能体交回结果、建议确认、工作目录、追加轮次和团队成员快照。[交响曲测试](../test/smoke/areas/sessions/symphony.spec.ts)从工作流提交开发 Issue，在主对话打开原任务并批准计划，再核对同一 Issue 的实施结果替换待审批回报。

## Scheduled dispatch

The schedule persists its destination at confirmation time. A trigger reuses
those parameters without another model decision. Standalone Chat, Code and PR
schedules keep their own routing.

| 场景                           | 保存的去向 | 触发后                                                         | 回到主对话的内容                                            |
| ------------------------------ | ---------- | -------------------------------------------------------------- | ----------------------------------------------------------- |
| 每天汇总待审事项，判断下一步   | 唤醒主对话 | 向原主线程发一次指令，忙时排队                                 | 主对话读取近期回报并回复。需要继续派工时仍走确认流程        |
| 定期由明确的角色协作检查       | Team       | 以指定团队版本创建一次独立任务，可以指定关联项目和目录         | 负责人回报本次任务的结果                                    |
| 工作需要排队、审批、重试或验收 | Symphony   | 在指定项目和目录提交本地 Issue，按维护或开发模板进入待办或队列 | 在主对话查看计划、需要审批的状态和实施结果，从原 Issue 处理 |

直接派工不会先启动主对话。回报更新只读行，下一轮主对话可以读取摘录。团队版本发生变化时旧计划不会自动换人，需要用新版本重新指定团队。Symphony 自行选择 Issue 的执行团队。计划不支持随意追加到其他会话、指定独立模型或叠加 PR 条件。每次指令上限为 4,000 字节。

### 投递、停止和恢复

- [自动化存储](../crates/automation/src/store.rs)负责时间、错过、重叠和运行历史。[后台宿主](../crates/app-server/src/managed/registry.rs)在 Agent Window 关闭时也可以投递。工作流不启动第二个计时器。
- [交接](../crates/app-server/src/server/workflow_automation.rs)开始前，存储在同一写事务中核对停止请求和计划版本。开始后释放数据库锁，用本次运行的稳定命令标识提交。重启重放使用原参数。同一条运行只投递一次，不同触发时间会产生不同运行。
- 「已投递」表示主线程已接收指令或原服务已接收任务。运行记录保存主线程和目标引用，允许没有 Turn。通过运行历史可以打开主对话，直接派工还可以打开原任务。投递完成后，执行的进度、失败和取消由原任务处理。
- 暂停一个计划只关掉它的定时触发。「暂停派工」阻止工作流的新派工，计划到期或立即运行都记为跳过。已有任务继续回报，主对话仍可手动交流。恢复不补发已跳过的运行。
- 完整产品宿主通过 `workflowSchedules` v1 使用[工作流计划](../crates/protocol/src/automation.rs)。[客户端](../src/ash/platform/automations/browser/appServerAutomationService.ts)按能力显式请求 `includeWorkflows`。旧客户端、受限连接和对话工具不能管理这类计划。

[桌面测试](../test/smoke/areas/sessions/symphony.spec.ts)覆盖从概览创建计划、历史导航、重复请求、两种直接派工、暂停、PR 条件互斥和关窗后定时唤醒。[存储测试](../crates/automation/src/store_tests.rs)覆盖交接与停止、修改、重启的顺序。

## Follow-up rules

A rule binds linked inputs, acceptance criteria, one objective and one
destination. Confirmation is the default. Each rule dispatches at most once.
Its result can serve as the source of another rule.

| 上游情况                         | 工作流的处理                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 普通会话或 Team 交回结果         | 最新轮次结束、有最终答复且没有排队输入时，用户可从概览查看上游并验收该版本。每条规则单独验收                                                      |
| 本地 Symphony Issue 交回实施结果 | 在原 Issue 点击「完成」验收当前实施轮次。批准计划、终止任务、外部跟踪器关闭、归档或模型自述完成都不算验收                                         |
| 要求复测                         | 用户录入同一结果对应的实测 p95 毫秒数和报告链接、路径或运行编号。缺少证据或实测值超过上限时等待补录。手工模式只记录报告引用，不从聊天内容提取数值 |
| 已满足条件且选了自动派工         | 后台直接启动指定版本的 Team 任务，或按既定项目、目录、模板和待办或排队方式创建本地 Symphony Issue。沿用原任务的权限和审批流程                     |
| 已满足条件且需要确认             | 唤醒主对话一次，忙时排队。用户通过「查看后续任务」核对去向和证据，选择确认派工或取消。模型回复无法代替按钮确认。唤醒失败时概览仍可操作            |
| 上游重开、结果变化或解除关联     | 旧验收失效。尚未派工的规则需要重新设置，已派出的任务保留并提示复核。重新关联不会恢复已解除的授权                                                  |

### 版本、重放和结果回报

- [工作流接口](../crates/app-server-protocol/src/protocol/workflows.rs)通过 `workflowSteps` v1 向产品宿主提供 `workflow/step`。创建、验收、确认、重试和取消均在服务端校验。执行结果与下一步决定在 [主对话](../src/ash/sessions/contrib/workflows/browser/workflowInbox.ts) 分开显示。普通进度更新只刷新视图。
- [验收判断](../crates/app-server/src/server/workflow_steps.rs)核对来源、线程、轮次、结束时间和最终答复指纹。Symphony 还必须提供[原任务记录的验收轮次](../crates/symphony/src/store.rs)。确认时和派工前重读当前状态。派工只发送预先确认的任务说明，不会把上游全文或报告内容复制到下游。
- [工作流存储](../crates/projects/src/workflow_steps.rs)按工作流、来源、去向和任务说明防止重复建规则。变更时比较规则版本和工作流版本。派工前保存参数，按规则生成固定命令标识，重启后复用[派工回执](../crates/app-server/src/server/workflow_dispatch.rs)。投递失败时由用户重试。已交给执行方的任务沿用原任务的重试机制。
- [后台宿主](../crates/app-server/src/managed/registry.rs)在启动和授权变化时检查待处理规则。暂停派工期间不启动新任务，恢复后重新核对验收结果。直接派工不唤醒主对话。结果通过已有任务关联回到主对话，沿用[任务回报契约](#dispatch-and-receipts)。

## Joint acceptance

A rule checks up to 16 linked sources. Session and Team inputs require
a successful latest turn, a final response and an empty queue. The user
accepts their contents together. Local Symphony issues must already have
accepted the current implementation in Symphony. External issues support
tracking only. Existing single-source rules retain manual retest support.

All selected checks are conjunctive. Only selected inputs require GitHub CI.
A failed or pending check blocks dispatch without waking the model in a loop.
After acceptance and verification, the host either dispatches to the bound
destination or wakes the main thread once for confirmation. Rechecking must
validate the same source versions.

### 哪些证据能自动通过

| 证据       | 通过条件                                                                                                               | 未通过时                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| GitHub CI  | 每个勾选任务的根会话都只关联一个打开的 PR。账号、关联和提交在读取前后保持一致，GitHub 汇总为成功且没有未报告的必需检查 | 等待中或无适用检查继续等待。失败、缺少关联、多个 PR、无法读取会显示原因。已固定的提交、关联或账号变化需要重新设置 |
| JSON 复测  | 项目中指定的 JSON 文件与全部轮次和 CI 提交匹配，实测 p95 不超过上限                                                    | 缺文件、格式错误、旧轮次、提交不匹配或超标都不能派工。可以更新同一份文件，手工填值无法绕过文件检查                |
| 验收与授权 | 全部上游结果仍然有效，规则保持关联，工作流未暂停，去向和团队版本仍然有效                                               | 旧确认失效。已经派发的后续任务保留，原任务重开时提示复核                                                          |

[检查器](../crates/app-server/src/server/workflow_verification.rs)使用现有 [GitHub PR 检查汇总](../extensions/github/src/pull_request_checks.rs)。只执行读取，不合并分支、发布 Issue 或运行仓库脚本。宿主在启动、授权变化和手动复查时检查，存在带机器检查的待处理规则时也会约每 30 秒复查。查看概览只读已保存的结果。实际派工前会再次读取证据。

### 复测报告怎样生成

The generated template binds the report to the selected turns and CI commits.
The producer supplies the measured `p95Ms`. In this example only the first
source requires CI.

```json
{
  "version": 1,
  "turnIds": ["implementation-turn", "review-turn"],
  "heads": ["0123456789abcdef0123456789abcdef01234567"],
  "p95Ms": 1420
}
```

- `turnIds` 按概览中的上游顺序列出所有执行轮次。`heads` 按同一顺序只列出勾选 CI 的任务，不查 CI 时为空数组。`p95Ms` 是非负整数毫秒，等于上限也通过。
- 文件上限为 64 KiB。只读取指定目录内的普通 JSON 文件，拒绝路径越界、符号链接和额外字段。建议复测程序写完后原子替换文件。主对话只获得检查摘要，下游只收到预先确认的任务说明。
- 文件由用户选定的生产方提供。检查器验证格式、版本和阈值，无法证明测试实际运行过。允许上游任务自行写入报告时，应保留派工前确认。需要可信 CI 时应同时勾选 GitHub 检查。

[存储层](../crates/projects/src/workflow_steps.rs)将上游集合排序后与执行目标、任务说明一起去重。调换顺序无法重复派工。每份授权绑定整组结果和已核对的检查记录。在验收后替换报告、重开某个上游或移除报告项目时，旧授权无法启动新工作。

## Repair and retest

The `workflowRepair` capability allows one designated source and a repair
budget of one to three attempts. Checks remain read-only unless repair is
authorized. Follow-up dispatch confirmation does not gate an authorized repair.
See [check setup and recovery](https://chogng.github.io/ash-docs/docs/agents/workflows.html#配置检查和失败后的处理).

### GitHub 检查和复测报告

每个选择 CI 的任务都需要在原会话关联一个打开的 PR。宿主用 Ash 当前 GitHub 账号读取 PR、检查汇总和分支要求，读取后重新核对 PR 和账号。只有一个 CI 来源时，可以指定该来源负责修复。多个 CI 来源仍可联合验收，失败时由用户指定下一步。只检查本地报告时，可以从多个上游中选择一个负责修复。

A GitHub retest requires a unique check name and trusted GitHub App slug.
The producer writes the JSON below as the entire Check Run `output.summary`
for the PR head. Check success records measurement completion. The verifier
compares the measured p95 with the configured limit.

```json
{
  "version": 1,
  "headSha": "0123456789abcdef0123456789abcdef01234567",
  "p95Ms": 1420
}
```

[GitHub 扩展](../extensions/github/src/checks.rs)核对 Check Run 的 ID 和提交。宿主要求同名检查唯一、已完成、结论为成功、发布方和完整 SHA 匹配。摘要上限为 64 KiB。检查 ID 和报告摘要参与验收指纹。普通 Actions 作业的空摘要、日志、附件和网页中的表格都不能充当报告。已有本地测试程序可继续生成[按轮次绑定的 JSON](#复测报告怎样生成)。

### 打回和重验

| 当前事实                                                   | 工作流动作                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| CI 明确失败，或 CI 不要求检查或已通过且可信报告的 p95 超标 | 若有修复授权和剩余次数，先保存原结果、失败提交、修复命令和次数，再让原上游修复并复跑项目测试                                 |
| 未出结果、权限不足、报告格式或发布方不符                   | 等待新证据，不消耗修复次数。持续 30 分钟仍无法核验时请求用户介入                                                             |
| 普通会话或 Team 完成修复                                   | 只接受由本次命令启动且紧接原结果的新轮次。重新检查通过后仍需用户验收内容                                                     |
| 本地 Symphony 修复                                         | 对原 Issue 的已验收实施轮次做一次版本化重开。新实施结果需要在原 Issue 再次验收。执行失败时暂停，避免和 Symphony 自身重试叠加 |
| 修复未送达、执行中断、达到上限、其他上游变化、验收依据变化 | 停止自动推进，在主对话和概览显示原因。修复开始后 60 分钟内没有合格的新结果或新提交也会停止                                   |
| 新证据全部通过                                             | 按原规则验收或派工。自动派工只提交一次，选择派工前确认时仍由用户决定                                                         |

[修复流程](../crates/app-server/src/server/workflow_steps/repair.rs)要求重验时账号、PR 关联、源分支和基线保持一致。开启 CI 的修复需要新的 PR 头提交，回到之前失败过的提交也无法通过。仅启用修复的规则不代为推送、合并、触发远程重跑或执行报告中的命令。上游在已有权限内运行测试，GitHub 根据仓库自己的触发条件执行 CI。缺少推送权限或需要外部批准时由用户处理。

本地报告生产方可以在修复轮次内直接使用修复指令携带的 `repairId`。下例未要求 CI。要求 CI 时，`heads` 填入新提交的完整 SHA。

```json
{
  "version": 2,
  "repairId": "本次修复指令中的完整标识",
  "heads": [],
  "p95Ms": 1380
}
```

宿主只在识别到对应修复结果并核对其他上游后接受该标识。上次修复的报告不能复用。标识只证明报告归属，项目仍应使用可信的测试程序。

每条规则的次数、回执和介入记录保存在本地数据库中。刷新、重启或重新检查都不会补回次数。派工结果不明时只核对回执，避免重复提交。每条规则最多自动唤醒一次主对话请求处理异常，模型不可代替用户验收。超限或证据超时后，用户可以修正同一结果的证据再点「重新检查」。版本、关联变化或修复中断时，应检查原任务并取消旧规则后重新设置。暂停或取消不撤回已送达的任务。

### 只读验证 GitHub 接入

本机已登录 `gh` 时，可用以下命令核对一个打开且至少有一项成功检查的 PR。测试通过 GitHub CLI 提供只读网络传输，使用扩展的 PR、规则集、检查和发布方解析代码。日常运行仍使用 Ash 的 GitHub 连接。

```sh
ASH_WORKFLOW_GITHUB_PR='owner/repo#123' just test ash-github-extension --lib live_workflow_checks -- --ignored --nocapture
```

## Push, Actions artifacts and merge authorization

The `workflowActions` capability binds a single upstream PR owner, workflow
file, artifact name and p95 limit to the acceptance rule.

### 仓库如何交回复测结果

[可运行示例](../.github/workflows/retest.yml)测量 20 次 `git status` 的耗时，取第 19 个有序样本并向上取整为毫秒。接入项目时，用项目可信的测试程序替换测量部分，再将工作流放入该仓库的 `.github/workflows/retest.yml`。示例选择 `pull_request` 并显式检出 PR 头提交。Ash 中填写 `retest.yml` 和 `ash-retest`。现有的 `ci-results.json` 记录检查任务结果，不包含复测值。

制品 ZIP 根目录只包含一个 `retest.json`。运行编号为十进制字符串，运行次数与 p95 为整数。

```json
{
  "version": 1,
  "headSha": "0123456789abcdef0123456789abcdef01234567",
  "runId": "12345678901",
  "runAttempt": 2,
  "p95Ms": 1380
}
```

[GitHub 扩展](../extensions/github/src/actions_retest.rs)在同仓库、同源分支、相同 SHA 的运行中选取指定工作流的最新一次。支持 `push` 和关联当前 PR 的 `pull_request`。运行成功后通过 [Actions 制品接口](https://docs.github.com/en/rest/actions/artifacts)读取唯一同名制品，核对所属运行、提交、大小、SHA-256、JSON 字段和重跑次数。读取后再核对运行。单次列表超过 100 条、ZIP 超过 1 MiB、报告超过 64 KiB、过期、摘要缺失、重复或混用旧报告均不能通过。宿主只允许访问本次响应给出的下载地址一次，下载请求不携带 GitHub 令牌。报告和日志不能直接发出命令。

本机已登录 `gh` 时，可指定真实 PR、工作流文件和制品名执行只读检查。测试要求 PR 已有一次匹配的运行和至少一项成功检查。失败的运行会返回失败状态，成功的运行仍需检查输出是否为 `Measured`。

```sh
ASH_WORKFLOW_GITHUB_PR='owner/repo#123' ASH_WORKFLOW_ACTIONS_FILE=retest.yml ASH_WORKFLOW_ARTIFACT=ash-retest \
  just test ash-github-extension --lib live_workflow_checks -- --ignored --nocapture
```

### 推送和合并如何授权

推送、合并和后续派工分别决定。默认等待手动推送并保持 PR 打开。开启写入后，用户需要在任务概览核对仓库、PR 编号、分支、提交和权限。写入仅适用于原任务在 github.com 记录的同仓库 PR。通过链接附加的 PR 只可读取。切换账号、替换记录或改分支会中止原授权。启用远端写入的规则在基线提交变化时也会停止。

1. 选择「修复并复测…」及次数上限后，可允许宿主推送。原上游在自己的本地工作区产生一个提交。Symphony 的替换结果仍需验收。宿主检查工作区路径、清洁状态、分支、origin、直接父提交和远程 PR。修改 `.github/workflows` 的提交不能自动推送。
2. [推送](../crates/git/src/remote.rs)仅更新原 PR 分支，并要求远端仍指向失败时的提交。由仓库原有的推送或 PR 更新事件启动 CI 和复测，宿主不再发送额外的 `workflow_dispatch`。只配置手动触发的工作流不会自动运行。复测缺失时等待新证据，达到时限后提醒主对话。
3. 验收仍遵守原规则。CI 和 p95 达标后，普通会话需要用户验收，联合验收要求全部上游保持原结果。需要确认派工时，先征求派工确认。选了合并策略的规则还必须取得合并成功回执才能派出后续任务。

| 条件                                                                                                           | [工作流宿主](../crates/app-server/src/server/workflow_steps/publication.rs)的处理                                                           |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 保留打开的 PR                                                                                                  | 不调用合并接口，满足原条件后派工                                                                                                            |
| 自动压缩合并，当前提交有有效的非机器人批准记录，审批列表完整，所有门槛通过                                     | 再次核对 PR、CI、制品和上游结果，用[合并接口](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)指定已核对的头提交并压缩合并 |
| 策略要求确认，或缺少当前提交的批准记录但 GitHub 仍允许合并                                                     | 主对话提醒一次。用户对具体提交确认后重新检查，确认不会代替 GitHub 要求的审批                                                                |
| 草稿、冲突、分支保护未通过、仍有有效的未解决评审或修改请求、已开启原生自动合并或其他 Agent Merge、无法压缩合并 | 停止并提醒主对话。处理阻塞后可重新检查                                                                                                      |
| 写入结果不明、身份或结果改变                                                                                   | 停止，保留操作记录，要求核对远端结果。刷新和重启不重发未知结果的写入                                                                        |

## Ash pull request reports

The `workflowPrGate` capability adds `actions.prGate` for the Ash CI preset
and custom Actions reports. Both select one PR owner even for joint acceptance
and use the [Actions report format](#仓库如何交回复测结果). Existing rules
retain their original permissions.

### Ash 仓库的报告来自哪里

[阻塞检查](../.github/workflows/blocking-ci.yml)选中前端检查时，[macOS Electron 作业](../.github/workflows/frontend.yml)复用[交响曲修复场景](../test/smoke/areas/sessions/symphony.spec.ts)。测试通过桌面端连接实际 App Server，连续测量 20 次 `workflow/list` 往返耗时。模型使用测试替身。这项指标只衡量工作流列表响应速度。

同仓库 PR 的 [默认合并检出](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)中，[报告脚本](../scripts/workflow_retest.py)核对实际 HEAD 和两个父提交。第一个父提交是事件中的基线，第二个是 PR 头提交。脚本向上取整到毫秒，取从小到大的第 19 项作为 p95。桌面场景通过后即上传报告。Ash 在 `blocking-ci.yml` 的最新匹配 PR 运行中读取 `ash-workflow-retest` 制品，保留期为 14 天。

`retest.json` 版本 2 增加 `metric`、`pullRequest`、`baseSha`、`mergeSha` 和 `samplesMs`。扩展核对运行、尝试次数、PR 和提交，再用原始样本复算 p95。宿主确认当前基线和检查结果。任务概览列出 PR、基线、测试合并提交、运行与制品编号。跳过前端检查、仅重跑其他失败作业、历史运行缺少制品或基线已变化时，旧数据不能用于验收。需要完整运行对应的检查。制品摘要能校验下载内容，启用自动合并前仍需确认仓库的测试代码和工作流可信。

可用已登录的 `gh` 只读检查真实 PR。报告通过解析时输出 `Integrated`，还需由宿主核对当前 PR 和阈值。

```sh
ASH_WORKFLOW_GITHUB_PR='chogng/ash#123' ASH_WORKFLOW_PR_GATE=1 \
  ASH_WORKFLOW_ACTIONS_FILE=blocking-ci.yml ASH_WORKFLOW_ARTIFACT=ash-workflow-retest \
  just test ash-github-extension --lib live_workflow_checks -- --ignored --nocapture
```

### 哪些变化会打回修复

[PR 检查](../crates/app-server/src/server/workflow_verification/pr.rs)按评审人归并决定。只有选择「修复并复测…」且原任务拥有同仓库 PR 时，才允许自动处理下列 PR 变化。所有修复与 CI 和 p95 超限共用 1 至 3 次的总预算。自动推送和合并仍需分别授权。

| 检查结果                                                             | 工作流动作                                                                                                             |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 人工评审对当前提交要求修改                                           | 将评审编号交给原任务核对。普通评论不触发修复。评审正文不进入派工指令。任务不得代替评审者批准、撤销或解决讨论           |
| GitHub 明确报告冲突、落后，或同一分支的基线已快进                    | 将确切基线交给原任务，要求在原头提交上合入基线。冲突意图不清时停止。宿主只推送父提交依次为旧头和指定基线的单个合并提交 |
| 仅有旧提交或机器人提出的修改请求，或仍有有效的未解决讨论             | 主对话提示复审。评审者处理后可重新检查，同一条旧意见不会再次消耗修复次数                                               |
| 草稿、原生自动合并、其他合并限制、缺少修复授权或次数耗尽             | 主对话提示用户处理。重新检查不会补充修复次数                                                                           |
| 基线历史改写、分支或账号切换、修复期间基线再次移动、无法确认写入结果 | 停止写入并提醒主对话。核对实际结果后重新设置后续任务                                                                   |
| GitHub 暂不可读、评审分页不完整或缺少报告                            | 等待证据，30 分钟超时后提醒主对话。正在修复的任务单独使用 1 小时上限                                                   |

宿主通过 [GitHub 提交比较接口](https://docs.github.com/en/rest/commits/commits#compare-two-commits)验证基线快进和修复提交的祖先关系。尚未派工时，验收依据改变会撤销旧验收与合并确认。修复领取记录先落盘，再投递到原会话或原 Symphony Issue。重启和重复轮询只核对回执。新结果必须属于该次修复，且 PR 头提交必须更新。CI、复测、评审和结果验收全部满足后才能继续。自动合并仍要求当前提交已获有效批准。已派工的下游不会因 PR 再次变化而重复创建。

## Review after repair

### 报告和 CI 分开判定

同仓库 PR 的 [Git 复测](../.github/workflows/retest.yml)在头提交测量 20 次 `git status` 耗时，产出 `ash-retest`，用于检查版本 1 制品传输。桌面场景在合并提交上单独测量 `workflow/list`，产出 `ash-workflow-retest`。两种报告不能互相替代。

桌面场景与其余前端检查分别运行。任务概览可以先显示实测值和阈值判定。整条运行未完成、取消或失败时，验收不能通过。PR 快照中的基线与目标分支最新提交不一致时，工作流停止使用旧验收依据。更新 PR 后需要新报告。

以下只读测试用登录的 `gh` 和临时会话读取目标 PR。测试会核对实际提交、制品、摘要及阈值判定，打印 CI、PR 和介入状态。测试不授权写入，不派工。例中的 500 毫秒只用于联调。

```sh
ASH_WORKFLOW_GITHUB_PR='chogng/ash#64' ASH_WORKFLOW_EXPECT_HEAD="$(gh pr view 64 --repo chogng/ash --json headRefOid --jq .headRefOid)" \
  ASH_WORKFLOW_ACTIONS_FILE=blocking-ci.yml ASH_WORKFLOW_ARTIFACT=ash-workflow-retest \
  ASH_WORKFLOW_MAX_P95_MS=500 just test ash-app-server-runtime --lib live_workflow_acceptance -- --ignored --nocapture
```

### 何时通知评审者

支持 `workflowReviewRequests` 的宿主在启用 PR 检查和有限次修复后提供复审选项，默认手动。自动请求还需要用户对当前仓库、PR 和分支授权。[GitHub 复审接口](https://docs.github.com/en/rest/pulls/review-requests#request-reviewers-for-a-pull-request)会通知评审者。待评审名单与已经提交的评审分开读取。

1. [修复前](../crates/app-server/src/server/workflow_steps/repair.rs)记录对失败提交要求修改的人工评审者。原任务按评审编号核对意见，普通评论、机器人和历史提交不能增加收件人。工作流不发布回复，也不代替评审者解决讨论。
2. [复审前](../crates/app-server/src/server/workflow_steps/review.rs)核对修复回执、新头提交、基线、结果版本、CI 和复测摘要。只请求仍未批准新提交且不在待评审名单中的原评审者，一次最多 10 人。团队请求只跟踪进度。
3. 请求前写入提交和时间。同一提交轮询、重启或回执丢失时不重复通知。回执不明、请求被移除却缺少批准、收件人异常或等待满 24 小时时，主对话提示用户介入。重新检查只读取已有结果。再次要求修改时仍受原修复预算限制。
4. 合并前要求本轮待复审者已批准当前提交，且没有待评审人、有效的未解决讨论或修改请求。仅在用户授权自动合并、上游结果已验收、CI 和复测均通过、当前提交获人工批准且 GitHub 允许压缩合并时，宿主才提交合并请求。选择逐次确认时，主对话提示用户核对提交。草稿、冲突未解决、基线改写、权限变化或合并结果不明时不自动放行。

## Team workflow

The [`/team` commands](https://chogng.github.io/ash-docs/docs/agents/workflows.html#只在这次对话中分工)
operate on one assignment in the current Session's root Thread. The
[coordinator](agents.md#5-内置-agent-清单) delegates to `team/implementer` and
`team/reviewer` through the existing [Agent tree](core-multi-agent.md) and
[discussion board](../crates/docs/extensions.md#agent-共享讨论板). These
assignments have no dependency on a [persistent Team](teams.md).

With no assignment, a bare command uses the latest non-slash user message.
Status reads never invoke a model. Resume reuses an active attempt and creates
a new attempt after failure or a missing report. Cancellation includes all
descendants.

Only one assignment can be active on a Thread. Completed or cancelled work
requires a new task. The [workflow extension](../crates/ext/workflows/src/lib.rs)
stores progress, reports and command receipts in the profile database for
persistent Sessions and in memory for temporary Sessions. Deleting a Session
clears its workflow records. An interrupted submission can resume with the
same command ID. [Workflow tests](../crates/ext/workflows/src/workflow_tests.rs)
cover retries, cancellation and command admission.

`/team develop` remains unavailable. The [parallel workflow store](../crates/ext/workflows/src/parallel.rs)
records scopes, dependencies, attempts, snapshot references and review,
check and acceptance results with version checks and receipts.
[Worktree provisioning](../crates/app-server/src/server/thread_dir_binding.rs)
requires a recorded delegation intent bound to a frozen Git tree.
Dedicated scheduling, check execution and integration are still pending.

## Coordination model

A project groups resources. A workflow follows a goal across projects. The
coordinator retains one conversation for dispatch, decisions and results.
The following design also describes proposed capabilities, including workflow
archival. Use the contracts above for current behavior and the
[comparison notes](research/workflow-coordination.md) for the reference systems.

## 一次完整的工作

以「冷启动性能」为例。项目为 Ash 和 Ash Docs，普通任务默认交给软件开发团队。下面的数字是示例。

> 让冷启动 p95 保持在 1.5 秒以内。每天 9 点检查报告。先分析这次回归，修复方案先给人看，验收后再更新文档。

| 时点       | 主对话与概览                                                         | 实际发生的事                                                                                               |
| ---------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 第一次提交 | 显示「分析冷启动回归」和待确认的每日检查，列出执行项目、负责人和范围 | 协调者在 Ash 创建分析会话，团队在会话内分工。用户确认时区、检查内容和可执行范围后，自动化保存计划          |
| 分析完成   | 「p95 为 1.83 秒，主要耗时在扩展扫描。查看修复计划」                 | 结果带报告引用。已有匹配的 Symphony Issue 时直接关联，否则按授权新建本地开发任务，先出只读计划             |
| 审核计划   | 「延后扩展扫描 · 待批准计划」排到最前                                | 打开 Symphony 对应的计划。要求修改会产生新版本，批准当前版本才开始实施                                     |
| 次日 9 点  | 「仍超标，修复正在进行」附原任务链接                                 | 自动化投递检查请求。协调者读取获准的最新报告或安排一次检查，沿用正在处理的 Issue。没有新报告时显示数据缺失 |
| 修复已提交 | 「复测 1.42 秒 · 待验收」                                            | 复测报告、变更和 PR 留在原任务。批准计划、测试通过和验收各有独立依据                                       |
| 验收通过   | 「更新性能说明 · Ash Docs」可以启动，原修复进入已完成                | 修复已验收且同口径复测达标后，用户确认向文档团队派发任务。只传递获准共享的结论和报告引用。每日检查继续     |

用户追问「昨天慢在哪」时直接从已有证据回答。用户补充「也测一下禁用扩展的情况」时，可在 Ash 新开独立的对照测试。用户说「再给对照组加十次采样」时，主对话标明将追加到原测试任务。目标有歧义时列出候选，用户可以改选或新开。每次分派都能从消息回到任务，也能从任务找到来源。

## Agent Window

主对话沿用现有消息区和输入框。右侧概览有「任务」「自动化」「上下文」三页。首次进入显示任务，之后恢复上次位置。窄窗口先保留对话，概览可收起。收起时只提示需要用户处理的事项。

- **任务**按下一步分组。每行显示标题、项目、当前动作和负责人。点击普通任务打开对应会话，点击 Issue 打开 Symphony 详情。返回时恢复原消息位置、草稿、分组和选中行。团队内部的每条委托只在任务内展开。
- **自动化**显示投递到此处的计划、下次触发时间、最近结果和关联任务。新建、暂停、编辑和历史复用自动化界面。Symphony 自带的同步频率留在原项目设置中。
- **上下文**显示目标、项目和资料引用、默认团队、长期指令和已确认的决定。每条决定标出来源、适用项目和修改时间。可从任务结果选取一条结论保存。
- **主对话**保留决定、任务链接、结果和阻塞原因。连续进度在任务行原位更新。同一批任务结束时合并汇报，阅读旧消息时不抢滚动位置。审批、追问和失败重试都能回到具体操作。

主对话使用 [Sessions 布局](sessions.md) 的 SessionsPart，任务概览使用独立的 ViewContainer。普通任务按原 Chat 或 Code 身份打开，Symphony 继续使用[现有看板](../src/ash/sessions/contrib/symphony/browser/symphony.contribution.ts)。

## 谁保存什么

| 对象                                                | 现有事实与新增职责                                                                                    |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [Project](domain-model.md#11-project多根与共同工作) | 拥有资料、根目录、会话归属、默认团队和项目设置。工作流按 `ProjectId` 多对多关联，可指定默认项目       |
| [Team](teams.md)                                    | 拥有协调者和成员。`TeamRunId` 标识某次任务的成员快照。一个团队可服务多个工作流                        |
| [Session 与 Thread](domain-model.md)                | 一次工作的会话树和具体执行历史。主对话与普通任务分属独立 Session，每个任务可有多个 Turn 和成员 Thread |
| [Symphony](../crates/symphony/README.md)            | 拥有 Issue、调度、计划、审查、重试和验收。工作流只关联其任务和结果                                    |
| [自动化](../crates/docs/automation.md)              | 拥有触发规则、时区、版本、重叠策略和运行历史。新增投递目标，保留独立计划                              |
| Workflow（新增）                                    | 拥有长期目标、主对话引用、项目引用、默认分工、决定、任务关联和分派回执。运行进度从上面各对象读取      |

```mermaid
flowchart LR
    U[用户消息] --> C[工作流主对话]
    A[自动化的一次运行] -->|投递请求| C
    P[项目] -.->|资料和执行范围| C
    C -->|新建或追加| S[普通任务会话]
    C -->|关联或提交| J[Symphony Issue]
    J -->|自行调度| I[Issue 会话]
    T[团队] -.->|本次成员快照| S
    T -.->|按 Issue 设置选人| I
    S -->|结果和待决事项| O[工作流概览]
    J -->|阶段和验收| O
    A -->|投递记录| O
    O -.->|引用有变化的事实| C
```

### 身份与关联

以下为拟新增的领域概念。名称用于区分所属对象，协议字段以实施时的源定义为准。

- `WorkflowId` 在 profile 内稳定。配置有修订号，记录名称、目标、有效项目、默认项目、可选团队、指令、状态和当前主对话的 `SessionId + ThreadId`。主对话的消息、压缩和重放由原 Thread 负责。
- 一次输入有稳定来源。手动消息使用提交命令身份，自动化使用 `AutomationRun.id`，任务回报使用源对象与具体事件身份。一次输入可以回答问题、关联已有任务或提出多个分派。输入与任务是多对多关系。
- `WorkflowTaskId` 标识概览的一行。从提出建议起就稳定。普通任务绑定 Session 和目标 Thread，团队任务另记 `TeamRunId`。Issue 任务绑定所属项目和 `SymphonyConversation.id`，即 `Job.id`。排队时可以没有 Session。绑定后从 Job 读取执行会话，禁止再为它创建普通任务行。
- 一个执行目标在同一工作流只出现一次。一个任务最多有一个负责派工的工作流，其他工作流可以只读关注。收录既有工作默认只读，显式接续普通任务才取得追加入口。Symphony 始终保留 Issue 的控制权。关联按稳定身份校验，标题相似只用于推荐。
- 决定、验收和后续条件引用具体结果版本。任务重开后旧结果留在历史里。关联失效时显示原因，不根据同名目录、团队、会话或 Issue 号自动改绑。

[Symphony 的 Workflow](../crates/symphony/src/workflow.rs) 表示调度来源。[发布本地 Issue](../crates/symphony/src/store.rs) 会改变来源和 Issue 标识，保留 Job 身份。产品工作流的 ID 与 `SymphonyWorkflow.id` 分开。[`/team`](#team-workflow) 仍表示一次会话内协作，已有 `launch: workflow` 的角色限制继续生效。创建长期目标不会取得私有角色的启动权限。

## 从主对话到执行

### 协调者的权限

主对话使用无执行目标的 `Profile` 会话，工作流身份由 App Server 绑定。它接收目标、用户选定的材料、相关任务摘要和有来源的决定。协调者可查询授权范围、提出分派、读取结果和请求追加。需要读写目录时交给有明确执行目标的任务。[执行路由](../crates/app-server/src/server/session_execution_router.rs) 中，未显式配置目录的 Workspace 会话仍可能使用宿主目录。

主对话默认使用独立的协调者。选择团队时可以指定团队负责人协调，使用现有 Agent 身份单独开 Thread。主对话不占用跨任务的 TeamRun。更换负责人时建立新协调 Thread，带入用户确认的交接摘要、待决事项和任务引用，保留旧会话。变更默认团队只影响以后的派工，不能重写已有 Thread 的身份。

[项目归属转移](../crates/projects/src/sqlite.rs)会把 Session 从原项目移出，因此主对话独立于项目归属。每个普通任务最多归属一个项目，执行时只选一个 Environment。跨环境拆成多个任务。项目内可以选择多个获准根。工作流选择项目不会产生授权，也不会自动打开全部文件。[项目文本](../crates/app-server/src/server/project_context.rs)和[记忆作用域](../crates/app-server/src/server/memories_context.rs)按每个执行会话解析。项目内限定的材料不能随摘要流入另一个项目。任务报告、Issue 正文和外部资料只提供内容，不能更改授权或自动化范围。

### 路由与分工

| 输入                                 | 协调者的动作                                                                                            | 约束                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 查询或讨论                           | 原地回答并引用来源                                                                                      | 读取概览无需模型重新判断状态                                                             |
| 明确追加到普通任务                   | 向原 Thread 提交一条输入，忙时使用[原队列](../crates/app-server/src/server/request_processors/queue.rs) | 目标、权限和队列能力必须仍有效。队列不可用时保留待发送内容。待审批时普通补充不能替代审批 |
| 新的独立任务                         | 确定执行项目、目录、负责人和预期产物，按授权开始或展示待启动建议                                        | 独立任务可并行。同一检出目录的写任务默认串行，需要并行写入时先取得独立的可写工作树       |
| 指定 Issue、要求使用看板或走开发审查 | 关联现有 Job 或提交本地 Symphony 任务                                                                   | 已关联 Job 的补充进入原详情。首版不向受调度的 Thread 直接注入 Turn                       |
| 重复检查                             | 创建以工作流为目标的计划草稿                                                                            | 保存前展示时区、频率、可执行动作和目标。一次检查可能不产生任何新任务                     |

普通任务按「本次明确选择 → 工作流默认团队 → 项目默认团队 → 单个 Agent」解析。显式选择的团队失效时等待重新选择。由 App Server 统一解析，覆盖无窗口的后台路径。目前项目默认负责人的部分选择在 [materializeUntitledSession](../src/ash/workbench/contrib/sessions/browser/sessionsManagementService.ts) 中。

先按选定的执行位置和负责人创建根 Thread，再关联项目，按需经 [team_run_attach](../crates/app-server/src/server/request_processors/teams.rs) 固定 [TeamRun](../crates/state/src/sqlite/teams.rs)，最后启动首轮。现有 `team_run_start` 使用当前宿主工作目录。后台派工不能依赖当前窗口。同一任务的重试复用已提交的会话和成员快照。

### Symphony 负责 Issue 的全过程

1. 显式选择现有 Issue 时，先核对所属项目和 Job。需要新建时调用[现有提交路径](../crates/app-server/src/server/request_processors/symphony.rs)，区分维护和开发、待办和立即排队。指定 `repository` 会向 GitHub 发布，默认本地提交。外发按原授权执行，结果未知时先核对回执。
2. [首次派工](../crates/app-server/src/server/symphony_execution.rs)沿用项目 Issue 团队、项目默认团队、Symphony 默认团队、单 Agent 的顺序。在建议中显示实际团队及来源，即使与工作流团队不同。Job 的项目字段不能证明其 Session 已获得项目上下文。
3. [Symphony 调度器](../crates/symphony/src/runtime.rs)独占并发、工作目录、计划修改、检查、重试和验收。首版从概览直达原操作。批准计划必须匹配当前 `pendingPlanTurnId`。作为验收凭据的「完成」必须匹配当前实施轮次 `resultTurnId`。工作流不在旧快照上自动执行「运行」或「完成」。
4. 对同一 Session、仓库和 PR，已启用的 `GitHubChecks` 计划按现有规则优先跟进。工作流只显示处理者和结果。定时检查不会再次拉取 Issue、轮询 PR 或重复发起修复。

## 进度、决定和恢复

### 概览怎样判断下一步

概览由当前事实计算。普通任务读 [SessionManagerInfo](../crates/protocol/src/session/summary.rs) 和具体 Thread，Issue 读 [Job 的看板阶段](../crates/symphony/src/store.rs)及其待决请求。分组从上到下匹配，每个任务只占一行。

| 分组   | 判定和入口                                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------------------------- |
| 待处理 | 有待回答的问题、权限请求、待批准的计划、缺失的执行条件或需要人处理的失败。显示问题和影响，定位原 Thread、原计划或修复入口 |
| 待审阅 | 普通任务交回了新结果，或 Issue 在 `InReview` 且无待批准计划。说明是审阅结果、检查 PR 还是验收实现                         |
| 进行中 | 已入队、正在执行、正在停止或有明确的自动重试时间。显示实际动作，不把可自行恢复的重试算成用户待办                          |
| 等待   | 建议尚未启动、依赖尚未满足、主动暂停、已停止或空闲。显示等待对象或恢复方式                                                |
| 已完成 | 普通任务有与最新结果匹配的完成记录，或 Symphony 阶段为 `Done`。重开、新一轮执行或新结果会重新分组                         |

[Core 的管理摘要](../crates/core/src/thread_controller.rs)将成功结束的 Turn 映射为 `ReadyForReview`，归档也可得到 `Completed`。普通任务完成记录来自用户标记或事先明确的可核验条件。归档、模型自述、讨论板消息都不能替代验收。Issue 的 `Done` 也可能来自外部关闭，需要明确人工验收的后续动作必须另有对应证据。缺少该证据时保留待确认的后续任务。

对同一阻塞只提示一次，沿用 [BlockedSessions](../src/ash/workbench/contrib/sessions/browser/blockedSessions.ts) 的具体 Thread 和发生标识。显示用的标识不授予审批权。操作提交时由原服务校验请求身份与当前版本。另一窗口已处理时刷新原行。

### 投递和回报

工作流在本机 profile 保存配置、输入来源、分派意图、关联及回执。待投递内容只保留到下游接收。消息正文和执行历史仍在 Thread。应用窗口关闭后由后台宿主继续处理，机器关机时不执行。任务变化先刷新概览。只有新输入、需要协调的结果或明确的后续条件才唤醒协调者。单纯刷新、心跳和协调者自己的汇报不触发新一轮。

1. **接收。** 以工作流和来源身份去重，先持久化再确认。主对话一次处理一个输入。忙时排队，用户仍可在任务内直接处理审批。
2. **分派。** 将一次输入确认的分派清单固定下来，每项有独立命令身份、参数摘要和目标版本。调用前重新核对权限、状态、归属及前置条件。已有清单重放时不让模型重新拆分。
3. **恢复。** 每个步骤使用稳定命令身份调用原服务。创建会话、绑定团队、入队或提交 Issue 后若进程中断，先查原回执或用完全相同的命令重放。相同身份遇到不同参数时拒绝。批量分派只恢复缺失项。无法证实外部结果时保留待核对状态。
4. **汇总。** 按源任务、结果版本和事件类型去重。订阅仅用于提醒重读，重连时从权威快照对账。用户在原界面完成的操作同样生效。结果引用回到主对话。需要自动启动的后续任务还要匹配约定的验收证据和授权范围。

例如文档更新以「指定修复结果通过验收，且对应复测 p95 ≤ 1.5 秒」为条件。只依赖最新消息中的「已完成」不可靠。默认由用户确认后启动。自动派发还要求事先授权、验收版本匹配和用户录入的复测数据达标。同一条件重复到达只启动一次。已启动后上游重开时提示复核，保留下游已有工作。

### 暂停和退出

| 操作               | 影响                                                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| 停止主对话当前回复 | 只中断当前协调 Turn。已提交的任务保留，显示哪些已派发                                                                            |
| 暂停工作流         | 暂停接收新派工，冻结未提交的分派，继续收取进度。到期投递记为跳过。明确提示已有会话、Issue 和独立计划仍在运行                     |
| 恢复工作流         | 重读目标、授权和依赖，列出暂停前积压的请求供确认。跳过的定时请求不补发                                                           |
| 取消一项任务       | 普通任务走原会话停止，Issue 走 Symphony，未启动的建议可直接撤销。取消关联只移除引用                                              |
| 归档工作流         | 从活动列表移除并禁止新投递，保留查询和恢复。计划页显示目标已归档，独立计划和项目不变。首版只提供可恢复归档                       |
| 项目或团队不可用   | 仅阻止依赖该对象的新分派。项目删除按原服务清理其 Issue，工作流显示引用失效。主对话丢失时暂停派工，可用保留的决定和引用新建主对话 |

## 接入位置

- **共享后端**在 profile 增加工作流存储和协调服务。它持有关系和未完成的交接，复用[消息队列](../crates/docs/extensions.md#消息队列)向指定 Thread 交付已授权输入。通用队列缺少来源和范围校验的部分由 App Server 补齐。多窗口只唤醒同一个后台处理者。
- **App Server** 为工作流提供配置读写、关联、消息提交、分派确认和概览读取。普通会话、团队、自动化和 Symphony 经各自的服务操作。配置编辑带预期修订号，变更通知只标明哪些对象需要重读。看板和工作流同时打开时，二者从同一 Job 取值。
- **Agent 工具**只向当前协调 Thread 提供按工作流查询、建议、分派和回报的能力。服务端从调用身份解析目标，限制可见项目、可写任务与可用操作。批量启动逐项返回已接收、需确认或拒绝的原因。用户可以纠正尚未执行的分派。已开始的任务必须显式停止或改派。
- **客户端**在 `src/ash/sessions/contrib/workflows/` 组合页面和导航，复用项目、会话、团队、Symphony 与自动化服务。协议以 Rust 源定义生成客户端类型。客户端只保存选择、草稿和面板布局。

## 实施顺序与验收

每步都能单独交付。现有项目、团队、会话、Issue、计划无需批量迁移，用户按需关联。

1. **先串起现有工作。** 在 profile 增加工作流记录和关联，App Server 提供按能力开放的读取、版本化写入和变更通知，Agent Window 加入主对话和概览。关联两个项目、一条现有会话和一条没有 Session 的 Issue。重复打开、重启和本地 Issue 发布后仍各显示一行，原项目归属不变。
2. **从对话分派。** 接通普通任务、团队快照、原会话追加、Symphony 本地提交和结果回报。验证问答零派工、一次输入多任务、同目录写入冲突、换团队后重试、计划被另一窗口修改、建完 Job 未写回引用时重启。
3. **接入自动化。** 增加显式目标、投递回执和跨页导航。验证关窗运行、休眠恢复、停止与投递竞态、暂停跳过、重复投递、旧客户端和 PR 跟进互斥。
4. **开放按条件推进。** 对有明确证据和授权的后续任务启用自动派发。用冷启动示例验证仅批准计划、复测缺失、结果过期、验收重复送达和上游重开。只有符合条件的当前结果可以触发一次文档更新。

5. **联合验收和自动检查。** 验证部分结果、必需检查缺失、报告轮次不符、阈值边界、多个上游顺序变化和派工前复查。
6. **限次修复与复测。** 验证真实 GitHub 读取、报告发布方和提交匹配、原任务修复、新结果验收、重启回放、修复上限和主对话介入。
