# Hooks 运行时

> 本文负责声明式 Hook 运行时的实现契约。Core 安全点和执行顺序的跨系统语义见
> [`docs/core.md`](../../../docs/core.md)，持久化声明与作用域解析见
> [`docs/config.md`](../../../docs/config.md)。

`ash-hooks` 在宿主已经授权的目录中，把不可变 Hook 配置快照转成经过动作策略评估的沙箱
进程。它拥有精确匹配、稳定执行顺序、Ash JSON 输入输出、动作身份、执行限制、运行记录和目录
绑定；不拥有配置持久化、Core 安全点、目录授权、Provider DTO、外部 Hook 方言或批准界面。

## 所有权与依赖方向

| 责任                                              | Owner                            | 本 crate 的边界                                |
| ------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| 工具、轮次和压缩安全点                            | `ash-core`                       | 不决定调用时机                                 |
| 会话、配置、目录、工作树和客户端通知事件          | App Server                       | 不决定调用时机                                 |
| MCP 用户输入事件                                  | MCP extension                    | 不决定调用时机                                 |
| Hooks 类型化请求和服务接口                        | `ash-core-api`                   | 实现 `HookService`                             |
| `beforeTool` 拒绝后的模型可见工具失败             | `ash-core`                       | 返回 `BeforeToolHookDecision`，不直接写 Thread |
| `HookId`、matcher、action 与 desired enablement   | `ash-config`                     | 消费完整 `HooksConfig` 快照，不读写配置文件    |
| 匹配、JSON codec、动作评估与沙箱进程              | `ash-hooks`                      | 唯一 Hook 运行时 owner                         |
| 目录 `ExecuteProcess` capability 与 Authorization | App Server / file-access         | 宿主取得 Authorization 后才能调用 `bind_dir`   |
| RPC DTO、配置 mutation 与运行状态通知             | App Server protocol / App Server | 组合 runtime，把观察记录送入 Thread 历史和通知 |

依赖方向是 `ash-hooks → ash-core-api`；`ash-core` 消费相同契约，不得反向
依赖本 crate。Hooks 不依赖 Core 执行实现。`ash-hooks → ash-config` 只消费无运行时状态的声明；
最近 128 条记录用于进程内诊断，不写回 Config。会话内记录通过 `HookRunObserver` 交给 Core，
由 Thread 历史保存和恢复。

## 公共契约

`DeclarativeHookRuntime::new` 接收初始 `HooksConfig` 和宿主动作策略。调用方随后可以：

- 使用 `replace_config` 原子替换未来调用读取的声明快照；
- 在取得目录执行 Authorization 后使用 `bind_dir` 安装沙箱进程执行器；
- 使用 `unbind_dir` 立即移除进程执行能力；
- 把 runtime 作为 `Arc<dyn core_api::HookService>` 注入 `TurnExecutor`；
- 使用 `recent_runs` 读取最近 128 条非持久化运行记录。

`replace_config` 不改变正在执行的 invocation：`run_event` 在开始时克隆完整配置快照和当前 process
binding。没有目录 binding 时，事件成功执行为空操作；缺少执行 capability 时不会构造或保留
进程执行器。

## Ash 进程协议

每个匹配的 Hook 从 stdin 接收一个不带 Provider 信息的 Ash JSON 对象：

```json
{
  "protocolVersion": 1,
  "hookId": "user:hook:audit",
  "dir": "/canonical/dir",
  "event": {
    "name": "preToolUse",
    "sessionId": "session-2",
    "threadId": "thread-7",
    "turnId": "turn-3",
    "toolCallId": "tool-9",
    "toolName": "shell-command"
  }
}
```

33 种事件的名称由 `ash_protocol::HookEvent::ALL` 定义。`postToolUse` 和
`postToolUseFailure` 携带 `outcome: "succeeded" | "failed"`，但不暴露原始工具输出。
通用事件按发生位置携带 `sessionId`、`threadId`、`turnId`、`subject` 和 `toolName`；
这些字段均可缺省。完整 stdin 最大 64 KiB，超过限制时不启动进程。
旧配置中的 `beforeTool`、`afterTool` 和 `turnCompleted` 继续读取和执行。

空 stdout 表示继续，用于兼容既有 Ash Hook。非空 stdout 必须严格匹配以下一种对象：

```json
{"decision":"continue"}
{"decision":"deny","reason":"blocked by repository policy"}
```

`preToolUse` 与旧 `beforeTool` 的 `deny` 会成为模型可见的工具失败。
`preCompact`、`preModelSwitch`、`permissionRequest`、`worktreeCreate`、`worktreeRemove`
以及 MCP `elicitation` 在操作前读取 `deny`。已经发生的事件只用于观察；它们的 `deny`
不能撤销已提交的事实。

## 内部接口与调用关系

| Symbol                              | 职责                                                                 | 不得承担                                           |
| ----------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------- |
| `DeclarativeHookRuntime::run_event` | 冻结快照、按 `BTreeMap` identity 匹配、协调 policy/process/record    | 不读取 mutable Config authority 或安排 Core 安全点 |
| `matcher::matches_event`            | 将 Core 类型化 invocation 与 declaration event/tool matcher 对齐     | 不添加隐式 glob/regex 语义                         |
| `protocol::encode_input`            | 构造并限制 Ash stdin JSON                                            | 不引用 Provider 或外部 Hook 方言字段               |
| `outcome::parse_output`             | 校验退出状态、截断标记和严格 decision JSON                           | 不决定 Core 如何应用拒绝                           |
| `policy::execution_authority`       | 构造 review 并把 exact grant 转换成 process authority                | 不自行授予权限                                     |
| `policy::review_request`            | 将 Hook ID、program、arguments 与 canonical directory 绑定为动作摘要 | 不执行进程                                         |
| `process::HookProcessExecutor`      | 隔离可测试的目录进程 seam                                            | 不成为公共插件扩展面                               |
| [系统进程执行器](../src/process.rs) | 使用统一 `CommandExecutor`、系统沙箱和固定限制                       | 不读取信任配置或放宽策略决定                       |
| `records::HookRunLog`               | 保留最近 128 条 running/continued/denied/failed/cancelled 记录       | 不成为 durable authority                           |

```text
Core typed Hook safe point
└─ HookService::{before_tool,after_tool,turn_completed,event}
   └─ DeclarativeHookRuntime::run_event
      ├─ matcher::matches_event
      ├─ records::HookRunLog::start
      ├─ policy::execution_authority
      ├─ protocol::encode_input
      ├─ process::HookProcessExecutor::execute
      │  └─ CommandExecutor → system sandbox → process
      ├─ outcome::parse_output
      └─ records::HookRunLog::finish
```

## 运行状态与日志

Runtime 在每次执行前后通知 `HookRunObserver`。App Server 把带 Session 或 Turn 作用域的
记录提交为 `HookRunUpdated`，复用 Thread 历史、订阅和 transcript；Turn、工具调用与 run ID
贯穿实时更新和历史回放。Session 事件挂到根 Thread，无 Turn 的记录不插入对话。User 全局
事件没有 Thread 归属，只保留 runtime 的有界内存记录。

Chat 显示拒绝、失败和取消的折叠摘要，正常继续执行不新增提示。Agent Debug Logs（Chat Debug）显示所有
已归属 Thread 的运行状态、耗时和工具名称。启用既有 `agent.trace` 录制后，Chat Debug 的 Input /
Output 可读取命令、参数、目录、stdin、stdout、stderr、退出码及截断标记；正文复用已有大小
上限与按需加载机制。未启用录制时只保存运行状态和反馈，不保存进程输入输出。启动、策略、
超时或取消错误可能没有进程输出和退出码，不伪造缺失证据。

重启恢复会把未完成的 running 记录追加为 cancelled，不重新运行程序。历史和显示信息不会
新增模型输入，原有 Hook decision 与工具失败反馈规则保持一致。纯 Hook 观察记录不会使
自动审批失效；同期用户输入或其他执行事实仍会触发原有的上下文变化检查。

## 安全与失败语义

- 每个动作摘要绑定 Hook ID、完整 argv 和 canonical directory。会话目录 Hook 还绑定目录沙箱范围。
  动作授权必须匹配摘要、能力集合与策略版本。
- 会话目录 Hook 绑定同一份含 `DiscoverHooks` 和 `ExecuteCommands` 的可撤销授权。沙箱按该授权的
  `ReadFiles`、`WriteFiles` 和路径约束限制访问。沙箱需要同时获得读写权限才允许写入目录，且动作审批
  不能扩大目录权限。会话目录 Hook 在获得不受限动作审批时仍使用拒绝网络的沙箱。授权撤销后，旧绑定
  无法启动进程。刷新失败时保留上次加载且授权仍有效的绑定，并释放失效绑定。宿主配置的 Hook 默认
  允许目录读写并拒绝网络。
- Windows 按 MXC、账户沙箱顺序选择后端。会话目录 Hook 始终要求严格隔离，账户沙箱无法满足该要求。
  启动错误不会换后端重跑。
- stdin、stdout 与 stderr 均有 byte 上限；单个进程最长运行 30 秒，captured output 总上限为
  64 KiB。
- 文件变化、客户端通知和助手文本展示从各自的分发线程送入有界队列；每类分发最多暂存 256 个事件，
  队列满时记录警告并跳过新的观察事件，不阻塞文件监视或客户端消息。
- 非零退出、截断、非空但无效的 JSON 和空拒绝原因都是执行失败，不会被解释成继续。
- `AskUser` 不会从后台 Hook 打开交互式批准，而是失败关闭；block、revision mismatch 与错误 grant
  同样不能执行。
- 取消在事件开始、每个 Hook 之前和进程执行期间观察。Core 在 durable Turn completion 后忽略
  `turnCompleted` failure；`beforeTool` 和 `afterTool` failure 返回 Tool scheduler。
- `HookDirBindingError` 只表示无法为获准目录构造 sandbox；缺少 Authorization 时不得调用 `bind_dir`。

## 验证与修改影响

```text
just test ash-hooks
just test ash-core
bazel test //crates/hooks:hooks-unit-tests
```

测试覆盖稳定 identity 顺序、精确 event/tool matcher、disabled declaration、取消、动作摘要、Ash JSON
输入、严格 outcome、类型化拒绝、模型可见工具反馈、运行记录和共享 executor stdin。修改事件种类时
同步检查 `ash-core` 安全点、`ash-config` declaration、App Server DTO/schema 与本文档；修改 action
shape、capability、sandbox policy 或 stdin 时同步检查 `ash-action-policy`、`ash-tool-executor` 和权限
文档。

`process`、`recipe` 和 `runtime` 最终都经过同一进程策略和系统沙箱。匹配后，`recipe` 解析为当前宿主可执行文件的
`--ash-hook-recipe` 辅助角色，`runtime` 首次使用时解包随附资源，解析为已启用且已校验的绝对入口，并持有包租约至调用结束。
这两种声明仍使用原钩子的身份。只有原有内置 Git 钩子获得内置来源。辅助进程从标准输入读取并核对事件，记录只包含选定字段，
日志目录和文件拒绝跟随符号链接。项目脚本只接收固定的脚本名称，其 stdout 转到 stderr，避免脚本输出成为决策。
后台钩子不会联网下载工具。Linux 通知仅在通知动作中传递本机图形会话信息。

并行 Hook、retry、
环境变量声明、网络 capability、工具输入改写、`afterTool` 上下文注入和外部
Hook 方言均未实现；增加这些能力必须先定义当前 consumer、durability、policy 与 secret boundary。
