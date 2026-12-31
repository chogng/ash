# 外部服务连接系统

> [`ash-connectors-extension`](../crates/ext/connectors/src/lib.rs) 提供连接状态、目录和认证服务，调用方使用 `connectors`。
> Package 入口：[`core-plugins.md`](../crates/docs/core-plugins.md)。
> Plugin 声明与目录集成：[`plugins.md`](plugins.md)。MCP 调用边界：[`mcp.md`](mcp.md)。
> 当前状态：Connector domain、SQLite authority、API-token connect/disconnect、App Server 协议、
> package-rooted Plugin activation、ready/standalone MCP composition、模型安全点 registry replacement、
> in-flight dispatch drain、profile 私有文件与可注入 OS keyring `SecretStore`、OAuth PKCE 状态机和产品连接入口已实现。
> Desktop loopback 浏览器回调、通用 device poll、OAuth App Server 控制面、refresh/revoke、GitHub
> brokered PKCE 与 public-client device adapters 已接通；正式 package 已内置通用 Extensions
> endpoint 与固定 TUF root，Connector 产品发行仍需注入真实 broker URL/client ID。

## 快速理解

Connector 管理外部服务的连接状态和授权账号。市场插件可以用 `mcpServer` 引用同包 HTTP MCP 服务，认证成功后由宿主装配工具。也可以省略该字段，由宿主按完整连接器 ID 匹配已注册的 OAuth Provider。后者只提供账号操作，登录成功不会自动注册工具。Legacy Plugin declaration 仍作为本地兼容来源。

Connector 不要求用户登录 Ash，连接的账号是 GitHub、Slack、Google Drive 等外部产品账号。

Extensions 使用一个“连接”列表，服务账号和独立 MCP 服务器使用同一入口，列表不再按实现类型分组。
详情页说明连接方式、账号授权、服务器运行状态、工具和可用操作。
“添加连接”提供服务账号和自定义 MCP 服务器两条路径。服务账号从已安装插件提供的服务目录中选择，再按服务支持的方式登录或使用 API 令牌授权；没有可用服务时提示先安装相应插件。自定义服务器选择 HTTP 或本地进程（stdio）后进入配置。授权成功后打开连接详情，后续授权和运行状态仍由各自领域管理。
账号关联的 MCP 声明和运行实例只在账号详情中展示，可从详情打开对应 MCP 的运行状态与工具信息；
它们不再作为列表中的重复条目。相同显示名的独立服务器仍然保留，列表计数和搜索使用去重后的条目。
搜索使用 `@connections`，原 `@connectors` 继续作为兼容别名。

后端目录的 `runtimeServerId` 表示 MCP 声明标识，`mcpServerId` 表示账号运行实例标识。仅由 Provider 管理的账号这两个值都为 `null`，详情只展示账号状态和可用操作。绑定 MCP 的账号按精确标识去重，运行状态从 MCP 快照独立读取。

市场包管理器用同一份安装快照读取账号和工具声明。验证或装配失败时，`connector/list` 的 `packageIssues` 按包 ID 返回原因，该包的账号和工具都不进入运行目录。其他包继续生效。问题出现或解除时，目录代次随之更新。整体存储读取错误仍会传给调用方。

| 用户场景                             | 系统发生什么                                                             | 不会自动发生什么                                  |
| ------------------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------- |
| 安装 GitHub Extensions Plugin bundle | Manager 只安装一次，Connector/MCP consumer 分别读取 exact capabilities   | 不连接 GitHub、不启动 MCP                         |
| 启用 legacy GitHub Plugin            | 兼容 contribution 提供 GitHub Connector declaration                      | 不建立远端安装旁路                                |
| 查看未连接的 GitHub                  | Connector 以 `Connect` candidate 出现在 discovery                        | 不向 Agent 暴露 GitHub tools                      |
| 完成 GitHub OAuth                    | 认证 owner 保存 secret，并向 Connector 发布 non-secret account/reference | Connector 不读取 token bytes                      |
| 服务账号登录成功                     | 可查看账号并管理授权。绑定 MCP 时宿主可按策略启动对应服务                | 不自动获得工具调用权限                            |
| 用户取消连接 GitHub                  | 保存 `enabled = false`，推进 connection generation，撤销 ready binding   | 保留账号授权、凭据、Plugin package 和 Thread 历史 |
| 用户直接配置 MCP server              | 经过配置、凭据和策略解析后直接进入 MCP runtime                           | 不必须伪造 Plugin 或 Connector                    |

## 1. 结论

系统边界固定为：

> Extensions Manager 管 package lifecycle，Connector 管外部账号连接，MCP 管协议会话与能力调用，Tool 是 Agent 最终消费的能力。

| 对象                      | 回答的核心问题                                        | 产出                                                             | 不拥有                                         |
| ------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------- |
| Extensions package/bundle | “一次安装提供哪些 capabilities？”                     | 带版本、摘要和来源的 capability declarations                     | enable/grant、外部账号、MCP session            |
| Legacy Plugin             | “本地兼容包当前启用了哪些贡献？”                      | generation-bound contribution declaration                        | 远端安装、外部账号、MCP session                |
| Connector                 | “这个外部产品连上了吗，连的是哪个账号？”              | generation-bound connection state 和 ready runtime binding       | Plugin package、secret bytes、MCP transport    |
| MCP                       | “如何与 capability server 建立会话并发现、调用能力？” | session、capability catalog、绑定和调用结果                      | Plugin/Connector authority、每次 Tool approval |
| Tool Registry / Core      | “Agent 当前可以调用什么，这次调用是否允许？”          | provider-independent Tool definition、approval 和 durable result | Plugin 安装、connect/OAuth lifecycle           |

```mermaid
flowchart TD
    subgraph P["Extensions bundle / legacy Plugin：声明来源"]
        PC["ConnectorContribution"]
        PM["McpServerContribution"]
        PO["Skill / static asset / other contributions"]
    end

    PC -. "optional mcpServer" .-> PM
    PC --> CP["Connector definition + Plugin provenance"]
    CP --> C["Connector runtime：account / state / generation"]
    A["Auth adapter + Secrets owner"] -->|"account + credential reference"| C
    C -->|"connected + enabled + mcpServer"| B["Ready MCP binding"]
    C -->|"provider only"| PA["Account operations"]
    C -->|"disconnected"| D["Catalog discovery：Connect"]
    PM -->|"unbound and validated"| M["MCP runtime：session / list_tools / call_tool"]
    PM --> B
    U["User / Directory MCP configuration"] --> M
    B --> M
    M --> T["Tool Registry / Core / Agent"]
    PO --> O["Corresponding contribution consumer"]
```

安装插件只登记声明。仅由宿主 Provider 管理的账号可以登录和断开，MCP 运行时会跳过这类账号，连凭据也不会读取。绑定了 MCP 的账号需要已连接且已启用，宿主才会装配对应的工具服务。通过校验且未绑定账号的 MCP 服务可以独立启动。

### 1.1 关系是组合，不是运行时包含

- Extensions bundle 可以同时携带 Connector 和被它引用的 MCP capability；Manager 只拥有 package、artifact 与 lease，`ext/mcp` 负责 exact binding。
- Legacy Plugin 包可以声明 `ConnectorContribution` 与 `McpServerContribution`，但兼容 authority 只负责本地 enable/grant 与 immutable activation。
- Connector runtime 消费 Connector declaration 并发布连接状态；OAuth/API-key 交互由认证 adapter 执行，secret bytes 由 Secrets owner 保存。
- Ready binding 只是“已可以 materialize 哪个 runtime”的 generation-bound 描述，不是 live MCP session 或 Tool binding。
- MCP runtime 消费 ready binding 或独立 MCP declaration，建立 session 并向统一 Tool Registry 贡献能力；Tool 不回归 Connector 或 Plugin 所有。

## 2. 所有权边界

[App Server 的 `ash_apps`](../crates/app-server/src/ash_apps.rs) 把内置应用和宿主提供的登录方式注册到 [`ash-connectors`](../crates/connectors/src/lib.rs)。注册表按配置档共享，每个工作目录按当前账号版本加载可用的 MCP 服务。原生和 MCP 工具使用同一份应用权限，保存授权时校验工具定义，调用时重新核对授权。账号凭据和 MCP 会话由各自的适配器管理。

| Owner                                | 拥有                                                                                          | 明确不拥有                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `ash-plugin`                         | Plugin manifest 与 `ConnectorContribution` 定义                                               | 安装、启用、外部账号、OAuth、MCP session       |
| `ash-core-plugins`                   | package artifact/install/update/uninstall、enable/grant provenance、exact capability 与 lease | 外部账号、OAuth、MCP session                   |
| `ash-connectors`                     | 应用注册、登录方式选择、工具集归属、工具目录与权限校验                                        | 凭据、MCP 会话、工具执行                       |
| `ash-connectors-extension`           | 身份、定义、连接状态、目录发现、SQLite authority、API-token/OAuth 编排                        | secret backend、MCP session、Tool execution    |
| Connector auth adapter（同一 crate） | provider 授权协议、凭据交换、刷新与撤销                                                       | Plugin package、连接状态持久化、Tool execution |
| `ash-mcp-extension`                  | ready declaration 到 live MCP tools runtime 的 host integration                               | Connector account authority                    |
| `ash-tools` / Core                   | Tool registry、approval、durable execution                                                    | Connect/OAuth lifecycle                        |

Connector account 不是 Ash account。Ash login 只能作为云端 directory、同步或 managed policy 的可选
adapter；不得成为 `ConnectorId`、connection generation 或本地 runtime readiness 的前置条件。

## 3. 当前执行路径

[声明读取器](../crates/ext/connectors/src/declaration.rs)通过所属执行环境的 `FileSystem` 限量读取声明。
[`ConnectorCatalog`](../crates/ext/connectors/src/catalog.rs) 在生产环境通过 `from_activation` 使用已激活包的完整摘要。
`from_packages` 接受指定包集合，不提供激活代次。`from_manifests` 只读取清单，无法覆盖外部 MCP 定义文件的内容。
重复标识、无效声明、空标识和含控制字符的展示文本会被拒绝。

### 连接和调用

以下流程适用于支持 API 令牌的连接器。仅由宿主 Provider 管理的账号使用注册的 OAuth 流程，拒绝手动提交 API 令牌。

1. Extensions 路径由 Manager 返回同一 digest 内的 exact Connector/MCP capabilities；legacy 路径由 `PluginActivationSnapshot::resolve` 固定不可变激活快照。两者在扩展内转为带 package digest 的 `ConnectorDefinition`。
2. App Server 通过 `connector/list` 返回不含 credential reference 的状态；`connector/connect/apiToken` 接收一次性 secret DTO。
3. `ConnectorCredentialService` 先提交 `Connecting`，再把 token 写入 `SecretStore`，最后向 `ConnectorAuthority` 提交只含 account 与 opaque reference 的 `Connected`。
4. SQLite authority 在一个事务中追加状态事件与 retry receipt；重复 command ID 只重放完全相同的请求。
5. 本地 composition root 从 Manager/legacy activation 自动构造 MCP provider，并订阅 Extensions installation、Plugin activation、Config、Connector generation 与 MCP `tools/list_changed`；完整启动下一代 runtime 后替换 MCP tool port。
6. 每个 Connector MCP call 在 prepare 和真正 dispatch 前复核 connector ID、connection generation 与 definition digest；disconnect 提交和 dispatch 使用同一 authority lock 线性化，已开始调用先排空，后续调用被拒绝。

```mermaid
flowchart TD
    API["connector/connect/apiToken"] --> B["BeginConnect receipt"]
    B --> S["SecretStore::store"]
    S --> C["CompleteConnect receipt"]
    C --> N["connector/changed"]
    N --> R["Config + Connector reconcile"]
    R --> M["ConnectorMcpRuntimeProvider"]
    M --> T["MCP Tool port"]
    T --> F["live authority fence"]
    D["connector/disconnect"] --> F
```

### OAuth 连接

[`ConnectorOAuthService`](../crates/ext/connectors/src/oauth.rs) 使用随机 state 和 PKCE S256，
严格匹配回调地址并校验连接代次。流程标识、state 和 verifier 只保存在内存中。
回调只能消费一次，过期、state 不符或凭据写入失败时，本次连接转为 `Unavailable`。

[设备授权](../crates/ext/connectors/src/device_oauth.rs)只在内存中保留设备码，遵守服务端轮询间隔、过期和取消要求。
收到 `slow_down` 后将轮询间隔增加 5 秒。两种授权方式共用连接状态机，服务商适配器负责各自的协议。
SecretStore 分开保管访问令牌与生命周期凭据。MCP 运行时只取得访问令牌，刷新和撤销所需的凭据仅供认证服务使用。

The [GitHub authentication extension](../extensions/github-authentication/README.md#connector-authorization) implements brokered PKCE and device authorization for configured GitHub connectors. The connector service selects the configured flow and reports it as unavailable if the provider is missing or disabled.

## 4. 身份、凭据与 generation

| 值                              | 含义                                        | 不能替代                                  |
| ------------------------------- | ------------------------------------------- | ----------------------------------------- |
| `ConnectorId`                   | 一个 connectable product declaration        | Plugin ID、account ID                     |
| `ConnectorAccountId`            | provider 返回的外部 account/tenant identity | Ash user ID                               |
| `ConnectorCredentialRef`        | auth owner 可解释的 non-secret reference    | access/refresh token bytes                |
| `ConnectorConnectionGeneration` | connect/revoke attempt 的单调身份           | MCP catalog generation                    |
| `ConnectorSnapshotGeneration`   | 一次 immutable Connector catalog projection | config revision、Tool registry generation |

[连接状态机](../crates/ext/connectors/src/connection.rs)在开始连接时递增连接代次并进入 `Connecting`。
只有当前尝试可以发布 `Connected`，`Unavailable` 也须匹配当前代次。重连与断开都会推进代次，
每次状态变化也会推进快照版本。旧回调、旧刷新结果和过期客户端命令不能恢复已撤销的连接。

[定义摘要](../crates/ext/connectors/src/definition.rs)包含服务标识、运行时绑定、授权版本和可选的 MCP OAuth 资源地址，排除展示文案与凭据。插件来源使用完整包摘要。
定义变化后，已连接账号转为 `ReauthorizationRequired`，保留账号信息并停止提供调用入口。

[`ConnectorAuthority::apply`](../crates/ext/connectors/src/authority.rs) 校验预期版本，在同一 SQLite 事务中提交事件和命令回执。
相同命令重放返回原结果，同一标识对应不同内容则返回 `CommandConflict`。`open_sqlite` 恢复最新状态和回执。
App Server 通过 `StateRuntime` 提供数据库路径，文件权限、WAL 和等待超时沿用 `ash-sqlite` 的配置。

连接意图由 `ConnectorConnection.enabled` 与账号授权一起保存在 Connector authority。Desktop 详情头部的共享开关和 TUI 的连接切换调用 `connector/enablement/set`：关闭后保留 account 与 credential reference，但 `ready_entries`、runtime admission 和 MCP materialization 均停止提供该连接；重新打开复用原授权和凭据。每次切换都推进 connection 与 snapshot generation，并排空旧代次的调用；重启从 SQLite 事件恢复相同意图。授权定义变化仍要求重新授权。

OAuth refresh/revoke 可以在连接关闭时通过账号生命周期租约访问原凭据。显式退出登录、撤权及 `connector/disconnect` 的遗留凭据清理流程继续清除授权；共享连接开关仅改变运行意图。

## 5. 安全与失败语义

- Connector snapshot 只持有 credential reference，不持有 secret bytes。
- disabled、disconnected、connecting 和 unavailable entry 都不能输出 ready runtime binding。
- connect/revoke command 必须由 durable authority 按 expected generation 复核，不能信任客户端 snapshot。
- MCP tool 仍经过普通 registry collision、policy、approval、durable Tool Call/Result 和 recovery。
- Extensions/Plugin 验证只证明 declaration/package 合法，不证明外部服务可信或未来调用已批准。

[API 令牌断连](../crates/ext/connectors/src/auth.rs)先停止调用，再清理凭据。清理失败返回 `RetryRequired`，连接保持断开。
需要远端撤销的 Connector OAuth 流程则先请求服务商撤销，成功后才提交本地断连。远端失败时保留原连接供重试。
认证码、设备码和刷新令牌不得写入事件或命令回执。

运行 `just check ash-connectors-extension`、`just test ash-connectors-extension` 和 `just rust-warnings ash-connectors-extension`
检查目录发现、代次校验、SQLite 恢复、重放和认证。跨服务调用还需检查 MCP 测试和 App Server 的 `connector_operations_tests`。

## 6. 产品接入与部署边界

Connector 的 identity、双 generation、SQLite authority、exact retry receipts、重新授权和 secret cleanup 由前文维护。已接入 API-token、OAuth state/PKCE/exchange 与 refresh/revoke；远端 revoke 失败保留本地连接供重试。Desktop 提供 browser/device 交互，Browser host 与 TUI 提供 device 交互，TUI 另支持列表、断开与通知刷新。

本地默认 persistence 使用 profile 加密文件与 keyring 主密钥；系统钥匙串保留为显式 host 注入选项，daemon 默认不请求许可。legacy Plugin 与 Extensions bundle 通过 exact package/digest、Manager lease 和 activation 接入 Connector/MCP runtime；安装、更新、卸载与 `tools/list_changed` 使用现有 safe-point rebuild 和 dispatch fence，不另建状态机。

产品部署入口为 `LocalProductServicesConfig` / `--product-services PATH` /
`ASH_PRODUCT_SERVICES_PATH`。该只读 JSON 可声明通用 Extensions Manager registry、broker URL 和 public client ID，不允许
client secret；`trustedRoot` 必须是配置文件目录内的普通相对路径，distribution/broker base URL 必须是无
credential/query/fragment 且以 `/` 结尾的 HTTPS URL。普通 Plugin manifest 和 user config 不能提供这些发行信任材料。官方 Extensions 的配置和 root 已由
package 从 `resources/product-services/` 携带，远端签名 metadata 与 package 由独立 registry 发布。真实 broker 部署和其他服务 adapter 仍需按各自接入条件完成；它们必须复用现有 authority、SecretStore、App
Server safe point 和 MCP dispatch fence，不得创建第二套 Connector 状态机。

```json
{
  "schemaVersion": 3,
  "extensionSources": [{
    "name": "ash",
    "metadataBaseUrl": "https://marketplace.ash.example/metadata/",
    "targetsBaseUrl": "https://marketplace.ash.example/targets/",
    "trustedRoot": "extensions-root.json",
    "catalogRefreshIntervalSeconds": 300,
    "allowedPublishers": ["ash", "marketplace"],
    "verifiedDevelopers": { "ash": "Ash" }
  }],
  "connectorOauth": [{
    "type": "githubDevice",
    "connectorId": "openai/github:connector:account",
    "clientId": "PUBLIC_GITHUB_APP_CLIENT_ID",
    "scopes": ["read:user", "repo"]
  }]
}
```

产品文件通过 `extensionSources` 列表选择多个具名 registry，每个来源分别配置 endpoint、trust root 和
发布者策略；名称必须唯一，不得由 package 或普通用户设置注入。可选 `allowedPublishers` 必须非空、
无重复且格式合法；签名 catalog 出现范围外 publisher 时刷新失败关闭。

插件详情用 `publisher.name` 显示标识，另列内置、本地或扩展市场来源。例如，签名清单的 `ash/linear`
在详情中显示为 `ash.linear`，安装、更新、权限和卸载使用包含来源的 `ash.linear@ash`。其他市场同时显示来源名。
签名目录中标为 `marketplaceUnlisted` 的包从发现列表隐藏，已安装版本仍可按原标识读取。

市场插件和技能的开发者和更新日期来自该版本的签名 `marketplaceListing`。只有当前来源的 `verifiedDevelopers`
同时匹配发布者和开发者名称时，客户端才显示认证标记。`source` 保留内容的上游来源。
本地插件和技能自报的开发者显示为社区开发者。
认证标记不授予执行权限，集成插件仍需走正常的启用和授权流程。

使用 broker 时把 `type` 改为 `githubBrokered`，并增加 `brokerBaseUrl`；broker API 固定为
`v1/oauth/github/{authorize,token,revoke}`，response 必须带 provider-validated account identity。OAuth adapter
可先于对应 Plugin 安装而注册；它保持 dormant，直到 exact Connector contribution 进入 activation snapshot。

## 界面刷新验收

2026-10-30 在 Windows x64、`473f5cd4ea` 上通过 6 项定向测试：中英文各验证 25 次变更通知在读取进行中只合并为一次后续读取，补读展示最新状态；隐藏面板撤销排队刷新，重新打开后恢复读取。适配器另验证声明／运行实例身份区分、不可用绑定及非破坏性启停请求。入口为 `extensionsView.test.ts` 的 Connections 合并／隐藏场景和 `appServerConnectorService.test.ts`，日志在 `.build/todo-acceptance-connectors-unit.log` 与 `.build/todo-acceptance-code-contracts.log`。

这闭合的是已复现的请求放大防护。2026-10-21 用户确认原点击已恢复正常，隔离 Desktop 展开／键盘切换也已通过；原整窗无响应没有建立 Renderer／Main 故障链，不能据这些测试宣称历史根因已修复。复发时仍需保留实际进程栈与请求现场。

2026-12-01 在 Mac Studio 的真实 Ash Desktop 中，面板连续 20 轮交替用鼠标和键盘展开，每轮均加载完成。布局稳定后，新建无标题编辑器命令成功。中英文的通知合并、隐藏撤销及延迟状态响应共 5 项定向回归通过。当前界面行为通过验收，历史无响应本次未复现。`.build/ash-playwright-mcp/evidence/connectors-pane-repeat-2026-12-01T10-51-49-864Z/report.html` · `.build/todo-connectors-current/regressions.log`
