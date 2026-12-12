# workflows

`/team <任务>` 在当前会话启动一次协作。协调员可以委托实施和审查角色，所有成员都在同一棵 Agent 树中。角色定义见 [Agents](../../../docs/agents.md)。

- `/team status` 读取进度或最终报告，不调用模型。
- `/team resume` 恢复当前委托。执行失败或未返回报告时，重新发起委托，可在命令后补充说明。
- `/team cancel` 取消当前任务及其子委托。
- 单独输入 `/team` 时恢复已有任务。没有任务时，使用最近一条非命令用户消息作为任务。

命令提交中断后按原命令身份恢复。持久状态使用 profile 数据库；临时会话使用内存，删除 Session 时清理。

- 讨论使用 `agent-message-board`；模型执行、权限和 Thread 日志由 Core 负责。
- `parallel` domain aggregate 保存并发开发运行的任务范围、依赖、Worker attempt、快照引用、review/check 历史和接受记录；Store 提供 revision CAS 与命令回执。
- App Server 的目录绑定读取持久化 intent，以冻结的 Git tree 创建子工作树；缺少 intent 的并发委派会被拒绝。`/team develop` 在专用运行流程接通前返回错误；Worker 调度、真实 check runner 和 SCM landing 仍未接入。

验证：`just check ash-workflows`、`just test ash-workflows`、`just rust-warnings ash-workflows`。
