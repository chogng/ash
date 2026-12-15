# `ash-prompts`

`ash-prompts` 隔离共享提示词资产与渲染依赖，供根 Agent、子 Agent 和共享流程使用。

- `AGENT_INSTRUCTIONS`：[`base_prompt.md`](templates/agent/base_prompt.md)，未登记模型的默认基础提示词。
- 窗口提示词按发送窗口选择 [IDE](templates/surfaces/ide.md) 或 [Agents Window](templates/surfaces/agents-window.md)，随当前 Turn 保存。
- `permissions_instructions`：工具授权说明与当前 Turn 的三种批准模式。
- `COMPACTION_PROMPT`、`checkpoint_prompt`：生成摘要，以及压缩后的续接说明和来源边界。
- `HANDOFF_PROMPT`：当前模型在切换窗口前保存目标、纠正、已完成行动、证据和下一步；执行与持久化规则见[上下文压缩](../../docs/core-context.md#两种自动压缩方式)。
- `review_target_prompt`：明确本次审查目标；审查职责与输出规则归 [reviewer 角色](../agent-roles/assets/reviewer.md)。
- `review_exit_prompt`、`TURN_INTERRUPTED_PROMPT`：审查完成、中断、失败及普通 Turn 中断后的续接说明。
- `PromptArtifact`、`RenderedPrompt`：正文、来源、版本与渲染结果；摘要大小接口供 Core 使用相同编码计算预算。

Core 按实际运行状态选择模板、分配上下文预算并组装请求。角色正文归 `agent-roles`，模型条目通过 `model_messages` 声明[模型提示词](../model-provider-info/README.md#模型提示词)，由 `models-manager` 选择并冻结；本 crate 不读取配置、访问 Git、判断授权或调用模型。

共同核心、TUI 界面说明和任务流程的草案保存在 [drafts/](drafts/)。各份正文的设计理由见[提示词设计依据](docs/prompt-design.md)。

权限说明按 Turn 已保存的 `approval_mode` 选择。Ash 的沙箱和授权按每次工具调用判定，因此使用自身的动作授权模板。不会注入 Codex 的 `sandbox_permissions`、`prefix_rule` 等参数，也不会把批准旁路说明为全盘访问。

审查结果继续保留在原 Assistant 消息中；结束模板只说明实际状态。摘要正文与 ID 做标记转义，来源摘要保持可追溯；Core 在接受压缩结果和规划后续请求时计入编码后的正文、续接说明和包装开销。

指令组合、调用位置和维护规则见 [Agent 指令组合](docs/agent-instructions.md)。历史测量与原始样本见 [benchmark 记录](benchmarks/agent-instructions-2026-09-09.md)。

验证：`just test ash-prompts`、`just check ash-prompts`；真实上下文组装与恢复由 `just test ash-core` 覆盖。编译资源由 `BUILD.bazel` 的 `templates/**` 清单维护。
