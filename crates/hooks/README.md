# Hooks

Hooks 在指定事件发生时执行用户配置的程序。Ash 提供 33 种事件；事件本身不是已配置的 Hook，
只有绑定了执行程序的声明才会参与匹配。

本 crate 是 Hooks 的阅读入口，配置方法、事件说明和运行时约定都从这里进入：

- [配置与浏览](#配置与浏览)：选择用户或项目配置，查看来源并检查修改结果。
- [事件目录](docs/events.md)：33 种事件的触发时机与拒绝语义。
- [运行时与权限](docs/runtime.md)：沙箱进程、输入输出、生命周期、失败与取消。

## 配置与浏览

「全局」包含 Ash 内置钩子，全部默认关闭。会话创建时可记录 Git 分支和已跟踪文件状态，
回合完成时可分别检查未暂存和已暂存补丁中的空白错误与冲突标记。结果写入 Hook 运行记录，
动作只读取会话有权限访问的工作目录。用户配置仅记录启用项，例如
`enabledBuiltins = ["gitIndexCheckOnStop"]`。

### 桌面管理编辑器

打开 **Settings → Agents → Hooks → Manage Hooks**，进入 Chat 的 Agent Customizations
编辑器，浏览全部 33 种事件及当前连接的 App Server 返回的 Hook 声明。

智能体窗口的 **设置 → 编码 → 钩子** 按事件分组展示已配置的钩子，关闭的钩子也计入总数。
**暂停整组** 保留每条钩子的开关状态，**恢复整组** 后按原设置执行。全局和项目开关分别
保存到所属的 `hooks.toml`。项目配置需要当前会话具备该目录的配置发现与文件写入权限。
展开 **全部触发事件** 后可以为任意事件添加自定义钩子，在编辑器里检查并保存默认关闭的草稿。
搜索支持事件名称、钩子 ID、命令和路径，也会查找收起的事件和推荐模板。

有内置钩子的事件通过 **查看内置配置** 显示当前命令、参数和启停状态。本机全局预览的工具栏
提供 **编辑全局 hooks.toml**。自定义钩子右侧的箭头打开所属配置文件并定位到对应声明。
打开文件时保留原内容，可直接编辑并保存。远程项目使用远程工作区资源，远程用户配置在所属主机编辑。

**Configure Hooks** 命令先选择事件，再打开已有 Hook 或所选范围的配置文件。
**让 Ash 配置** 把目标事件、文件和已知来源身份追加到当前聊天草稿。
原有文字、模式与附件保留，不会自动发送。保存配置后点击 **刷新** 检查修改；用户配置变更
通知也会刷新当前页面。加载失败显示错误，不会把查询失败显示成“未配置”。
本地用户的 Hook 文件通过桌面 profile 文件系统打开。查询失败时仍可打开已有文件修正配置。

项目声明依赖当前聊天会话的目录发现权限。工作区内可以打开项目 TOML，但只有会话目录
同时具备 `LoadConfig` 和 `DiscoverHooks` 时，其声明才进入列表。页面只浏览和协助编辑配置，
不执行 Hook，也不授予执行权限。

运行反馈显示在 Chat 的折叠摘要中；完整状态和耗时可在 **Agent Debug Logs（Chat Debug）** 中查看。启用
`agent.trace` 录制后，Chat Debug 还能按需显示命令、输入输出和退出码。状态随 Thread 历史恢复，
重启不会重新执行 Hook。范围与限制见 [运行状态与日志](docs/runtime.md#运行状态与日志)。

### 推荐钩子

智能体窗口默认显示前三个模板。选择 **查看全部** 可浏览其他模板。点击 **添加** 后，
Ash 在所选范围的 `hooks.toml` 中保存一份可编辑的声明，默认关闭。多个可写目录可供选择时，
先选择目标文件。确认程序、参数和执行范围后再打开开关。添加不会安装依赖或授予权限。

八个模板使用 `type = "recipe"`，执行模板本身无需安装 Node.js 或 Python。项目脚本需要执行主机已有相应的工具链和项目依赖。
Ash 在执行目录检查 `package.json`。没有对应脚本时跳过。有脚本时优先使用 `packageManager` 指定的 npm、pnpm、Yarn 或 Bun，
否则依据锁文件选择。锁文件冲突时需在项目中明确指定包管理器，无锁文件时使用 npm。要固定其他命令，可直接使用 `process`。
全局脚本可能在不同仓库运行，建议只在可信项目的项目范围内启用。常规钩子的执行时限为 30 秒。

| 触发事件             | 启用后的行为                                                                            |
| -------------------- | --------------------------------------------------------------------------------------- |
| `PreToolUse`         | 在 `shell-command` 前执行 `lint`，检查失败时拒绝该次调用。                              |
| `PostToolUse`        | 在 `apply_patch` 成功后执行 `format`。脚本可能修改补丁之外的文件。                      |
| `PostToolUseFailure` | 将失败时间、工具名和调用标识追加到 `.ash/hook-logs/failures.jsonl`。                    |
| `Stop`               | 一轮对话结束后依次运行项目的 `typecheck` 和 `test` 脚本。                               |
| `PreCompact`         | 将轮次标识和可用的 Git 分支、已跟踪文件状态追加到 `.ash/hook-logs/progress.jsonl`。     |
| `SessionEnd`         | 将会话标识和当前工作区相对 HEAD 的 Git 变更统计追加到 `.ash/hook-logs/sessions.jsonl`。 |
| `WorktreeCreate`     | 仅全局可用。在创建工作树前，在当前执行目录运行 `worktree:prepare`。                     |
| `TaskCompleted`      | 在执行主机上通过 macOS、Windows 或 Linux 的桌面通知工具提示计划步骤已完成。             |

日志放在钩子的工作目录下。进度和变更摘要来自事件元数据与 Git，不读取会话正文。
桌面通知需要宿主支持相应的通知工具和图形会话，Linux 使用 `notify-send`。

### 终端 `/hooks`

在 Ash Code 中输入 `/hooks`，默认看到 33 种事件及其配置数量。`0` 表示该事件尚未配置程序，
不是事件不可用。选择事件后查看对应的 Hook，再选择具体 Hook 查看事件、启用状态、来源文件、
工具匹配、程序和参数。旧配置中的 `beforeTool`、`afterTool`、`turnCompleted` 有声明时仍可浏览，
它们保留原有触发语义。

选择 **Configure Hooks / 配置钩子** 可打开用户配置、项目配置，或者让 Ash 帮助配置。
“让 Ash 配置”会选择配置范围，并把事件和目标文件填入当前输入框；原有草稿与附件保留，
用户补充需求后再发送。浏览操作不新增、删除或切换 Hook。

| 范围 | 配置位置                                         | 用途                                                 |
| ---- | ------------------------------------------------ | ---------------------------------------------------- |
| 用户 | `<profile>/hooks.toml`，默认 `~/.ash/hooks.toml` | 跨项目使用；以当前连接的 App Server profile 为准     |
| 项目 | `<项目>/.ash/hooks.toml`                         | 项目声明，可随仓库保存；发现与执行仍受目录权限控制   |
| 脚本 | 建议 `<项目>/.ash/hooks/`                        | 存放程序文件；TOML 显式引用，目录本身不自动注册 Hook |

本地连接通过系统文本编辑器打开 TOML；首次编辑已发现的项目来源时创建缺失文件。
远程连接显示远程来源路径，通过远程主机编辑或让 Ash 配置，不能把远程路径交给本地编辑器。
保存后按 `r` 刷新列表。用户配置变化也会触发打开页面的刷新；正在搜索时 `r` 是搜索文字。
详情使用 `PageUp` / `PageDown` 翻页，长路径和参数自动换行。
`/` 搜索事件或 Hook，`Enter` 进入，`Esc` 逐级返回，关闭页面后恢复输入。

用户配置和项目配置均由共享后端解析。项目声明的发现需要会话目录同时拥有 `LoadConfig` 和
`DiscoverHooks`；未获准发现的项目配置不会进入列表。列表表示配置声明，不表示程序已经执行，
也不展示运行记录。通用作用域与配置提交规则见 [配置系统](../../docs/config.md)。

## 用户配置示例

把以下表加入用户 `hooks.toml`。
本例在用户提交提示词时调用 Python 程序，初始状态为禁用。确认路径和脚本后可把
`enablement` 改为 `"enabled"`。

```toml
["user:hook:prompt-check"]
id = "user:hook:prompt-check"
event = "userPromptSubmit"
enablement = "disabled"

["user:hook:prompt-check".action]
type = "process"
program = "python3"
args = ["/absolute/path/to/prompt-check.py"]
```

桌面版随附 Python。其他主机可在 **设置 → 环境 → 智能体工具** 点击“重新安装”。要使用受管 Python，将上例的 action 表替换为

```toml
["user:hook:prompt-check".action]
type = "runtime"
runtime = "python"
args = ["/absolute/path/to/prompt-check.py"]
```

可选值为 `python` 和 `node`。在添加钩子的表单输入 `python`、`python3` 或 `node` 后，可勾选使用 Ash 安装的解释器。
Python 使用 `-I -B`。缺少或停用对应工具时调用失败。添加、启用和执行钩子均不会下载运行时或更改系统 PATH。
`process` 继续按用户写入的程序和参数执行。

程序从 stdin 读取 Ash JSON，stdout 返回决策。最小脚本如下：

```python
import json
import sys

request = json.load(sys.stdin)
print(json.dumps({"decision": "continue"}))
```

用户 Hook ID 使用 `user:hook:<名称>`，TOML 表键与 `id` 必须相同。项目声明使用后端为目录
确定的 `dir:<目录身份>:hook:<名称>`；不要把用户 ID 直接复制到项目配置，也不要在文件中自行
选择目录身份。`hook/list` 返回每个已发现来源的 `namespace` 和配置路径，助手应使用该来源身份。

需要限制工具时添加 matcher：

```toml
["user:hook:tool-check"]
id = "user:hook:tool-check"
event = "preToolUse"
enablement = "disabled"

["user:hook:tool-check".matcher]
toolNames = ["shell-command"]

["user:hook:tool-check".action]
type = "process"
program = "/absolute/path/to/tool-check"
args = []
```

`toolNames` 是精确名称列表，空列表匹配所有工具；只有支持工具匹配的事件可以设置非空列表。
同一事件可以配置多个 ID 不同的 Hook，按稳定 ID 顺序执行。禁用的 Hook 仍计入配置数量并在
详情标明状态。删除对应 TOML 表即可移除，修改 `enablement` 即可启停。
文件顶层的 `pausedEvents = ["preToolUse"]` 表示暂停此来源的 `PreToolUse` 钩子组，声明中的
`enablement` 继续记录单条钩子的设置。

## 执行与生效

配置表达期望行为，不授予执行权限。运行时仍检查动作策略、目录执行能力和沙箱授权；
项目 TOML 不能给自己增加权限。TOML 编辑和助手编写配置本身不构成授权。

新配置只影响后续调用读取的快照，已经开始的执行保持原快照。无效 TOML、错误 ID 或不适用的
matcher 会被配置校验拒绝，查询不会把无效配置当成空列表。后台 Hook 遇到需要交互审批的动作
不会弹出审批并自行继续，详见 [权限与失败语义](docs/runtime.md#安全与失败语义)。

## 后端接口与修改入口

`hook/list` 接受可选 `sessionId`，返回全局来源以及会话获准发现的项目来源。全局来源包含
内置钩子和自定义钩子。每个来源包含
`namespace`、`configPath` 和完整声明。省略会话只返回用户来源；该接口不提交 Hook 配置变更、不执行
Hook，也不授予权限。

用户声明的程序化更新继续使用 `hook/upsert`、`hook/remove`、`hook/enablement/set`，携带
`commandId` 与 `expectedRevision`。项目开关使用 `hook/project/enablement/set`，携带会话、
目录身份和 `hook/list` 返回的文件版本。事件组开关使用 `hook/event/enablement/set` 和
`hook/project/event/enablement/set`，对应的暂停事件见各来源的 `pausedEvents`。配置版本
不符时拒绝保存。TUI 浏览页只读，编辑入口交给 TOML 或助手。

| 责任                       | 实现入口                                                                                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 事件名称及可匹配工具的事件 | [protocol](../protocol/src/hook.rs)                                                                                                                                                                 |
| TOML、ID、声明校验         | [config](../config/src/hooks.rs)                                                                                                                                                                    |
| 来源查询与配置命令         | [App Server](../app-server/src/server/request_processors/extension_configuration.rs)                                                                                                                |
| 事件列表、详情与配置入口   | [Ash Code](../tui/src/hooks.rs)                                                                                                                                                                     |
| 桌面管理编辑器与配置入口   | [管理编辑器](../../src/ash/workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditor.ts)、[配置操作](../../src/ash/workbench/contrib/chat/browser/promptSyntax/hookActions.ts) |
| 执行、进程协议与运行记录   | [运行时说明](docs/runtime.md)                                                                                                                                                                       |

定向验证：

```text
just check ash-tui
just test ash-tui hooks
just test ash-tui hooks --features in-process-tests
just test ash-app-server-protocol
just rust-warnings ash-tui
```
