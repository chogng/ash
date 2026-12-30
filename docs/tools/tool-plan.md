# 预期工具表

这里记录相对[当前工具表](tool-catalog.md)的变化。**规划**来自仓库已有设计，**待评审**是尚未确定的接口建议。已实现的工具沿用[当前参数](../agent-tools-spec.md)，只有下表明确列出的字段才建议改变。工具分组迁移单列，不计作新增工具。

## 拟新增的工具

[文献检索扩展](../../TODO.md#扩展作者-sdk-与开发体验--todo)和[结构化文档编辑](../../TODO.md#work--通用文档--todo)已有需求。以下名称、拆分方式、参数和限额均为评审草案，不代表已确定的接口或排期。所有列出的字段都要传，`null` 表示该值可空。

| 暂定名称                   | 用途与状态                       | 参数草案                                                                                                                                         | 预期结果与约束                                                                                                                           |
| -------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `literature_read`          | 读取引用所需的元数据，待评审     | `source: string` 来源，`document_id: string` 文献 ID，二者均来自同一条检索结果                                                                   | 返回可核对的引用字段、原始链接及可用的 DOI。缺失字段留空，PDF 沿用内置预览                                                               |
| `edit_structured_document` | 按版本编辑通用工作区文档，待评审 | `document_id: string` 文档身份，`expected_revision: string` 已读版本，`edits: array<{target_id: string, text: string}>` 非空，按节点 ID 替换文本 | 仅讨论文本替换。服务校验身份、权限、版本和文档结构，整批可一次撤销，版本过期则拒绝。需先明确节点和版本来源、审阅流程及对未打开文档的支持 |

检索和读取元数据都只访问已授权的文献来源，不改动引用库。通用文档编辑仍需评估能否复用现有接口。已有的 [`edit_bound_document`](../agent-tools-spec.md#edit_bound_document) 只编辑当前会话绑定的作品，不能据此推定任意工作区文档都可编辑。

## 拟修改的工具

目前没有待评审的修改。

## 目标 ToolSet

下表沿用[产品组合规划](tools.md#18-产品组合规划)的目标集合。链接指向当前工具和参数。迁移只改集合归属和选择方式，函数名与入参保持不变。表中的无前缀名称尚不能用作当前协议 ID。

| 当前集合                                  | 目标集合                     | 涉及的现有工具                                                                                                   | 预期变化                                                                                                 |
| ----------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `core.execution`                          | `execution`、`tasks`         | [命令与环境](tool-catalog.md#命令与环境)、[工作台任务](tool-catalog.md#工作台任务)                               | 分开选择，单选任务不会带入通用命令                                                                       |
| `core.memory`                             | `memory`、`history`、`notes` | [长期记忆](tool-catalog.md#长期记忆)、[会话历史](tool-catalog.md#会话历史)、[任务笔记](tool-catalog.md#任务笔记) | 三组可独立开关                                                                                           |
| `agent.control`                           | `consultation`、`waiting`    | [顾问](tool-catalog.md#顾问)、[等待](tool-catalog.md#等待)                                                       | 咨询与等待独立选择                                                                                       |
| 无独立集合                                | `permissions`                | [权限请求](tool-catalog.md#权限请求)                                                                             | 按交互能力提供，授权不扩大工具名单                                                                       |
| 无独立集合                                | `remote_tasks`               | [远程独立任务](tool-catalog.md#远程独立任务)                                                                     | 默认关闭，可只开放查询                                                                                   |
| 无独立集合                                | `tool_discovery`             | [工具发现与转调](tool-catalog.md#工具发现与转调)                                                                 | 独立控制发现入口，仍检查目标权限                                                                         |
| Core 注入                                 | `code_mode`                  | [Code Mode](tool-catalog.md#code-mode)                                                                           | `exec`、`wait` 一起选择，嵌套目标单独授权                                                                |
| `core.files`、`core.search`               | `files`、`search`            | [文件](tool-catalog.md#文件)、[搜索](tool-catalog.md#搜索)                                                       | 去前缀，符号操作归属见下文                                                                               |
| `core.browser`、`core.web`、`core.images` | `browser`、`web`、`images`   | [浏览器](tool-catalog.md#浏览器)、[网页检索](tool-catalog.md#网页检索)、[图像](tool-catalog.md#图像)             | Keep `web_read` independent of the search provider when renaming the set. See the browser entries below. |
| `core.skills`、`agent.instructions`       | `skills`、`instructions`     | [技能](tool-catalog.md#技能)、[指令](tool-catalog.md#指令)                                                       | 去前缀，保留来源和内容校验                                                                               |
| `agent.planning`、`agent.collaboration`   | `planning`、`collaboration`  | [计划与目标](tool-catalog.md#计划与目标)、[协作](tool-catalog.md#协作)                                           | 去前缀，委派上限仍独立生效                                                                               |
| `app.sessions`、`app.projects`            | `sessions`、`projects`       | [会话与侧栏](tool-catalog.md#会话与侧栏)、[项目](tool-catalog.md#项目)                                           | 去前缀，对比与拉取请求记录归属见下文                                                                     |
| `app.automations`、`app.workbench`        | `automations`、`workbench`   | [自动化](tool-catalog.md#自动化)、[`open_in_ash`](../agent-tools-spec.md#open_in_ash)                            | 去前缀，扩展开发入口归属见下文                                                                           |
| `app.artifacts`、`app.application`        | `artifacts`、`application`   | [作品](tool-catalog.md#作品)、[应用操作](tool-catalog.md#应用操作)                                               | 去前缀，保留宿主条件                                                                                     |

### 尚待确定的归属

以下工具已实现，原目标表未覆盖。迁移前需决定是否沿用所在组、另设集合或仅按精确名称选择。未列入原目标表不代表计划删除。

| 当前范围                                                               | 待决定的成员                                                                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [GitHub](tool-catalog.md#github)、[桌面窗口](tool-catalog.md#桌面窗口) | GitHub 的全部操作及 Issue 子集、Windows 窗口的四个操作                                                                                     |
| 文件与搜索                                                             | `rename_symbol`、`find_symbol_references`                                                                                                  |
| 浏览器                                                                 | `browser_request_user_control`、`browser_download`、`browser_cdp`、`browser_cdp_events`、`browser_cdp_close`、`canvas_list`、`canvas_open` |
| 会话与工作台                                                           | [模型对比](tool-catalog.md#模型对比)、`record_pull_request_artifact`、`ash_extension_create`、`ash_extension_check`、`ash_extension_run`   |

## 更新方式

新增项记录用途、参数、返回值、权限和需求出处。修改项链接当前定义，只写变化和验证条件。实现并通过验证后，按[目录维护流程](tool-catalog.md#内置工具说明维护)更新当前表和参数，移除已落地的对应条目。
