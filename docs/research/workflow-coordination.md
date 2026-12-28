# Workflow coordination references

See [workflow execution](../workflows.md) for the Ash contract. The
[Delta study](delta.md) examines how a review thread can keep discussion
and changes together across handoffs.

[Claude Projects 官方说明](https://code.claude.com/docs/en/claude-projects)展示了持续对话、任务分流和集中处理待决事项。Ash 保留独立项目、团队和本机调度边界，尤其是暂停范围与 Claude 的云端线程不同。

本次静态核对使用 macOS Claude Desktop 20.3155.1 的 `ion-dist.asar`。可按 `assets/v1/` 下的模块定位以下行为。客户端代码能说明界面如何读取和组合事实，无法确认云端拆分算法、调度事务或存储结构。

| 客户端代码                                     | 观察到的行为                                                 | 对 Ash 的启发                |
| ---------------------------------------------- | ------------------------------------------------------------ | ---------------------------- |
| `cefd2d05f` 的 `sn`、`nV`、`wj`                | 项目携带协调会话引用，计划可以通过项目、Agent 或持久会话关联 | 显式保存主对话和投递目标     |
| `caa0fadae` 的 `r3`、`c017fa47e` 的 `M9`、`xa` | 线程根、绑定会话列表和待决项分别处理                         | 任务可先出现，执行会话后绑定 |
| `cee10d3c9` 的 `gK`、`_Y`                      | 由执行、阻塞、审查、解决等事实计算显示分组                   | 概览读取现有状态             |
| `c6444bd9b` 的 `JD`、`td`                      | 计划暂挂、最近运行和关联会话分别参与展示                     | 投递结果和执行结果分开呈现   |

第四阶段沿用上述客户端的状态区分。`c017fa47e` 单独读取待决定项和绑定会话，`caa0fadae` 分别记录决定的答复关联、解决时间、账户和会话。Ash 的验收指纹、用户授权和派工去重由本地存储与执行服务实现。

第五阶段还核对了本机 `shared-1-ocX01mgy.js` 的 `av` 与 `merge_verdict_head_sha`，以及 `c44e31986` 的 `ci_rollup_state` 和 `review_decision`。客户端区分 CI 等待、失败和通过，单独展示审阅决定，并核对判定所对应的提交。联合条件、报告格式和授权范围由 Ash 定义。

第六阶段重点复核 `c44e31986` 中 `checks_stewarded`、`approval_check_failed` 和 `ci_rollup_state` 的分支。Claude 客户端会区分正在跟进的检查和等待处理的审批。Ash 据此分开呈现修复、复测和介入。修复次数、超时、报告格式和自动重开范围均为 Ash 的本地设计。

第七阶段复核了同一客户端中 `auto_merge_enabled`、`landing`、`reviewDecision` 和 `merge_verdict_head_sha` 的展示条件。Ash 分开记录检查、批准、合并中和合并回执。制品契约、推送范围、审批要求和压缩合并策略是 Ash 的实现选择。

第八阶段再次核对 `c44e31986` 的 `changes_requested` 和 `approval_check_failed`，以及 `shared-1-ocX01mgy.js` 按 `merge_verdict_head_sha` 丢弃过期合并判定的逻辑。Ash 将评审决定、合并状态和 CI 分开记录。基线祖先校验、修复预算和实测制品由 Ash 实现。

第九阶段复核了 Claude 客户端对修改请求、批准不足和过期合并判定的区分。客户端代码未说明服务端如何请求复审。收件人、等待时间、授权和防重规则由 Ash 定义。

静态核对范围为表中五个打包模块。未运行 Claude 服务端或验证其内部实现。

Claude Code 2.1.332 本机包也能看到负责人协调、子智能体回报和脚本编排各自的提示。公开文档进一步区分了三种执行范围。

- [Projects](https://code.claude.com/docs/en/claude-projects#how-projects-relate-to-other-claude-code-features) 的任务线程是独立会话，可以再使用子智能体并向项目主对话汇报。对应 Ash 的工作流及其关联任务。
- [Agent Teams](https://code.claude.com/docs/en/agent-teams#architecture) 的负责人为一项工作组织队友会话。队友可互发消息，具备任务工具时可以共享任务清单。负责人正常退出会清理团队运行配置。可复用的角色定义与当次运行分开。Ash 持久 Team 的职责更接近角色组合，一次 TeamRun 才对应这次协作。
- [Dynamic Workflows](https://code.claude.com/docs/en/workflows) 把分支、循环和结果归并写在可重跑的脚本中，适合大批量任务。它可以作为未来单项任务的执行方式。当前没有证据表明 Claude Projects 为每个目标常驻一个 CLI Agent Team。
