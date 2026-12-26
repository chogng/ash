# Kimi Code 连接

Ash 将自己的 Kimi Code 登录与本机 Kimi Desktop、Kimi Code CLI 的连接分开。三者的模型分别使用 `kimi/<型号>`、`kimi-desktop/<型号>` 和 `kimi-cli/<型号>`；凭据各自独立。其他订阅的对比见[订阅计划接入与额度](../subscriptions.md)，套餐名称见[订阅套餐一览](plans-and-pricing.md)。

## 登录与凭据

`kimi-subscription`：用户从 `/config → Providers → Kimi` 发起设备码登录。Ash 展示授权地址和一次性代码；登录成功后，`ash-kimi` 把凭据保存在 Ash profile SecretStore，并负责续期和登出。账户接口只返回可展示的状态，不返回 access token 或 refresh token。

模型请求使用固定的 `https://api.kimi.com/coding/v1/chat/completions`。Kimi Code 订阅与 Kimi 开发者 API 使用不同的凭据和请求目标；一次订阅请求失败不会改用 API 密钥。[`ash-kimi`](../../crates/kimi/src/lib.rs) 使用 Ash 的客户端标识、版本、平台和随机设备 ID，设备授权参考
[Kimi CLI](https://github.com/MoonshotAI/kimi-cli/blob/main/src/kimi_cli/auth/oauth.py) 与 [Kimi 适配器](https://github.com/router-for-me/CLIProxyAPI/blob/main/internal/auth/kimi/kimi.go)。
账户 ID 为设备 ID 的 SHA-256 摘要，续期不变，重新登录则更换。额度、刷新和登出必须使用 `account/read` 返回的当前 ID。
令牌轮换时整体替换 `provider/kimi/current/oauth`，设备 ID 和令牌不进入 RPC、日志或历史。

`kimi-desktop`：本机安装并登录 Kimi Desktop 后，Ash 只读使用 `daimon-share/daimon/runtime/kimi-code/config.toml` 中的 `daimon-kimi-code` 凭据。每次模型请求都重新读取当前凭据，请求目标是 `https://agent-gw.kimi.com/coding/v1`。Kimi Desktop 负责维护凭据和登出。Desktop 网关的 `/models` 决定可用型号，与 Ash 模型目录同 ID 的条目共用模型描述。可以用 `/model kimi-desktop/k2d8-preview` 选择 Desktop 网关返回的该型号。

Desktop 网关的 `context_length` 可能包含 XL 档上限，即使当前账号只能使用标准档。Ash 的普通请求使用标准档，窗口取网关声明值和 262,144 token 中的较小值。Ash 不会自动启用额外计费的 XL 档。

`kimi-cli`：Ash 读取 `KIMI_CODE_HOME` 或 `~/.kimi-code/config.toml` 中 `managed:kimi-code` 的 OAuth 文件引用，并从 `credentials/` 读取当前 access token、从 `device_id` 读取登录设备标识。模型来自 CLI 配置端点的 `/models`。Ash 不修改 CLI 配置或凭据；CLI 负责续期。令牌过期后须在 Kimi Code 中刷新，Ash 会重新读取。只有源码、没有 CLI 登录凭据时，这条连接不会就绪。

Ash Code 的 `/model` 与 Ash Desktop 模型选择器从后台读取当前凭证范围的缓存模型目录；共享后台发现外部连接模型，读取列表本身不发起网络请求。凭证变化时，上一范围的模型会退役；同范围临时网络失败保留已知元数据。可分别用 `kimi-desktop/<型号>`、`kimi-cli/<型号>` 选择。

绑定请求时，`kimi/<型号>` 优先使用当前 Desktop 订阅确认提供的同一型号，其次使用 Ash OAuth。`kimi-desktop/<型号>` 在 Desktop 无法提供该型号时，可用 Ash OAuth 目录中已确认的同型号接续。身份按型号 ID 匹配，已绑定的请求保持自己的连接。Agent Window 的 Kimi 订阅设置优先显示 Desktop。`/config → Providers → Kimi` 和 `/usage` 管理 Ash 自己的 OAuth 登录及额度。

## 套餐与额度

Agent Window 复用 Kimi Desktop 时，模型列表和订阅页都显示“Kimi”。在“设置 → 订阅 → Kimi”下展开“订阅额度”，可查看 Kimi 返回的套餐名称、月度共享额度的剩余和已用比例，以及本期结束时间。Kimi Code 用量计入同一份额度。仅当会员接口未提供月度用量时，Ash 才查询桌面端网关的总额度和重置时间。

会员请求使用 `daimon/config.json` 的 `credentials.kimiWeb`，先核对同文件中的 `kimiCode` 与运行配置，
再检查会员令牌主体和用户身份。`GetSubscription` 返回套餐，`GetSubscriptionStats` 返回月度用量，缺失时查询网关 `/usages`。
开启续期后，查询时仅在令牌过期或剩余不足 60 秒时串行刷新，写回前核验主体、有效期和当前登录。会员令牌不参与模型请求。

默认由 Kimi Desktop 维护会员登录。会员登录过期后，打开 Kimi 桌面端，再重新打开 Ash 的“订阅”。若仍未恢复，请在桌面端重新登录。会员登录过期不影响仍然有效的模型连接。

“自动续期 Kimi 会员登录”默认关闭。开启后，Ash 将当前会员登录凭据保存在本机凭据库中，查询套餐和用量时按需刷新。此选项不会自动续费。关闭选项或在 Ash 中退出登录会删除 Ash 保存的会员凭据。桌面端更换登录凭据后，新登录需要单独开启自动续期。

点击“退出登录”会在当前 Ash 配置中断开复用，Kimi Desktop 保持登录。已有 Ash OAuth 登录时，Kimi 请求会使用该登录作为回退。

有可复用凭据时，后台暂停刷新 Ash OAuth 账户，保留原凭据供请求回退，回退时按需续期。Ash OAuth 是唯一可用连接时，后台通过 `/coding/v1/me` 更新昵称、邮箱和套餐。`account/rateLimits/read` 查询 `/coding/v1/me` 和 `/coding/v1/usages`，`/usage` 显示服务端实际返回的五小时、每周和每月额度窗口及重置时间。某个窗口未返回时不补造数值；月度 Code 用量占月度总量的份额不显示成独立额度。每次运行 `/usage` 都重新查询，登录状态本身不代表套餐或额度已核实。
