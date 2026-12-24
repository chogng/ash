# Diagnostics

- 有界诊断快照、构建身份、固定活动分类、结果和耗时；不读取聊天、文件、环境变量或凭据。
- 通过 `diagnostics/read` 读取快照；本 crate 不上传数据。
- `responses` 保留最近 64 次模型相关调用的诊断证据，首次失败与认证恢复后的结果分别保存；字段与边界见 [response-debug-context](../response-debug-context/README.md)。
- 验证：`just test ash-diagnostics`。

诊断快照接收产品宿主提供的 `BuildInfo`；诊断库不读取 Git，也不持有编译提交号。

生产业务指标由 `Metrics` 的 OpenTelemetry SDK 聚合，与诊断服务共享实例生命周期。
MCP、Skill 和 Guardian 通过宿主注入相同 meter；目录、连接和模型重建不会清空读数。
`DiagnosticSnapshot.metrics` 是累计快照，counter 的 count/total 为累计值，histogram 的 count/total 为采样数和总和，kind 区分两种聚合；distribution 保留直方图的分桶及最小/最大值。
动态标签仅含选定的业务元数据，统一清洗为最多 256 字节 ASCII；每个 instrument 最多 128 组标签，超出后累计到 SDK overflow 时间序列。
`diagnostics/read` 和用户审阅的反馈快照均包含这些指标；不自动上传。Windows 沙箱服务使用独立 meter，通过已有认证管道的 `metrics` 请求读取。

## Turn 耗时

App Server 通过 `ash-turn-milestones` 从 Core 首次接收编码或审查 Turn 时开始计时。以下直方图各轮最多采样一次，单位为毫秒，不带标签。

- `ash.turn.first_assistant_text_ms` 记录首段可见、非空白的助手文本。流式回复以过滤隐藏标记后的增量发布为准，只有完整回复时以消息提交为准。单次模型调用的 `firstTextUs` 仍只统计原始正文增量。
- `ash.turn.first_direct_tool_start_ms` 记录首次直接调用工具服务的耗时，包含派发前的审批等待。工具参数增量和 Code Mode 嵌套调用不触发采样。

模型重试和同进程审批恢复沿用原来的计时起点。进程重启后恢复的 Turn 不补记耗时。

## Turn 关键路径

Core 为每个新接收的 Turn 建立单调时钟。首次助手文本、首次直接工具派发和整轮结束分别冻结一份从同一起点到当前时刻的快照，标签 `checkpoint` 依次为 `first_assistant_text`、`first_direct_tool_start` 和 `terminal`。前两个时点只适用于编码和审查 Turn。整轮统计覆盖所有 Turn 类型，按 `turn_kind` 和 `outcome`（`ok`、`failed`、`cancelled`）区分。指标中没有会话 ID、正文、工具名或参数。

| 指标                                                                                  | 含义                                                                                                                           |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ash.turn.critical_path.capture`                                                      | 每轮结束计数一次。`capture_status=complete` 表示有完整计时区间。`missing_start` 表示进程恢复后缺少原始起点，只计次数。         |
| `ash.turn.critical_path.duration_ms`                                                  | 到该时点的总耗时。                                                                                                             |
| `ash.turn.critical_path.component_ms`                                                 | 用 `component` 区分互斥的耗时分项，包含零值。                                                                                  |
| `ash.turn.critical_path.inference_ms`                                                 | 模型采样与上下文压缩合计，不能再与分项相加。                                                                                   |
| `ash.turn.critical_path.sampling_requests`、`ash.turn.critical_path.sampling_retries` | 仅在整轮结束时累计所选路径上的主模型请求数和其中的重试数。失败的尝试也计入，工具返回后的下一步和用户引导后的重新规划是新请求。 |

`ash.turn.critical_path.auto_review_overhead_ms` 是 `auto_review` 的子项，统计扣除模型实际执行后的时间，包含排队、限流等待和重试退避。并发执行的重叠时间只扣除一次。缺少执行边界时省略该指标。此项不再计入总耗时。

`sampling` 统计 Core 等待主模型调用的时间，包含流式处理。`compaction` 统计上下文压缩，`auto_review` 统计自动审批调用。`user_wait` 从交互请求提交到响应或取消提交，覆盖审批、权限、用户输入和结果确认。`tool_selection` 统计调度器读取会话、检查连续失败、选择待执行调用及准备执行快照的时间。`tools` 包含直接调用从策略检查到调度返回的时间，以及动态工具等待客户端返回的时间。自动审批和人工等待分别计入对应分项，重叠时优先计入人工等待。每个直接调用由 Tokio 任务派发，异步等待执行锁。相邻且支持并行的调用独立检查权限并登记执行，结果按模型调用顺序收集。等待前序结果时，关键路径继承解除等待的分支。其余时间归入 `overhead`，包括排队、重试退避和本地处理。各分项在取整前合计等于总耗时，毫秒读数分别向下取整。客户端计时无法区分提供方内部的排队和生成时间。

Code Mode 并行工具共享分叉前的时间。汇合时保留最后解除阻塞的分支，运行中的轮询超时不会合并后台任务。工具内部等待用户或自动审批时，对应时间从工具执行中扣除。
