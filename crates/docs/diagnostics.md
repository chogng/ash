# 运行诊断与反馈

`diagnostics/read` 返回当前后端的[诊断快照](../diagnostics/src/lib.rs)。它包含宿主提供的构建身份、
最近 256 条调用记录、累计指标和最近 64 次模型相关请求的响应证据。
快照不采集聊天正文、文件、环境变量或凭据。单独的[使用计数](../analytics/src/lib.rs)只统计固定事件，
默认关闭，关闭时清空。进程内存增长的排查见[内存诊断](../memory-diagnostics/README.md)。

## 调用记录与业务指标

[OpenTelemetry](../otel/src/lib.rs) 记录 RPC、模型和 HTTP 调用的类别、结果与耗时。
可取消的模型工作线程和 Core 队列逐任务传递父上下文，只在同步作用域附着上下文。
`TelemetrySpan::finish` 记录结果，提前退出按失败处理。默认只导出到本机，
实时查看可接入[本地 Trace 查看器](../otel-trace-websocket/README.md)。

MCP、Skill 和 Guardian 共用后端的 `SdkMeterProvider`。目录、连接或模型重建不清空读数。
计数器累计次数和总值，直方图另保留分桶和极值。Guardian 还记录供应商返回的 token 用量和流式首 token 耗时。
动态标签只允许指定的业务元数据，清洗为最多 256 字节的 ASCII，排除参数、错误正文、路径和凭据。
每项指标最多保留 128 组标签，超出部分合并到 overflow。Windows 沙箱服务有独立的指标实例，
通过认证管道的 `metrics` 请求读取。

## 响应证据与反馈

[响应诊断](../response-debug-context/src/lib.rs) 在 HTTP 或 SSE 操作返回、错误转换前采集请求 ID、边缘链路 ID
和认证错误码。拒绝重复、过长或含非标识符文本的值。只记录认证头名称，不能据此断言服务端已收到请求。
范围包括模型生成、兼容目录、连接探测和远端输入计数，排除 WebSocket 握手和 OAuth 令牌端点。

`attempts` 统计调用方提交的操作，包含认证恢复后的调用，不逐次展开底层重试。
恢复只更新 `latest`，保留 `firstFailure` 和 `firstUnauthorized`。
`credentialsRecovered` 表示已取得可重试凭据，最终结果看 `outcome`。

[反馈服务](../feedback/src/lib.rs) 在 `feedback/prepare` 时刷新遥测并冻结快照，摘要同时绑定内容和 HTTPS 地址。
每个包有效 15 分钟，最多保留 16 份。仅在用户审阅确认后上传，失败不自动重试，连接关闭释放未提交的包。
使用 `just test ash-app-server local_provider_diagnostics_reach_the_reviewed_feedback_bundle` 检查响应证据和反馈包是否一致。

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
