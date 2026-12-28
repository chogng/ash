# 登录与账户系统

> 物理位置：`crates/login/`
> Rust crate：`ash_login`
> 订阅后台观察：`crates/subscriptions/`
> 当前状态：多 Provider 控制面、App Server RPC、ChatGPT/Kimi/Super Grok/BigModel/Z.AI 订阅认证、GitHub 账户连接与本地模型执行已实现
> 订阅接入与额度：[`subscriptions.md`](models/subscriptions.md)
> Kimi OAuth owner：`crates/kimi/`
> Super Grok 登录 owner：`crates/supergrok/`
> Provider runtime：[`model-provider.md`](models/model-provider.md)
> Secret persistence：[`secrets.md`](secrets.md)

## 快速理解

登录系统是面向用户的多账户控制面。`LoginService` 按 provider 注册 driver，拥有稳定 login ID、取消、完成、provider-scoped 登出和 revisioned account collection；ChatGPT、Kimi、Super Grok 的授权与凭据生命周期分别由 `ash-chatgpt`、`ash-kimi`、`ash-supergrok` 处理。BigModel 与 Z.AI Coding Plan、Start Plan 的 ZCode 凭据只读复用、浏览器授权和 Ash 内部请求凭据由 `ash-glm` 处理，见[GLM 接入](models/glm.md)。

| 用户动作或凭据类型                     | 由谁处理                               | Ash 登录系统能看到什么                                                                                                    |
| -------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Local Codex login                      | `ash-chatgpt`                          | Account summary or `AccountExternalLoginRequired`                                                                         |
| Sign in with ChatGPT for Ash           | `ash-chatgpt`                          | Browser authorization URL and account summary for an Ash registration                                                     |
| Kimi 设备码登录                        | 本机 `ash-kimi`                        | 授权地址、一次性用户码和脱敏账户状态；凭据由 Kimi 适配器保存到 profile SecretStore                                        |
| Super Grok 设备码登录                  | 本机 `ash-supergrok`                   | 授权地址、一次性用户码和脱敏账户状态；Ash 登录凭据保存在 profile SecretStore，没有 Ash 凭据时可只读使用宿主 Grok 登录文件 |
| BigModel、Z.AI Coding Plan 账号        | 本机 `ash-glm` 与 `ash-backend-client` | ZCode 已登录时只读使用其账号和请求密钥；否则提供浏览器授权，在 Ash 内保存取得的请求凭据                                   |
| GitHub 浏览器登录                      | 本机 `ash-github` 与 Cloudflare Worker | 浏览器授权地址和脱敏账户状态；Worker 保存 GitHub App Client Secret，本机接收回调并把凭据保存在 profile SecretStore        |
| 登出、取消或切换账户                   | 登录控制面协调，供应商适配器执行       | 稳定状态和脱敏结果                                                                                                        |
| 没有受支持订阅 OAuth 的供应商 API key  | 对应模型凭据领域                       | 不属于交互式登录，也不是 OAuth 失败后的降级                                                                               |
| AWS 凭据链、Google ADC、Azure 托管身份 | 对应供应商运行时                       | 不包装成通用 OAuth                                                                                                        |
| access token、refresh token、cookie    | 精确供应商适配器                       | 不进入 Ash RPC、日志或遥测                                                                                                |

### 订阅入口与 API 入口

Ash Code 的“配置 → 提供商”把订阅接入和开发者 API 分组展示。名称用于帮助用户选对凭据与服务端点，不代表 Ash 已核实账户购买的具体套餐、额度或服务权限。实际等级来自哪里、外部登录文件与 Ash 凭据各由谁维护，见[入口名称、实际套餐与凭据归属](models/subscriptions.md#入口名称实际套餐与凭据归属)。

| 订阅区名称          | 订阅 ID                | 对应 API 入口与 ID   | 订阅区的接入方式                                                               |
| ------------------- | ---------------------- | -------------------- | ------------------------------------------------------------------------------ |
| ChatGPT             | `chatgpt-subscription` | OpenAI (`openai`)    | Read the existing Codex login on the backend host.                             |
| Kimi                | `kimi-subscription`    | Kimi：`kimi`         | Kimi 设备码登录，使用 Kimi Coding API                                          |
| Super Grok          | `xai-subscription`     | xAI：`xai`           | xAI 设备码登录，使用 Grok 订阅代理                                             |
| BigModel            | `bigmodel-coding-plan` | BigModel：`bigmodel` | 只读复用 ZCode 账号，或浏览器登录，连接 `open.bigmodel.cn` 的 Coding Plan 端点 |
| Z.AI                | `zai-coding-plan`      | Z.AI：`zai`          | 只读复用 ZCode 账号，或浏览器登录，连接 `api.z.ai` 的 Coding Plan 端点         |
| BigModel Start Plan | `bigmodel-start-plan`  | BigModel：`bigmodel` | 只读复用匹配当前区域的 ZCode JWT，或浏览器登录，连接 ZCode Start Plan 服务     |
| Z.AI Start Plan     | `zai-start-plan`       | Z.AI：`zai`          | 同上，使用 Z.AI 账户                                                           |

订阅区与 API 区均显示 `BigModel`、`Z.AI`，由分组区分入口；内部连接 ID、凭据和端点仍独立。Google 目前只在 API 区显示为 `Google`。API 区的 `OpenAI`、`xAI` 等名称不追加“API 密钥”，但进入后仍按各供应商的凭据要求录入密钥。已有 `zai` API 密钥继续属于 Z.AI API，不自动归入任一 Coding Plan。

四个 GLM 订阅的账户状态表示已完成授权并取得内部请求凭据；它不验证上游套餐资格；Start Plan 在模型发现及请求前检查当前有效权益。订阅凭据不能当作开发者 API key；一次订阅请求失败不会在同一请求中改走 API。运行时选择见[供应商凭据边界](models/model-provider.md#6-供应商凭据边界)。

## 1. 结论

`ash-login` 是用户可见的身份登录控制面。它统一表达开始、取消、完成、登出、账户切换和
reauthentication-required 状态；它不把不同 Provider 的 credential 协议伪装成一套通用 OAuth
实现。

当前实现是 provider-neutral control plane：`InteractiveLoginDriver` 声明自己的 stable provider ID，接收 service-owned `LoginId`，返回 browser/device-code 挑战或立即连接成功，以及脱敏账户摘要。App Server 已暴露 `account/read`、`account/login/start`、`account/login/cancel`、带 provider 参数的 `account/logout`，并主动发布 `account/login/completed` 与 `account/updated`；`account/read` 返回 `accounts[]`，所以 ChatGPT、Kimi、xAI 和 GitHub 可以同时登录。

每个厂商可保存多条独立连接和凭据。每轮模型调用前，后端从已就绪连接中自动选择订阅，其次选择 API。登录、登出或保存密钥后，下一轮按当前凭据重新选择；执行中的调用保持原连接。

BigModel 与 Z.AI 分别在各自已就绪的连接中按 Coding Plan、Start Plan、API 的顺序选择。四个订阅分别产生独立的 `ash-login` 账户；Start Plan 保存 ZCode JWT，不创建 Coding Plan 请求密钥。

四个 GLM 订阅均支持只在 Ash 断开，包括只读复用的 ZCode 账号。断开状态按连接保存在 Ash 的 SecretStore，屏蔽外部复用和内部凭据，刷新或重启不会自动恢复；再次登录该连接才清除状态。这样只开通 Start Plan 的用户可以断开留有密钥但未开通的 Coding Plan，保留 ZCode 登录和其他接入。

The [local App Server](../crates/app-server/src/local.rs) registers two ChatGPT drivers,
Kimi, Super Grok and four GLM drivers. Kimi and Super Grok support device authorization.
The GLM Coding Plan drivers can read an existing ZCode login, use credentials saved
by Ash or start browser authorization. Drivers expose redacted account summaries.

The GitHub driver also requires the distribution's public GitHub App client ID
and authorization service URL. The system browser returns to a loopback callback
with PKCE. A Cloudflare Worker holds the GitHub App client secret and handles
token exchange and refresh. The profile SecretStore holds the resulting credentials.

所有客户端通过 `model/list` 读取同一固定内置目录。模型条目只表达厂商、模型及规格，不携带认证方式或执行适配器；登录、保存密钥、切换和登出都不改变目录条目。远端列表缺少内置模型仍可发起请求，实际错误直接返回，不改用其他模型或接入。

`provider/list` 返回每个接入的厂商、订阅/API 类型、配置状态、就绪状态和当前是否被选中。`provider/models/list` 是按接入定位的独立观察接口，不决定内置模型能否选择。发现缓存按接入和账户身份隔离，API 接入还包括有效配置身份；缓存中不保存密钥或 token。

主模型每轮开始固定模型、接入和有效参数；正在执行的一轮不跟随后续设置切换。OAuth token 按原有生命周期刷新；固定账户失效或变化会返回认证错误。

Kimi wire contract 以 [Kimi CLI 的官方 OAuth 实现](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/auth/oauth.py) 为主依据，并与 [CLIProxyAPI 的 Kimi adapter](https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/auth/kimi/kimi.go) 交叉验证。Ash 请求使用真实 `User-Agent: Ash/*` 与 `X-Msh-Platform: Ash`，不伪装成 Kimi CLI 或 CPA。

Desktop shows separate provider accounts. For a device challenge the main process
opens the verification URL and copies the one-time code. The renderer receives
the challenge and a redacted result. When an account read fails, `LoginService`
can return `Unavailable` for that account alongside the other accounts.

`account/read` 和账户事件中的集合 revision、credential revision 均以十进制字符串传输；Renderer 转为 `bigint`。这两个值来自 Rust `u64`，不能作为 JSON 数字传给 JavaScript，否则较大的凭据修订号会失去精度并使协议解码失败。

## 2. 所有权

`ash-login` 拥有：

- redacted account/session projection；
- login request 的生命周期和稳定 `LoginId`；
- begin/cancel/logout/account-changed/reauthentication-required 的状态转换；
- 当前账户的远端展示资料刷新与脱敏状态提交；供应商适配器执行实际请求；
- UI/CLI/App Server 所需的授权 URL、device code、进度和稳定错误的安全投影；
- 对 provider-specific interactive login adapter 的最小 consumer-owned port。

`ash-login` 不拥有：

- OAuth authorize/token/revoke HTTP codec；
- PKCE、state、callback listener、refresh token 或 cookie；
- API key、AWS SigV4、Google ADC 等非交互凭据的 materialization；
- `SecretStore` backend 或 token 的序列化；
- 模型 endpoint、模型请求、retry、SSE 或 telemetry；
- Provider 选择和模型执行。

## 3. 与 ChatGPT 订阅的关系

`ash-login` dispatches the [account RPC](app-server/api.md#11-account-与登录)
to the driver for the requested connection. The login method names on the
wire also cover older clients.

- `chatgpt-subscription` reads an existing Codex login. Missing or expired
  credentials return `AccountExternalLoginRequired`. The user signs in through Codex.
- `chatgpt-plan` opens a browser for a new or existing Ash registration.
  [ChatGPT connection ownership](models/chatgpt.md) covers persistence,
  token refresh, disconnection and request binding.

Only the challenge and redacted account status cross the UI boundary.
Access tokens, refresh tokens, authorization codes and SecretStore bytes
stay out of RPC, IPC, logs and telemetry.

## 4. 最小公共边界

当前公共 trait 保持 consumer-owned，并要求 driver 保留 service 分配的 exact `LoginId`：

```rust
/// Starts and observes one provider-owned interactive account login.
///
/// Implementations keep provider credentials private. They may return only
/// redacted UI instructions and must make cancellation idempotent for one login.
pub trait InteractiveLoginDriver: Send + Sync {
    fn provider_id(&self) -> &'static str;
    fn read_account(&self) -> Result<Option<AccountSnapshot>, LoginError>;
    fn begin(&self, request: BeginLoginRequest) -> Result<BeginLogin, LoginError>;
    fn cancel(&self, login_id: &LoginId) -> Result<CancelLoginOutcome, LoginError>;
    fn logout(&self, account: &AccountRef) -> Result<(), LoginError>;
}
```

`BeginLogin` 是 tagged result，例如 `Browser { authorization_url }` 或
`DeviceCode { verification_url, user_code }`，而不是多个可混淆的 `Option` 字段。完成事件只携带
success/failure 与 redacted account snapshot。

不要在第一版预建“万能 OAuth driver”：resource/audience、dynamic client registration、device code、
workspace selection 和 consent semantics 不能由一个宽泛 DTO 正确覆盖。新增 Provider 时先定义其
正式能力和专用 adapter，再决定是否能复用此控制面。

### 登录事件与后台观察

[`LoginService`](../crates/login/src/lib.rs) 只取消仍活跃的准确 `LoginId`。
完成时先发布 `login_completed`，成功后再发布 `account_updated`。登出只交给匹配的驱动。
各供应商独立维护读取版本，期间发生登录、登出或更新会使该供应商的旧结果失效，不影响其他供应商。
`AccountMetadataRefresher` 在读取远端资料前核对账户，完成后重新读取脱敏快照，只有变化才通知客户端。

[共享观察器](../crates/subscriptions/src/lib.rs) 每 60 秒检查本机身份，每 5 分钟刷新远端目录。
外部凭据只提供脱敏的范围标识，不创建登录账户。范围变化或消失时先退役旧目录，
刷新后再次核验身份。同范围失败保留有效缓存，等待下一周期，窗口无需独立轮询。
App Server 将 `ModelsUpdate` 和 `ExternalModelsUpdate` 转成通知。

## 5. 依赖方向

```text
ash-app-server ──▶ ash-login
ash-chatgpt ──▶ ash-login / ash-secrets / ash-client
ash-kimi ──▶ ash-login / ash-secrets / ash-client
ash-supergrok ──▶ ash-login / ash-secrets / ash-client
ash-model-provider ──▶ ash-chatgpt     # consumes fresh ChatGPT API targets
ash-model-provider ──▶ ash-kimi        # consumes fresh Kimi API targets
ash-model-provider ──▶ ash-supergrok   # consumes fresh Super Grok subscription targets

ash-login -/-> ash-secrets
ash-login -/-> ash-api / ash-client / ash-http-client
```

The model provider resolves the authenticated target for the current session.
Signing in leaves the session's model selection unchanged.

## 6. 固定决策

1. `ash-login` 是登录控制面，不是 credential manager 或 OAuth protocol crate。
2. Each [ChatGPT connection](models/chatgpt.md) retains its own credential owner and Responses target.
3. Kimi 订阅使用本机 device OAuth、SecretStore 与 Kimi Coding API；`ash-kimi` 是 token lifecycle 的唯一 owner。
4. Super Grok 使用 xAI device OAuth 和订阅代理；`ash-supergrok` 持有凭据生命周期。BigModel 与 Z.AI Coding Plan 先只读检查 ZCode 账号；没有对应账号时使用浏览器授权，`ash-glm` 分别保存 Ash 登录后的账户及内部请求凭据。
5. Secret persistence 仍是各 credential owner 对 `ash-secrets` 的直接依赖；login service 不读取
   secret bytes。
6. API key 的录入可以由 App Server 的 settings command 触发，但它不是 OAuth login，不能进入 `LoginMethod`、由 `ash-login` 持有或作为登录失败后的降级。
