# Ash 工具目录与业务分组

本文记录目标业务分组。目标 ToolSet ID 使用小写字母和下划线，省略来源前缀。内置定义以[目录导出](#内置工具说明维护)为准，当前实例已注册的工具见[运行时目录](tools.md#174-查看工具目录与范围诊断)。

当前协议仍使用带前缀的集合 ID，成员也与目标表有差异。例如 [Computer Use](tools.md#computer-use-的窗口授权) 已有四个操作，尚未列入目标表。配置本轮范围时参照[当前实现与迁移边界](tools.md#67-当前实现与迁移边界)。

## 内置工具说明维护

模型说明和 `input_schema` 引用在所属 Rust crate 的 `tools/<领域>/tools.yaml` 维护。[App Tools](../../crates/ext/app-tools/src/tools/) 的目录位于 `src/tools/`。参数 schema、实际注册条件和权限继续由 Rust 管理。Cargo 和 Bazel 共用[目录校验器](../../crates/tool-catalog/src/lib.rs)核对工具 ID、领域和 schema 引用。

`just export-built-in-tools` 从隔离的 App Server 导出内置工具的 YAML 定义。`just export-built-in-tools --markdown` 从同一份定义生成可读目录。导出包含条件启用的浏览器、MCP 转调、Code Mode 和 Windows Computer Use 等定义。环境工具的动态枚举使用示例环境 ID。`just export-app-tools` 导出 App Tools，可附加领域名称，例如 `just export-app-tools sessions`。`just export-artifact-tools` 导出作品领域。

## 目标 ToolSet

| ToolSet          | 数量 | 完整工具成员                                                                                                                                                                                                                                                                                |
| ---------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files`          |    4 | `read_file`、`write_file`、`edit`、`apply_patch`                                                                                                                                                                                                                                            |
| `search`         |    3 | `grep`、`glob`、`search_code`                                                                                                                                                                                                                                                               |
| `execution`      |    3 | `shell-command`、`shell-session`、`environment`                                                                                                                                                                                                                                             |
| `tasks`          |    5 | `tasks_list`、`tasks_run`、`tasks_status`、`tasks_output`、`tasks_cancel`                                                                                                                                                                                                                   |
| `browser`        |   15 | `browser_list_pages`、`browser_open`、`browser_observe`、`browser_navigate`、`browser_click`、`browser_type`、`browser_scroll`、`browser_hover`、`browser_drag`、`browser_handle_dialog`、`browser_run_playwright`、`browser_back`、`browser_reload`、`browser_screenshot`、`browser_close` |
| `web`            |    1 | `web_search`                                                                                                                                                                                                                                                                                |
| `images`         |    1 | `imagegen`                                                                                                                                                                                                                                                                                  |
| `memory`         |    4 | `memories-scopes`、`memories-search`、`memories-read`、`memories-save`                                                                                                                                                                                                                      |
| `history`        |    3 | `history_list`、`history_read`、`history_search`                                                                                                                                                                                                                                            |
| `notes`          |    4 | `notes_list`、`notes_read`、`notes_search`、`notes_write`                                                                                                                                                                                                                                   |
| `skills`         |    1 | `skills-read`                                                                                                                                                                                                                                                                               |
| `instructions`   |    1 | `read_instruction`                                                                                                                                                                                                                                                                          |
| `consultation`   |    1 | `advisor`                                                                                                                                                                                                                                                                                   |
| `waiting`        |    1 | `sleep`                                                                                                                                                                                                                                                                                     |
| `planning`       |    4 | `update_plan`、`get_goal`、`create_goal`、`update_goal`                                                                                                                                                                                                                                     |
| `collaboration`  |    7 | `spawn_agent`、`send_agent_message`、`wait_agent`、`team_post_message`、`team_read_messages`、`board_read`、`board_write`                                                                                                                                                                   |
| `permissions`    |    1 | `request_permissions`                                                                                                                                                                                                                                                                       |
| `sessions`       |   12 | `list_threads`、`read_thread`、`create_thread`、`fork_thread`、`set_thread_archived`、`navigate_to_ash_page`、`list_sidebar_sections`、`create_sidebar_section`、`rename_sidebar_section`、`delete_sidebar_section`、`move_thread_to_sidebar_section`、`reorder_section`                    |
| `projects`       |    1 | `list_projects`                                                                                                                                                                                                                                                                             |
| `automations`    |    7 | `automation_list`、`automation_view`、`automation_runs`、`automation_save`、`automation_delete`、`automation_run`、`automation_stop`                                                                                                                                                        |
| `workbench`      |    1 | `open_in_ash`                                                                                                                                                                                                                                                                               |
| `artifacts`      |    7 | `create_artifact`、`read_bound_artifact`、`edit_bound_document`、`edit_bound_sheet`、`read_bound_data`、`edit_bound_data`、`edit_bound_canvas`                                                                                                                                              |
| `application`    |    2 | `check_app_update`、`fire_confetti`                                                                                                                                                                                                                                                         |
| `remote_tasks`   |    4 | `remote_task_targets`、`remote_task_list`、`remote_task_send`、`remote_task_read`                                                                                                                                                                                                           |
| `tool_discovery` |    3 | `tool_search`、`search_tools`、`call_mcp_tool`                                                                                                                                                                                                                                              |
| `code_mode`      |    2 | `exec`、`wait`                                                                                                                                                                                                                                                                              |

默认／可选组合、启用条件与范围约束统一维护在[工具系统](tools.md#默认启用与可选组合)。
下文保留每个工具的用途、定义入口、执行归属和关键条件；完整参数 schema 以链接的定义为准。
注册、选择或加载某个集合不代表具体操作已经获批，最终暴露方式和嵌套资格仍需单独检查。

## 各 ToolSet 的工具详情

### 1. 文件（4）

ToolSet：`files`（目标）。

定义：[本地文件工具](../../crates/app-server/src/local_tools/suite.rs)、[补丁](../../crates/apply-patch/src/lib.rs)。
文件工具需要访问客户端文档时复用 TextDocumentEditorProvider；dirty buffer、撤销和编辑事务仍由编辑器拥有。

| 工具          | 用途／主要操作                       | ToolSet（目标） | 执行归属与条件                                   |
| ------------- | ------------------------------------ | --------------- | ------------------------------------------------ |
| `read_file`   | 按行读取文本文件；支持 offset、limit | `files`         | 文件服务；授权目录；二进制文件不通过该入口读取   |
| `write_file`  | 创建或完整覆盖文件                   | `files`         | 文件服务；覆盖前需已读；接入编辑器时沿用文档事务 |
| `edit`        | 唯一匹配或全部匹配的精确字符串替换   | `files`         | 文件服务／文档适配；已读内容、匹配和写权限校验   |
| `apply_patch` | 以补丁创建、修改、删除或移动文件     | `files`         | 补丁执行器；受授权路径及适用的文档编辑契约约束   |

### 2. 搜索（3）

ToolSet：`search`（目标）。

定义：[本地搜索工具](../../crates/app-server/src/local_tools/suite.rs)、[代码检索](../../crates/app-server/src/codebase_retrieval_tool.rs)。

| 工具          | 用途／主要操作                   | ToolSet（目标） | 执行归属与条件                                    |
| ------------- | -------------------------------- | --------------- | ------------------------------------------------- |
| `grep`        | 在授权路径按正则搜索文件内容     | `search`        | 文本搜索服务；支持 glob、路径及大小写筛选         |
| `glob`        | 按 glob 查找文件路径             | `search`        | 文件搜索服务；在授权目录中返回有界结果            |
| `search_code` | 按自然语言／符号检索索引代码片段 | `search`        | Codebase 服务；依赖已装配索引；可报告语义检索降级 |

### 3. 命令与进程（3）

ToolSet：`execution`（目标）。

定义：[Shell](../../crates/shell-command/src/lib.rs)、[执行环境](../../crates/app-server/src/execution_environments.rs)。
目标成员仅为以下三个工具；工作台 Tasks 独立选择，不随本集合启用。

| 工具            | 用途／主要操作                                                   | ToolSet（目标） | 执行归属与条件                                                |
| --------------- | ---------------------------------------------------------------- | --------------- | ------------------------------------------------------------- |
| `shell-command` | 执行一次命令并返回结果                                           | `execution`     | 选定执行环境的进程服务；工作目录、动作策略和沙箱              |
| `shell-session` | 启动、读取、等待、输入、关闭输入、打断、调整终端大小、终止长命令 | `execution`     | 进程会话服务；绑定 Session、Thread、Environment 和 session_id |
| `environment`   | 在指定环境执行 command、read、write                              | `execution`     | 配置并装配的执行环境；资源和具体动作仍单独授权                |

### 4. 工作台 Tasks（5）

ToolSet：`tasks`（目标）。

定义：[App Tools](../../crates/ext/app-tools/src/tool.rs)；路由：
[App Host 操作](../../crates/app-server/src/server/request_processors/app_tools.rs)。
这些工具调用发起窗口的现有 TaskService，运行记录不属于任意其他窗口。

这是待实现的独立集合。当前代码把五个工具放在旧执行集合；迁移后使用 `tasks`，按发起客户端实际提供的 Tasks 能力装配。Code 默认及显式选择规则见[默认启用与可选组合](tools.md#默认启用与可选组合)。

| 工具           | 用途／主要操作                                         | ToolSet（目标） | 执行归属与条件                                                     |
| -------------- | ------------------------------------------------------ | --------------- | ------------------------------------------------------------------ |
| `tasks_list`   | 列出现有任务、配置 revision、不可用原因及保留的 Run ID | `tasks`         | 客户端 Tasks；绝对工作区路径和有效窗口绑定                         |
| `tasks_run`    | 用精确 task_id、revision 启动已有任务                  | `tasks`         | 客户端 TaskService／开发终端；不创建任务；使用审阅后的任务执行授权 |
| `tasks_status` | 读取 Run ID 的状态；区分 background ready 与退出       | `tasks`         | 原窗口的保留记录；记录有时效与数量限制                             |
| `tasks_output` | 按 cursor 分页读取某次运行的输出                       | `tasks`         | 原运行记录；UTF-16 cursor；报告截断造成的缺口                      |
| `tasks_cancel` | 取消运行并释放其执行与依赖                             | `tasks`         | 原窗口 TaskService；重复取消和完成后取消是安全操作                 |

### 5. 浏览器（15）

ToolSet：`browser`（目标）。

定义：[BrowserToolService](../../crates/app-server/src/browser_tool.rs)。
浏览器领域服务拥有 target 和授权，实际交互由绑定的浏览器宿主执行；已有工具名不表示无窗口环境也具备浏览器。

| 工具                     | 用途／主要操作                                | ToolSet（目标） | 执行归属与条件                                            |
| ------------------------ | --------------------------------------------- | --------------- | --------------------------------------------------------- |
| `browser_list_pages`     | 列出当前任务拥有或被明确共享的页面            | `browser`       | 浏览器领域服务；按任务所有权筛选                          |
| `browser_open`           | 打开隔离的嵌入式页面并返回稳定 target ID      | `browser`       | 浏览器宿主；URL 与目标创建授权                            |
| `browser_observe`        | 读取页面状态、无障碍树及可选 DOM／截图资源    | `browser`       | 已授权 target；结果供后续交互定位                         |
| `browser_navigate`       | 将现有页面导航到 URL                          | `browser`       | 精确 target；目标 URL 授权                                |
| `browser_click`          | 点击最近观察中的 backend DOM node             | `browser`       | 精确 target 和观察所得 node ID                            |
| `browser_type`           | 聚焦可选 node 并输入文本                      | `browser`       | 精确 target；输入属于页面交互                             |
| `browser_scroll`         | 按 CSS 像素滚动页面                           | `browser`       | 精确 target                                               |
| `browser_hover`          | 悬停在已观察的 node                           | `browser`       | 精确 target 和 node ID                                    |
| `browser_drag`           | 在两个已观察的 node 之间拖动                  | `browser`       | 精确 target、源和目标 node ID                             |
| `browser_handle_dialog`  | 接受／拒绝 JavaScript 对话框，可填写 prompt   | `browser`       | 精确 target 的当前对话框                                  |
| `browser_run_playwright` | 用受限 page facade 执行 JavaScript 和页面交互 | `browser`       | 页面隔离世界；有时间上限；不提供 Node、文件或其他页面访问 |
| `browser_back`           | 返回页面历史记录                              | `browser`       | 精确 target 和导航授权                                    |
| `browser_reload`         | 重新加载页面                                  | `browser`       | 精确 target                                               |
| `browser_screenshot`     | 截图并返回 PNG 资源                           | `browser`       | 精确 target；资源由 App Server 返回                       |
| `browser_close`          | 关闭一个页面并释放宿主所有权                  | `browser`       | 精确 target；不关闭任意其他页面                           |

### 6. 网络搜索（1）

ToolSet：`web`（目标）。

定义：[Web Search](../../crates/ext/web-search/src/tool.rs)。
工具需要宿主安装 backend 并声明网络范围／凭据引用；接口实现不等于当前实例已配置服务商。

| 工具         | 用途／主要操作 | ToolSet（目标） | 执行归属与条件                                                  |
| ------------ | -------------- | --------------- | --------------------------------------------------------------- |
| `web_search` | 检索网络信息   | `web`           | 注入的 WebSearchBackend；需实际安装贡献并声明网络范围／凭据引用 |

### 7. 图像（1）

ToolSet：`images`（目标）。

定义：[图像生成](../../crates/ext/image-generation/src/tool.rs)。
工具仅在提供生成服务与产物目录后安装。图片保存后，即使预览发布失败，结果仍包含 `saved_path` 和图片内容。`publication_error` 说明发布失败的原因，后续编辑可直接引用已保存的文件。

| 工具       | 用途／主要操作                             | ToolSet（目标） | 执行归属与条件                                                      |
| ---------- | ------------------------------------------ | --------------- | ------------------------------------------------------------------- |
| `imagegen` | 按 prompt 生成图片，或编辑最多五张引用图片 | `images`        | 配置的图像 backend 与产物存储；引用来自当前 Thread 附件或该工具产物 |

### 8. 长期记忆（4）

ToolSet：`memory`（目标）。

定义：[Memories](../../crates/ext/memories/src/tool.rs)。
长期记忆按用户同意的 scope 访问；读取与保存仍分别检查同意状态、revision 和删除状态。

| 工具              | 用途／主要操作                        | ToolSet（目标） | 执行归属与条件                                                        |
| ----------------- | ------------------------------------- | --------------- | --------------------------------------------------------------------- |
| `memories-scopes` | 列出当前任务记忆 scope 与读写同意状态 | `memory`        | Memory 服务；scope ID 自身不授予权限                                  |
| `memories-search` | 在已授权、已启用 scope 中搜索记忆     | `memory`        | Memory 服务；返回有界摘录和精确引用                                   |
| `memories-read`   | 按引用读取完整记忆 revision           | `memory`        | 重新检查同意状态、范围、revision 和删除状态                           |
| `memories-save`   | 创建或合并持久记忆                    | `memory`        | 需 modelWrite 同意；合并前读取；expected_revision；不覆盖用户编辑记忆 |

### 9. 会话历史（3）

ToolSet：`history`（目标）。

定义：[History tools](../../crates/ext/history-notes/src/tool.rs)；[注册](../../crates/ext/history-notes/src/lib.rs)。
仅访问当前授权 Thread 的会话历史。历史与笔记列表每页最多 100 条，搜索每页最多 50 条。列表和搜索从 `offset=0` 开始，使用返回的 `next_offset` 续页，空值表示结束。搜索摘录的 `excerpt_offset` 是原文的 Unicode 字符偏移，供读取工具定位。

| 工具             | 用途／主要操作                  | ToolSet（目标） | 执行归属与条件                       |
| ---------------- | ------------------------------- | --------------- | ------------------------------------ |
| `history_list`   | 分页列出当前 Thread 的历史条目  | `history`       | 现有 Thread store；授权身份绑定      |
| `history_read`   | 按 item_id、offset 读取历史条目 | `history`       | 当前 Thread；有界字符分页            |
| `history_search` | 搜索当前 Thread 的历史          | `history`       | 按序列化条目匹配，返回首次命中的摘录 |

### 10. 任务笔记（4）

ToolSet：`notes`（目标）。

定义：[Notes tools](../../crates/ext/history-notes/src/tool.rs)；[注册](../../crates/ext/history-notes/src/lib.rs)。
任务笔记由当前 Thread 的 NotesStore 管理；虚拟路径与版本条件不授予任意磁盘写入。

| 工具           | 用途／主要操作                 | ToolSet（目标） | 执行归属与条件                                         |
| -------------- | ------------------------------ | --------------- | ------------------------------------------------------ |
| `notes_list`   | 分页列出当前 Thread 的任务笔记 | `notes`         | NotesStore；虚拟相对路径                               |
| `notes_read`   | 按路径、offset 读取任务笔记    | `notes`         | 当前 Thread 的笔记；有界字符分页                       |
| `notes_search` | 搜索任务笔记                   | `notes`         | 按正文和路径检索。仅路径命中时返回路径，正文从 0 读取  |
| `notes_write`  | 创建或更新任务笔记             | `notes`         | 先读后改；expected_revision=0 创建；不写入任意磁盘路径 |

### 11. Skills（1）

ToolSet：`skills`（目标）。

定义：[Skill reader](../../crates/ext/skills/src/tool.rs)。

| 工具          | 用途／主要操作          | ToolSet（目标） | 执行归属与条件                                |
| ------------- | ----------------------- | --------------- | --------------------------------------------- |
| `skills-read` | 读取已发现 Skill 的内容 | `skills`        | Skill runtime；使用目录中的精确身份／资源引用 |

### 12. 指令（1）

ToolSet：`instructions`（目标）。

定义：[Instruction reader](../../crates/app-server/src/server/request_processors/instructions.rs)。

| 工具               | 用途／主要操作               | ToolSet（目标） | 执行归属与条件                                                          |
| ------------------ | ---------------------------- | --------------- | ----------------------------------------------------------------------- |
| `read_instruction` | 读取当前指令目录中的完整文件 | `instructions`  | 指令目录 owner；只接受目录或 preflight 返回的精确路径，不是通用文件读取 |

### 13. 顾问咨询（1）

ToolSet：`consultation`（目标）。

定义：[顾问](../../crates/ext/advisor/src/lib.rs)。
依赖已配置的顾问模型，并保留成本与每 Turn 次数限制；咨询不转交当前任务所有权。

| 工具      | 用途／主要操作                     | ToolSet（目标） | 执行归属与条件                                               |
| --------- | ---------------------------------- | --------------- | ------------------------------------------------------------ |
| `advisor` | 向配置的顾问请求战略指导与第二意见 | `consultation`  | 顾问模型服务；有独立成本和每 Turn 次数限制；不转交任务所有权 |

### 14. 执行等待（1）

ToolSet：`waiting`（目标）。

定义：[等待](../../crates/ext/sleep/src/lib.rs)。
当前执行内的有界等待，遵循取消与 deadline；不代替自动化或持久化调度。

| 工具    | 用途／主要操作                 | ToolSet（目标） | 执行归属与条件                                              |
| ------- | ------------------------------ | --------------- | ----------------------------------------------------------- |
| `sleep` | 等待 duration_ms，最长 12 小时 | `waiting`       | 当前执行；Turn 取消结束等待；不跨进程重启，不代替自动化调度 |

### 15. 计划与目标（4）

ToolSet：`planning`（目标）。

定义：[计划](../../crates/app-server/src/server/update_plan_tool.rs)、[目标](../../crates/ext/goal/src/tool.rs)。

| 工具          | 用途／主要操作                    | ToolSet（目标） | 执行归属与条件                                            |
| ------------- | --------------------------------- | --------------- | --------------------------------------------------------- |
| `update_plan` | 维护持久计划与步骤状态            | `planning`      | 当前 Thread／Turn；步骤为 pending、in_progress、completed |
| `get_goal`    | 读取当前目标与进度／预算状态      | `planning`      | 当前 Thread 的 Goal runtime                               |
| `create_goal` | 创建具体目标，可指定 token budget | `planning`      | Goal runtime；需满足现有目标生命周期条件                  |
| `update_goal` | 将目标标记为 complete 或 blocked  | `planning`      | Goal runtime；按目标状态契约校验，不是任意改写目标        |

### 16. Agent 协作（7）

ToolSet：`collaboration`（目标）。

定义：[协作工具](../../crates/ext/agent/src/tool.rs)、
[消息板](../../crates/ext/agent-message-board/src/tools.rs)。
创建供用户管理的新任务使用 `create_thread`；创建协作子 Agent 使用 `spawn_agent`，生命周期不同。

| 工具                 | 用途／主要操作                           | ToolSet（目标） | 执行归属与条件                                                                 |
| -------------------- | ---------------------------------------- | --------------- | ------------------------------------------------------------------------------ |
| `spawn_agent`        | 创建协作子 Agent 并指定任务及受限能力    | `collaboration` | MultiAgentCoordinator；父 Turn 与委派能力上限；子 Agent 自身／继续委派上限分开 |
| `send_agent_message` | 向目标 Agent 发送消息                    | `collaboration` | 协作服务；校验目标身份和协作关系                                               |
| `wait_agent`         | 等待目标 Agent 的进展／结果              | `collaboration` | 协作服务；等待条件和取消，不是进程等待                                         |
| `team_post_message`  | 向团队共享消息流发布消息                 | `collaboration` | Team 服务；需要可用团队上下文和权限                                            |
| `team_read_messages` | 读取团队消息                             | `collaboration` | Team 服务；团队身份与读取范围                                                  |
| `board_read`         | 读取频道、主题、消息、未读通知或单条正文 | `collaboration` | 当前 Agent 树的消息板；cursor／offset 分页                                     |
| `board_write`        | 创建频道、发帖／回复、变更订阅、确认已读 | `collaboration` | 消息板 owner；消息不会自动启动空闲 Agent，也不改变权限与验收状态               |

### 17. 权限请求（1）

ToolSet：`permissions`（目标）。

定义：[临时权限请求](../../crates/app-server/src/local_tools/permission_requests.rs)。
`request_permissions` 目前由本地工具装配，代码仍未声明 ToolSet，指定当前 Code Profile 会排除它。目标集合不迁移其业务 owner；交互式 Code 默认、宿主条件与显式范围规则见[默认启用与可选组合](tools.md#默认启用与可选组合)。

| 工具                  | 用途／主要操作                                           | ToolSet（目标） | 执行归属与条件                                                       |
| --------------------- | -------------------------------------------------------- | --------------- | -------------------------------------------------------------------- |
| `request_permissions` | 向用户请求本 Turn／Session 的临时目录能力或精确网络 host | `permissions`   | 权限交互与 grant owner；用户可部分批准；现有策略上限不变；集合待实现 |

### 18. 会话与侧栏（12）

ToolSet：`sessions`（目标）。

定义：[App Tools](../../crates/ext/app-tools/src/tool.rs)；执行分发：[共享服务与窗口路由](../../crates/app-server/src/server/request_processors/app_tools.rs)。
共享会话业务由后端服务持有，导航和侧栏行为通过精确客户端绑定执行。

| 工具                             | 用途／主要操作                              | ToolSet（目标） | 执行归属与条件                                           |
| -------------------------------- | ------------------------------------------- | --------------- | -------------------------------------------------------- |
| `list_threads`                   | 按归档状态分页列出任务及 Session／Thread ID | `sessions`      | 共享会话目录，最多 50 条，使用 `next_cursor` 续页        |
| `read_thread`                    | 读取指定任务                                | `sessions`      | 共享会话服务；精确 Session／Thread ID                    |
| `create_thread`                  | 创建独立的空任务；不发送 prompt             | `sessions`      | 共享会话服务；工具说明要求用户明确请求新任务             |
| `fork_thread`                    | 从选定任务创建独立分支任务                  | `sessions`      | 共享会话服务；精确来源身份及用户请求                     |
| `set_thread_archived`            | 归档或恢复任务                              | `sessions`      | 共享会话服务；归档停止运行工作；不可归档执行本调用的任务 |
| `navigate_to_ash_page`           | 在调用方 Agents 窗口打开任务                | `sessions`      | 发起窗口；Session／Thread ID；有效客户端连接             |
| `list_sidebar_sections`          | 读取侧栏分组及任务归属                      | `sessions`      | 发起 Agents 窗口的 Sessions 服务                         |
| `create_sidebar_section`         | 创建命名分组                                | `sessions`      | 发起 Agents 窗口的 Sessions 服务                         |
| `rename_sidebar_section`         | 按 section ID 重命名分组                    | `sessions`      | 发起 Agents 窗口的 Sessions 服务                         |
| `delete_sidebar_section`         | 删除分组并将任务放回未分组列表              | `sessions`      | 发起 Agents 窗口；不删除任务                             |
| `move_thread_to_sidebar_section` | 移动任务到分组或移回未分组                  | `sessions`      | 发起 Agents 窗口；Session ID 与可空 section ID           |
| `reorder_section`                | 重排一个分组内全部任务                      | `sessions`      | 发起 Agents 窗口；每个成员 Session ID 恰好出现一次       |

### 19. 项目（1）

ToolSet：`projects`（目标）。

定义：[App Tools](../../crates/ext/app-tools/src/tool.rs)；执行分发：[共享服务与窗口路由](../../crates/app-server/src/server/request_processors/app_tools.rs)。
项目数据由共享项目服务持有。

| 工具            | 用途／主要操作 | ToolSet（目标） | 执行归属与条件 |
| --------------- | -------------- | --------------- | -------------- |
| `list_projects` | 列出项目       | `projects`      | 共享项目服务   |

### 20. 自动化（7）

ToolSet：`automations`（目标）。

[App Tools](../../crates/ext/app-tools/src/tools/automations/tools.yaml) 按名称选择操作。[共享自动化服务](../../crates/app-server/src/server/request_processors/automation.rs) 管理计划和运行记录。只读范围在 `scope.tools` 中选择下表前三项。选择整个 `app.automations` 集合会包含全部七项。

| 工具                | 用途                   | ToolSet（目标） | 执行条件                                                                                          |
| ------------------- | ---------------------- | --------------- | ------------------------------------------------------------------------------------------------- |
| `automation_list`   | 列出计划               | `automations`   | 按发起连接的范围列出 Chat 和 Code 计划                                                            |
| `automation_view`   | 按 ID 读取计划和版本   | `automations`   | 校验计划所属范围                                                                                  |
| `automation_runs`   | 查询最近 20 条运行记录 | `automations`   | 按每次运行保存的定义过滤                                                                          |
| `automation_save`   | 创建或替换完整计划     | `automations`   | 创建时 `expected_revision` 为 0，替换时提供当前版本。Chat 使用空目录，Code 校验目录授权和续接会话 |
| `automation_delete` | 删除计划               | `automations`   | 提供当前版本，仍有活动运行时拒绝                                                                  |
| `automation_run`    | 立即触发一次运行       | `automations`   | 使用计划 ID，同一调用重试沿用原结果                                                               |
| `automation_stop`   | 请求停止一次运行       | `automations`   | 使用运行 ID，最终状态通过运行记录确认                                                             |

### 21. 工作台展示（1）

ToolSet：`workbench`（目标）。

定义：[App Tools](../../crates/ext/app-tools/src/tool.rs)；执行分发：[共享服务与窗口路由](../../crates/app-server/src/server/request_processors/app_tools.rs)。
展示操作绑定本轮选定 IDE 或发起窗口，不取得被展示资源的读取或执行权限。

| 工具                  | 用途／主要操作                             | ToolSet（目标） | 执行归属与条件                                                  |
| --------------------- | ------------------------------------------ | --------------- | --------------------------------------------------------------- |
| `open_in_ash`         | 打开 file、browser、terminal 或 review     | `workbench`     | file／review 优先使用本轮选定 IDE；其余使用发起窗口；只打开界面 |
| `create_artifact`     | 按所选类型创建作品，写入标题和首批内容     | `artifacts`     | 限当前会话待创建的类型，保存后绑定并返回标识和版本              |
| `read_bound_artifact` | 读取文档、工作表或画布的内容与版本         | `artifacts`     | 使用发起 Turn 的 Session 与 Thread                              |
| `edit_bound_document` | 追加 Markdown 或替换唯一匹配的文本         | `artifacts`     | 批量检查定位和版本，借用文档工作副本保存                        |
| `edit_bound_sheet`    | 按单元格区块更新，或删除行、列             | `artifacts`     | 带版本提交到 Sheets 的当前工作表                                |
| `read_bound_data`     | 读取数据源、查询、组件、筛选、结果和原始行 | `artifacts`     | 从偏移量 0 开始分页，后续分页核对版本                           |
| `edit_bound_data`     | 编辑可视化看板、筛选和查询，刷新只读数据源 | `artifacts`     | 带版本提交到 Data，刷新须单独调用并经用户确认                   |
| `edit_bound_canvas`   | 添加、修改或删除对象，调整动效             | `artifacts`     | 按对象 ID 编辑关联画布，带版本校验                              |

### 22. 应用操作（2）

ToolSet：`application`（目标）。

定义：[App Tools](../../crates/ext/app-tools/src/tool.rs)；执行分发：[共享服务与窗口路由](../../crates/app-server/src/server/request_processors/app_tools.rs)。
按发起客户端的实际应用能力提供。

| 工具               | 用途／主要操作         | ToolSet（目标） | 执行归属与条件                                             |
| ------------------ | ---------------------- | --------------- | ---------------------------------------------------------- |
| `check_app_update` | 检查当前安装版本的更新 | `application`   | 发起客户端的桌面更新能力；不下载、安装或重启               |
| `fire_confetti`    | 在调用窗口播放庆祝效果 | `application`   | 发起窗口；遵循减少动态效果设置；工具说明限定用户邀请的庆祝 |

### 23. 远程独立任务（4）

ToolSet：`remote_tasks`（目标）。

定义与注册：[Task delivery tools](../../crates/app-server/src/task_delivery_host.rs)；装配：[App Server](../../crates/app-server/src/server.rs)与[本地运行时](../../crates/app-server/src/local.rs)。
需要 task-delivery runtime。目标集合为 `remote_tasks`；代码仍未声明集合，指定当前 Code Profile 会排除它们。默认关闭及按需组合规则见[默认启用与可选组合](tools.md#默认启用与可选组合)。

| 工具                  | 用途／主要操作                                   | ToolSet（目标） | 执行归属与条件                                                                           |
| --------------------- | ------------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------- |
| `remote_task_targets` | 列出保存的 SSH 目的地及 runtime 配置状态         | `remote_tasks`  | 来源机器的远程连接／任务投递服务                                                         |
| `remote_task_list`    | 列出来源 Thread 最近的 50 条已保存投递关系       | `remote_tasks`  | 本地投递存储；不连接远端；用于恢复 delivery_id                                           |
| `remote_task_send`    | 将独立任务及代码快照投递到保存的 SSH 机器        | `remote_tasks`  | Task delivery／SSH；需用户指示委派到该机器；传输 Git HEAD 与磁盘树，不含未保存编辑器内容 |
| `remote_task_read`    | 按 delivery_id 读取远端队列／Turn 状态与最新报告 | `remote_tasks`  | Task delivery／SSH；来源 Thread 必须拥有该投递关系                                       |

远端任务使用目的地自己的模型、凭据和权限，可在来源连接关闭后继续执行，不属于 `spawn_agent` 的子 Agent 范围继承。
未收到可信回执时，`remote_task_send` 返回结果未知和原 `delivery_id`。先用 `remote_task_read` 查询状态。确需重试时，沿用原 ID 和相同参数，避免重复创建任务。

### 24. 工具发现与转调（3）

ToolSet：`tool_discovery`（目标）。

定义：[通用搜索](../../crates/app-server/src/tool_composition/search.rs)、[MCP 搜索与转调](../../crates/app-server/src/tool_composition/mcp_exposure.rs)。
产品默认组合可明确引用本组，仅提供实际已注册的发现／转调入口。搜索候选与实际目标调用都受冻结的目标名单和来源授权约束；只选本组不授予其他工具。
默认与显式选择规则见[默认启用与可选组合](tools.md#默认启用与可选组合)。

| 工具            | 用途／主要操作                                | ToolSet（目标）  | 执行归属与条件                                               |
| --------------- | --------------------------------------------- | ---------------- | ------------------------------------------------------------ |
| `tool_search`   | 在有效范围内搜索可延迟加载的工具              | `tool_discovery` | 共享目录搜索；有 deferred 工具时装配；先筛选范围再排名／截断 |
| `search_tools`  | 搜索冻结 MCP 目录，返回有界精确定义与绑定     | `tool_discovery` | MCP 目录桥；只在相应暴露模式下出现；候选受有效范围约束       |
| `call_mcp_tool` | 用搜索返回的工具名及 digest 调用精确 MCP 工具 | `tool_discovery` | MCP 转调；目标范围与绑定独立检查；桥本身不授予目标权限       |

### 25. Code Mode（2）

ToolSet：`code_mode`（目标）。

定义：[Core 控制定义](../../crates/core/src/code_mode_controls.rs)、[Broker](../../crates/core/src/turn/code_mode/broker.rs)。
`exec` 与 `wait` 共同管理 JavaScript cell。仅在本组被选择、Tool Mode 启用 Code Mode 且运行时可用时提供；不与 Shell 执行混为一组。
范围与配置冲突处理见[默认启用与可选组合](tools.md#默认启用与可选组合)。

| 工具   | 用途／主要操作                           | ToolSet（目标） | 执行归属与条件                                                                |
| ------ | ---------------------------------------- | --------------- | ----------------------------------------------------------------------------- |
| `exec` | 在隔离 JavaScript cell 中编排工具调用    | `code_mode`     | Core Code Mode；无直接文件、网络、进程或 Node API；嵌套调用沿用范围与动作授权 |
| `wait` | 继续观察或终止已 yield 的 Code Mode cell | `code_mode`     | Core Code Mode；使用对应 cellId；不是 Shell 或 Agent 等待工具                 |

当前代码中的 `exec/wait` 由 Core 注入，不作为普通 App Server 成员出现在开发者注册目录。
目标统一目录与范围解析需要识别这两个入口，执行和 cell 生命周期仍归 Core，不为统一分组复制执行器或另建注册表。
可嵌套的目标还需满足[现有资格筛选](../../crates/tools/src/code_mode.rs)：可转为函数调用且 exposure 为 Direct 或 Deferred；
model-only、hidden 或不支持的调用形式不能仅因进入 ToolSet 就获得嵌套资格。

## 库工具与动态目录

| 工具          | 用途／主要操作                        | ToolSet（目标） | 接入状态                                                                                                 |
| ------------- | ------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------- |
| `file-system` | 在授权目录 read、list、metadata；只读 | —               | [库中已有定义](../../crates/file-system-tool/src/lib.rs)，当前未找到 App Server／CLI／TUI 的产品装配调用 |

以下来源不能用一份静态名称清单穷举。工具数量取决于当前安装、启用、连接、来源授权和 scope。

| 来源                                     | 枚举与接入依据                                                                        | 需要保留的身份／限制                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| MCP Server／Connector／Plugin 携带的 MCP | Server 的 tools/list 经 [MCP catalog](../../crates/ash-mcp/src/catalog.rs) 校验并装配 | server ID、精确远端名、连接／目录 generation、definition digest；以当前暴露名称调用 |
| 外部 Extension 提供的工具                | 实际 Provider 激活和工具贡献；遵循[扩展接入契约](../editor-extensions.md)             | 包／Provider／scope 与实例身份；不能仅凭包目录或元数据推断已有工具                  |
| 客户端 dynamic 工具                      | [动态工具适配](../../crates/app-server/src/dynamic_tools.rs)中的客户端注册            | 精确 owner 和连接；断连不能改投同名的新 owner                                       |

`crates/ext/*` 中的进程内产品贡献已在前文逐项列出；目录名含 ext 不表示它们全部是第三方独立扩展。
Plugin／Connector discovery 候选也不等于已经可执行的工具定义。
当前 MCP catalog 的默认边界是每服务器 32 页、512 个工具、2 MiB 目录；这些是资源限制，
不能把“可持续添加工具”描述为无数量或资源约束。

## 复合工具的操作边界

这张表用于审阅操作差异，不宣称现有工具已经具备按产品划分的操作级 allowlist。
工具范围决定能否进入入口，实际动作仍由其 owner 的权限机制裁决。

| 工具                        | 读取／观察类操作                      | 修改／执行类操作                                                    | 组合时要明确的边界                                                    |
| --------------------------- | ------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `environment`               | `read`                                | `write`、`command`                                                  | 位于 `execution` 集合不表示所有操作都是进程执行，也不表示没有文件写入 |
| `shell-session`             | `read`、`wait`                        | `start`、`write`、`close_input`、`interrupt`、`resize`、`terminate` | 既要检查启动权限，也要检查既有进程 owner；读输出不授予任意进程控制    |
| `open_in_ash`               | 无纯读取动作                          | 打开 file／review／browser／terminal 界面                           | 不等于读文件、浏览网页或执行终端命令；展示目标依参数分支绑定          |
| `board_read`／`board_write` | channels、topics、posts、unread、post | create_channel、post、subscription、acknowledge                     | post 在两个入口分别表示读正文与发帖；写入不授予调度或权限能力         |
| `call_mcp_tool`             | 由目标实际动作决定                    | 由目标实际动作决定                                                  | 转调入口不能据此推断目标副作用                                        |
| `exec`                      | 由嵌套目标决定                        | 由嵌套目标决定                                                      | JavaScript 编排入口不替代每次嵌套调用的检查                           |

## 如何查看当前实例的实际目录

在命令面板运行 **开发者：查看 Agent 工具目录**（`workbench.action.chat.showToolCatalog`），
读取本实例的注册快照。命令可用范围、字段及诊断限制统一见[查看工具目录与范围诊断](tools.md#174-查看工具目录与范围诊断)。
