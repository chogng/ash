# Agent 工具规格

> 状态：Accepted（2026-08-23）
> 定位：[`agent-harness.md`](agent-harness.md) §5 工具面的实现规格：逐工具的
> JSON schema、**描述正文（模型可见的实际英文文本）**、参数校验规则、错误文案、输出格式与
> 限幅、capability 注记。工具指导由各工具定义拥有，不复制到模型基础 instructions。
>
> 工具的三层契约（定义/绑定/执行接口）归 [工具系统](tools/tools.md)；审批/沙箱/升级语义归
> [`core.md`](core.md) §11。本文写"每个工具具体长什么样"。描述与错误文案是模型可见提示词
> 的一部分：修改需要按模型可见契约 review，并跑
> [`agent-harness.md` §14](agent-harness.md#14-评测) 的评测对比。

## 快速理解

默认 coding profile 同时向模型提供 `apply_patch` 与 `edit`：模型通常用 `apply_patch` 表达一个完整的多位置或多文件变更，只在唯一字符串微编辑或窄 patch 上下文失配时使用 `edit`。`apply_patch` 在写入前校验完整 patch，`edit` 要求本 Thread 先读并以 exact revision 条件写入；两者都受路径授权和 unknown outcome 不重放边界约束。本文件固定它们以及其余内置工具的模型可见 schema、描述、校验和错误文案。

| 决策             | 固定契约                                                                               |
| ---------------- | -------------------------------------------------------------------------------------- |
| 默认代码修改     | `apply_patch`，一次表达一个逻辑变更                                                    |
| 小范围确定性修改 | `edit`，要求 exact match 且默认唯一命中                                                |
| 多文件安全       | patch 在第一次写入前完成整体验证；多文件 envelope 不承诺事务性，unknown outcome 不重放 |
| 模型差异         | 不按模型或 Provider 名称切工具；有版本化评测或隐私受控聚合证据后再评审候选 profile     |

## 1. 模式约定

所有工具 schema 按**最严格 provider 交集**编写，同一份 schema 直接用于 Anthropic
`input_schema` 与 OpenAI strict 模式：

1. 顶层必须是 `{"type": "object"}`；
2. `additionalProperties: false`；
3. **所有**属性进 `required`；可选性用类型并集表达：`{"type": ["string", "null"]}`；
4. 只用 `string` / `number` / `integer` / `boolean` / `array` / `object` / `enum`；
   顶层不用 `oneOf` / `anyOf` / `allOf`；
5. 每个参数带 `description`；数值参数写明单位与默认值；
6. 工具名用 `snake_case`，动词开头或名词短语，与描述首句一致。

错误文案原则：错误信息是模型的下一条输入——必须**可自纠**（说明哪个参数错、给出正确
形态或下一步动作），不写只有人类能懂的内部错误。

## 2. shell

|            |                                                                        |
| ---------- | ---------------------------------------------------------------------- |
| 状态       | 已接入（`ash-shell-command` + `local_tools.rs`），schema 需按本节收敛  |
| 执行       | 沙箱 + 审批走 `ash-action-policy`；执行上限 256 KiB / 默认 30s（已有） |
| 模型侧限幅 | 30 KiB，头尾各半，中间标注 `[... N bytes truncated ...]`               |

**description（模型可见）：**

```text
Executes a shell command in an authorized directory and returns its combined stdout and
stderr with the exit code.

Usage notes:
- Use dedicated tools instead of shell equivalents when available: read_file
  instead of cat, grep instead of grep/rg, glob instead of find, apply_patch
  or edit instead of sed -i. Dedicated tools produce better results.
- Commands run with the selected directory as the default working directory; state
  such as environment variables does not persist between calls. Chain dependent
  steps with && in a single call.
- Long output is truncated from the middle; rerun with a narrower command (e.g.
  pipe through head/tail) if you need the omitted part.
- Never run interactive commands that wait for input (e.g. git rebase -i,
  npm init without -y); they will hang until the timeout.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "command": {
      "type": "string",
      "description": "The shell command to execute, run via the login shell with -c."
    },
    "timeout_ms": {
      "type": ["integer", "null"],
      "description": "Timeout in milliseconds. Default 30000, maximum 600000."
    },
    "working_directory": {
      "type": ["string", "null"],
      "description": "Absolute path to run in. Defaults to the selected directory and must stay inside an authorized directory."
    }
  },
  "required": ["command", "timeout_ms", "working_directory"],
  "additionalProperties": false
}
```

**校验与错误文案：**

| 情形                             | 结果（`is_error: true` 的 Tool Result 文本）                      |
| -------------------------------- | ----------------------------------------------------------------- |
| `command` 为空/全空白            | `command must not be empty`                                       |
| `working_directory` 在授权目录外 | `working_directory is outside the authorized directories: {path}` |
| `timeout_ms` 超上限              | `timeout_ms exceeds the maximum of 600000`                        |
| 超时                             | `command timed out after {n} ms. Partial output:\n{截断输出}`     |
| 非零退出                         | 正常结果：输出 + `exit code: {n}`（非零退出不是工具错误）         |

**输出格式：**合并流文本 + 末行 `exit code: {n}`。沙箱拒绝走 `SandboxDenialOutput` 结构化
路径（[`core.md`](core.md) §11），不进本表。

## 3. read_file

|            |                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------- |
| 状态       | 已实现；由 canonical direct `LocalToolSuite` 提供，Agent 不再看到 operation-enum `file-system` |
| 模型侧限幅 | 默认 2000 行；单行 > 2000 字符截断并标注                                                       |

**description：**

```text
Reads a file from an authorized directory and returns its content with line numbers.

Usage notes:
- Returns at most 2000 lines starting from `offset` (1-based). The last line
  of a truncated read says how many lines remain; call again with a larger
  offset to continue.
- Lines longer than 2000 characters are truncated with a marker.
- Binary files, including images, are rejected; use a dedicated viewer for images.
- You must read a file before editing or overwriting it.
- Prefer reading whole files (omit offset/limit) unless the file is too large.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "path": {
      "type": "string",
      "description": "Absolute path to the file to read."
    },
    "offset": {
      "type": ["integer", "null"],
      "description": "1-based line number to start from. Defaults to 1."
    },
    "limit": {
      "type": ["integer", "null"],
      "description": "Maximum lines to return. Defaults to 2000."
    }
  },
  "required": ["path", "offset", "limit"],
  "additionalProperties": false
}
```

**校验与错误文案：**

| 情形           | 文案                                                                         |
| -------------- | ---------------------------------------------------------------------------- |
| 文件不存在     | `file not found: {path}`；若同目录有相近命名，附 `did you mean {candidate}?` |
| 是目录         | `{path} is a directory. Use glob to list its files`                          |
| 二进制且非图片 | `{path} is a binary file and cannot be displayed as text`                    |
| 超出授权目录   | `path is outside the authorized directories: {path}`                         |
| 空文件         | 正常结果：`(file is empty)`                                                  |

**输出格式：**`cat -n` 风格行号 + 制表符；截断尾注
`[... {n} more lines, continue with offset={next}]`。durable Tool Result 存完整读取结果的
限幅版（执行侧即模型侧，读取本身无副作用）。

## 4. write_file

|            |                                                                                   |
| ---------- | --------------------------------------------------------------------------------- |
| 状态       | 已实现；与 `read_file`/`edit` 共享 Thread-scoped 读后写入状态和磁盘 revision 校验 |
| capability | 写路径进入 `ActionReviewRequest`，沙箱/审批按路径判定                             |

**description：**

```text
Creates or overwrites a file with the given content.

Usage notes:
- Overwriting an existing file you have not read in this conversation fails;
  read it first.
- Prefer apply_patch for modifying existing files, or edit for one small exact
  replacement; use write_file for new files or full rewrites you have read.
- Parent directories are created automatically.
- Never proactively create documentation files unless explicitly requested.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "path": {
      "type": "string",
      "description": "Absolute path of the file to write."
    },
    "content": {
      "type": "string",
      "description": "Full content to write. The previous content is replaced entirely."
    }
  },
  "required": ["path", "content"],
  "additionalProperties": false
}
```

**校验与错误文案：**

| 情形                 | 文案                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| 覆盖未读过的既有文件 | `{path} exists but has not been read in this conversation. Read it first, or choose a new path` |
| 超出授权目录         | `path is outside the authorized directories: {path}`                                            |
| 目标是目录           | `{path} is a directory`                                                                         |

"读过"判定由 App Server runtime 按 Thread scope 维护成功的 `read_file` 路径和内容 revision；
另一个 Thread 的读取不能授权当前 Thread。写入使用 expected revision 条件提交，因此读取后发生的
外部修改会拒绝写入；进程重启或重连后无法仅从 durable 路径恢复该内存 fingerprint，必须重新读取。

## 5. edit（微编辑与降级工具）

|            |                                                                     |
| ---------- | ------------------------------------------------------------------- |
| 状态       | 已实现；由 canonical direct `LocalToolSuite` 提供并进入 `coding-v1` |
| 核心不变量 | `old_string` 唯一命中，否则拒绝——这条校验挡住大部分错误编辑         |

**description：**

```text
Performs an exact string replacement in a file.

Usage notes:
- You must read the file first; the edit fails otherwise.
- Use edit for one small, exact replacement, or as a fallback when a narrow
  apply_patch context cannot match. Prefer apply_patch for coordinated changes
  across multiple locations or files.
- old_string must match the file content exactly, including whitespace and
  indentation, and must identify a unique location. If it matches more than
  one location, extend it with surrounding lines until unique, or set
  replace_all to true to change every occurrence.
- Do not include line-number prefixes from read_file output in old_string.
- For moves or renames use shell with git mv; for full rewrites use write_file.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "path": {
      "type": "string",
      "description": "Absolute path of the file to modify."
    },
    "old_string": {
      "type": "string",
      "description": "Exact text to replace. Must be unique in the file unless replace_all is true."
    },
    "new_string": {
      "type": "string",
      "description": "Replacement text. Must differ from old_string."
    },
    "replace_all": {
      "type": ["boolean", "null"],
      "description": "Replace every occurrence. Defaults to false."
    }
  },
  "required": ["path", "old_string", "new_string", "replace_all"],
  "additionalProperties": false
}
```

**校验与错误文案：**

| 情形                    | 文案                                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 未读过该文件            | `{path} has not been read in this conversation. Read it first`                                                                      |
| 0 命中                  | `old_string not found in {path}. Re-read the file: the content may differ from what you expect (check whitespace and indentation)`  |
| ≥2 命中且非 replace_all | `old_string matches {n} locations in {path}. Extend it with more surrounding context to make it unique, or set replace_all to true` |
| old == new              | `new_string must differ from old_string`                                                                                            |
| 读后被外部修改          | `{path} changed on disk after your last read. Read it again before editing`                                                         |

**执行约束：**执行阶段在写入前完成已读校验、磁盘版本校验和命中计数，再以 expected revision 做同文件原子替换；任何校验失败都不得修改文件。

**输出格式：**成功返回替换处 ±4 行的带行号片段（模型自查 + UI 可渲染 diff）。

## 6. apply_patch（默认代码修改工具）

|      |                                                                          |
| ---- | ------------------------------------------------------------------------ |
| 状态 | 已实现；`ash-apply-patch` 是 `coding-v1` 中唯一的 `apply_patch` executor |
| 格式 | V4A envelope（canonical 格式，不按模型或 Provider 发明方言）             |

**description（模型可见）：**

```text
Apply a validated dir patch. Use *** Begin Patch and *** End Patch, with
*** Update File:, *** Add File:, or *** Delete File: operations. Prefer this
tool for general multi-hunk or multi-file code changes; use edit for one exact
local replacement.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "patch": {
      "type": "string",
      "description": "Patch text using the documented Begin/End Patch grammar."
    }
  },
  "required": ["patch"],
  "additionalProperties": false
}
```

**校验与错误文案：**空 patch → `patch must not be empty`；格式解析失败 →
`invalid patch: {parser reason}`；路径、目标类型或上下文校验失败 →
`patch could not be prepared: {reason}`。成功输出 JSON，分别列出 `updated_files`、`added_files` 与
`deleted_files`。prepare 必须在第一次写入前完成整份 patch 的解析、路径授权、文件读取和上下文校验；在存储层事务或回滚能力落地前，commit 阶段若可能已写入部分文件，必须返回 terminal unknown outcome，并由调度器禁止自动重放。多文件 envelope 本身不承诺原子性。

## 7. glob

|      |                                                                     |
| ---- | ------------------------------------------------------------------- |
| 状态 | `LocalToolSuite` 通过[文件路径搜索](search.md#文件路径搜索)枚举文件 |
| 限幅 | 100 条，按修改时间降序                                              |

**description：**

```text
Finds files by glob pattern, sorted by most recently modified.

- Supports patterns like "**/*.rs" or "src/**/*.test.ts".
- Returns at most 100 paths; narrow the pattern if truncated.
- Use grep to search file contents; use glob to find files by name.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "pattern": {
      "type": "string",
      "description": "Glob pattern to match file paths against."
    },
    "path": {
      "type": ["string", "null"],
      "description": "Directory to search in. Defaults to the selected directory."
    }
  },
  "required": ["pattern", "path"],
  "additionalProperties": false
}
```

**错误文案：**非法 pattern → `invalid glob pattern: {原因}`；无命中 → 正常结果
`no files match {pattern}`（不是错误）。截断尾注 `[{total} matches, showing first 100]`。

## 8. grep

|      |                                                                             |
| ---- | --------------------------------------------------------------------------- |
| 状态 | `LocalToolSuite` 通过[内容搜索](search.md#内容搜索)查询文本并格式化模型结果 |
| 限幅 | 正文最多 100 条，每行最多 500 字符。路径和计数最多 100 个文件               |

**description：**

```text
Searches file contents with a regular expression.

- Full regex support, e.g. "fn\\s+resolve" or "TODO|FIXME".
- Set `output_mode` to `content` for up to 100 matching lines as file:line:content.
- Use `files_with_matches` for paths or `count` for matching line counts per file.
  Both return up to 100 files. Counts cover all matching lines in the files shown.
- Narrow with `glob` or `path` if truncated.
- Literal braces or dots must be escaped: use "foo\\.bar" to match "foo.bar".
- Always use this tool instead of invoking grep or rg through shell.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "pattern": {
      "type": "string",
      "description": "Regular expression to search for."
    },
    "path": {
      "type": ["string", "null"],
      "description": "File or directory to search. Defaults to the selected directory."
    },
    "glob": {
      "type": ["string", "null"],
      "description": "Restrict to files matching this glob, e.g. \"*.rs\"."
    },
    "case_insensitive": {
      "type": ["boolean", "null"],
      "description": "Case-insensitive search. Defaults to false."
    },
    "output_mode": {
      "type": "string",
      "enum": ["content", "files_with_matches", "count"],
      "description": "Choose matching lines, paths, or matching line counts per file."
    }
  },
  "required": ["pattern", "path", "glob", "case_insensitive", "output_mode"],
  "additionalProperties": false
}
```

`output_mode` 必填。省略、传入 `null` 或使用未列出的值时，工具拒绝执行。需要正文的调用方显式传入 `content`，结果格式为 `文件:行号:正文`。`files_with_matches` 每个文件只返回一行路径。`count` 返回 `文件:命中行数`，同一行内的多次命中只计一次。未截断时显示合计 `Total`，无命中时为 0。截断时显示已返回文件的小计 `Subtotal`。

正则表达式非法时，工具返回查询错误。正文或路径模式无命中时，磁盘查询返回 `no matches`，索引查询返回 `no matches in indexed files (filesystem updates are applied asynchronously)`。两者都是正常结果。

## 9. update_plan

|      |                                                                                    |
| ---- | ---------------------------------------------------------------------------------- |
| 状态 | 已实现；薄工具 durable 提交 `ThreadEvent::PlanUpdated`，reducer 投影到 `Turn.plan` |
| 组装 | 模型调用从 canonical Turn snapshot 读取最新计划；Desktop 只投影 `Turn.plan`        |

**description：**

```text
Records or updates your durable plan for a multi-step task.

- Use for tasks that need 3 or more distinct steps; skip it for trivial work.
- Keep at most one step in_progress at a time. Mark a step completed as soon
  as it is done; update the plan when scope changes rather than following a
  stale plan.
- Steps are short imperative phrases ("Fix parser offset bug"), not essays.
```

**parameters：**

```json
{
  "type": "object",
  "properties": {
    "plan": {
      "type": "array",
      "description": "The full plan, replacing any previous plan.",
      "minItems": 1,
      "maxItems": 100,
      "items": {
        "type": "object",
        "properties": {
          "step": { "type": "string", "description": "Short imperative description." },
          "status": { "type": "string", "enum": ["pending", "in_progress", "completed"] }
        },
        "required": ["step", "status"],
        "additionalProperties": false
      }
    },
    "explanation": {
      "type": ["string", "null"],
      "description": "Optional short explanation for this plan update."
    }
  },
  "required": ["explanation", "plan"],
  "additionalProperties": false
}
```

**校验与错误文案：**plan 为空或超过 100 步 → `plan must contain between 1 and 100 steps`；
多个 in_progress → `plan must contain at most one in_progress step`；step 为空或超过 1000 字符 →
`plan step must contain between 1 and 1000 characters: {step}`；explanation 超过 4000 字符时拒绝。
成功输出 canonical plan、durable sequence 与本次更新是否改变状态；相同计划幂等返回 unchanged。

## 10. MCP 元工具（检索式模式，[harness §6](agent-harness.md#6-工具注册时机)）

聚合 MCP catalog 只有在工具数 >15 或稳定估算 `ceil(canonical JSON bytes / 4)` >5000 时才整体
进入本模式；两个阈值都未超出时实际 MCP definitions 直接平铺。一次投影不能混合两种模式。

### 10.1 search_tools

```text
Searches the available MCP tools by keyword and returns matching tool
definitions. Use when the task needs a capability not covered by your core
tools (e.g. a service integration). Found definitions become callable via
call_mcp_tool.
```

```json
{
  "type": "object",
  "properties": {
    "query": { "type": "string", "description": "Keywords describing the needed capability." }
  },
  "required": ["query"],
  "additionalProperties": false
}
```

返回 ≤ 5 个定义（name + description + schema + `catalog_digest` + `definition_digest`），不修改
tools 数组。返回顺序由冻结 catalog 上的确定性 score/name 决定；无命中返回
`no MCP tools match "{query}". Available servers: {list}`。

### 10.2 call_mcp_tool

```json
{
  "type": "object",
  "properties": {
    "tool": { "type": "string", "description": "Fully qualified name server__tool from search_tools results." },
    "catalog_digest": { "type": "string", "description": "Exact frozen catalog digest returned by search_tools." },
    "definition_digest": { "type": "string", "description": "Exact tool definition digest returned by search_tools." },
    "arguments": { "type": "object", "description": "Arguments matching the tool's schema.", "additionalProperties": true }
  },
  "required": ["tool", "catalog_digest", "definition_digest", "arguments"],
  "additionalProperties": false
}
```

digest 缺失/伪造或 catalog 已刷新时拒绝并要求重新 `search_tools`，同名新 definition 不能继承旧
绑定。参数校验错误透传 MCP server 的 schema 错误；执行、审批与结果转换沿用
[工具系统](tools/tools.md) §10 的 MCP 适配器。

## 11. Agent 委托工具

|      |                                                                          |
| ---- | ------------------------------------------------------------------------ |
| 状态 | 已接入具备有效目录 Grant 的 App Server Tool composition                  |
| 执行 | `MultiAgentCoordinator` + 独立委托 Thread；不经 MCP 自调用               |
| 权限 | 被委托运行只获得 spawn 时冻结的 tool name ceiling 与 active Skill digest |

### 11.1 spawn_agent

创建一个独立历史的 Agent 委托运行，立即返回 `delegation_id`、`child_thread_id`、
`child_turn_id` 和冻结的 Agent definition reference。参数为完整 `task: string`、可空短标签
`name`、可空 `agent` 和可空 `context`。`agent` 可显式指定 Directory definition；省略时只在
metadata 产生唯一匹配时自动选择，否则使用当前硬编码的 general role。`context`
支持 `fresh`、`full`、`lastTurns`、`checkpointAndTail`、`selected`；选中内容在 spawn 时固定
source sequence、物化内容与 digest，再随 immutable seed 注入。definition 的 catalog generation、
content digest、选择原因、role/model、引用 Instructions、active Skill 子集与 Tool ceiling 同样冻结；
引用不能扩大 parent 当前可见的能力。

### 11.2 send_agent_message

参数为 `delegation_id: string` 与非空 `message: string`。消息先写 sender outbox，再写 child
inbox；相同 Tool Call identity 重放时只投递一次。

### 11.3 wait_agent

参数可以选择单个 `delegation_id`、多个 `delegation_ids`，或省略二者冻结 parent 当前全部
delegation；`policy` 支持 `all`、`any`、`quorum`，最长等待 30000 ms。调用先提交 durable join，
再从 exact-once delegation results 求值；超时返回 waiting join，满足时返回 `satisfiedBy` 与
bounded results。进程恢复会重新求值 waiting join。

App Server 的调用方 Turn interrupt 与 Session stop 会提交 cancellation facts，并向仍在运行的委托后代
递归传播。`session/subscribe.agentTree` 是从同一 durable Session/Thread read set 生成的
canonical nested projection，包含 execution status、等待原因、Goal budget/usage、role、join 和
delegation result。桌面端通过该投影读取子智能体状态。`session/thread/update` 只触发
重新读取 canonical projection，旧 Thread sequence 通知会被忽略。中断使用节点的 exact
`threadId/currentTurnId/threadSequence` 中断单个目标。

## 应用级工具

`crates/ext/app-tools` 拥有 Ash 应用工具的模型定义、参数校验和产品操作策略。App Server
通过 Application ToolPort 将它们纳入共享工具目录，并将业务操作交给既有 Session、Project
和 Automation owner。TypeScript 不重复维护模型工具定义。

| 能力       | 工具                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 任务       | `list_threads`、`read_thread`、`create_thread`、`fork_thread`、`set_thread_archived`                                                                       |
| 项目       | `list_projects`                                                                                                                                            |
| 自动化     | `automation_list`、`automation_view`、`automation_runs`、`automation_save`、`automation_delete`、`automation_run`、`automation_stop`                       |
| 界面导航   | `open_in_ash`、`navigate_to_ash_page`                                                                                                                      |
| 侧栏组织   | `list_sidebar_sections`、`create_sidebar_section`、`rename_sidebar_section`、`delete_sidebar_section`、`move_thread_to_sidebar_section`、`reorder_section` |
| 桌面与庆祝 | `check_app_update`、`fire_confetti`                                                                                                                        |

创建任务不会隐式发送提示词。创建、fork、归档和自动化应由用户明确请求；不得归档正在执行
该工具的任务。`list_threads` 按归档状态分页，使用 `next_cursor` 继续同一查询。
自动化只读范围可单独选中列表、详情和运行记录。修改计划使用完整共享定义及
`expected_revision`，保留未请求修改的字段。
模型参数为 snake_case；任务和分组返回值保留产品契约中的 sessionId、threadId 和 sectionId。

界面操作使用 Core 提供的 Session/Thread/Turn 身份，交给发起该 Turn 的 Agents 窗口。
它们不根据窗口焦点选宿主；断连返回不可用，重连不会重放操作。打开文件或比较文件必须位于
调用任务已授权读取的目录中；浏览器目标只允许 HTTP/HTTPS。桌面更新仅检查，不下载或安装。
庆祝仅在用户邀请时调用，并遵守减少动画设置。

侧栏分组属于 Profile 呈现状态，由 ISessionGroupsService 保存。删除分组保留任务，重排必须
列出该组全部任务且各出现一次；归档移除分组成员关系，临时目录缺失不移除关系。
这些工具当前覆盖已实现的 Ash 能力；分享链接、跨主机迁移和桌面语音等能力尚未提供对应工具。

## 附录 A：工具行为评测基线

以下文字是工具描述、模型基础 instructions 和行为测试的评测基线，不作为要复制进中央 system prompt 的模板。具体工具名、参数和失败语义只在对应 `ToolDefinition` owner 中维护；模型基础 instructions 只要求遵守 host 提供的 exact schema。

### A.1 工具指导（共享段）

```text
## Tool usage

- Search before you read, read before you edit: locate code with grep and
  glob, read the relevant files, then make changes. Do not edit code you have
  not seen.
- Use the dedicated tools (read_file, grep, glob, apply_patch, edit) instead
  of their shell equivalents (cat, rg, find, sed). Use shell for builds,
  tests, git, and anything without a dedicated tool.
- Prefer several small, verifiable changes over one large speculative change.
- After a code change, verify it with the narrowest relevant check (the
  affected test, a typecheck, a targeted build) before moving on. Do not claim
  success without having verified.
- When a command or tool fails twice with the same error, stop repeating it.
  Diagnose, try a different approach, or report the blocker.
- For tasks with 3 or more distinct steps, maintain a plan with update_plan
  and keep it current.
```

### A.2 编辑工具选择

```text
- Use apply_patch by default for one logical code change, especially when it
  spans multiple locations or files. Keep the patch focused and regenerate it
  from current content when context lines fail to match.
- Use edit for one small exact unique-string replacement, or as a fallback
  after a narrow patch context mismatch. Extend old_string with surrounding
  lines when the match is ambiguous.
- Use write_file only for new files or full rewrites of files you have read.
- If apply_patch reports an unknown outcome, inspect the current working tree
  state before proceeding. Never replay the same patch blindly.
```

### A.3 输出风格（共享段）

```text
## Output style

- Your replies render in a developer-facing client. Be concise and direct:
  answer first, qualifications after, no filler ("Great!", "Certainly").
- Reference code as `path:line` so the user can jump to it. Use fenced code
  blocks only for code, commands, or file content - not for emphasis.
- After completing a task, summarize what changed and what you verified in a
  few sentences. Report failures plainly with the relevant output; never
  claim an unverified result.
- Ask the user only when a decision genuinely belongs to them (destructive
  actions, ambiguous requirements with materially different readings);
  otherwise pick the reasonable default and note the assumption.
```

## 附录 B：修改清单

修改本文任何工具的 schema、描述或错误文案时同步：

1. 对应实现 crate 的 schema/文案常量与测试；
2. 若模型基础 instructions 确实引用了该契约，同步 `ash-models-manager` 中对应资产与 revision；
3. [`agent-harness.md` §14](agent-harness.md#14-评测) 的组装快照和行为测试；
4. 运行对应的现有单元/集成测试；只有启用版本化模型 benchmark 时，才补充 T1/T2 对比。

## 既有开发 Task

`ash-app-tools` 提供 `tasks_list`、`tasks_run`、`tasks_status`、`tasks_output` 和 `tasks_cancel`。它们与会话管理、自动化分开：Task 定义和执行由窗口的 `ITaskService` 唯一拥有，进程沿现有 Terminal → exec-server 执行；Rust 只持有工具定义、调用身份、审批和宿主路由。

调用方传绝对工作区 `directory`；运行使用发现结果的 `task_id` 与 `revision`，后续操作使用返回的 `runId`。后端验证当前 Session 的目录及命令授权，并向当前 Turn 绑定的唯一窗口发送 `app/request`。运行前读取静态执行配方，将任务及依赖命令纳入审批，并在审批理由中展示同一配方摘要；审批后再次验证根目录及所有依赖 cwd 的当前命令权限，运行时再次核对配置 revision。Code Mode 使用同一 Tool Registry 和审批路径。

Agents 窗口使用当前 Thread 的实际工作目录发现和运行 Task；Session 的源目录不一定等于该工作目录。配置以 UTF-8 文本读取，终端创建、shell profile、环境变量查询及后续终端操作保留同一个 Session 目录身份，并使用其当前命令授权；这不会向未指定 Session 的终端请求授予命令权限。Tasks 行、Terminal 和工具结果引用同一次 TaskService 执行。

Run ID 在依赖准备前产生。查询结果区分运行状态、退出码、后台 `ready`、诊断错误和 Terminal ID。输出游标是从 Run 开始累计的 UTF-16 代码单元偏移，不是 UTF-8 字节数。首次使用 `cursor=0`，后续必须使用响应的 `nextCursor`，不要自行按字节数或可见字符数累加。`max_characters` 为 1–65,536 的 UTF-16 读取预算；分页不会拆开代理对，预算为 1 且首个字符占两个代码单元时返回完整字符（两个单元）以保证前进。请求游标落在代理对中间时，响应 `cursor` 向前对齐到该字符的起点；除此之外，页尾向前收缩以满足预算。每个 Run 保留最多 1,048,576 个代码单元，淘汰时跳过整个被截断的字符，响应 `truncated=true` 与实际起始游标。空输出和复合 Task 也使用相同的游标范围校验。例如输出 `a😀b`，从 `cursor=0` 以预算 2 读取会返回 `a` 和 `nextCursor=1`；随后从 1 以预算 1 读取会返回完整 `😀` 和 `nextCursor=3`。输出属于 Run，终端复用不会将后续命令的输出并入旧 Run。

本阶段支持本地文件夹内的静态 shell/process Task、包管理器脚本和 Cargo 入口及其静态依赖；仅允许工作区路径变量。扩展回调、其他动态变量及尚未支持的配置在发现结果中提供原因，仍可通过用户 Tasks 操作运行。记录限定于原窗口和工作区，完成后保留一小时，窗口内的手动运行、Agent 运行和准备失败合计最多 100 条已完成记录，按完成时间淘汰；活动运行不占此限额；窗口切换工作区时失效。窗口与 app-server 连接关闭会取消该工具宿主启动的运行，用户手动启动的运行由原 TaskService 生命周期管理。不存在跨窗口、服务重启恢复或检查结果缓存。
