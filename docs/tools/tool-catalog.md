# 当前工具表

Ash 有 **151 个内置工具定义**，按用途分列。点击工具名可查看完整参数、取值范围和模型说明。后续新增、修改和分组迁移见[预期工具表](tool-plan.md)。

总数按 [App Server 导出](../../crates/app-server/src/server/tool_catalog_export.rs)的精确工具名去重，包含条件启用的工具和 Core 注入的入口。各节标注当前 ToolSet，同一集合可以出现在多节。未独立分组的入口仍须满足各自的装配条件。实际可见性还取决于平台、窗口、配置、授权和本轮范围，排查单个实例见[运行时目录](tools.md#174-查看工具目录与范围诊断)。

例如，运行已有构建任务时，先用 [`tasks_list`](../agent-tools-spec.md#tasks_list) 取得任务 ID 和配置版本，再用 [`tasks_run`](../agent-tools-spec.md#tasks_run) 启动。后续凭运行 ID 查状态或读输出。当前这组工具和命令共用 `core.execution`，[规划](tool-plan.md#目标-toolset)中才会拆开。

## 文件

当前 ToolSet 为 `core.files`。[文件与符号](../../crates/app-server/src/local_tools/suite.rs)、[补丁](../../crates/apply-patch/src/lib.rs)。有编辑器连接时，文件工具沿用编辑器的未保存内容、版本校验和撤销机制。

| 工具与参数                                              | 用途                                 | 条件与结果                                            |
| ------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------- |
| [`read_file`](../agent-tools-spec.md#read_file)         | 按需读取指定行                       | 单次返回最多 256 KiB，磁盘扫描最多 10 MiB，按提示续读 |
| [`write_file`](../agent-tools-spec.md#write_file)       | 创建文件或替换全文                   | 原文件和写入结果各限 10 MiB，覆盖前须读取并校验版本   |
| [`edit`](../agent-tools-spec.md#edit)                   | 精确替换文本                         | 默认唯一命中，批量替换须显式指定，修改前后各限 10 MiB |
| [`apply_patch`](../agent-tools-spec.md#apply_patch)     | 用一份补丁新增、修改、移动或删除文件 | 首次写入前校验整份补丁，结果未知时检查工作树          |
| [`rename_symbol`](../agent-tools-spec.md#rename_symbol) | 跨文件重命名符号                     | 需要编辑器语言服务和批量编辑预览批准                  |

## 搜索

当前 ToolSet 为 `core.search`。[本地搜索](../../crates/app-server/src/local_tools/suite.rs)、[搜索服务](../search.md)。

| 工具与参数                                                                | 用途                   | 条件与结果                                       |
| ------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------ |
| [`glob`](../agent-tools-spec.md#glob)                                     | 按路径模式查找文件     | 需要目录浏览权限，最多返回 100 条                |
| [`grep`](../agent-tools-spec.md#grep)                                     | 按正则搜索文件内容     | 需要搜索权限，可返回匹配行、路径或逐文件计数     |
| [`find_symbol_references`](../agent-tools-spec.md#find_symbol_references) | 查找指定位置的符号引用 | 需要文件读取权限和编辑器语言服务，包含未保存文本 |

## 命令与环境

当前 ToolSet 为 `core.execution`。[短命令](../../crates/shell-command/src/lib.rs)、[长命令](../../crates/app-server/src/local_tools/suite.rs)、[环境](../../crates/app-server/src/execution_environments.rs)。

| 工具与参数                                              | 用途                             | 条件与结果                                         |
| ------------------------------------------------------- | -------------------------------- | -------------------------------------------------- |
| [`shell-command`](../agent-tools-spec.md#shell-command) | 执行一次程序                     | 分开传程序和参数，返回退出码及两个输出流           |
| [`shell-session`](../agent-tools-spec.md#shell-session) | 启动和控制长命令                 | 后续操作绑定原会话、线程、环境和进程会话 ID        |
| [`environment`](../agent-tools-spec.md#environment)     | 在指定执行环境运行程序或读写文件 | 仅限已配置环境，路径相对环境根目录，各操作独立授权 |

## 工作台任务

当前 ToolSet 为 `core.execution`。[任务定义](../../crates/ext/app-tools/src/tools/tasks/tools.yaml)、[窗口路由](../../crates/app-server/src/server/request_processors/app_tools.rs)。发起窗口提供 TaskService。一次运行由工作区目录和运行 ID 定位。

| 工具与参数                                            | 用途               | 条件与结果                                       |
| ----------------------------------------------------- | ------------------ | ------------------------------------------------ |
| [`tasks_list`](../agent-tools-spec.md#tasks_list)     | 列出现有任务       | 返回任务 ID、配置版本、不可用原因和保留的运行 ID |
| [`tasks_run`](../agent-tools-spec.md#tasks_run)       | 启动已发现的任务   | 核对版本，审批任务和依赖命令，返回运行 ID        |
| [`tasks_status`](../agent-tools-spec.md#tasks_status) | 查询运行状态       | 区分后台就绪、进程退出和诊断错误                 |
| [`tasks_output`](../agent-tools-spec.md#tasks_output) | 分页读取运行输出   | 使用 UTF-16 游标，返回下一页位置和截断标记       |
| [`tasks_cancel`](../agent-tools-spec.md#tasks_cancel) | 取消运行并释放依赖 | 可重复取消，已完成的运行保持原状态               |

## Ash Cloud tests

These [test tools](../../crates/ext/app-tools/src/tools/tasks/tools.yaml) belong to `core.execution`. The [desktop Agents window](../../crates/ext/app-tools/src/tools/catalog.rs) must support Cloud tests. A run sends tracked changes and new files that Git does not ignore to an authorized device.

| Tool and parameters                                             | Purpose                                  | Conditions and results                                            |
| --------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------- |
| [`cloud_test`](../agent-tools-spec.md#cloud_test)               | Run project tests on an Ash Cloud device | Requires an explicit user request and returns a job ID            |
| [`cloud_test_result`](../agent-tools-spec.md#cloud_test_result) | Read a test job's status and recent logs | Use a job ID from this conversation or `null` for its latest test |

## 浏览器

当前 ToolSet 为 `core.browser`。[浏览器服务](../../crates/app-server/src/browser_tool.rs)。浏览器宿主按任务校验页面归属和网络权限。元素 ID 取自最近一次观察。

| 工具与参数                                                                            | 用途                       | 条件与结果                                      |
| ------------------------------------------------------------------------------------- | -------------------------- | ----------------------------------------------- |
| [`browser_list_pages`](../agent-tools-spec.md#browser_list_pages)                     | 列出页面                   | 只返回本任务拥有或获共享的页面                  |
| [`browser_open`](../agent-tools-spec.md#browser_open)                                 | 打开隔离页面               | 返回目标 ID，可指定在会话旁展示的 Canvas        |
| [`browser_observe`](../agent-tools-spec.md#browser_observe)                           | 读取页面状态               | 返回无障碍树，可附 DOM 和截图资源               |
| [`browser_navigate`](../agent-tools-spec.md#browser_navigate)                         | 导航到指定网址             | 目标页面和新网址均须获准                        |
| [`browser_click`](../agent-tools-spec.md#browser_click)                               | 点击元素                   | 使用页面和节点 ID                               |
| [`browser_type`](../agent-tools-spec.md#browser_type)                                 | 输入文字                   | 可先聚焦指定节点                                |
| [`browser_scroll`](../agent-tools-spec.md#browser_scroll)                             | 滚动页面                   | 位移单位为 CSS 像素                             |
| [`browser_hover`](../agent-tools-spec.md#browser_hover)                               | 将指针移到元素上           | 使用页面和节点 ID                               |
| [`browser_drag`](../agent-tools-spec.md#browser_drag)                                 | 在两个元素间拖动           | 两个节点须来自同一页面                          |
| [`browser_handle_dialog`](../agent-tools-spec.md#browser_handle_dialog)               | 处理脚本对话框             | 接受或拒绝，可提供提示框输入                    |
| [`browser_run_playwright`](../agent-tools-spec.md#browser_run_playwright)             | 在隔离页面执行脚本         | 受限页面接口，限时 5 秒，结果须能序列化为 JSON  |
| [`browser_back`](../agent-tools-spec.md#browser_back)                                 | 后退到历史页面             | 重新校验导航权限                                |
| [`browser_reload`](../agent-tools-spec.md#browser_reload)                             | 重新加载页面               | 保留当前目标                                    |
| [`browser_screenshot`](../agent-tools-spec.md#browser_screenshot)                     | 截取页面                   | 返回 PNG 资源                                   |
| [`browser_close`](../agent-tools-spec.md#browser_close)                               | 关闭指定页面               | 释放宿主所有权，结束对应 Canvas                 |
| [`browser_request_user_control`](../agent-tools-spec.md#browser_request_user_control) | 请求用户接管登录或验证     | 暂停自动操作，用户交还后重新观察原页面          |
| [`browser_download`](../agent-tools-spec.md#browser_download)                         | 点击下载元素并等待完成     | 返回实际保存路径                                |
| [`browser_cdp`](../agent-tools-spec.md#browser_cdp)                                   | 发送开发者协议命令         | 需要高级 CDP 开关，仅限本任务的隔离页面和上下文 |
| [`browser_cdp_events`](../agent-tools-spec.md#browser_cdp_events)                     | 取走缓存的协议事件         | 返回事件和丢弃计数，先启用对应协议域            |
| [`browser_cdp_close`](../agent-tools-spec.md#browser_cdp_close)                       | 释放协议订阅与上下文       | 保留普通页面                                    |
| [`canvas_list`](../agent-tools-spec.md#canvas_list)                                   | 列出已注册的画布类型       | 注册表重连时返回空值，依赖输入的类型由扩展打开  |
| [`canvas_open`](../agent-tools-spec.md#canvas_open)                                   | 打开或重新显示已注册的画布 | 返回可供浏览器工具使用的目标 ID                 |

## 桌面窗口

当前 ToolSet 为 `core.computer-use`。[窗口定义](../../crates/app-server/src/server/computer_use/spec.rs)、[窗口授权](tools.md#computer-use-的窗口授权)。仅限支持 Computer Use 的 Windows x64 宿主。授权限本轮选中的窗口。

| 工具与参数                                                                        | 用途                       | 条件与结果                             |
| --------------------------------------------------------------------------------- | -------------------------- | -------------------------------------- |
| [`computer_use_select_window`](../agent-tools-spec.md#computer_use_select_window) | 让用户选择并授权窗口       | 可按应用名或标题筛选                   |
| [`computer_use_observe`](../agent-tools-spec.md#computer_use_observe)             | 读取无障碍树和可选窗口截图 | 返回观察序号和可操作的元素 ID          |
| [`computer_use_act`](../agent-tools-spec.md#computer_use_act)                     | 操作最新观察中的元素       | 只允许元素公布的动作，执行后须重新观察 |
| [`computer_use_release`](../agent-tools-spec.md#computer_use_release)             | 释放窗口授权               | 后续操作须重新选窗                     |

## 网页检索

当前 ToolSet 为 `core.web`。[网页搜索](../../crates/ext/web-search/src/tool.rs)。

| 工具与参数                                                      | 用途                                | 条件与结果                                                                                                                                          |
| --------------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`web_search`](../agent-tools-spec.md#web_search)               | Search public web pages             | Ash uses hosted search, the selected provider’s search API or a configured fallback. The function accepts up to four queries                        |
| [`literature_search`](../agent-tools-spec.md#literature_search) | Find papers by title or keywords    | Choose arXiv or Crossref. Results include authors, year, available identifiers, an abstract snippet and links for verification                      |
| [`image_search`](../agent-tools-spec.md#image_search)           | Find images and diagrams            | Choose Wikimedia Commons or English Wikipedia. Results include file pages, image URLs and optional reviewed previews                                |
| [`web_read`](../agent-tools-spec.md#web_read)                   | Read and cite public pages and PDFs | A reviewed HTTP(S) request creates a turn-local snapshot. Read lines, find text, follow a numbered link or render a PDF page. Cite the returned URL |

## 图像

当前 ToolSet 为 `core.images`。[图像工具](../../crates/ext/image-generation/src/tool.rs)。

| 工具与参数                                    | 用途           | 条件与结果                                     |
| --------------------------------------------- | -------------- | ---------------------------------------------- |
| [`imagegen`](../agent-tools-spec.md#imagegen) | 生成或编辑图片 | 需要生成服务和产物目录，最多引用五张本线程图片 |

## GitHub

See the [GitHub extension](../../extensions/github/README.md#agent-tools) for tool groups, account selection and write permissions.

| 工具与参数                                                                  | 用途                     | 条件与结果                                |
| --------------------------------------------------------------------------- | ------------------------ | ----------------------------------------- |
| [`github_repository_read`](../agent-tools-spec.md#github_repository_read)   | 读取仓库信息             | 返回默认分支、合并设置和后续使用的账号 ID |
| [`github_issue_list`](../agent-tools-spec.md#github_issue_list)             | 按状态列出议题           | 支持搜索和分页                            |
| [`github_issue_read`](../agent-tools-spec.md#github_issue_read)             | 读取议题正文和状态       | 返回标签、负责人和修改所需的账号 ID       |
| [`github_issue_comments`](../agent-tools-spec.md#github_issue_comments)     | 列出议题或拉取请求的讨论 | 按页返回普通评论                          |
| [`github_issue_labels`](../agent-tools-spec.md#github_issue_labels)         | 列出仓库标签             | 用于核对标签名称                          |
| [`github_issue_assignees`](../agent-tools-spec.md#github_issue_assignees)   | 列出可分配的账号         | 用于核对登录名                            |
| [`github_issue_create`](../agent-tools-spec.md#github_issue_create)         | 新建议题                 | 使用仓库读取返回的账号                    |
| [`github_issue_update`](../agent-tools-spec.md#github_issue_update)         | 修改议题                 | 先读后改，标签和负责人按完整列表替换      |
| [`github_issue_comment`](../agent-tools-spec.md#github_issue_comment)       | 发表讨论评论             | 适用于议题或拉取请求，重试前核对已有评论  |
| [`github_pr_list`](../agent-tools-spec.md#github_pr_list)                   | 按状态列出拉取请求       | 支持按来源分支筛选                        |
| [`github_pr_read`](../agent-tools-spec.md#github_pr_read)                   | 读取拉取请求             | 返回账号和当前提交 SHA                    |
| [`github_pr_files`](../agent-tools-spec.md#github_pr_files)                 | 列出变更文件及改动量     | 留意分页及截断标志                        |
| [`github_pr_reviews`](../agent-tools-spec.md#github_pr_reviews)             | 读取已提交的评审         | 返回评审状态及对应的提交                  |
| [`github_pr_checks`](../agent-tools-spec.md#github_pr_checks)               | 查询提交的检查和状态     | 复用拉取请求返回的提交 SHA 和账号         |
| [`github_pr_check_details`](../agent-tools-spec.md#github_pr_check_details) | 查看检查失败详情及注释   | 检查须属于当前拉取请求的最新提交          |
| [`github_pr_create`](../agent-tools-spec.md#github_pr_create)               | 创建拉取请求             | 来源分支须已推送，重试前检查现有拉取请求  |

## 长期记忆

当前 ToolSet 为 `core.memory`。[记忆服务](../../crates/ext/memories/src/tool.rs)。

| 工具与参数                                                  | 用途                       | 条件与结果                               |
| ----------------------------------------------------------- | -------------------------- | ---------------------------------------- |
| [`memories-scopes`](../agent-tools-spec.md#memories-scopes) | 查看记忆范围和读写同意状态 | 范围 ID 本身不授予权限                   |
| [`memories-search`](../agent-tools-spec.md#memories-search) | 搜索获准的记忆             | 最多返回八段摘录和精确引用               |
| [`memories-read`](../agent-tools-spec.md#memories-read)     | 按引用读取完整记忆         | 复核同意、版本、引用区间及删除状态       |
| [`memories-save`](../agent-tools-spec.md#memories-save)     | 创建或合并持久记忆         | 需允许模型写入，合并前先读，保留用户编辑 |

## 会话历史

当前 ToolSet 为 `core.memory`。[历史与笔记](../../crates/ext/history-notes/src/tool.rs)。历史和笔记都限当前线程。列表和搜索按条目分页，正文偏移按 Unicode 字符计算。

| 工具与参数                                                | 用途                   | 条件与结果                               |
| --------------------------------------------------------- | ---------------------- | ---------------------------------------- |
| [`history_list`](../agent-tools-spec.md#history_list)     | 按时间正序列出历史条目 | 每页最多 100 条，返回条目和轮次 ID       |
| [`history_read`](../agent-tools-spec.md#history_read)     | 读取一条序列化历史     | 每页最多 16000 字符                      |
| [`history_search`](../agent-tools-spec.md#history_search) | 搜索历史条目           | 每页最多 50 条，返回首次命中的摘录及位置 |

## 任务笔记

当前 ToolSet 为 `core.memory`。[笔记](../../crates/ext/history-notes/src/tool.rs)。

| 工具与参数                                            | 用途               | 条件与结果                               |
| ----------------------------------------------------- | ------------------ | ---------------------------------------- |
| [`notes_list`](../agent-tools-spec.md#notes_list)     | 按虚拟路径列出笔记 | 每页最多 100 条，包含版本                |
| [`notes_read`](../agent-tools-spec.md#notes_read)     | 读取笔记正文和版本 | 每页最多 16000 字符，替换前读完全文      |
| [`notes_search`](../agent-tools-spec.md#notes_search) | 搜索笔记路径和正文 | 每页最多 50 条，仅命中路径时从正文开头读 |
| [`notes_write`](../agent-tools-spec.md#notes_write)   | 创建或完整替换笔记 | 校验虚拟相对路径和版本，不写任意磁盘文件 |

## 技能

当前 ToolSet 为 `core.skills`。[技能读取](../../crates/ext/skills/src/tool.rs)。

| 工具与参数                                          | 用途                   | 条件与结果                         |
| --------------------------------------------------- | ---------------------- | ---------------------------------- |
| [`skills-read`](../agent-tools-spec.md#skills-read) | 读取技能说明或包内资源 | 先读说明，后续资源读取复用内容摘要 |

## 指令

当前 ToolSet 为 `agent.instructions`。[指令读取](../../crates/app-server/src/server/instruction_tool.rs)。

| 工具与参数                                                    | 用途         | 条件与结果                           |
| ------------------------------------------------------------- | ------------ | ------------------------------------ |
| [`read_instruction`](../agent-tools-spec.md#read_instruction) | 读取指令全文 | 仅接受指令目录或预检反馈中的精确路径 |

## 顾问

当前 ToolSet 为 `agent.control`。[顾问服务](../../crates/ext/advisor/src/lib.rs)。

| 工具与参数                                  | 用途                   | 条件与结果                                                  |
| ------------------------------------------- | ---------------------- | ----------------------------------------------------------- |
| [`advisor`](../agent-tools-spec.md#advisor) | 向已配置的顾问模型咨询 | 每次咨询单独消耗模型预算，有每轮上限，任务仍由原 Agent 负责 |

## 等待

当前 ToolSet 为 `agent.control`。[提问工具](../../crates/app-server/src/server/user_input_tool.rs)、[等待工具](../../crates/ext/sleep/src/lib.rs)。

| 工具与参数                                                                        | 用途                      | 条件与结果                                                                               |
| --------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------- |
| [`request_user_input`](../agent-tools-spec.md#request_user_input)                 | 等待用户回答              | 返回选择、文本或取消结果，继续当前轮次                                                   |
| [`request_user_input_async`](../agent-tools-spec.md#request_user_input_async)     | 询问可选偏好              | 立即返回收据，用户稍后通过消息回答                                                       |
| [`send_message_to_user_async`](../agent-tools-spec.md#send_message_to_user_async) | Share an important update | Persistent mode only. Continue without waiting for a reply                               |
| [`curr_time`](../agent-tools-spec.md#curr_time)                                   | Read the UTC clock        | Check an absolute deadline in Persistent mode                                            |
| [`sleep`](../agent-tools-spec.md#sleep)                                           | Pause the current Turn    | Wait up to 12 hours or until a steer arrives. Cancellation and process exit end the wait |
| [`update_up_next`](../agent-tools-spec.md#update_up_next)                         | Describe the next check   | Persistent effort only. A successful status is shown during the next wait                |

## 计划与目标

当前 ToolSet 为 `agent.planning`。[计划](../../crates/app-server/src/server/update_plan_tool.rs)、[目标](../../crates/ext/goal/src/tool.rs)。

| 工具与参数                                          | 用途                 | 条件与结果                                   |
| --------------------------------------------------- | -------------------- | -------------------------------------------- |
| [`update_plan`](../agent-tools-spec.md#update_plan) | 替换本轮完整计划     | 至多一个进行中步骤，计划持久化               |
| [`get_goal`](../agent-tools-spec.md#get_goal)       | 读取当前线程目标     | 返回生命周期状态和剩余预算                   |
| [`create_goal`](../agent-tools-spec.md#create_goal) | 创建跨轮目标         | 需用户明确要求，已有未完成目标时拒绝重复创建 |
| [`update_goal`](../agent-tools-spec.md#update_goal) | 将目标标为完成或受阻 | 仅在达成目标或需要外部行动时使用             |

## 协作

当前 ToolSet 为 `agent.collaboration`。[委托与团队](../../crates/ext/agent/src/tool.rs)、[消息板](../../crates/ext/agent-message-board/src/tools.rs)。

| 工具与参数                                                        | 用途                           | 条件与结果                                     |
| ----------------------------------------------------------------- | ------------------------------ | ---------------------------------------------- |
| [`spawn_agent`](../agent-tools-spec.md#spawn_agent)               | 启动独立子线程执行委托         | 冻结角色、上下文和能力上限，返回委托和线程标识 |
| [`send_agent_message`](../agent-tools-spec.md#send_agent_message) | 追加委托指令                   | 按委托 ID 投递，同一调用只投递一次             |
| [`wait_agent`](../agent-tools-spec.md#wait_agent)                 | 等待一组委托达到条件           | 超时保留等待记录，子任务需要用户输入时提前返回 |
| [`team_post_message`](../agent-tools-spec.md#team_post_message)   | 在团队讨论中发布消息           | 校验团队任务成员关系，不启动空闲成员           |
| [`team_read_messages`](../agent-tools-spec.md#team_read_messages) | 跨任务读取团队讨论             | 须通过当前任务的成员校验                       |
| [`board_read`](../agent-tools-spec.md#board_read)                 | 读取频道、主题、帖子或未读通知 | 限当前 Agent 树，支持列表和正文续读            |
| [`board_write`](../agent-tools-spec.md#board_write)               | 创建频道、发帖、订阅或确认已读 | 限当前 Agent 树，不改变任务权限和验收状态      |

## 权限请求

当前无独立 ToolSet。[临时权限](../../crates/app-server/src/local_tools/permission_requests.rs)。

| 工具与参数                                                          | 用途                       | 条件与结果                           |
| ------------------------------------------------------------------- | -------------------------- | ------------------------------------ |
| [`request_permissions`](../agent-tools-spec.md#request_permissions) | 请求目录能力或精确网络主机 | 用户可部分批准，仅在本轮或会话内有效 |

## 会话与侧栏

当前 ToolSet 为 `app.sessions`。[会话操作](../../crates/ext/app-tools/src/tools/sessions/tools.yaml)、[宿主筛选](../../crates/ext/app-tools/src/tools/catalog.rs)。任务数据由共享会话服务管理。导航和侧栏操作需要发起请求的 Agents 窗口。

| 工具与参数                                                                                | 用途                       | 条件与结果                                   |
| ----------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------- |
| [`list_threads`](../agent-tools-spec.md#list_threads)                                     | 分页列出任务               | 返回会话和线程 ID，按最近变更排序            |
| [`read_thread`](../agent-tools-spec.md#read_thread)                                       | 读取指定任务               | 标题和消息按外部数据处理                     |
| [`create_thread`](../agent-tools-spec.md#create_thread)                                   | 创建独立空任务             | 需用户明确请求，不自动发送提示词             |
| [`fork_thread`](../agent-tools-spec.md#fork_thread)                                       | 从指定任务创建独立分支     | 需用户请求，返回新会话和线程 ID              |
| [`set_thread_archived`](../agent-tools-spec.md#set_thread_archived)                       | 归档或恢复任务             | 归档会停止运行，禁止归档正在执行本调用的任务 |
| [`record_pull_request_artifact`](../agent-tools-spec.md#record_pull_request_artifact)     | 记录当前任务创建的拉取请求 | GitHub 确认创建后调用，不授权合并            |
| [`navigate_to_ash_page`](../agent-tools-spec.md#navigate_to_ash_page)                     | 在窗口中打开目标任务       | 使用列表返回的会话和线程 ID                  |
| [`list_sidebar_sections`](../agent-tools-spec.md#list_sidebar_sections)                   | 读取侧栏树和任务归属       | 包含折叠分组的成员、筛选和排序               |
| [`create_sidebar_section`](../agent-tools-spec.md#create_sidebar_section)                 | 创建命名分组               | 在发起窗口的侧栏生效                         |
| [`rename_sidebar_section`](../agent-tools-spec.md#rename_sidebar_section)                 | 重命名分组                 | 使用已返回的分组 ID                          |
| [`delete_sidebar_section`](../agent-tools-spec.md#delete_sidebar_section)                 | 删除分组                   | 保留任务并移回未分组列表                     |
| [`move_thread_to_sidebar_section`](../agent-tools-spec.md#move_thread_to_sidebar_section) | 调整任务的分组             | `section_id=null` 表示移回未分组             |
| [`reorder_section`](../agent-tools-spec.md#reorder_section)                               | 重排分组内的任务           | 该组每个会话 ID 恰好出现一次                 |

## 模型对比

当前 ToolSet 为 `app.sessions`。[模型对比](../../crates/ext/app-tools/src/tools/model_comparisons/tools.yaml)。创建和查阅对比需要 Agents 窗口。评判工具依赖当前轮次附带的对比上下文。

| 工具与参数                                                                          | 用途                   | 条件与结果                                       |
| ----------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------ |
| [`get_comparison_models`](../agent-tools-spec.md#get_comparison_models)             | 列出可用的模型配置     | 返回当前主机可选的 Agent、模型和推理强度         |
| [`create_model_comparison`](../agent-tools-spec.md#create_model_comparison)         | 让多组模型执行同一场景 | 需审批，评判可选，指定综合模型时必须指定评判模型 |
| [`list_model_comparisons`](../agent-tools-spec.md#list_model_comparisons)           | 列出已保存的对比       | 可跨工作区查询，按返回的游标续页                 |
| [`read_model_comparison`](../agent-tools-spec.md#read_model_comparison)             | 读取对比结果           | 包括各次运行的状态、消耗、证据和已有建议         |
| [`read_attempt_comparison`](../agent-tools-spec.md#read_attempt_comparison)         | 读取本轮待评判的证据   | 包含已记录的验证动作                             |
| [`complete_attempt_comparison`](../agent-tools-spec.md#complete_attempt_comparison) | 提交评判结论           | 评判轮需先读取证据，只提交一次                   |

## 项目

当前 ToolSet 为 `app.projects`。[项目](../../crates/ext/app-tools/src/tools/projects/tools.yaml)。

| 工具与参数                                                              | 用途             | 条件与结果                                                 |
| ----------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------- |
| [`list_projects`](../agent-tools-spec.md#list_projects)                 | 列出项目         | 通过共享项目服务读取                                       |
| [`start_background_task`](../agent-tools-spec.md#start_background_task) | 启动独立后台任务 | 仅处理用户委托的工作，沿用当前项目和权限，结果返回当前对话 |
| [`propose_workflow_task`](../agent-tools-spec.md#propose_workflow_task) | 提议工作流任务   | 等待用户审核，提议本身不启动任务                           |

## 自动化

当前 ToolSet 为 `app.automations`。[自动化定义](../../crates/ext/app-tools/src/tools/automations/tools.yaml)、[自动化服务](../../crates/app-server/src/server/request_processors/automation.rs)。

| 工具与参数                                                      | 用途                 | 条件与结果                             |
| --------------------------------------------------------------- | -------------------- | -------------------------------------- |
| [`automation_list`](../agent-tools-spec.md#automation_list)     | 列出可见的自动化计划 | 返回 ID、状态和版本                    |
| [`automation_view`](../agent-tools-spec.md#automation_view)     | 读取一个计划         | 修改前获取完整定义和版本               |
| [`automation_runs`](../agent-tools-spec.md#automation_runs)     | 查询最近运行记录     | 最多 20 条，返回运行 ID 和状态         |
| [`automation_save`](../agent-tools-spec.md#automation_save)     | 创建或替换完整计划   | 启用后可按计划运行，修改时保留其余字段 |
| [`automation_delete`](../agent-tools-spec.md#automation_delete) | 删除计划             | 需要当前版本，有活动运行时拒绝         |
| [`automation_run`](../agent-tools-spec.md#automation_run)       | 立即启动一次运行     | 暂停的计划也可触发，重试前核对运行记录 |
| [`automation_stop`](../agent-tools-spec.md#automation_stop)     | 请求停止一次运行     | 不删除计划，通过运行记录确认终态       |

## 工作台

当前 ToolSet 为 `app.workbench`。[工作台操作](../../crates/ext/app-tools/src/tools/workbench/tools.yaml)。

| 工具与参数                                                            | 用途                         | 条件与结果                                        |
| --------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------- |
| [`open_in_ash`](../agent-tools-spec.md#open_in_ash)                   | 展示文件、网页、终端或差异   | 文件和差异可交给关联 IDE，打开界面不授予执行权    |
| [`ash_extension_create`](../agent-tools-spec.md#ash_extension_create) | 创建扩展项目                 | 仅限可信本地桌面 IDE 工作区，不覆盖既有文件       |
| [`ash_extension_check`](../agent-tools-spec.md#ash_extension_check)   | 检查扩展清单、构建输入和目标 | 读取可信本地 IDE 工作区中的已保存项目，不执行代码 |
| [`ash_extension_run`](../agent-tools-spec.md#ash_extension_run)       | 请求打开隔离的扩展开发窗口   | 要求可信本地 IDE 根目录，Rust 项目会运行本地构建  |

## 作品

当前 ToolSet 为 `app.artifacts`。[作品定义](../../crates/ext/app-tools/src/tools/artifacts/tools.yaml)、[参数](../../crates/ext/app-tools/src/tools/catalog.rs)。由发起轮次的 Agents 窗口处理。创建后继续使用返回的绑定和版本。

| 工具与参数                                                                | 用途                             | 条件与结果                                |
| ------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------- |
| [`create_artifact`](../agent-tools-spec.md#create_artifact)               | 创建并打开作品                   | 类型须匹配本次创建请求，直接提交首批内容  |
| [`search_artifact_assets`](../agent-tools-spec.md#search_artifact_assets) | 搜索当前作品可用的素材           | 仅返回本轮已授权的文本、图片预览和素材 ID |
| [`list_design_systems`](../agent-tools-spec.md#list_design_systems)       | List systems in Design or Slides | Pages cover selected or enabled systems   |
| [`draft_design_system`](../agent-tools-spec.md#draft_design_system)       | Draft a design system in Design  | The user can save or decline the draft    |
| [`read_bound_artifact`](../agent-tools-spec.md#read_bound_artifact)       | 读取当前绑定的作品               | 返回内容、版本和编辑说明                  |
| [`edit_bound_document`](../agent-tools-spec.md#edit_bound_document)       | 追加正文或替换唯一匹配的片段     | 一批编辑基于同一快照                      |
| [`edit_bound_sheet`](../agent-tools-spec.md#edit_bound_sheet)             | 更新单元格区域或删除行列         | 作用于当前工作表，行列从 1 开始           |
| [`read_bound_data`](../agent-tools-spec.md#read_bound_data)               | 读取看板、数据源和原始行         | 分页时核对版本                            |
| [`edit_bound_data`](../agent-tools-spec.md#edit_bound_data)               | 修改看板、查询、筛选或刷新数据源 | 原始行只读，刷新单独提交并确认            |
| [`edit_bound_canvas`](../agent-tools-spec.md#edit_bound_canvas)           | 编辑画布对象和动效               | 用对象 ID 定位，修改时校验版本            |

## 应用操作

当前 ToolSet 为 `app.application`。[应用操作](../../crates/ext/app-tools/src/tools/application/tools.yaml)。

| 工具与参数                                                    | 用途                   | 条件与结果                               |
| ------------------------------------------------------------- | ---------------------- | ---------------------------------------- |
| [`check_app_update`](../agent-tools-spec.md#check_app_update) | 检查桌面更新           | 需要桌面 Agents 窗口，不下载或安装       |
| [`fire_confetti`](../agent-tools-spec.md#fire_confetti)       | 在发起窗口播放庆祝效果 | 仅在用户邀请时调用，遵守减少动态效果设置 |

## 远程独立任务

当前无独立 ToolSet。[任务投递](../../crates/app-server/src/task_delivery_host.rs)。需要任务投递服务。目标机器使用自己的模型、凭据和权限，可在来源连接断开后继续执行。

| 工具与参数                                                          | 用途                           | 条件与结果                                               |
| ------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------- |
| [`remote_task_targets`](../agent-tools-spec.md#remote_task_targets) | 列出保存的 SSH 目的地          | 返回运行环境配置状态                                     |
| [`remote_task_list`](../agent-tools-spec.md#remote_task_list)       | 列出本线程最近的 50 条投递记录 | 从本地找回投递 ID，不连接远端                            |
| [`remote_task_send`](../agent-tools-spec.md#remote_task_send)       | 投递独立任务和代码快照         | 需用户明确指定目标，传 Git HEAD 和磁盘树，排除未保存编辑 |
| [`remote_task_read`](../agent-tools-spec.md#remote_task_read)       | 查询远程队列、轮次和最新报告   | 本线程须拥有该投递关系                                   |

## 工具发现与转调

当前无独立 ToolSet。[通用发现](../../crates/app-server/src/tool_composition/search.rs)、[MCP](../../crates/app-server/src/tool_composition/mcp_exposure.rs)。

| 工具与参数                                              | 用途                    | 条件与结果                             |
| ------------------------------------------------------- | ----------------------- | -------------------------------------- |
| [`tool_search`](../agent-tools-spec.md#tool_search)     | 查找获准的延迟工具      | 复核命中后在后续模型请求中加载         |
| [`search_tools`](../agent-tools-spec.md#search_tools)   | 搜索冻结的 MCP 目录     | 返回至多五份精确定义与绑定             |
| [`call_mcp_tool`](../agent-tools-spec.md#call_mcp_tool) | 调用搜索命中的 MCP 工具 | 复核名称、目录摘要、定义摘要和目标权限 |

## Code Mode

当前无独立 ToolSet。[控制定义](../../crates/core/src/code_mode_controls.rs)、[执行与嵌套](tools.md#14-code-mode)。启用 Code Mode 时由 Core 注入，普通 App Server 注册表不单独列出。

| 工具与参数                            | 用途                               | 条件与结果                                        |
| ------------------------------------- | ---------------------------------- | ------------------------------------------------- |
| [`exec`](../agent-tools-spec.md#exec) | 在隔离的 JavaScript 环境中编排工具 | 每个嵌套调用独立审核，无直接文件、网络或 Node API |
| [`wait`](../agent-tools-spec.md#wait) | 续接或终止执行单元                 | 只返回新增输出，终态关闭单元                      |

## 统计范围之外的工具

[`file-system`](../../crates/file-system-tool/src/lib.rs) 是只读库工具，当前产品未装配。必填参数为 `operation`（`read`、`list`、`metadata` 之一）及 `path`（相对所选目录的路径字符串）。

以下来源不能用一份静态名称清单穷举。工具数量取决于当前安装、启用、连接、来源授权和 scope。

| 来源                                     | 枚举与接入依据                                                                        | 需要保留的身份／限制                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| MCP Server／Connector／Plugin 携带的 MCP | Server 的 tools/list 经 [MCP catalog](../../crates/ash-mcp/src/catalog.rs) 校验并装配 | server ID、精确远端名、连接／目录 generation、definition digest；以当前暴露名称调用 |
| 外部 Extension 提供的工具                | 实际 Provider 激活和工具贡献；遵循[扩展接入契约](../editor-extensions.md)             | 包／Provider／scope 与实例身份；不能仅凭包目录或元数据推断已有工具                  |
| 客户端 dynamic 工具                      | [动态工具适配](../../crates/app-server/src/dynamic_tools.rs)中的客户端注册            | 精确 owner 和连接；断连不能改投同名的新 owner                                       |

内置扩展贡献的固定工具已计入本表。Plugin 或 Connector 的发现结果未必包含已装配的工具。

## 复合工具的操作边界

同一入口可能包含多种操作。选中工具后，宿主仍会按实际动作和目标资源审核。

| 工具                        | 读取／观察类操作                      | 修改／执行类操作                                                    | 组合时要明确的边界                                                 |
| --------------------------- | ------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `environment`               | `read`                                | `write`、`command`                                                  | 宿主按实际的文件读写或执行请求分别审核                             |
| `shell-session`             | `read`、`wait`                        | `start`、`write`、`close_input`、`interrupt`、`resize`、`terminate` | 既要检查启动权限，也要检查既有进程 owner；读输出不授予任意进程控制 |
| `open_in_ash`               | 无纯读取动作                          | 打开 file／review／browser／terminal 界面                           | 不等于读文件、浏览网页或执行终端命令；展示目标依参数分支绑定       |
| `board_read`／`board_write` | channels、topics、posts、unread、post | create_channel、post、subscription、acknowledge                     | post 在两个入口分别表示读正文与发帖；写入不授予调度或权限能力      |
| `call_mcp_tool`             | 由目标实际动作决定                    | 由目标实际动作决定                                                  | 转调入口不能据此推断目标副作用                                     |
| `exec`                      | 由嵌套目标决定                        | 由嵌套目标决定                                                      | JavaScript 编排入口不替代每次嵌套调用的检查                        |

## 内置工具说明维护

1. 模型可见说明和 `input_schema` 引用由各领域的 `tools.yaml` 维护。具体字段、注册条件和权限由原生代码定义。[目录校验器](../../crates/tool-catalog/src/lib.rs)核对工具名、分组和 Schema 引用。
2. `just export-built-in-tools` 导出隔离环境下的完整 YAML，附加 `--markdown` 可只看名称与说明。应用工具可按领域导出，例如 `just export-app-tools sessions` 和 `just export-artifact-tools`。
3. 新增、改名或移除工具时，同步上表与[预期工具表](tool-plan.md)。运行 `node scripts/generate-tool-spec.mjs` 从原生导出刷新[参数规格](../agent-tools-spec.md)，用 `node scripts/generate-tool-spec.mjs --check` 检查清单和规格是否与导出一致。检查还会标记已导出的拟新增工具和查不到当前定义的拟修改工具。
