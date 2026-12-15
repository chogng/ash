---
name: model-updates
description: 核对供应商官方更新并维护 Ash 模型目录。用于新增、升级或退役型号，同步 API 与订阅模型，更新上下文、模态、工具、推理档位、加速或价格，以及排查选择器与实际请求的差异。
---

# 更新 Ash 模型

按供应商、准确模型 ID 和连接对比。只要求检查时报告差异，要求更新时继续修改和验证。

从仓库根目录运行 `python3 .agents/skills/model-updates/scripts/inventory.py`。可在命令后加 `openai anthropic` 等供应商 ID。输出保留文件内顺序和没有推理档位的型号。提示词列只显示引用名，内联正文留空。完整能力、说明和参数见[模型 JSON](../../../crates/model-provider-info/models/)。

## 按供应商查官方资料

从目标供应商的型号页和更新记录找变化，再查 Ash 所选端点的请求参考。记录核对日期、最终页面链接和适用范围。检查跳转后的型号和协议，尤其是迁移指南。旧页缺失或只列部分兼容值时保留已有声明，标出待确认项。本地 Ollama 查[已安装列表](https://docs.ollama.com/api/tags)。自定义网关以该连接的声明和实测为准。

### OpenAI（`openai`）

[型号](https://developers.openai.com/api/docs/models) · [更新](https://developers.openai.com/api/docs/changelog) · [退役](https://developers.openai.com/api/docs/deprecations) · [模型列表](https://developers.openai.com/api/reference/resources/models/methods/list) · [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) · [推理](https://developers.openai.com/api/docs/guides/reasoning) · [Persistent](https://developers.openai.com/api/docs/guides/persistent-reasoning) · [Fast](https://developers.openai.com/api/docs/guides/fast-mode) · [Ultra Fast](https://developers.openai.com/api/docs/guides/ultrafast-mode) · [价格](https://developers.openai.com/api/docs/pricing)

分开核对 [Work / Codex Ultra](https://learn.chatgpt.com/docs/models#know-when-to-use-max-or-ultra)、固定 effort 和速度档。以 [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) 为例，Persistent 要分别验证公开 Responses 的期限和 `clock` 工具、订阅编码及 Ultra 覆盖行为。

### Anthropic（`anthropic`）

[型号](https://platform.claude.com/docs/en/models/overview) · [更新](https://platform.claude.com/docs/en/release-notes/overview) · [退役](https://platform.claude.com/docs/en/about-claude/model-deprecations) · [模型列表](https://platform.claude.com/docs/en/api/models/list) · [Messages](https://platform.claude.com/docs/en/api/messages/create) · [Thinking](https://platform.claude.com/docs/en/build-with-claude/thinking) · [Effort](https://platform.claude.com/docs/en/build-with-claude/effort) · [Fast](https://platform.claude.com/docs/en/build-with-claude/fast-mode) · [Priority](https://platform.claude.com/docs/en/api/service-tiers) · [价格](https://platform.claude.com/docs/en/about-claude/pricing)

区分思考预算、自适应思考和 [Claude Code 预设](https://code.claude.com/docs/en/model-config#adjust-effort-level)附带的[工作流](https://code.claude.com/docs/en/workflows#let-claude-decide-with-ultracode)。分别查 `speed` 的 beta 头和 `service_tier` 的容量承诺。

### Google（`google`）

[型号](https://ai.google.dev/gemini-api/docs/models) · [更新](https://ai.google.dev/gemini-api/docs/changelog) · [退役](https://ai.google.dev/gemini-api/docs/deprecations) · [模型列表](https://ai.google.dev/api/models) · [兼容接口](https://ai.google.dev/gemini-api/docs/openai) · [GenerateContent](https://ai.google.dev/api/generate-content) · [思考](https://ai.google.dev/gemini-api/docs/thinking) · [Priority](https://ai.google.dev/gemini-api/docs/generate-content/priority-inference) · [价格](https://ai.google.dev/gemini-api/docs/pricing)

核实兼容接口如何映射档位或 `thinkingBudget`。`minimal` 未必关闭思考。托管型号如 [3.8 Flash](https://docs.cloud.google.com/gemini/platform/models/gemini/3-8-flash)、[3.7 Flash](https://docs.cloud.google.com/gemini/platform/models/gemini/3-7-flash) 单独核对。

### xAI（`xai`）

[型号与价格](https://docs.x.ai/developers/models) · [更新](https://docs.x.ai/developers/release-notes) · [模型列表](https://docs.x.ai/developers/rest-api-reference/inference/models) · [Responses](https://docs.x.ai/developers/rest-api-reference/inference/responses) · [推理](https://docs.x.ai/developers/model-capabilities/text/reasoning) · [Priority](https://docs.x.ai/developers/advanced-api-usage/priority-processing)

逐型号查 `xhigh` 和关闭思考的支持范围。SuperGrok 代理另查当前连接。

### Kimi（`kimi`）

[型号](https://platform.kimi.ai/docs/models) · [更新](https://platform.kimi.ai/blog/posts/changelog) · [参数表](https://platform.kimi.ai/docs/api/models-overview) · [Chat](https://platform.kimi.ai/docs/api/chat) · [思考历史](https://platform.kimi.ai/docs/guide/use-thinking-models) · [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code/models.html) · [美元](https://platform.kimi.ai/docs/pricing/chat) · [人民币](https://platform.kimi.com/docs/pricing/chat)

对照[选型说明](https://www.kimi.ai/help/kimi-api/api-model-selection)区分常开、可关闭与离散档位。核对 Code 高速型号的上游 ID，分别检查 Desktop 和 CLI 的发现结果。

### DeepSeek（`deepseek`）

[模型列表](https://api-docs.deepseek.com/api/list-models) · [更新](https://api-docs.deepseek.com/updates/) · [Chat](https://api-docs.deepseek.com/api/create-chat-completion) · [Responses](https://api-docs.deepseek.com/guides/responses_api/) · [思考](https://api-docs.deepseek.com/guides/thinking_mode/) · [美元](https://api-docs.deepseek.com/quick_start/pricing/) · [人民币](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)

核对别名指向的版本，以及多个兼容值是否对应同一档位。验证关闭思考时 Chat 是否发送 `thinking.type=disabled`，不能从 Responses 的 `none` 推断。

### 智谱 BigModel（`bigmodel`）

[型号](https://docs.bigmodel.cn/cn/guide/start/model-overview) · [GLM-5.3](https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3) · [对话补全](https://docs.bigmodel.cn/api-reference/模型-api/对话补全) · [人民币](https://docs.bigmodel.cn/cn/guide/start/pricing)

国内站与 Z.AI 独立核对。标准 API、Coding Plan 和 Start Plan 分别检查协议、必需的系统指令和思考历史。

### Z.AI（`zai`）

[更新](https://docs.z.ai/release-notes/new-released) · [GLM-5.3](https://docs.z.ai/guides/llm/glm-5.3) · [5.2](https://docs.z.ai/guides/llm/glm-5.2) · [5.1](https://docs.z.ai/guides/llm/glm-5.1) · [迁移](https://docs.z.ai/guides/overview/migrate-to-glm-new) · [Chat](https://docs.z.ai/api-reference/llm/chat-completion) · [思考](https://docs.z.ai/guides/capabilities/thinking-mode) · [美元](https://docs.z.ai/guides/overview/pricing)

按版本页核对各代 GLM 是否允许关闭思考、兼容值对应的深度和历史保留规则。迁移页随新版本更新。

### Meta（`meta`）

[型号](https://dev.meta.ai/docs/models) · [Responses](https://dev.meta.ai/docs/protocols/responses) · [Chat](https://dev.meta.ai/docs/protocols/chat-completions) · [推理](https://dev.meta.ai/docs/reasoning) · [价格](https://dev.meta.ai/docs/pricing-rate-limits)

分别验证省略 effort 和显式 `none`，按所选协议检查工具调用与返回配对。

## 对比并更新

1. **型号与连接** 核实新增、别名、预览、停用公告和确定停用日期。订阅型号以当前连接的模型列表为准，缓存只代表历史观察。对照本机 Codex 时只提取型号和本次所需字段。列表缺失不能证明退役，连接公告由[目录适配器](../../../crates/model-provider/src/catalog/)处理。
2. **静态声明** 按[现有格式](../../../crates/model-provider-info/README.md#统一静态模型清单)编辑对应 JSON，检查展示名、简介、`model_messages`、上下文与输出上限、模态、工具及并行能力。区分厂商容量和 Ash 执行预算，未知能力省略或填 `null`。保留目录顺序，首行变化会影响首次配置的默认模型。新增供应商时检查 [BUNDLED_CATALOGS](../../../crates/model-provider-info/src/model_catalog.rs)。涉及字段设计时用 [model-provider-fields](../model-provider-fields/SKILL.md)。
3. **请求与默认值** 分开记录 API 省略参数时的行为、Ash 默认值、订阅返回值和用户选择。保留档位顺序和说明，检查默认值是否属于固定档位，以及思考开关、预算、摘要与产品预设的互斥条件。从模型选择器追踪到[协议编码器](../../../crates/ash-api/src/endpoint/)，核实服务等级、速度参数或高速型号，以及所需工具、指令、权限和持续执行能力。
4. **计价** 价格变化时按准确 ID、区域、币种、服务等级、输入区间和缓存期限核对[公开价格表](../../../docs/models/ash-host-models.md)。检查是否影响[运行时价目表](../../../crates/model-accounting/rate_cards/)。[订阅权益](../../../docs/models/plans-and-pricing.md)单独核对，不换算或推算缺失价格。

## 按影响验证

- 重新运行清单并对比差异。修改解析契约后运行 `just generate-model-catalog-schema` 重新生成 Schema。模型声明变更运行 `just generate-model-catalog-schema --check`。按 [rust-development](../rust-development/SKILL.md) 验证受影响包。
- 订阅返回完整档位列表时，只回填同档缺失的说明，撤回的档位和无效默认值不能继续生效。检查旧缓存是否丢失新档位，恢复旧型号和已保存选择后按当前连接过滤。App Server、桌面端和 TUI 只提供有效选项，每个预设只有一个入口。
- 请求变更覆盖普通模式、特殊模式、冲突配置和缺少必要能力的连接。核对最终 JSON、请求头和上游型号，区分拒绝、忽略与实际生效。
- 按[端点约束](../../../crates/model-provider-info/docs/model-template.md#112-各接入的已知规则)验证自定义指导、工具往返、多轮与恢复，保留调用顺序、ID、签名和思考历史。流式路径覆盖完成、预算耗尽、工具等待、取消、错误和最终用量。
- 同步受影响的型号说明和[协议对照](../../../crates/model-provider-info/docs/model-template.md)。报告变更、证据、待确认项及测试结果。实连单列连接、型号、版本、日期和脱敏结果，指出未实测的接入。
