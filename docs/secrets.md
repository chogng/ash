# 凭据与秘密系统

> - 物理位置：`crates/secrets/`
> - Rust crate：`ash_secrets`
> - 层次：host secret persistence primitive
> - 当前实现：typed key/value、availability 与 `load/store/delete` port、profile 加密文件、OS keyring、ephemeral memory 与 unavailable backend
> - Crate 实现、安全义务与测试：[`crates/secrets/README.md`](../crates/secrets/README.md)
> - OS keyring adapter：[`crates/keyring-store/README.md`](../crates/keyring-store/README.md)
> - Direct-provider credential：[`model-provider.md`](models/model-provider.md#6-供应商凭据边界)
> - Interactive login control plane：[`login.md`](login.md)
> - App Server 登录控制面：[`app-server/api.md#11-account-与登录`](app-server/api.md#11-account-与登录)

## 快速理解

秘密存储只安全保存不透明字节；“这个秘密是什么、何时刷新、谁可以使用”始终由对应业务领域
负责。

| 调用方需求           | 秘密存储负责                                    | 秘密存储不负责                             |
| -------------------- | ----------------------------------------------- | ------------------------------------------ |
| 保存或读取一个敏感值 | 按不透明 `SecretKey` 执行 `load/store/delete`   | 解释它是 API key、OAuth token 还是其他凭据 |
| 在不同宿主持久化     | 使用 profile 加密文件或调用方注入的临时 backend | 替调用方选择账户、供应商或授权范围         |
| 后端不可用           | 返回明确错误                                    | 静默降级到不安全文件或普通配置             |
| 记录诊断信息         | 只记录脱敏错误和不敏感键                        | 输出秘密字节、认证标头或完整命令           |
| 删除秘密             | 返回已删除或不存在的明确结果                    | 撤销远端 token 或完成供应商登出            |

## 1. 结论

`ash-secrets` 是长期保留的独立基础设施 crate，但它不是 credential authority，也不是统一 OAuth
框架。它只回答一件事：

> 在不进入普通配置、日志、telemetry 或产品事件的前提下，按 opaque key
> 安全地读取、写入和删除 opaque secret bytes。

单独提取它的原因是 Provider credential、MCP OAuth、Plugin/Connector credential slot 等多个领域
都会需要同一种 host secret persistence；这些领域的登录协议和生命周期却并不相同。共享存储
primitive，不能共享一套虚假的 `CredentialManager`。

## 2. 所有权

### `ash-secrets` 拥有

- `SecretKey`、`SecretValue` 和 secret-store error；
- `SecretStore::load/store/delete`；
- profile 私有 file、OS keyring、ephemeral 与 unavailable backend adapter；
- Ash namespace isolation；
- secret value 的 `Debug` 脱敏和内存清理；
- backend access、atomic replacement、权限和 negative logging tests。

### `ash-secrets` 不拥有

- API key、OAuth token bundle、AWS/Google/Azure identity 的业务类型；
- Provider/account/workspace/tenant/credential revision；
- PKCE、browser callback、device-code、refresh、revoke；
- `Authorization` 或 Provider-specific header；
- endpoint、HTTP retry、SSE/WebSocket、telemetry；
- App Server RPC、Desktop 登录 UI；
- 哪个 Plugin/MCP/provider 可以使用哪个 secret 的 grant policy。

因此 secrets crate 中禁止出现 `OpenAiToken`、`AnthropicCredential`、`McpOAuthSession`、
`AccountSnapshot` 等领域类型。

## 3. 分层

```text
static declaration
  ash-config / model-provider-info
  └─ 只保存 CredentialRef、account selection、provider auth mode

domain runtime
  model-provider::credential / MCP auth / Connector auth
  ├─ 定义 direct credential/token 类型
  ├─ refresh、revoke、scope 校验
  └─ 把领域 identity 映射为 SecretKey

interactive login
  ash-login + provider-specific adapter
  └─ 只发布 redacted account 状态；是否使用 SecretStore 由 exact adapter 决定

secret persistence
  ash-secrets
  └─ load / store / delete opaque bytes

wire and transport
  ash-api          ── method/path/protocol headers/body/event codec
  ash-client       ── operation retry/framing/telemetry
  ash-http-client  ── HTTP + shared proxy/TLS/target policy
  ash-websocket-client ── WebSocket handshake/message transport
```

`ash-api`、`ash-client`、`ash-http-client` 和 `ash-websocket-client` 都不依赖 `ash-secrets`。它们接收已经构造完成的请求或已经解析的 sensitive transport value，不读取 secret backend，也不刷新 token。

## 4. 公共接口

```rust
pub trait SecretStore: Send + Sync {
    fn check_availability(&self) -> Result<(), SecretStoreError>;
    fn load(&self, key: &SecretKey) -> Result<Option<SecretValue>, SecretStoreError>;
    fn store(&self, key: &SecretKey, value: &SecretValue) -> Result<(), SecretStoreError>;
    fn delete(&self, key: &SecretKey)
        -> Result<DeleteSecretOutcome, SecretStoreError>;
}
```

- `SecretKey` 可记录，因为它必须是不含 secret/PII 的 opaque identity；
- `SecretValue` 不实现 `Clone`、`Display`、serialization，`Debug` 固定脱敏；
- delete 使用 `DeleteSecretOutcome::{Deleted, NotFound}`，不返回含义模糊的 `bool`；
- backend error 必须先净化，不能携带 secret、raw backend response 或完整 command line；
- store 不枚举所有 secret，避免领域绕过自己的 authority 扫描其他 namespace。

消费领域拥有 key schema。例如 Provider runtime 可以使用：

```text
provider/openai/account/{opaque-account-id}/api-key
provider/openai/account/{opaque-account-id}/platform-service-token
provider/kimi/current/oauth
```

这里的 account segment 必须是 opaque ID，不能直接放 email、token 或 workspace name。
[ChatGPT connections](models/chatgpt.md) have separate persistence rules.
For `chatgpt-subscription`, the profile stores the disconnect flag at
`provider/chatgpt-subscription/disconnected`. The login stays in Codex storage.
For `chatgpt-plan`, the profile SecretStore holds the Ash registration and
tokens under `provider/chatgpt-plan/registrations-v1`.

Kimi 的凭据和刷新由本机适配器及 profile SecretStore 负责。xAI 的 Ash 登录凭据也由其适配器保存在 profile SecretStore；只读复用 Grok 登录时，不复制其 token 到 Ash 存储，抓取的账户等级仅按当前令牌保留在内存中。各订阅的来源、等级和刷新规则见[订阅计划接入与额度](models/subscriptions.md#入口名称实际套餐与凭据归属)。
MCP/Connector 使用自己的 namespace，不能把 Provider key schema 当成通用 credential schema。

## 5. Backend 策略

长期 backend：

| Host                     | 默认 backend          | 说明                                                               |
| ------------------------ | --------------------- | ------------------------------------------------------------------ |
| 正式 Desktop             | 加密文件 + OS keyring | `<profile>/secrets/encrypted/values/` 保存密文，keyring 保存主密钥 |
| 源码 Desktop / 开发 Web  | 开发 profile 私有文件 | `<profile>/development-secrets/values/`，默认不访问系统 keyring    |
| CLI/TUI interactive      | 加密文件 + OS keyring | 与 Desktop 共用同一 profile authority；需可用的系统 keyring        |
| CI/exec                  | ephemeral / injected  | secret 由进程环境或调用方注入，不自动落盘                          |
| Standalone embedded host | injected              | host 必须显式注入与自己 authority 一致的 backend                   |
| Explicit keyring host    | OS keyring            | host 明确选择时直接保存业务凭据；默认组合只在 keyring 保存主密钥   |

生产 backend 必须一次实现完整的 `load/store/delete`。`LocalProfileRuntime` 为一个 profile 只打开一个 `ProfileSecretStore`，并把同一个 `Arc<dyn SecretStore>` 注入该 daemon 内所有 App Server connection、Connector、MCP 与 Provider credential adapter。

profile file backend 的最低要求：

- parent directory 私有，Unix file mode 至少 `0600`；
- Ash 专属文件名和 schema version；
- temp file + fsync + atomic replace；
- 并发写入有确定的 serialization；
- delete 清理 exact value file；
- error、backup、fixture 和 telemetry 不包含 secret。

`config.toml`、SQLite、Extensions cache 和普通 JSON 只保存 non-secret reference。daemon 默认将凭据认证加密后写入 `<profile>/secrets/encrypted/values/`。256-bit 随机主密钥由 profile 隔离的 `KeyringSecretStore` 保存。每个 profile runtime 在成功获取并验证主密钥后于 store 内持有 `SecretValue`，释放时清零；后续读写和状态查询复用该密钥。主密钥获取或校验失败不缓存结果，因此用户显式授权或恢复原始钥匙串条目后，同一个 runtime 可以重试。没有全局密钥或凭据值缓存，各次操作仍读取并认证最新文件。钥匙串锁定、条目删除或权限变更由重新打开的 runtime 观察；已有 runtime 持有的密钥不会立即失效。文件使用 AES-256-GCM、新随机 nonce、版本头及绑定文件名的附加认证数据；不同 key 的密文不能交换。私有权限、同步写入与原子替换继续适用，没有明文 fallback 或双写。

`store.lock` 跨进程序列化主密钥创建、迁移和文件操作。全新空库的读取和删除直接返回不存在，不分配主密钥；首次写入、显式 `check_availability` 或操作已有数据才初始化加密。迁移时将旧 `secrets/values/` 的明文逐项写入加密目录，重读校验持久密文后才删除对应旧文件。中断后可继续迁移，冲突时保留两份数据并返回错误。`key-check` 校验主密钥；已有密文但 keyring 条目丢失时不生成替代密钥。`FileSecretStore` 保留作为显式 backend 和迁移源。

构造 store 不访问系统 keyring；无法访问 keyring 时 App Server 仍可启动。`secrets/status` 返回 available、unavailable、accessDenied、keyMissing、corrupted、migrationFailed 或 failure，并验证已有密文完整性。状态不包含凭据、主密钥、路径或原始系统错误。前端保留已有的凭据遮蔽值，显示本地化恢复提示并提供显式重试；操作时的存储错误也通过稳定 `data.kind` 返回。查询可能触发初始化和迁移，因此协议按全局写操作串行。

本地 profile runtime 以 `SessionSecretStore` 统一选择活动存储。钥匙串不可用或拒绝访问时，各 Provider 转为本次运行共享的内存存储，后续后台操作不反复访问钥匙串。已有密文保持原样；不会隐式写入明文文件。`secrets/status` 保留原失败分类并附带 `storageType: "in-memory"`，账号界面只提示一次，模型设置允许使用临时凭据并显示退出后丢失的说明。缺失密钥、损坏数据和迁移失败继续返回错误，不触发该降级。显式授权成功后，先将本次内存写入和删除提交到持久存储，再切回持久读取；失败时继续使用内存，允许再次恢复。

macOS 的后台状态检查、启动和普通凭据操作保持静默；需要系统授权时返回 `accessDenied`。模型设置中的“授权系统钥匙串”或 `ash secrets authorize` 显式调用 `secrets/authorize`，允许本次调用显示系统授权窗口；用户主动选择 encrypted 存储也允许系统授权。授权不会让后续后台操作弹窗。

源码 Desktop 和开发 Web 由宿主传入 `ASH_USE_DEVELOPMENT_SECRETSTORAGE=1`，在独立开发 profile 的 `development-secrets/` 打开同一个 `ProfileSecretStore`，仅对没有持久模式且为空的存储初始化 `file`。后续启动保留显式模式和迁移日志；开发用户可通过已有存储切换操作测试 encrypted 模式。正式 Desktop 固定传入 `0`，覆盖继承环境中的开发标记；其他 host 未设置时保留原有加密默认值。变量只接受 `0`/`1`；测试的 `ASH_USE_INMEMORY_SECRETSTORAGE=1` 优先选择内存，不创建开发凭据目录。旧 `secrets/` 的密文及钥匙串主密钥原样保留，不自动解密、迁移或作为开发文件存储的备用读取来源。

profile 存储方式由唯一 `ProfileSecretStore` 保存于其根目录下的 `storage-mode`（正式 profile 为 `secrets/`，开发 profile 为 `development-secrets/`），不是目录级或 Session 配置。未设置时为 `encrypted`；用户可在模型设置中经说明及确认选择 `file`，或运行 `ash secrets mode file`。文件模式在存储根目录下的 `values/` 保存未加密字节，由现有私有目录、文件权限和原子 IO 保护；同账户进程可读。`ash secrets mode encrypted` 切回认证加密存储，`ash secrets status` 静默返回状态和当前模式。持久模式没有 `auto`，错误不会自动改变 encrypted/file 的选择。

`secrets/storageMode/set` 按 profile 全局写操作串行；同一 profile 的不同进程在 `store.lock` 下重新读取模式。切换会验证源数据，原子记录 `to-file` / `to-encrypted` 迁移状态，逐项写入并重读核对后才删除源值，完成后原子提交目标模式。重启或另一进程访问时先恢复未完成的迁移，不暴露部分目标数据。缺失原密钥、损坏或冲突会保留尚未迁移的数据并返回错误；不会生成替代密钥、自动切换或长期双写。

备份或移动 profile 时必须同时考虑 keyring 中的原始密钥与 profile namespace；仅复制密文不能恢复凭据。没有自动重置丢失密钥或密钥轮换功能。

Desktop 的通用存储状态与错误契约位于 `src/ash/platform/secrets/common/secrets.ts`。`ISecretStorageStatusService.readState()` 由同目录的 App Server adapter 对接 `secrets/status`，在 Editor 和 Agents 窗口各自的服务容器中注册；模型设置页直接消费该服务及其授权和存储切换操作。模型等领域的 RPC adapter 通过 secrets adapter 统一转换结构化存储错误，领域接口不转发通用存储状态。当前没有通用凭据存取或变更事件接口，待真实消费者需要时再补充。

Electron 自动化默认传入 `--use-inmemory-secretstorage`：网站密码只保存在 Main 进程内，HTTP/Proxy 认证只使用 Chromium 的进程内缓存，窗口内临时凭据仍由既有内存服务拥有；Main 将 `ASH_USE_INMEMORY_SECRETSTORAGE=1` 传给托管后端，使 profile runtime 选择同一个 `MemorySecretStore` 供各领域共享。凭据不会落盘，进程退出后丢失，内存模式不读取、迁移或删除已有持久凭据。独立 App Server host 也可显式选择该环境变量（`0` 或未设置保留默认加密存储，其他值拒绝启动）。

普通 Electron 测试不创建系统或临时钥匙串。Chromium cookie 加密绕过应用凭据服务，因此测试启动器在 macOS 另传 `--use-mock-keychain`，Linux 使用 `--password-store=basic`，测试数据仍限于隔离 profile。密码加密落盘及重启场景显式设置 `useInMemorySecretStorage: false`，验证生产编码和持久化流程，仍使用测试替身；这不代表验证了操作系统钥匙串集成。

### 本机用户确认

[`ash-user-verification`](../crates/user-verification/src/lib.rs) 在支持的 macOS 设备上通过 Secure Enclave
保管 P-256 私钥，生物识别确认后签署服务端挑战。调用方只取得公钥和签名证明，签名私钥不进入通用凭据库。
同一账号的操作使用跨进程文件锁互斥，`UserVerificationRequestGuard` 可取消等待并关闭系统提示。
其他平台须先检查提供方的可用性。

### Electron 内置浏览器认证

内置浏览器的 HTTP／代理认证由 Main 进程的 `BrowserView` 接收 Chromium `login` 事件，并通过现有 Workbench 输入对话框收集用户名和密码。`src/ash/platform/encryption/common/encryptionService.ts` 定义加密契约，`electron-main/encryptionMainService.ts` 封装 Electron `safeStorage`；Main 启动时注册唯一 `IEncryptionMainService`，浏览器通过构造注入使用它。该服务只处理加解密，不保存业务凭据，也不替代 Rust profile `SecretStore`。

用户明确勾选记住凭据、浏览器存储会话为 Global／Workspace 且系统加密可用时，Main 才把版本化密文写入应用存储。键按浏览器存储会话和认证保护域隔离；保护域包括目标协议、是否代理、主机、端口、认证方案和 realm，解密后的内容同时校验存储键。用户名和密码不进入浏览器事件、普通配置或日志，Renderer 不回读已保存的值。Linux `basic_text` 不视为浏览器可用的安全存储；不可用、解密或写入失败不降级保存明文，仍允许用户本次登录。

临时会话不保存凭据；Agent 隔离会话拒绝认证挑战，不读取用户凭据。导航、关闭和超时取消待处理认证，迟到响应不生效。错误凭据的下一次挑战重新提示，并清理被拒绝的已保存值；损坏或无法解密的值保留，直到用户明确选择替换或清除。清除浏览器数据会取消共享此 Electron 分区的各窗口认证请求、删除该存储会话保存的凭据并清空 Chromium 认证缓存。

网页表单密码由独立的 `BrowserPasswordMainService` 拥有，复用同一个加密服务与 application storage。记录按浏览器存储会话、精确来源及用户名绑定后整体加密，磁盘键只包含会话标识与摘要。Settings 的 Browser 页面提供账号搜索、编辑、删除及保存／填充开关；管理 IPC 只读取账号元数据，不提供已有密码回读。修改时需输入新密码。损坏记录保留并显示数量，明确清除时才删除。

隔离 preload 接受用户交互后的顶层、可见、同源登录表单，不限制表单 method，也支持阻止默认提交后使用 Fetch／XHR 的表单，以及带 form role 或具有明确共同容器的 SPA 登录控件。按钮、Enter 和 submit 在页面处理事件前捕获输入；跳过新密码、自动完成关闭、多密码及验证码字段。用户名优先的分步流程把账号暂存于所属 Main 页面最多两分钟，可跨同源文档延续，跨来源导航、关闭或清除会立即取消。账号步骤的填充消息不携带密码，密码步骤按该页面暂存的用户名选择账号，重试不会丢失账号。密码候选最多保留一分钟；登录及可见验证码字段消失后才询问保存或更新；这是一种页面状态启发式，并不保证网站认证成功。填充仍需用户与表单交互，多账号时选择账号，且不覆盖用户已输入的密码。Main 在读取前后核对实际文档、来源、表单令牌与存储会话；导航、超时、关闭和清除取消待处理请求。Agent 与临时页面不保存或填充账号。网页主世界没有凭据桥接 API；填入网站的密码仍受该网站脚本控制。Cookie、站点存储及其持久化继续归 Electron `Session`，通用加密接口不会为全部站点数据额外加密。

## 6. 生命周期与一致性

`ash-secrets` 不提供跨多个 key 的业务事务。领域 runtime 负责：

1. 验证新 credential/token bundle；
2. 编码成有 schema version 的领域 payload；
3. store 到 exact `SecretKey`；
4. 持久化成功后才发布不含 secret 的 account/credential revision；
5. logout/revoke 时，即使远端 revoke 失败也执行本地 delete；
6. credential rotation 后使旧 materialized request snapshot 失效。

同一个 credential 的 single-flight refresh 属于 Provider/MCP/Connector auth manager，不属于
secret backend。Backend 可以序列化物理写入，但不能推断 token expiry 或 account identity。

## 7. 当前实现位置

```text
crates/secrets/
├── BUILD.bazel
├── Cargo.toml
├── README.md
└── src/
    ├── lib.rs
    ├── error.rs
    ├── value.rs
    ├── store.rs
    ├── memory.rs
    ├── file.rs
    ├── encrypted_file.rs
    ├── encrypted_file_tests.rs
    ├── file_windows.rs
    ├── secrets_tests.rs
    └── file_tests.rs
```

```text
crates/keyring-store/
├── BUILD.bazel
├── Cargo.toml
├── README.md
└── src/
    ├── lib.rs
    └── lib_tests.rs
```

文件 backend 的跨平台实现位于 `ash-secrets/src/file.rs` 和 `file_windows.rs`。OS keyring adapter 位于独立的 `ash-keyring-store`，避免基础 value/port crate 强制引入平台 credential 依赖。

## 8. 交互式敏感输入

> 状态：Proposed。持久凭据存储已经实现；模型或工具运行中由用户临时提供的敏感回答尚未形成完整端到端契约。

交互式敏感输入不是 `SecretStore` 的另一个写入口。产生请求的业务领域拥有问题和用途，App Server 把请求发送给准确的 renderer，用户界面使用受保护输入控件收集回答，并把值一次性交给等待中的调用；除非用户明确选择保存为某个领域凭据，否则不得持久化。

该路径必须保证：

- 普通 transcript、Thread Item、rollout、Debug、错误、观测数据和剪贴板历史不包含原值；
- 请求绑定准确的 connection、Thread、Turn 和交互 ID，只能回复一次，取消、超时、窗口关闭和重连都有明确终态；
- 领域调用方只在内存中持有完成当前动作所需的最短时间，使用后清理；
- “敏感”只改变传输、展示和记录规则，不自动授予工具、网络、账户或外部修改权限；
- 只有明确的“保存凭据”流程才能把值交给对应领域的凭据 owner，再由该 owner 写入 `SecretStore`。

ChatGPT 订阅的 `isSecret` 请求是首个明确消费者，完成门见 [ChatGPT 验证范围](models/chatgpt.md#验证)。

## 9. 依赖方向

允许：

```text
model-provider direct credential ──▶ ash-secrets
MCP runtime ─────▶ ash-secrets
Connector auth ──▶ ash-secrets
login adapter ───▶ ash-secrets       # only when the provider owns token persistence
App Server composition ──▶ domain auth services
```

禁止：

```text
ash-secrets ──▶ model-provider / MCP / Plugin / ash-api / ash-client / ash-http-client / ash-core
ash-api ──────▶ ash-secrets
ash-client ───▶ ash-secrets
ash-http-client ──▶ ash-secrets
ash-core ─────▶ ash-secrets
ash-config ───▶ secret value
Desktop renderer ──▶ SecretStore
```

## 10. 测试门

- load/store/replace/delete/not-found contract；
- `SecretValue` 的 `Debug` 和 error negative logging；
- invalid/control-character key rejection；
- namespace collision；
- concurrent backend access；
- backend unavailable/access denied 分类；
- OS keyring adapter contract 的完整 round trip；真实平台 keyring round trip 由 opt-in host test 验证；
- file backend 的完整 round trip、permission、atomic replace 与 stale staging cleanup；
- 加密文件的重启、明文迁移、并发初始化、密文篡改/交换、丢失/错误主密钥、迁移中断与不可用 keyring；
- `secrets/status` 与操作错误不把存储失败解释为凭据缺失，不输出原始错误；
- logout/delete 后 exact value file 不可读取；
- 除明确的 `provider/apiKey/set` 和 `provider/probe` 输入外，App Server 响应、Thread event 和 rollout 不含 secret 值。

## 11. 固定决策

1. 长期保留独立 `ash-secrets` crate。
2. 删除 `ash-credentials`；不建立同义的统一 credential/OAuth authority。
3. Direct-provider credential 属于 `ash-model-provider`，interactive login 属于 `ash-login`；
   MCP/Connector 各自拥有登录状态机。
4. secrets 只保存 opaque bytes，不理解 token 或 account。
5. Config 只保存 reference，不保存 secret。
6. API/client/Core 不读取 secret store。
7. 本地 composition 默认使用认证加密文件，随机主密钥保存在系统 keyring；Unix 强制 0700/0600，Windows 使用 owner-only protected DACL、staging sync 和 atomic replacement。
8. `ash-keyring-store` 是默认加密文件 backend 的主密钥 facility，也可由 host 显式注入为直接凭据 backend；两种模式不 fallback 或双写。
9. `LocalProfileRuntime` 拥有一个 profile 的唯一 `SecretStore`；共享 profile runtime 时注入不同 store 会直接拒绝，不形成第二套 credential authority。
10. `provider/apiKey/set` 与 `provider/probe` 可把新 key 交给受信任的 App Server；后端不提供读取已存 key 的接口。local composition 将同一个 `SecretStore` 注入模型、Connector、MCP 与订阅认证 adapter。订阅 token 只在本地 credential owner 与单次模型请求之间流动，不进入 Core Agent Loop 状态。

## 12. 模型 API key 的进程边界

产品模型的 API key 由受信任的 App Server 接收并管理。`provider/apiKey/set` 写入当前 profile 的 `SecretStore`；`provider/list` 只返回是否已配置，`provider/remove` 清理被删除连接的 key。`ash-model-provider` 在发起 HTTP、Responses WebSocket、Realtime 或 Live 请求时解析凭据并生成鉴权标头。CLI/TUI 通过同一 App Server 协议管理 key；Desktop 的 Chat Settings 可查看提供者的配置状态，并用遮蔽输入框录入或替换 key，不提供已存 key 的回读。

| 能力                         | 所有者                                |
| ---------------------------- | ------------------------------------- |
| Key 录入、状态和删除命令     | App Server 协议与 `ash-app-server`    |
| Key 校验、存储映射、请求鉴权 | `ash-model-provider` 与 `ash-secrets` |
| 模型 HTTP/WebSocket 协议     | `ash-api`、`ash-websocket-client`     |
| 沙箱命令流量与审批           | `ash-network-proxy`、执行与策略领域   |

这种边界允许 App Server 在录入和调用时接触明文 key；同用户且能访问 App Server 的客户端也可提交新 key 或使用已配置的模型。修改供应商的 `baseUrl` 后，下一次调用会把该供应商已存的 key 用于新目标，因此配置写入者与 key 录入者属于同一信任域。profile 文件权限保护落盘值，但不提供“App Server 不能读取 key”或“每次修改都由系统身份确认”的保证。无需安装独立模型服务，也不要求旧 profile key 重新录入；已有 key 沿用同一存储位置。不得把模型 key 自动交给沙箱命令或网络代理。

macOS 的 App Server 协议和本地 WebSocket 握手已用假 key 自动测试。Linux GNU/musl 与 Windows x64/ARM64 的真实机器构建、profile 权限、录入/轮换/删除及 HTTP、Responses WebSocket、Realtime、Live 调用仍需分别验收；未执行这些实机检查前，不宣称对应平台已通过产品验收。真实供应商凭据与系统网络的端到端调用也尚未在本次改动中验证。
