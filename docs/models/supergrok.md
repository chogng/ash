# Super Grok 订阅账户

Super Grok 可以在 Ash 中通过设备码登录。如果运行 Ash 后端的主机已有可用的 Grok 登录，Ash 也可以只读使用它。账户使用 `xai-subscription` 标识，模型仍归在 `xai` 厂商下；开发者 API 密钥是另一种接入。其他订阅的对比见[订阅计划接入与额度](../subscriptions.md)，套餐名称见[订阅套餐一览](plans-and-pricing.md)。

## 登录与凭据

用户从 `/config → Providers → Super Grok` 发起连接。已有可用的 Grok 登录时，Ash 直接连接；否则展示设备授权地址和一次性代码。Ash 自己登录的凭据保存在 profile SecretStore，由 `ash-supergrok` 刷新和登出。

没有 Ash 登录凭据时，Ash 可以读取后端主机的 `~/.grok/auth.json`。它只使用当前登录的 access token，不复制或刷新 Grok 的 refresh token，也不写回该文件。用户在 Ash 中断开这种借用的登录，只会在 Ash 保存停用状态；Grok 自己的登录不受影响。之后在 Ash 登录的凭据优先于 Grok 文件。文件损坏时报告错误。自有凭据通过 `xai.lock` 串行刷新，轮换结果不确定时须重新登录，旧刷新令牌不再使用。

## 订阅请求与兼容性

[`ash-supergrok`](../../crates/supergrok/src/lib.rs) 使用 `auth.x.ai/oauth2/device/code` 和 `auth.x.ai/oauth2/token`。
推理经 `https://cli-chat-proxy.grok.com/v1/responses` 使用 HTTP/SSE，账户模型取自 `/models-v2`。
`backend-client::supergrok` 负责读取和解码。每次读取前后核对登录、用户和团队，只有 401 允许一次凭据恢复。
资料确认后代理请求才携带 `x-userid` 和可选的 `x-email`。

OAuth 和代理使用[上游兼容版本](https://github.com/xai-org/grok-build/blob/4247f661689354b831191f11eeeac8424993fe3d/crates/codegen/xai-grok-version/Cargo.toml)
`x-grok-client-version: 1.0.38`，产品标识仍为 `x-grok-client-identifier: ash` 和 `User-Agent: Ash/<版本>`。
426 不触发版本探测或认证刷新。更新前核对[请求契约](https://docs.x.ai/build/enterprise)并运行下列只读实连测试。

## 套餐、额度与模型

后台账户观察从当前账户和 Grok Build 设置中读取套餐名称，按 `subscription_tier_display`、`subscription_tier`、`subscriptionTier` 的顺序显示服务端返回的完整名称。借用 Grok 登录时，Ash 只在内存里保留与当前 token 对应的账户资料；token 变化后，后台自动读取新资料。

`account/rateLimits/read` 查询当前订阅的使用比例、周期和余额。每次打开 `/usage` 都会重新查询，与 ChatGPT 额度分开显示。账户就绪后，订阅页通过 `provider/models/list` 读取该账户可用的模型；内置 `model/list` 目录不代表账户已经有使用权限。xAI 开发者 API 的密钥、模型目录和请求目标与 Super Grok 订阅分开。

订阅后台观察器会检查 Grok 凭据变化，并定期刷新已登录账户资料和模型目录。账户或模型发生变化时通过 App Server 向客户端发送通知；再次进入订阅页直接显示已知状态，不因导航重复请求远端。

模型目录系统把发现结果写入 profile 的 `cache/models/xai.json`，按账户和连接分开保存。xAI API 密钥连接从 Platform 的 `/v1/language-models` 读取模型，并写入同一文件中的 API 部分。目录读取失败时，界面会分别显示密钥保存和模型列表的结果。

## 实连验证

两项测试使用后端主机已有的有效 Grok 登录，检查凭据文件保持不变。

```sh
just test ash-model-provider live_grok_auth_is_read_only_and_uses_the_ash_model_pipeline -- --ignored --nocapture
just test ash-supergrok live_subscription_backend -- --ignored --nocapture
```

2026-09-22 的实测覆盖模型发现和 `grok-4.6` 低推理档的 Responses 请求，返回 `ASH_AUTH_OK`。
分离兼容版本与 Ash 产品版本后解决了 426。设备登录和令牌刷新另由隔离测试覆盖。
