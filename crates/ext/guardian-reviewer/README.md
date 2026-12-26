# guardian-reviewer

- 定义版本化审核提示、响应 schema、大小限制与结果绑定。
- 通过隔离模型生成建议，拒绝权限扩大和无效响应。
- 管理审核并发、异步任务、期限、取消和暂时性失败重试。
- 不执行被审核的动作、不签发授权、不改变沙箱策略。

共享证据、风险等级、审核建议和绑定结果直接来自 [`protocol/guardian.rs`](../../protocol/src/guardian.rs)。
`src/model_contract.rs` 保存本审核器的版本化提示与严格模型响应格式，并将响应转换成共享建议。
能力范围校验调用 `action-policy::validate_recommendation`；策略引擎在作出授权决定时再次校验。
当前模型契约版本为 `review-protocol-6`。OpenAI 的 `codex-auto-review` 使用
`review-protocol-6-concise`，只要求理由尽量简短。两者使用相同的证据要求、响应格式和校验。

`ReviewerPool` 默认允许四个并发审核，排队、退避和模型调用共用 90 秒期限。暂时性服务失败和限流最多触发两次重试。同一池的任务共享限流冷却时间。

`ReviewModel` 必须观察取消并限制响应。原生异步实现通过 `complete_async` 返回可取消的 Future。同步模型在 Tokio 阻塞线程上执行，取消后保留并发名额直到调用退出。模型执行计时只记录实际调用，排队和退避计入审核开销。

`LlmActionClassifier` 对输入 JSON、审核提示和响应 schema 的内容总和限制为 64 KiB、估算 16K token（UTF-8 字节数除以三并向上取整），响应限制为 16 KiB。请求预算由 `guardian-context` 移除较早的可选观察，保留完整用户指令、回答、委托与已准备动作；必要内容超限时拒绝调用模型。评估样本和端到端权限契约位于 `evals/` 与 `tests/eval_contract.rs`。

系统职责、接口和配置见 [Agent 扩展](../../docs/extensions.md)。
