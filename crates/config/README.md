# `ash-config`

`ash-config` 隔离配置文档、持久化事务和作用域合并，具体职责只有三项：

1. `ConfigStore` 按 `schemaVersion` 严格读取并原子迁移用户 `config.toml`；根级 `[gui]`、`[tui]` 作为前端自有键值表原样保存，SQLite 保存 revision、generation 和命令回执。内存中的已提交快照与变化通知一起更新，运行时可独立读取该快照；损坏的文件编辑仍使严格读取和命令失败，不替换已提交状态。
2. `DirConfigStore` 严格读取目录提供的 `.ash/config.toml`；目录文档只能表达待处理的配置意图，不能给自身增加 capability。
3. `DirectoryGrantsConfig` 按 `DirId` 保存用户明确授予的 capability 集合；缺失条目表示没有持久授权，不使用 Trusted、Restricted 或目录级 Trust 状态。

配置 API 提交后立即通知订阅者。外部编辑和其他进程的提交默认每 100 ms 检查一次，连续 5 秒无变化后改为每 500 ms 检查一次。取消独立订阅会断开对应接收端。

Plugin 包标识与版本直接复用 `ash-plugin` 的类型和校验，配置层只保存请求及其作用域。

配置合并、来源边界和运行时生效点见 [`docs/config.md`](../../docs/config.md)，环境与目录授权语义见
[`docs/environment-access.md`](../../docs/environment-access.md)。

```text
just test ash-config
```

用户文件 schemaVersion 2 移除旧 Issue 执行配置，只保留 `issues.autoRefreshMinutes`；SQLite 配置文档版本 10 继续支持从版本 7 起的既有记录。Root Role、模型指导与委托通过通用 Agent 系统处理，见 [指令组合](../prompts/docs/agent-instructions.md)。

## Feature 与 Schema

- `[features]` 中 `codeMode`、`queue`、`chatMemories` 默认开启，`analytics` 和 Code 的 `memories` 默认关闭。
- Config 保存用户覆盖；`ash-features` 统一解释默认值、阶段和来源。`config/read` 返回 resolved Feature 列表，`config/update.features` 整体替换覆盖，`null` 清空覆盖。
- `schema.json` 从配置类型生成，包含当前文件 `schemaVersion`、严格字段名和嵌套结构。执行 `just generate-config-schema` 更新，`just test ash-config-schema` 检查同步。
- Schema 生成依赖仅在 Cargo 的 `schema` feature 启用；跨字段约束仍由运行时校验。

## 模型接入校验

`UserConfigDocument::validate` 使用 `ProviderConfigRegistry::builtin().with_configs(...)` 校验 `connections`，随后校验每条配置的字段与连接身份。未知供应商在保存、导入和严格读取时被拒绝；保存失败不修改已提交快照、revision 或默认模型。完整自定义接入声明仍可保存，单独填写陌生供应商 ID 或 URL 不会注册接入。适用范围见 [模型接入配置](../../docs/config.md#模型接入配置)。

## Agent 时间策略

`[agent.timeContext]` 保存 `mode = "off" | "date" | "time"` 与可选的 IANA `timeZone`，默认 `date` 且使用宿主时区。策略仅属于 profile；目录不能替用户选择时区。完整行为与参照冻结规则见 [Agent 时间与等待](../docs/agent-wait.md)。

## Agent 上下文策略

`[agent.context]` 选择默认 `summary` 或 `handoff`，通过 `config/update.context` 整体替换或用 `null` 恢复默认。参数、生效点和示例见[上下文压缩](../../docs/config.md#上下文压缩)。策略随 Turn 接受记录冻结，Config 不负责摘要生成或窗口切换。

## Agent 消息板部署

`[messageBoard]` 默认 `type = "local"`。远端模式保存 `type = "remote"`、HTTP(S) `endpoint` 与 `credentialEnv`；配置只保存环境变量名，凭据由后端宿主提供。后端选择在 App Server 打开时生效，变更后重启所属后端。远端模式要求已有服务实现客户端协议；配置与接口约定见 [Agent 共享讨论板](../docs/extensions.md#远端客户端)。

## Execution defaults

The App Server profile owns `[agent.execution]`:

```toml
[agent.execution]
approvalMode = "manual" # manual | auto | bypassPermissions
commandFileAccess = "directoryWrite" # readOnly | directoryWrite
commandNetworkAccess = "denied" # denied | allowed
```

These defaults apply to ordinary chats and built-in Symphony. An explicit Turn
approval choice or workflow approval mode takes precedence. Existing Turns keep
their frozen approval mode. Local runtime configuration reload replaces command
reviewers for newly prepared commands; running commands continue. Changed command
defaults invalidate prior action-policy revisions. Managed network execution rules
remain enforced. Approval and execution rules may authorize broader command access.
Directory grants are independent required capabilities, edited through the trusted
host permission API. Revocation invalidates subsequent authorizations after reload
without terminating processes already running. Agent API/model network access and
workflow hook-specific execution rules retain their existing owners.
