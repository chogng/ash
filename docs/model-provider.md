# 模型调用系统

> - 物理位置：`crates/model-provider/`
> - Rust crate：`ash_model_provider`
> - 层次：Provider 运行时与选择层
> - 当前状态：completion runtime 已直接组合 `ash-api` endpoint profile、`ash-client` operation
>   retry/stream framing 与 `ash-http-client` transport；OpenAI Responses、OpenAI-compatible Chat
>   Completions、Anthropic Messages 已使用原生 wire streaming；semantic OpenAI API-key
>   materialization 已有 host-injected `SecretStore` 路径；独立 WebSocket transport 与显式 provider
>   capability 已落地，Responses WebSocket 和公共 Realtime GA 已提供显式 runtime 会话入口
> - Crate 实现与 adapter 调用图：[`crates/model-provider/README.md`](../crates/model-provider/README.md)
> - 声明配置层：[`model-provider-info.md`](../crates/model-provider-info/docs/model-provider-info.md)
> - API 协议层：[`model-api.md`](model-api.md)
> - Operation client：[`model-client.md`](model-client.md)
> - 底层网络：[`ash-http-client` README](../crates/http-client/README.md)
> - WebSocket transport：[握手与消息传输](model-api.md#46-端点归属与-websocket-实现)
> - Secret persistence：[`secrets.md`](secrets.md)
> - Interactive login control plane：[`login.md`](login.md)
> - 订阅接入方式：[`subscriptions.md`](subscriptions.md)
> - 请求字段、消息顺序与提示词校验：[多 provider 核对](../crates/model-provider-info/docs/model-template.md#11-远端请求校验2026-10-06-核对)

## 快速理解

模型调用系统把用户选择的模型变成一次可执行调用：先确定供应商、模型、服务地址和凭据，再把
请求交给协议、重试和网络层。配置在调用开始时冻结，因此一次调用不会在执行途中悄悄换模型或
凭据。

| 常见问题                   | 系统行为                                                                                 | 深入阅读                                        |
| -------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 本次到底使用哪个模型？     | 根据供应商定义、用户选择和本次调用覆盖生成不可变绑定                                     | [一次调用如何形成](#1-一次调用如何形成)         |
| 自定义服务地址会影响什么？ | 只在供应商配置明确允许时生效，不会把一个服务偷偷当成另一个协议                           | [供应商与 API 端点](#5-供应商与-api-端点的联动) |
| 凭据由这里保存吗？         | App Server 接收新 key，本 crate 校验并映射到 `ash-secrets`；订阅登录由各自领域处理       | [供应商凭据](#6-供应商凭据边界)                 |
| 失败后会自动重试吗？       | 只有调用类型明确允许安全重试时才会重试；模型推理默认不能仅凭“没收到输出”重跑             | [重试分工](#8-重试分工)                         |
| 当前已经能做什么？         | 已具备 HTTP completion、embedding/rerank，以及显式 Responses WebSocket／Realtime GA 会话 | [当前实现审计](#3-当前实现审计)                 |

## 1. 一次调用如何形成

```mermaid
flowchart TD
    request["Agent 发起模型调用"] --> select["读取用户选择和调用覆盖"]
    select --> definition["校验供应商定义与模型能力"]
    definition --> identity["解析 direct-provider API key 或云身份"]
    identity --> credential["凭据系统提供本次调用材料"]
    credential --> binding["冻结模型、端点、凭据范围与重试策略"]
    binding --> encode["协议层编码请求"]
    encode --> operation["操作层执行截止时间、重试和流式分帧"]
    operation --> transport["网络层完成 HTTP / WebSocket 传输"]
    transport --> result["返回统一模型结果"]
```

这条流程中，模型调用系统只拥有“选择并冻结本次调用绑定”。协议层解释请求和响应，操作层处理
安全重试与分帧，网络层负责真实连接；任何一层都不能根据 URL 或模型名称重新猜测上层已经作出
的选择。

ChatGPT、Kimi 与 Super Grok 订阅在这里都只是一次模型调用：各自的 OAuth owner 提供已刷新的请求目标，模型调用系统完成协议适配，Ash Core 继续拥有上下文、工具、批准和循环控制。BigModel 与 Z.AI Coding Plan 分别从各自已登录账户读取内部请求凭据，并使用各自的 Coding Plan 端点。订阅认证不得创建 Thread、推进 Turn 或实现 `TurnExecutionBackend`。

一次绑定必须明确回答：

- 使用哪个供应商和模型；
- 使用哪个 API 配置档案、服务地址和部署目标；
- 使用哪种凭据来源和作用范围；
- 哪些调用默认值与供应商规则生效；
- 这类操作能否安全重试。

## 2. 谁负责什么

| 责任                        | 最终所有者      | 模型调用系统在其中做什么             |
| --------------------------- | --------------- | ------------------------------------ |
| 供应商和模型选择            | 模型调用系统    | 解析选择并生成不可变调用绑定         |
| 合法配置形态                | 模型供应商配置  | 提供定义，模型调用系统只消费         |
| 凭据保存和登录              | 凭据与登录系统  | 请求本次需要的敏感材料，不自行持久化 |
| API 请求和响应含义          | 模型 API 协议层 | 选择明确的协议配置档案               |
| 重试、截止时间和流式分帧    | 操作客户端      | 选择重试策略，不执行重试循环         |
| HTTP、WebSocket、代理和 TLS | 网络层          | 提供解析后的目标和标头               |
| 模型目录刷新                | 模型目录系统    | 提供目录访问适配器，不保存第二份缓存 |

### 2.1 本系统拥有

- 供应商运行时注册与适配器选择；
- 规范化配置到不可变运行时的解析；
- 供应商、模型和 API 配置档案的组合；
- 服务地址、部署、账户与区域作用范围的最终解析；
- 凭据引用到本次调用材料的绑定；
- 供应商级调用默认值与重试策略选择；
- 模型调用器 `ModelInvoker` 的生命周期；
- 协议、操作客户端和共享网络客户端的组合；
- 模型目录系统所需的运行时适配器。

### 2.2 本系统不拥有

- 可持久化配置模式和内置供应商定义；
- 供应商请求、响应和流式事件的数据结构；
- `/responses`、`/messages` 等 relative path；
- JSON、SSE 事件或 NDJSON 对象的协议解释；
- DNS/TCP/TLS/proxy/connection pool；
- 重试循环、退避等待和 `Retry-After` 处理；
- 流式分帧、字节缓冲和空闲计时；
- 模型目录刷新、缓存、合并与筛选；
- Agent 循环、工具循环和 Thread/Turn 持久状态；
- 浏览器登录、OAuth 回调、令牌刷新撤销和上游凭据保存。

## 3. 当前实现审计

当前实现已经具备正确的基本方向：

- `ModelProviderRuntime` 拥有配置 registry 和 lazy transport owner；
- `ash-chatgpt::ChatGptOAuth` 与 `ash-kimi::KimiOAuth` 为各自的 subscription row 提供 request-time fresh `ResolvedApiTarget`；
- `Provider` 保存 normalized config、definition 和 adapter；
- `ModelInvoker` 表达不可变 Provider/model selection；
- `src/providers/` 按外部服务组织 runtime adapter；
- `NormalizedModelProviderConfig::api_profile` 显式选择 `ApiEndpoint`；
- `ProviderDefinition::websocket_api_profile` 显式声明 exact WebSocket wire profile，不从 HTTP compatibility 推断；
- `SemanticRuntimeResolver` 将 OpenAI-compatible/OpenAI/Ollama 的 exact config 解析为 immutable embedding/rerank invoker；
- `model-provider → ash-api`、`ash-client` 和 `ash-http-client`，没有反向依赖。

已移除的重复分派为：

```text
model-provider-info::ProviderAdapter
        ↓
model-provider::providers::instantiate
        ↓
ash-api::Api::{OpenAi, DeepSeek, Google, ...}
```

`ash-api::Api` 曾复制了一次 Provider registry。现在 `ash-api` 仅公开 endpoint profile；
`model-provider::providers/` 保留唯一的 Provider runtime 选择，并把声明式 `ApiProfile` 映射为
`ApiEndpoint`。

`HttpClient` 和 `UreqHttpClient` 定义在 `ash-http-client`；`WebSocketConnector` 和 crate-owned
message/handshake types 定义在 `ash-websocket-client`。两种 transport 共用
`OutboundNetworkSnapshot`，因此 proxy、TLS/mTLS、connect timeout 和 target filtering 不会分叉。Runtime
当前仍只持有共享 lazy HTTP operation client：
App Server 启动不构造 socket/TLS backend，第一次真实 operation 才 fallibly 创建 transport；API codec
构造 opaque byte request，`ash-client` 组合 retry/framing，底层保留 status/header/body transport evidence。

## 4. 运行时解析流程

```text
ModelRuntimeRequest
  ├─ ModelRef
  ├─ ModelProviderConfig
  └─ invocation policy
        │
        ▼
ProviderConfigRegistry::normalize
        │
        ▼
Provider runtime adapter
  ├─ resolve credential
  ├─ resolve target/deployment
  ├─ choose API profile
  ├─ choose retry policy
  └─ bind ash-api endpoint + ash-client
        │
        ▼
Arc<dyn ModelInvoker>
```

解析结果必须不可变。配置或 credential revision 变化后创建新的 runtime，不在飞行中的调用对象
上做可变热更新。

## 5. 供应商与 API 端点的联动

Provider 名称不能等同于 API 协议。同一 Provider 可以选择多个正式 endpoint：

| Provider        | 可选 API profile 示例                                                                     |
| --------------- | ----------------------------------------------------------------------------------------- |
| OpenAI Platform | Responses                                                                                 |
| Meta Model API  | Muse Spark 1.3，Responses + Bearer API Key；[官方协议](https://dev.meta.ai/docs/overview) |
| ChatGPT 订阅    | OpenAI Responses codec + `ash-chatgpt` native OAuth target                                |
| Kimi Platform   | OpenAI-compatible Chat Completions + API key                                              |
| Kimi Code 订阅  | Kimi Coding OpenAI-compatible Chat Completions + Ash OAuth 凭据                           |
| Kimi Desktop    | Kimi Code Chat Completions + 桌面端当前网关凭据                                           |
| Kimi Code CLI   | Kimi Code Chat Completions + CLI 当前 OAuth 文件凭据                                      |
| xAI             | Responses、Chat Completions                                                               |
| Google          | Gemini Interactions、GenerateContent、OpenAI-compatible Chat                              |
| Ollama          | native Chat NDJSON、OpenAI-compatible Chat                                                |
| DeepSeek        | OpenAI Chat、Anthropic-compatible endpoint                                                |

### 5.1 WebSocket 支持矩阵

核对日期：2026-09-10。这里的“支持 WebSocket”只表示当前文本/Agent 模型调用 API 有明确的官方
WebSocket contract；某个供应商在语音、实时音视频或另一套模型 API 中使用 WebSocket，并不代表
Ash 当前 adapter 可以切换过去。OAuth 也只决定如何取得 credential，不会自动改变 transport。

| Provider / runtime | 官方公开能力                                                                                                                      | 与当前 Ash invocation profile 的关系                                            | 当前 Ash 状态                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| OpenAI Platform    | [Responses WebSocket](https://developers.openai.com/api/docs/guides/websocket-mode)                                               | 独立 Responses 会话                                                             | 显式 `connect_responses` 已实现；本地握手验证已存 API key，轮换后重连，删除后终止会话；默认模型调用仍用 HTTP |
| ChatGPT 订阅       | 本地 Codex 实现及 Luna／low 实连                                                                                                  | 专用认证 target 和握手 beta 头                                                  | 两轮同连接调用与增量发送已实测                                                                               |
| OpenAI Realtime GA | [Realtime GA](https://developers.openai.com/api/docs/guides/realtime)                                                             | 独立 `realtimeApiProfile` 和模型 ID，不由 Luna 订阅授权                         | `connect_realtime` 已实现；本地握手验证已存 API key，不再要求模型出现在文本目录；未实连语音模型              |
| xAI                | [Responses WebSocket mode](https://docs.x.ai/developers/advanced-api-usage/websocket-mode) 明确使用 `wss://api.x.ai/v1/responses` | Ash 当前 xAI definition 使用 Responses HTTP，尚未声明 WebSocket capability      | `Unavailable`；独立验证 WebSocket 端点与凭据后再启用                                                         |
| Google Gemini      | [Live API](https://ai.google.dev/api/live) 是 stateful WebSocket                                                                  | 独立 `BidiGenerateContent`/Live 模型协议，不是当前 OpenAI-compatible Chat route | `Unavailable`                                                                                                |
| Anthropic          | [Messages streaming](https://platform.claude.com/docs/en/build-with-claude/streaming) 使用 SSE                                    | 当前 Messages route 没有已核实的官方 WebSocket contract                         | `Unavailable`                                                                                                |
| DeepSeek           | [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion) 的 streaming 为 data-only SSE                        | 当前 Chat route 不支持已核实的 WebSocket mode                                   | `Unavailable`                                                                                                |
| Kimi               | [Chat API](https://platform.kimi.ai/docs/api/chat) 的 streaming 为 SSE                                                            | Kimi OAuth 不改变该 wire contract                                               | `Unavailable`                                                                                                |

听写使用独立于文本调用的 `transcriptionApiProfile`：OpenAI 的 `gpt-live-transcribe` 走 Realtime 转写协议，xAI 的 `grok-voice-transcribe-2.0` 走 STT WebSocket。两者分别要求对应供应商的直接 API 凭据；上表中的 xAI 文本 Responses WebSocket 状态不影响 STT 能力。
| Ollama | [Streaming responses](https://docs.ollama.com/api/streaming) 使用 NDJSON | 当前 native/compatible route 不是 WebSocket | `Unavailable` |
| Z.AI | [Streaming](https://docs.z.ai/guides/capabilities/streaming) 使用 SSE | 当前 GLM Chat route 没有已核实的 WebSocket mode | `Unavailable` |
| Generic OpenAI-compatible | 没有统一上游 authority | HTTP path/JSON 兼容不证明 handshake、event lifecycle、sticky state 或 prewarm 兼容 | `Unavailable`，fail closed |

代码中的 `WebSocketApiProfile` 表达“Ash 允许哪一种 exact wire codec”，不是“供应商公司是否在任意
产品里用过 WebSocket”。启用真实调用还需要 service target、model、credential scope、codec 与
session lifecycle 同时匹配；显式请求不受支持的 WebSocket 服务会在连接前失败，不自动更换传输。

### 5.2 输入-token 计量矩阵

这里的“支持”只表示调用前 budget measurement，不是调用完成后的 response usage。所有 remote
binding 都由 `ProviderDefinition.input_token_count` 明确声明 profile、target 和 model policy；未声明
时 fail closed，不能因为 Chat Completions 外形兼容就推断存在 count endpoint。

| Provider                  | 官方计量面                                                                                                                  | 当前 Ash 状态                         | 边界                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| OpenAI                    | [`POST /responses/input_tokens`](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens) | ✅ exact remote                       | 与 Responses request 同 codec；直接读取 `input_tokens`                                                           |
| Anthropic                 | [`POST /v1/messages/count_tokens`](https://docs.anthropic.com/en/api/messages-count-tokens)                                 | 部分具备：estimated remote            | provider preflight 后按 1%/至少 32 tokens 保守记账                                                               |
| Google                    | [`models.countTokens`](https://ai.google.dev/api/tokens)                                                                    | 部分具备：estimated remote            | native `generateContentRequest`；当前 invocation 是 OpenAI-compatible，且仅声明 model 可用                       |
| Kimi                      | [`estimate-token-count`](https://platform.kimi.ai/docs/api/estimate)                                                        | 部分具备：estimated remote            | 文档 schema 只有 model/messages；带 tools/reasoning 的当前请求退回 unavailable                                   |
| Z.AI                      | [`POST /tokenizer`](https://docs.z.ai/api-reference/tools/tokenizer)                                                        | 部分具备：estimated remote            | 使用 `usage.total_tokens`，支持 tools；带 Tool Call/Result 历史暂退 unavailable                                  |
| xAI                       | [`tokenize-text`](https://docs.x.ai/developers/rest-api-reference/inference/other)                                          | ❌ full-request preflight unavailable | 只 tokenize 裸文本；[billing FAQ](https://docs.x.ai/developers/faq/billing) 说明 inference 还会加入预定义 tokens |
| DeepSeek                  | [token usage](https://api-docs.deepseek.com/quick_start/token_usage)                                                        | ❌ preflight unavailable              | 未声明完整请求的远程预检                                                                                         |
| Meta                      | [`POST /responses/input_tokens`](https://dev.meta.ai/docs/protocols/responses)                                              | 部分具备：estimated remote            | 使用 Meta 的默认 API 地址                                                                                        |
| Ollama                    | [API usage fields](https://github.com/ollama/ollama/blob/main/docs/api.md)                                                  | ❌ preflight unavailable              | `prompt_eval_count` 是调用完成后的 usage                                                                         |
| Generic OpenAI-compatible | 无统一标准                                                                                                                  | ❌ unavailable                        | 必须由具体 provider definition 显式增加 count profile                                                            |

#### 订阅网关的服务端计量覆盖

订阅网关与标准 API 网关是两套路由：标准 API 声明了 count endpoint 不代表订阅网关也能调用。
四个订阅的结论（2026-09 核实）：

| 订阅                       | 订阅网关                                | 服务端计量                                                       | 依据                                                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Z.AI GLM Coding Plan       | `https://api.z.ai/api/coding/paas/v4`   | 部分具备：estimated remote，路由与标准端点同为 `POST /tokenizer` | 同一网关家族探测该路由返回 401（路由存在、缺鉴权），标准端点 `/tokenizer` 见 [Z.AI API reference](https://docs.z.ai/api-reference/tools/tokenizer)；最终边界以真实登录账户实连为准                                                                |
| Kimi Code                  | `https://api.kimi.com/coding/v1`        | ❌ preflight unavailable，使用 Core 估算                         | 官方 [Kimi Code 文档](https://www.kimi.com/code/docs/en)只声明 chat/completions；[`estimate-token-count`](https://platform.kimi.ai/docs/api/estimate) 仅存在于平台 API（`api.moonshot.ai/v1`），coding 网关探测该路由返回 404                     |
| ChatGPT 订阅（Codex 后端） | `https://chatgpt.com/backend-api/codex` | ❌ preflight unavailable，使用 Core 估算                         | Codex 后端没有公开 contract；[`/responses/input_tokens`](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens) 属于 Platform API，Codex 生态（CLI `/status`、社区监控工具）均按本地或调用完成后的 usage 统计 |
| xAI 订阅（Grok CLI 代理）  | `https://cli-chat-proxy.grok.com/v1`    | ❌ preflight unavailable，使用 Core 估算                         | 订阅代理探测 tokenize 路由返回 404；[`tokenize-text`](https://docs.x.ai/developers/rest-api-reference/inference/other) 只在 Platform API（`api.x.ai`）且只接受裸文本，无法表达完整请求                                                            |

预检不可用或失败时，Core 沿用当前估算。取消仍传播。只有明确声明计数能力的连接才会发送预检。

### 5.3 调用完成后的 token 使用量

调用完成后的统计统一进入 `ModelUsage`，但字段必须先按模型商官方定义换算，不能直接照搬同名
JSON 字段：

| 统一字段                   | 含义                                       | 当前来源                                                                                        |
| -------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `input_tokens`             | 总输入，包含未缓存输入、缓存读取和缓存写入 | OpenAI 直接读取总输入；Anthropic 将三部分相加；DeepSeek 读取 `prompt_tokens`                    |
| `cached_input_tokens`      | 从缓存读取的输入 token                     | OpenAI `cached_tokens`；Anthropic `cache_read_input_tokens`；DeepSeek `prompt_cache_hit_tokens` |
| `cache_write_input_tokens` | 写入缓存的输入 token                       | OpenAI `cache_write_tokens`；Anthropic `cache_creation_input_tokens`；DeepSeek 未报告时保持未知 |
| `output_tokens`            | 总输出                                     | 各模型商的总输出字段                                                                            |
| `reasoning_tokens`         | 总输出中的推理/思考明细                    | 只在响应明确提供明细时记录                                                                      |

Kimi 的流式和非流式 Chat Completions 优先读取顶层 `usage`，缺失时读取所选 choice 的
`usage`。流末尾单独返回的用量块可以更新最终统计，同一次调用只记一笔。

缓存占比定义为 `cached_input_tokens / input_tokens`，表示 token 维度的缓存读取占比，不表示“多少次
请求命中了缓存”。只有分子和分母都完整、且总输入大于 0 时才能给出精确百分比；否则显示未知。
Thread 和 Turn 聚合保留每项的 `complete`，某次调用缺少字段时只展示已报告下界，不补 0。

目标调用形态：

```rust
let binding = ApiBinding::OpenAiChat {
    endpoint: ash_api::endpoint::OpenAiChat::deepseek(),
    target: resolved_target,
};
```

以上只是语义示例。关键约束：

- Provider module 选择 endpoint/profile；
- `ash-api` 实现 request/response/event codec；
- `ash-client` 组织 operation attempt，并通过 `ash-http-client` 执行；
- runtime 不根据 URL 或 model ID 猜 profile；
- profile 变化必须是显式配置或 built-in definition 变化；
- 已有配置不能静默迁移到另一正式 API。

### 5.4 OpenAI 服务接口面不是 OpenAI-compatible 配置档案

OpenAI Platform API 与 ChatGPT 订阅服务都可能使用 `responses` 这样的相对 path，但它们的 base URL、credential、entitlement 和可用 operation 不能由 path 推断。详见 [`model-api.md`](model-api.md#45-openai-platform-与-chatgpt-订阅服务端点清单)。

因此 direct-provider runtime binding 包含如下事实：

```rust
pub struct OpenAiExecutionBinding {
    endpoint: ash_api::ApiEndpoint,
    target: ResolvedApiTarget,
    credential_scope: CredentialScope,
}
```

ChatGPT 订阅不是 `OpenAiCompatibleAdapter` 的用户自定义 base URL 选项。Platform API key、custom-compatible credential 与 ChatGPT 订阅运行时彼此不能复用或降级转换。

ChatGPT 订阅由 [`ash-chatgpt`](models/chatgpt.md) 构造固定 `ResolvedApiTarget + OAuth headers` binding。`ash-model-provider` 使用同一个 OpenAI Responses adapter 执行单次模型 operation，Ash Core 继续执行 Agent loop。

## 6. 供应商凭据边界

Provider 的共同点只到“调用前需要可用身份”为止。供应商提供并允许稳定的用户订阅 OAuth 时，账户生命周期必须通过 `ash-login` 暴露；没有该能力但提供开发者 API 时，API key、AWS credential chain、Google ADC、Microsoft identity 和签名请求仍由本 crate 的 direct-provider runtime materialize。API key 不是 OAuth 登录方法或失败降级。交互式登录控制面不属于本 crate，但 provider-specific credential owner 可以向本 crate 提供已经刷新并绑定的 request target；Kimi Code 就使用这种窄边界。

ChatGPT 订阅使用本地 Agent loop：

```text
ash-app-server → ash-login → ash-chatgpt → Codex 只读复用 / Ash 独立 OAuth 注册
                                      │
                                      └─ fresh ResolvedApiTarget
                                               ↓
Ash TurnExecutor → ash-model-provider → OpenAI Responses codec → ChatGPT subscription service
```

ChatGPT 两条订阅连接与 OpenAI API 模型都属于 `openai`。自动选择按有效本机 Codex 登录（`chatgpt-subscription`）、Ash 独立授权（`chatgpt-plan`）、Platform API key 排序；显式连接配置直接绑定对应路径。凭据、刷新锁、断开状态及目录范围彼此隔离。运行时绑定连接和账号，优先级变化只影响后来创建的绑定；请求失败不切换连接或改用 API key。详见[ChatGPT 账户边界](models/chatgpt.md)。

Kimi Code 订阅使用本地 Agent loop：

```text
ash-app-server → ash-login → ash-kimi → Kimi device OAuth / SecretStore
                                  │
                                  └─ fresh ResolvedApiTarget
                                           ↓
ash-model-provider → KimiAdapter → ash-api OpenAI Chat Completions → Kimi Coding API
```

`kimi/kimi-k2.7-code` 与 `kimi/kimi-k2.6` 都来自唯一静态目录。Ash 的 `kimi-subscription` 登录就绪时优先使用该连接；上游模型 ID 由内置精确映射提供。调用失败不会在同一请求中切换到其他密钥。

本机 Kimi Desktop 的 `kimi-desktop/<型号>` 是独立模型身份。Ash 每次请求只读获取桌面端当前的 Code 网关凭据，请求 `https://agent-gw.kimi.com/coding/v1`；该网关 `/models` 返回的型号进入独立目录范围，不继承 Ash Kimi 静态清单。桌面端负责凭据轮换，Ash 不把它导入自己的 OAuth 账户。`kimi-cli/<型号>` 从 CLI 配置和当前 OAuth 文件读取连接与凭据；三种型号身份各自选择自己的连接。Ash Code 和 Desktop 模型选择器都读取已就绪外部连接的动态型号。

Ash Code 将 xAI 订阅入口显示为 Super Grok，将开发者 API 入口显示为 xAI。前者使用设备授权和固定的 Grok 订阅代理，后者使用 xAI API key 与 Platform 端点；两者保留 `xai` 供应商 ID，但凭据和请求目标不互换。

BigModel Coding Plan、Z.AI Coding Plan、BigModel Start Plan、Z.AI Start Plan、BigModel API、Z.AI API 分别使用 `bigmodel-coding-plan`、`zai-coding-plan`、`bigmodel-start-plan`、`zai-start-plan`、`bigmodel`、`zai` 连接 ID，模型供应商分别为 `bigmodel` 和 `zai`。每家独立选择已就绪的连接，优先级见[登录与账户系统](login.md)。两个订阅只读复用 ZCode 个人版 Coding Plan 的完整可用凭据；ZCode 没有可复用凭据时，使用 Ash 自己保存的登录，未登录则可通过 Ash 浏览器授权。单个订阅凭据读取失败不会阻止其他连接初始化。它们连接 `https://open.bigmodel.cn/api/coding/paas/v4` 与 `https://api.z.ai/api/coding/paas/v4`；API 连接使用各自手填的开发者密钥与标准端点。每次请求使用同一次读取的账号和密钥，账号在模型绑定后变化则拒绝请求。Ash 登录的订阅可在 Ash 退出；复用 ZCode 的账号须在 ZCode 退出。登录就绪不能证明上游套餐权限。Start Plan 使用账户匹配的 ZCode JWT，模型权益来自 billing balance，请求走 Anthropic Messages，并在发送前检查验证码策略；BigModel 的额度、流式生成、工具往返和多轮会话均已实测通过，Z.AI 尚未使用真实账号验证。请求需要两个独立的兼容系统文本块，选择与编码归属见 [GLM 接入](models/glm.md#start-plan)。完整的入口与名称对照见[订阅入口与 API 入口](login.md#订阅入口与-api-入口)。

The credential owner handles authentication failures. Direct providers can
perform one bounded refresh or rebuild. `ash-kimi` refreshes before expiry.
[ChatGPT recovery](models/chatgpt.md) depends on the connection. The Codex
driver may reread externally updated credentials before any events have been
delivered. Only the Ash registration can refresh its own tokens. `ash-client`
has no access to secrets or authentication retries.

## 7. 标头和目标

| 内容                                 | Owner                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| Platform/default provider base URL   | `model-provider-info`                                                                |
| 用户 base URL override               | 仅 Platform/custom-compatible provider；由 `model-provider-info` 声明、runtime 解析  |
| ChatGPT 订阅服务目标                 | `ash-chatgpt` 固定 target；不接受 Ash generic user override                          |
| Kimi Code 订阅服务目标               | `ash-kimi` 固定为 `https://api.kimi.com/coding/v1`；不接受 generic base URL override |
| resolved absolute target             | `model-provider`                                                                     |
| API key/cloud identity/tenant header | `model-provider` + direct-provider credential layer                                  |
| relative path、method、content type  | `ash-api::endpoint`                                                                  |
| API version、协议 beta header        | `ash-api::endpoint/requests`                                                         |
| trace propagation、user agent        | `ash-http-client`                                                                    |
| operation attempt header             | `ash-client`                                                                         |

Runtime 合并 headers 时必须使用 typed origin 和冲突规则。认证 header 不得被协议层覆盖，协议
必需 header 不得被用户任意删除；所有 secret header 的 `Debug` 必须脱敏。

## 8. 重试分工

`ash-client` 拥有 retry 机制，但 runtime 选择 retry policy：

```text
model-provider
  选择 Never / SafeRead / ExplicitIdempotency 等策略
        ↓
ash-client
  执行 attempt loop、backoff、jitter、Retry-After 和 telemetry
        ↓
ash-api
  提供 provider error/status 的事实分类
```

Inference 通常是 POST，不能仅因“尚未收到 token”就假定安全重试。默认规则：

- 没有 Provider 明确 idempotency contract 时，inference 使用 `Never`；
- catalog GET 可以使用有上限的 `SafeRead`；
- 已产生 semantic output 后禁止透明 retry；
- direct-provider credential error、validation error 不重试；
- [ChatGPT credential recovery](models/chatgpt.md) runs outside inference HTTP retries.
- 模型替换由 `ash-models-manager` 在运行创建前依据 Agent、Session 或工作流策略完成，不是 client retry；
- runtime 只选择 typed policy，不自己 sleep 或写 attempt loop。

## 9. 流式处理分工

```text
ash-client (direct-provider path)
  从 ash-http-client 消费 HTTP byte stream
  → SSE/NDJSON framing
  → idle deadline / cancellation / backpressure
        ↓
ash-api::sse
  provider event decode
  → ping/comment/terminal interpretation
  → canonical ModelStreamEvent
        ↓
model-provider
  attach provider/model identity
  → ModelInvoker stream
```

`ProviderDefinition.output_transport` 是该路径的能力声明。所有内置供应商显式声明流式输出，
`Provider` 统一调用 `ash-api` 的协议实现。私有 adapter 只提供 endpoint、模型名映射、固定
Header 和专属计数差异，不实现生成请求的 `complete` 或 `stream` 转发。

`ModelInvoker::stream_with_cancellation` 必须明确实现。只需要最终结果的调用复用同一次流式
执行，等待协议层返回工具调用、用量和结束原因；不会另发一份非流式请求。显式声明 `unary`
的端点保留完整结果调用，流式请求在发送前返回不支持。Core/App Server 按声明消费最终结果，
不合成增量；仅支持非流式执行的 operation/HTTP client 同样在发送前拒绝流式请求。

App Server 将声明传给模型目录，Desktop 不按供应商名称或协议类型猜测。回归测试必须检查
响应结束前的事件交付，以及取消、截断、接收方错误和已交付内容不得重放的行为。

`output_transport` 只区分当前 HTTP invocation 是否提供原生增量输出，不代表 WebSocket。
`websocket_api_profile` 是另一条显式能力：当前只有 OpenAI definition 声明
`OpenAiResponses`。它不替 ChatGPT subscription target 或自定义 compatible endpoint 作保证。
产品 API key 由 App Server 接收并保存在 profile SecretStore 中，模型 runtime 在握手时注入；
Responses 连接每次调用前检查凭据变化，变更时丢弃旧连接历史。Realtime 和 Live 在建连时读取
凭据，现有会话由调用方管理关闭。平台实机验收状态见[凭据边界](secrets.md#12-模型-api-key-的进程边界)。

DeepSeek `: keep-alive` 的 frame 边界由 client 识别，作为无 payload 的 SSE comment 交给协议层；
协议层确认它不形成 model output。Anthropic `event: ping` 同样由协议层过滤。Runtime 不解析
`data:` 行或 provider event JSON。

## 10. 目录来源

`ash-model-provider` 是 models manager 与实际 Provider network runtime 的连接点：

```text
models-manager::ModelCatalogSource
        ▲ implemented by
model-provider
  ├─ resolved catalog target
  ├─ credential scope
  ├─ ash-api catalog request codec
  └─ ash-client operation → ash-http-client HTTP execution
```

Runtime 负责 scope identity、credential revision 和 catalog API binding；manager 负责何时刷新、
缓存、merge 和发布 snapshot。Runtime 不维护第二份 catalog cache。

ChatGPT 订阅的账户身份由 `ash-chatgpt` 从已验证登录 token 提供。`ash-model-provider` 的订阅目录组件用该身份建立隔离的 catalog scope；有 Codex 本地目录时通过 Codex `model/list` 校验并转换，否则通过已认证目标读取 ChatGPT 模型目录。xAI 订阅由自己的目录适配器读取 Grok 订阅代理，xAI API Key 连接使用 Platform `/v1/language-models`；两者使用不同的凭据和 catalog scope。Ash 的 Kimi Code 已知型号按登录设备隔离；Kimi Desktop 型号从其网关 `/models` 获取；Kimi Code CLI 型号从 CLI 配置端点 `/models` 获取。两者分别按当前凭据隔离。`ash-models-manager` 统一管理刷新，并将目录分别保存到 `cache/models/<provider>.json`，不读取 OAuth token 或 API Key。

## 11. 依赖方向

箭头表示“依赖”：

```text
ash-model-provider
  ├──▶ ash-model-provider-info
  ├──▶ ash-api ───▶ ash-client
  ├──▶ ash-client
  ├──▶ ash-http-client
  ├──▷ ash-websocket-client        [ModelClientSession 接入后]
  ├──▶ ash-secrets
  └──▶ ash-protocol

ash-chatgpt
  ├──▶ ash-login
  ├──▶ ash-client
  └──▶ ash-secrets

App Server composition
  ├──▶ ash-model-provider
  ├──▶ ash-login
  └──▶ ash-chatgpt
```

更准确地说：

- `ash-client` 不依赖 Provider、API codec、Core 或 config；
- `ash-http-client` 不依赖 Provider、API codec、Core、config 或 secret store；
- `ash-websocket-client` 只依赖共享 outbound network policy，不依赖 Provider、API codec、Core 或 secret store；
- `ash-api` 可依赖 `ash-client` 的 operation/SSE value；
- `ash-model-provider` 依赖 config、API、operation client、HTTP client、secrets 和 protocol；
  它不定义或消费完整 Agent-loop backend；
- config 不反向依赖 runtime；
- API/client 都不反向依赖 model-provider。
- `ash-chatgpt` 实现 interactive login、refresh 与 authenticated target；
- Ash App Server 只组合和映射 redacted control-plane DTO；
- model-provider 不依赖 App Server、Desktop、CLI 或 TUI。

## 12. 目标目录

```text
crates/model-provider/
├── BUILD.bazel
├── Cargo.toml
├── README.md
└── src/
    ├── lib.rs
    ├── runtime/
    │   ├── mod.rs
    │   ├── provider.rs
    │   ├── model_invoker.rs
    │   ├── resolution.rs
    │   └── runtime_tests.rs
    ├── binding/
    │   ├── mod.rs
    │   ├── api.rs
    │   ├── target.rs
    │   ├── headers.rs
    │   ├── retry.rs
    │   └── binding_tests.rs
    ├── credential/
    │   ├── mod.rs
    │   ├── api_key.rs
    │   ├── materialized.rs
    │   ├── recovery.rs
    │   ├── cloud/
    │   └── credential_tests.rs
    ├── providers.rs
    ├── providers/
    │   ├── openai.rs
    │   ├── anthropic.rs
    │   ├── google.rs
    │   ├── deepseek.rs
    │   ├── ollama.rs
    │   └── ...
    ├── catalog/
    │   ├── mod.rs
    │   ├── source.rs
    │   └── catalog_tests.rs
    └── error.rs
```

Provider module 只保留确实属于 runtime selection 的差异。Request DTO、SSE event struct 和 HTTP
client implementation 不得放入 `providers/`。

## 13. 公共接口

Public API 只暴露：

- `ModelProvider`；
- `ModelProviderRuntime` 或更窄的 runtime factory；
- immutable `ModelInvoker`；
- `ModelRuntimeRequest`；
- 安全的 `ModelProviderError`；
- models manager 所需的 source adapter。

Provider adapter trait 默认 crate-private。新 public trait 必须写 doc comment，说明配置 snapshot、
credential、cancellation、retry 和 secret redaction 责任。

Public API 不导出 ChatGPT token、PKCE verifier、通用 secret header map 或 `SecretStore`。登录账户
projection 由 [`ash-login`](login.md) 提供；App Server 只读取该 redacted projection。

## 14. 新能力的接入边界

当前 runtime 已组合共享 HTTP transport、operation retry/framing 和 endpoint/profile API；职责与调用链见前文。新增供应商或协议能力时，继续由 runtime 选择准确 endpoint、credential 与 retry policy，不恢复 Provider 级双重 dispatch，不创建空模块或两套长期 public facade。

Responses WebSocket 与 Realtime GA 使用显式 runtime 工厂，每个调用者拥有连接；Responses 按精确前缀续接，失败不自动推理重放。详细能力和未覆盖项见[端点实现](model-api.md#46-端点归属与-websocket-实现)。

## 15. 固定决策

1. Provider registry 只存在于 `ash-model-provider`。
2. Runtime 选择 API endpoint，但不实现 wire codec。
3. Runtime 选择 retry policy，但 retry attempt loop 属于 `ash-client`。
4. Provider runtimes keep secrets out of configuration, inference DTOs and
   telemetry. `ash-chatgpt` keeps Codex credentials separate from the Ash registration.
5. Runtime 不解析 SSE/NDJSON framing。
6. 动态 catalog cache 属于 models manager。
7. `ash-api` 和 `ash-client` 不反向依赖 runtime。
8. direct-provider credential lifecycle 属于本 crate；`ash-secrets` 只持久化 opaque secret。
9. interactive login lifecycle 属于 `ash-login`；ChatGPT subscription OAuth wire 与 token lifecycle 属于 `ash-chatgpt`。
10. 用户订阅 OAuth 统一进入 `ash-login` 控制面，但 OAuth wire、token 和持久化仍由精确 provider adapter 拥有；无受支持 OAuth 的供应商才走 API key 等 direct-provider credential，二者不互相 fallback。
11. `model-provider` 只消费 ChatGPT authenticated target；产品始终使用 Ash Core `TurnExecutor`。
12. WebSocket transport 不拥有 Agent loop；连接/session/turn routing 属于 model client，是否允许
    WebSocket 由 exact profile 与 runtime target capability 共同决定。
