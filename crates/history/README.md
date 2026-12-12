# `ash-history`

- 定义持久化 `ThreadEvent` 的稳定 envelope、event identity、时间戳、schema version 与 command receipt；不负责 I/O、事务或恢复。
- Thread event stream 是对话事实源；`session_id` 保存在 Thread 根事件中，用于聚合会话树，不存在独立 Session envelope。
- Store 校验与追加属于 `ash-thread-store`，SQLite 映射属于 `ash-state`，reducer 与恢复属于 `ash-core`。
- 定义带摘要校验的不可变原事件前缀；嵌套引用保持原 Thread、sequence 与 event identity。

Schema 42 要求轮次、启动命令和接受事件显式记录对应的轮次类型。Shell、工具和手动压缩的接受事件分别使用 `shell`、`tool` 和 `contextCompaction`。缺少 `kind` 或类型与启动命令不符的记录无法重放。

Schema 39 通过 `instructions.taskCommand` 记录任务命令，普通消息使用默认执行。冻结的任务提示词使用 `taskInstructions` 和 `taskCommands`。

Thread 标题变更保留自动和手动来源，已有手动命名会拒绝迟到的自动命名。用户文本输入的时间参照保存在 envelope 的可选 `timeContext` 中，模型请求的当前时间快照进入调用记录。恢复旧记录时保留原有时间参照。语义和恢复规则见 [Agent 时间与等待](../docs/agent-wait.md)。
