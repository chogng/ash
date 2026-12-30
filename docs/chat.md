# Chat：输入、响应、工具与语音

Chat／Cowork 共用输入、响应组件和窗口服务。Session、Thread、Turn、工具执行与持久消息由 Rust 拥有；前端持订阅快照，组件只持有展开、焦点和生命周期。本文收束原 Chat 对齐记录中的行为与所有权；未闭合能力见 [Chat / Speech TODO](../TODO.md#chat--speech--todo)。

VS Code 只读对照为 `../vscode/src/vs/workbench/contrib/chat`，首次参照 `f2d375b9623eb7245db28d3a7dab1c9fb3dddb0f`，后续参照 `3fd165bbb0d1dcafd9e3df36c3aa26474c6ecb85`。文件／公开成员差异用于定位真实消费者，不作为实现队列或兼容完成率。历史清单在 `.build/chat-alignment/inventory.json` 与 `report.html`，可恢复快照在 `.build/chat-alignment/chat-speech-validated-slices-20261013`；whole-file 快照可能包含当时共享工作区修改，不能盲目恢复。

会话侧栏的帮助由 `actions/chatAccessibilityHelp.ts` 提供，在 `chat.shared.contribution.ts` 注册；侧栏 DOM owner 保有焦点作用域。`accessibility.verbosity.agentSessions` 的注册归无障碍配置 owner；它仍被 Sessions 工作区状态帮助消费，保留既有设置含义。历史选择器只向 Quick Input 提供条目和按钮，行布局与按钮显隐归 `platform/quickinput`。

列表和历史选择器共用窗口的 `IAgentSessionsService.model`：`sessions` 提供 Session／草稿及其子 Thread，`onDidChangeSessions` 发布原 owner 的变化，`getSession(resource)` 在打开前重新查询捕获的资源。`ChatHistoryModel` 只投影现有 Session、分组和置顶状态，不保留第二份目录；列表按 Session 展示，历史选择器将子 Thread、归档分组和操作按钮投影为 Quick Input 条目。

`AgentSessionsControl` 拥有 Tree、搜索、焦点、菜单和刷新调度，通过 `element` 暴露自身 DOM。`agentSessionsViewer.ts` 拥有目录投影、行渲染、无障碍与键盘标签及编辑器拖拽；草稿的可见说明、搜索与朗读共用同一描述。拖拽取消或来源释放时回收临时 editor input，成功交给编辑器后由编辑器接管。

会话树以会话 ID 标识行。启用 `atomicRefresh` 后，`AsyncDataTree` 读取展开的分组，校验整棵树的 ID，再一次更新视图。置顶和重新分组时，树按 ID 保留焦点和选择。折叠分组在展开时读取，搜索结束后由 `AgentSessionsControl` 恢复分组的折叠状态。

## 会话提交与运行摘要

`browser/chatSessions/` 承接 Chat 的会话展示与输入生命周期：

| 文件                                    | 生产入口与职责                                                                                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chatSessionCommit.ts`                  | `ChatWidgetModel` 首次发送与 Voice 准备共用草稿转正式会话的协调。先接纳原输入的选择，再发布正式身份；导航后迟到的创建仍进入目录，但不会接管新输入或继续旧发送。订阅完成或失败均释放原提交凭据。 |
| `chatSessionDescription.ts`             | Chat 会话列表与历史选择器消费后端活动投影，显示运行中操作或等待回应；无操作文字时使用本地化摘要，列表在结束后恢复目录，历史选择器保留原活动详情。                                               |
| `chatSessionPickerActionItem.ts`        | 现有模式／Agent 选择器共用异步选项、菜单焦点和选择生命周期。读取和执行绑定原输入，隐藏、导航和释放取消旧选项；重新显示可建立新读取。                                                            |
| `media/chatSessionPickerActionItem.css` | 选择器的文字省略和装饰箭头；模式颜色与紧凑布局仍由原输入呈现负责。                                                                                                                              |
| `chatSessions.contribution.ts`          | Code 的 `workbench.action.chat.open` 注册入口，复用原 View owner 并遵守本窗口 AI 开关。                                                                                                         |

持久化、创建去重、提供者路由和目录发布仍归 `ISessionsManagementService` 与后端，输入选择和订阅归原 `ChatWidgetModel`。这些文件使用 Ash 的领域与菜单契约；上游扩展提供者的完整 `IChatSessionsService`、资源 URI 迁移和 contributed option group 协议尚未接入 Ash SDK。

## 输入与附件

`ChatInputPart` 使用 Stanza 输入编辑器，textarea 为后备。输入字体、代码块字体与自动接受延迟的键归 `common/constants.ts`；`chat.shared.contribution.ts` 注册窗口服务和设置。命令／Skill／上下文补全在 `browser/widget/input/editor/chatInputCompletions.ts`，装配和测试显式加载注册入口，不依赖产品类导入副作用。

通知与引导模块位于上游对应的 `browser/widget/input/`，样式位于 `input/media/`。Chat、Cowork、语音入口和窗口服务注册直接引用这些模块；原通知排序、引导持久化、DOM 与释放 owner 保持唯一。

2026-11-02 已确认保留 Ash 的 `CHAT_INPUT_LANGUAGE_ID`、`createChatCommandCompletionProvider`、`createChatSkillCompletionProvider` 和 `createChatFileAttachments` 入口及职责。补全读取捕获的 Stanza snapshot，沿当前命令／Skill 目录生成替换；前导空白与提交端的 trim 规则一致，接受补全复用已有分隔空格。`SlashCommandCatalog` 发布同一份命令快照的变化，`editor/chatInputCommandArgumentHint.ts` 借用它投影参数提示；提示不进入文本、撤销历史或提交内容，键入参数和只读状态会隐藏提示，目录更新、撤销和恢复可重新计算它。提示使用输入占位文字的主题 token，并通过现有 ARIA 状态和输入帮助提供同一说明。

`ChatInputEditor` 通过 `IModelService` 创建输入模型，并在关闭时释放。粘贴和工作区编辑通过 `ChatInputBoxContentProvider` 查找同一 URI 的存活模型。关闭后的输入不会因延迟到达的编辑重新创建。

`AgentHostInputCompletions` 与 `AgentHostQuestionAnswerCompletions` 按窗口注册。两者通过 `AgentHostInputCompletionsBase` 跟踪会话提供方的触发字符、取消请求、核对模型版本和会话身份。普通输入可以接收资源和技能，问题回答只插入文本。命令和本地 Skill 补全继续使用 `chatInputCompletions.ts`。

上下文补全也先核对捕获的模型版本，再通过同文件的 `computeCompletionRanges` 和 `getCompletionRangeWord` 区分光标前的查询与完整替换词，保留词后消息及已有分隔空格。范围工具不维护候选或草稿状态。host 补全结果沿用 App Server 的 command／skill／resource 契约。

`widget/chatAgentHover.ts / ChatAgentHover` 展示现有选中自定义 Agent 的名称与描述，不发布第二份 Agent 目录，也不展示内部目录标识。Agent 选择器使用原托管 Hover；输入开头的 `@名称` 与选中 Agent 精确匹配时，`editor/chatInputEditorContrib.ts / InputEditorDecorations` 借用同一对象投影引用，`ChatAgentHoverParticipant` 通过原编辑器 Hover 展示同一信息卡。引用文字保留在草稿中，不切换 Agent 或建立新的请求路由语义。键盘 hover、无障碍纯文本、Escape 焦点恢复及切换 Agent、隐藏、释放均沿现有输入与 Hover 生命周期处理。

当前 Ash 生产链的职责归位与上游全量功能覆盖分别记录。目录仍有以下上游差异，未创建无调用方入口：

| 上游职责                                                        | Ash 当前调用链                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `chatInputInlineSuggestions.ts`                                 | 上游绑定 Copilot Chat provider 专属设置；Ash 没有该 provider，通用编辑器补全由原 Editor 层提供。                                           |
| `editorHoverWrapper.ts` 和样式                                  | Agent 信息卡已由原托管 Hover／编辑器 Hover 容器承载；没有扩展 participant 的 hover action producer，不另建并行容器。                       |
| 内联附件的 prompt rebasing                                      | Ash 的引用标签直接保存在正文中。`ChatDynamicVariableModel.variables` 提供当前偏移。`chatVariables.ts` 负责复制选区和可移交草稿的坐标投影。 |
| `attachments/chatVariables.ts`                                  | 发送直接读取当前输入的变量。按会话查找变量和工具选择的服务仍无消费者。                                                                     |
| `attachments/chatImplicitContext.ts`                            | 已确认采用显式附加文件的行为。原当前编辑器推荐控件仅由单测实例化。                                                                         |
| `attachments/transcriptContextAttachmentWidget.contribution.ts` | 从 PR 新建会话生成 `transcriptContext`。Ash 的通用来源控件渲染草稿和首条请求中的 PR 卡片，`chatReference` 仍用于引用已有对话。             |

`ChatInlineAttachments.refresh` 接收 Ash 现有引用快照及移除回调；`getPillReferences`、`openActivePill` 与 `layout` 分别服务输入字体／Tab 策略、Alt+Enter 和原输入布局。该公开输入形状适配 Ash 领域模型，不宣称与上游类型签名完全兼容。其余无消费者的补全匹配／排序 helper 也不单独导出。

`editor/chatInputEditorContrib.ts` 为共享输入登记 `chatTokenDeleter`：仅输入 `/` 后接受命令补全，紧接着按 Backspace 删除整个补全词，保留词前的空白和换行；输入部分命令后接受补全仍按普通字符删除。它只记录当前输入最后一次补全的范围与模型版本，不建立第二份草稿；删除沿原编辑器事务进入撤销历史。手工输入、继续键入、光标移动、失焦、模型切换及只读状态保留普通编辑语义；参数补全和资源引用仍由各自原 owner 处理。

IDE 的 `chat.contribution.ts` 在现有会话链接 opener 之后注册 `editor/chatInputSessionLinkProvider.ts`。输入内的 canonical `agent-host-session:` 链接经共享解析器验证，交回编辑器链接检测和 `IOpenerService`；Ctrl／Command 点击和光标处的 Open Link 命令均不提交或修改草稿。嵌套在其他 URL 内、参数重复或带 fragment 的候选不作为会话链接。该注册不扩展 Agents Window 的会话导航契约。VS Code 的 `github.copilot.completions.chat.enabled` 属于 Copilot 聊天输入 provider，Ash 当前没有对应 provider，不把这个插件设置注册为 Ash Code 或 Chat 的通用开关。

Stanza 与 textarea 默认文本高度 40px，含工具栏默认总高 84px，最大文本高度 314px，文本增长向上扩展。textarea 根据内容与容器宽度布局，ResizeObserver／调度器随输入释放。`ChatAttachmentModel` 是当前附件内容与身份的唯一 owner，并原子发布新增、更新、删除事件；`ChatDynamicVariableModel` 借用这些内容，只拥有正文位置和按文本模型版本保存的撤销快照。删除、撤销、重做与草稿恢复均同步回同一附件集合；来源拥有的实时上下文更新原身份，撤销不能复活已撤销的来源。输入框不展示当前编辑器文件推荐栏，切换文件或 SCM diff 不自动附加文件。添加上下文、粘贴、拖放和代码选区仍生成消息内引用。

`attachments/chatAttachmentResolveService.ts` 拥有编辑器、未命名编辑器、资源、图片、符号与 SCM 历史项的 Chat 附件构造：Agent Window 中已保存的普通文件和文件夹只引用 URI，支持空文件和空文件夹。图片复用原有解码、缩放与内容哈希管线。无可用路径的上传、未保存的编辑、只读版本和代码选区保留内容快照。“打开的编辑器”跳过没有文本快照和文件 provider 的页签；只读编辑器的显式内容代表其显示版本，优先于同 URI 的可编辑工作副本；可编辑输入继续读取未保存文本。读取失败仍由原草稿报告，取消后的结果不能附加。工作区和编辑器图片在加入草稿前检查当前模型能力。 粘贴、拖放和文件选择也通过同一图片解析服务；当原生文件缺少 MIME 或仅有通用二进制类型时，按扩展名识别 PNG、JPEG、GIF 和 WebP，并在读取前检查图片大小与模型能力。混合文件批次在全部准备完成并再次检查模型和取消状态后，交回原有正文引用入口接收。符号源版本校验由 Search 的 `common/search.ts` 共享领域操作承担；SCM 仍解析固定提交与比较父版本，Chat resolver 只构造捕获条目。`attachments/chatContextPickService.ts` 拥有公开 value／picker／pick 契约与窗口注册；`AttachContextAction` 拥有选择界面、查询取消、错误和原输入接收。内置来源及 Browser、Debug、SCM 注册方均使用该契约。共享附件领域数据保留在 `services/chat/common/chatContextService.ts`；Code 和 Sessions 通过 `chat.shared.contribution.ts` 装配窗口默认服务。

桌面端 Chat 和 Code 通过「上传」「添加文件夹」、拖放或粘贴添加本地文件和文件夹。发送时，普通文件和文件夹以 `localAttachment` 提交路径。系统拖放和粘贴按原生文件条目识别目录，工作台拖放按结构化资源解析文件和文件夹，无需源窗口保留选择。App Server 校验来源和资源类型，只在当前对话中对应消息仍有效时允许按需读取。单个文件只授权读取该文件，文件夹允许列出、搜索和读取其目录树内的文件。工作区外的附件从磁盘读取，仍受原有路径策略限制。附件不增加写入和命令执行权限。纯文本路径、普通的 `text/uri-list`、剪贴板中的引用标记和旧消息中的路径引用均不授予读取权限。

`common/contextContrib/chatContext.ts` 定义工作区、显式条目和资源 provider；`browser/contextContrib/chatContextService.ts` 唯一持有窗口注册和已提交的工作区值。`chatContext.contribution.ts` 维护 manifest 中的来源名称与图标，显式选择按需激活对应扩展。SDK `chat.registerChat*ContextProvider` 经已有 `chat.context.v1` DataChannel 和 `MainThreadChatContext` 接入，adapter 校验数据并绑定包、incarnation、activation generation 与取消。资源提供方按语言／URI 或编辑器类型匹配；仅在用户附加资源时解析，随后交回原草稿快照。工作区值在 Send 时单独捕获，不进入正文引用、输入历史或草稿移交。扩展停用会撤销注册、工作区值及来源操作，已捕获内容保留；提供方描述随内容交给模型，图标和 tooltip 由原附件控件呈现。

资源补全复用 Search 与 App Server 的资源候选，选中后由附件解析服务读取内容并绑定到正文。准备过程属于原草稿，候选文字或光标变化会取消待完成的附加，撤销和重做恢复已捕获的内容。`ChatConversationCompletions` 通过 `IChatSessionNavigationService` 读取窗口的会话目录，接受前复核草稿、所选主机和来源身份，再由 `ChatInputPart` 附加 Session／Thread 引用。App Server 在提交时读取对话消息快照。

`actions/chatContext.ts` 的 `ChatContextContributions` 随共享窗口入口注册剪贴板图片、截图、会话与工具四个内置来源，并在释放时撤销登记；来源类保持模块私有。Tools 和 Sessions 通过 picker 契约向同一个选择界面提供选项，读取发起操作的输入和会话，不借用最近聚焦的另一份草稿。工具选择保留在原输入的附件模型，图片来源借用 `IChatInputPart.supportsImages()` 判断当前模型的接收能力；窗口注册不持有这些状态。已注册来源在查询期间显示加载状态并清空旧选择；只有当前查询和仍有效的来源可以附加。匹配结果及顺序由提供者决定，不按显示名再次过滤；来源检查、选择和结果读取均随原输入取消。

新建 Chat 使用共享注册的 `workbench.action.chat.newChat`；菜单、`/new` 与宿主调用共用 `NEW_CHAT_COMMAND_ID`。创建、显示及输入焦点均由窗口导航 owner 负责：IDE 打开原 Chat ViewPane，现代 Agent 委派已有 `sessions.newSession`，沿用当前产品模式及提供方选择策略。移动 Chat 的命令分别为 `workbench.action.chat.openInEditor`、`workbench.action.chat.openInNewWindow` 和 `workbench.action.chat.openInSidebar`，继续由原 host 保存草稿并完成移动。`workbench.action.chat.openWorkspacePicker` 打开最近聚焦输入已有的工作区选择器；选择仍归 Welcome host，隐藏、提交或禁用 AI 时不会打开选择器。

Find 入口优先选择当前聚焦且具有 Find controller 的可见 Chat，再回到最近聚焦的可见 Chat。选区包含非空白文本时作为查询初值。纯空白选区保留已有查询。`SimpleFindWidget` 通过 `ContextScopedFindInput` 管理输入法、查找选项和当前控件的查询历史。`ChatFindWidget` 负责加载更早的消息、标记结果和恢复焦点。全词查找使用 `createRegExp` 的 Unicode 边界。

普通单选、多选和异步候选使用 `IQuickInputService.pick`。列表负责过滤，筛选时保留已勾选项。需要分步更新、实时刷新或校验最少选择数量的交互仍由调用方通过 `createQuickPick` 管理。

`actions/chatDeveloperActions.ts` 在共享入口注册三个只读诊断命令：`workbench.action.chat.logInputHistory` 分页读取原 Profile 历史，将已提交的 Chat 输入写入窗口日志；`workbench.action.chat.logChatIndex` 刷新原窗口目录后记录 Session、子 Thread 及归档／置顶投影；`workbench.action.chat.inspectChatModel` 从原连接读取聚焦对话的完整 `ThreadRead` 快照，在标准 untitled JSON 编辑器中查看。快照不替代实时模型或保存为会话；连接退役、切换对话或禁用 AI 后，迟到的读取不会打开编辑器。命令不提交草稿、不改变导航或原历史。Trusted CA、Copilot 订阅和模型引用诊断尚无对应领域契约。

`actions/chatPluginActions.ts` 的 `workbench.action.chat.managePlugins` 使用既有 Extensions 打开契约和 `@plugins` 查询，在同一窗口聚焦已安装插件的搜索框。筛选、目录、详情、权限和启用状态继续归 Extensions 及原插件管理服务；重复打开会清除旧查询，Chat 草稿仍由原输入保存。该入口使用 Ash 已确认的插件生态，安装来源和 marketplace 配置尚未接入上游 Chat plugin 契约。

`attachments/chatAttachmentWidgetRegistry.ts` 只拥有窗口内的控件工厂登记。`chatReferenceAttachmentWidget.contribution.ts` 为 `chatReference` 注册 `ChatReferenceAttachmentWidget`。Code 和 Sessions 在恢复输入前共用这一入口。会话选择器排除发起输入所在的 Thread，附加选定对话的快照及标准 Session／Thread URI。草稿恢复和粘贴使用同一个 `chatReference` 快照格式。内联承载层借用工厂创建的 DOM，负责原有模型坐标和文字替换投影，并随引用移除或输入释放销毁控件；工厂不持有草稿或快照。会话控件通过原 `IChatSessionNavigationService` 打开已捕获的 Session／Thread 标识，不重新读取附件内容。Tab 可到达打开和移除按钮，Alt+Enter 在引用处打开会话，按钮上的 Delete／Backspace 和中键触发原模型删除；撤销恢复同一快照。按钮激活不会提交草稿，释放后迟到的打开失败不会复活控件或报告旧错误。其他来源保留各自已有操作。

现有文件、目录、带来源的图片、指令与符号控件支持从来源按钮拖拽，资源传输由 `workbench/browser/dnd.ts` 写入原 URI；符号与代码选区保留来源范围。目录不声明为本机文件下载，剪贴板图片不导出其捕获的图片字节。右键或按钮上的 Shift+F10／菜单键打开独立资源上下文，复用文件贡献中的在侧边打开、资源管理器定位与路径复制操作；目录不提供文件侧开。菜单参数始终是该附件的 URI，不能借用活动编辑器或 Explorer 选中项；文件操作剥离选区后定位，编辑器接收拖拽时将选区交回原组的打开选项。Escape 返回调用按钮，控件释放会取消自己的菜单。来源操作不改动捕获内容、草稿引用或撤销历史；终端、浏览器元素及 SCM 内部标识仍使用自己的来源操作。

拖入接收由同一个 `widget/chatDragAndDrop.ts` 处理 Code、Sessions Chat 与 Cowork；Cowork 的重复接收文件已在获准后删除。接收入口在原生事件期间复制文件对象与资源 URI，合并 `ResourceURLs`／URI 列表及本机文件的重复表示，普通文本和网页链接继续由原输入行为处理。整个批次通过当前输入的 `acquireContext` 准备：文件和文件夹复用附件解析逻辑，图片走已有字节处理，带范围的资源先剥离导航片段再读取，并校验、截取对应源文本；来源 URI 和捕获后的换行保持不变。全部准备成功后，`ChatWidgetPasteTarget` 用一次正文插入绑定整批引用，撤销和重做由原文本模型版本恢复同一批快照。任一资源读取失败或图片能力不满足都不会部分插入；发送等待准备完成，隐藏、释放或切换草稿会撤销未完成的接收，迟到结果不能修改或聚焦下一份草稿。

`AbstractChatAttachmentWidget` 统一处理打开、移除和释放后的回调。网页元素、提交和修订文件通过 `CapturedAttachmentWidget` 共用快照悬浮提示，来源按钮分别打开网页或 SCM。附件菜单、编辑器和多文件差异视图通过 `StaticResourceContextKey` 发布同一组资源上下文键。

`editor/chatInlineAttachments.ts` 的 `ChatInlineAttachments` 拥有模型装饰、内联控件投影、宽度测量、选区与键盘导航，并沿现有 `IChatInputEditor.renderContextReferences` 接收引用位置模型发布的投影；私有 pill 只承载一个原生控件。保存内容的打开与异步生命周期也归该投影，仍通过 `IEditorService` 打开同一份只读快照。图片仅显示原 resolver 已准备的内容，不重新读来源；加载期间仍能 Tab 到达移除按钮。预览按钮等待浏览器确认图片加载成功；已存图片无法解码或其快照读取失败时结束忙碌状态，以可读提示和原主题图标表示不可预览，保留移除操作，不能打开空预览。移除与释放会清理加载监听及图片地址；撤销、草稿恢复和复制粘贴仍保留原快照，不因预览失败修改捕获字节。终端预览借用捕获的文字与列数创建只读镜像，来源关闭后仍可查看；返回来源使用原终端身份与已有 Focus 命令。预览的 Escape／关闭返回引用，移除或释放控件清理自己的预览，不能关闭后续其他弹层。三个控件的 Delete／Backspace、中键和移除按钮都回到同一引用模型，撤销／重做保留原快照。生成图片动画与转录附件不在这一链路内。

剩余现有上下文在同一控件文件内接入 `DefaultChatAttachmentWidget`、`PromptFileAttachmentWidget` 和 `ToolSetOrToolItemAttachmentWidget`。目录由 `FileAttachmentWidget` 返回 Explorer；指令只打开原授权 URI，提交仍由后端读取指令路径；工具与工具选择打开已有工具设置，不修改执行选择。通用控件保留符号位置、搜索视图和 GitHub 链接的原目标；没有可导航来源的调试和其他捕获内容，通过打开事件交回 `ChatInlineAttachments` 的同一只读快照 owner。移除、撤销、草稿恢复和复制粘贴保留原 resolver。所有现有控件均以完整原生按钮组替换正文标签，旧的前后独立按钮和来源分支已退出；按钮上的删除键只作用于其引用，异步导航和快照打开不能在控件退休后生效。`ElementChatAttachmentWidget`、`SCMHistoryItemAttachmentWidget` 和 `SCMHistoryItemChangeAttachmentWidget` 分别承接浏览器元素、提交和历史文件。主按钮及 Alt+Enter 交回同一只读快照入口；浏览器 HTML/CSS 作为捕获文本显示，不执行标记。独立来源按钮打开原 HTTP(S) 页面、SCM 提交更改或只读历史版本文件，不会同时打开快照。保存内容控件的鼠标悬停和编辑器键盘悬停共用同一份限定为 12 行、4,000 字符的捕获预览，HTML 和命令链接只作为代码文本显示；移除、替换或切换草稿后迟到结果不能更新新控件。内部来源标识不进入预览，完整内容仍由只读快照入口打开。SCM producer 通过领域 URI 固定仓库、提交、比较父版本和文件路径，草稿与复制粘贴沿既有 resource 契约保留它们；来源导航由原 SCM 命令及编辑器 owner 执行，不从显示名或复合 id 猜测身份，也不读取当前工作文件。来源失效时快照仍可查看；移除控件会取消其待完成的 SCM 导航，仓库移除或替换后迟到结果不能打开编辑器。

`ChatPasteTargetService` 只按输入 URI 登记活着的接收端；`ChatWidgetPasteTarget.attachments` 读取规范附件集合，`ChatDynamicVariableModel.variables` 提供当前正文引用。接收端拥有自身登记的释放，将粘贴、拖放及显式附件准备交回同一正文引用入口。准备仍由 `ChatAttachmentModel` 管理，接收端返回实际插入的身份和偏移供待发送快照使用；取消、接收端替换或释放后不能写入旧输入。引用快照标签显式声明文本类型，使独立的快照 URI 能进入真实工作台的只读文本编辑器。

聊天正文的复制和剪切通过现有 `CopyPasteController`，由 `ChatWidgetPasteTarget.getCopiedInlinePrompt` 在输入变化前调用 `chatVariables.ts`，同步捕获选区内的引用及其剪贴板偏移。`ChatPasteProvidersFeature` 沿原编辑器的复制准备缓存读取快照内容并编码。清空或关闭来源不影响已捕获内容。工具选择配置留在目标输入，复制只携带其可见标签。粘贴 provider 校验剪贴板正文与引用范围，选中的标准文字编辑生效后，才经 `ChatWidgetPasteTarget.addInlineReference` 绑定新身份；捕获内容进入同一 `ChatAttachmentModel`，偏移及撤销快照仍归原 `ChatDynamicVariableModel` 与文本模型历史。换行转换和多个粘贴选区分别映射引用位置；同名标签覆盖也保留一次可撤销替换。粘贴选项由 `PasteEditSession` 保持准备资源，允许在带快照和纯文本之间切换；输入隐藏、草稿换代或释放会取消等待中的粘贴。Workbench 对显式传入、没有文件 provider 的输入模型直接编辑原模型，不获取或保存文件。textarea 输入沿用原生纯文本复制粘贴。普通编辑器的代码复制由窗口级 `CopyTextProvider` 在打开聊天前捕获来源 URI、单个选区与可读名称，内容取实际剪贴板正文；普通粘贴保持原文，`PasteTextProvider` 提供“粘贴为代码附件”选项，复用同一快照绑定和撤销链路。选择该选项后，即使来源修改或关闭，引用仍保存复制时的内容。多个不连续来源选区保留普通粘贴。

当前引用内容借用 `ChatAttachmentModel`，偏移与历史快照归 `ChatDynamicVariableModel`；`ChatInlineAttachments` 拥有引用装饰和内联控件，沿 `editor/chatInputReferenceDecorations.ts` 注册可释放的共享样式，投影布局规则位于 `editor/media/chatInlineAttachments.css`。输出选区使用通道的可读名称：单根工作区省略重复的目录名，多根工作区保留目录名以区分同名语言服务器；原始 URI、行范围和选中时的内容仍完整保留。点击引用或按 Alt+Enter 时，文件路径引用打开原文件，快照和代码选区通过 `IEditorService` 在独立的只读标签中打开保存的正文；快照资源身份按 resolver 区分，避免覆盖实时来源或另一份同名选区，重复打开复用原标签。移除引用、换草稿或释放输入会阻止迟到的打开请求。路径引用悬停时显示文件路径。快照引用通过同一 resolver 预览文件或选区正文，最多 12 行、4000 字符，缩短时明确提示；输出不展示内部通道 URI，文件保留来源路径。通用 Editor 的 `markdownHoverParticipant.ts` 读取装饰的 `hoverMessage`，通过原 Markdown renderer 显示正文并接收延迟快照更新。鼠标悬停或在引用处使用 Show or focus hover（Ctrl／Command+K，Ctrl／Command+I）均可查看，Escape 返回输入；移除引用或释放输入会清理对应展示，迟到结果不恢复旧引用。

图片引用的编辑器预览由 `editor/chatInputEditorHover.ts` 的 `ChatAttachmentReferenceHoverParticipant` 读取同一引用装饰和捕获 resolver，支持鼠标悬停与 Show or focus hover。预览只解码已捕获的 raster data URL，显示加载／失败状态；关闭只释放展示，不取消附件捕获。移除引用或切换草稿会退休迟到结果；Tab 到关闭按钮、Escape 返回输入，并沿原 Chat Accessible View 读取名称、尺寸和状态。点击引用的原生预览仍由 `ImageAttachmentWidget` 拥有。Editor 的 `suggestHoverAnchor` 将内联控件映射回模型位置，弹层布局后指针回到原引用不会误触关闭计时器。

正文中的引用位置用于表达材料顺序及其与前后说明的关系，设计缘由见[为什么 Ash 把上下文放进正文](https://chogng.github.io/ash-docs/docs/blog/inline-context-references.html)。`resolveChatContextAttachment` 将正文引用偏移与保存的快照一起传给发送模型；Code 和 Cowork 保留未经裁剪的原始正文，`ChatService` 在普通发送、排队和 steering 中按引用位置拆分文字，将标签替换成相应的上下文或图片输入。同名引用保留各自快照，附件读取完成的先后不影响顺序。没有位置的旧草稿附件和来源上下文保持前置；空白片段不单独生成后端不接受的空文本输入，有效文字片段保留原有空白。越界或重叠的引用在提交前报错并保留草稿。Rust 的输入规范化、持久化与模型消息组装沿用输入顺序。

The [reference model](../src/ash/workbench/contrib/chat/browser/attachments/chatDynamicVariables.ts)
binds ranges to snapshots across edits and undo. The
[input editor](../src/ash/workbench/contrib/chat/browser/widget/input/chatInputEditor.ts)
renders those ranges. The 2026-10-23 comparison with VS Code covered both
[inline decorations](https://github.com/microsoft/vscode/blob/818341a41f15dd781888645df4915cbac604c5f6/src/vs/workbench/contrib/chat/browser/widget/input/editor/chatInputReferenceDecorations.ts)
and the separate attachment area. Ash keeps the source order through
[context assembly](../src/ash/workbench/services/chat/common/chatContextService.ts)
and the ordered Rust inputs.

已接受请求的“编辑消息”沿 `ChatListWidget` → `workbench.action.chat.resendRequest` → `IChatService.rewriteRequest` → `RewriteThread`，从原请求前创建新聊天并提交修改后的文本，保留原上下文、图片和音频。Enter 换行，Ctrl／Command+Enter 发送，Escape 取消；失败保留编辑内容，同一内容重试复用命令身份。原聊天与未发送草稿仍可恢复，后续 steering 和工具输出不会重放。

IDE 与 Agent Window 均提供 Fork Conversation 和 New Chat in Session。Fork 通过 `IAgentThreadService.fork` 复制当前历史，IDE 创建新 Session，Agent Window 在当前 Session 新建 Thread；新增聊天通过 `CreateThread` 创建同 Session 的空 Thread。后端拥有复制与执行，窗口导航修订阻止迟到结果抢回选择。IDE 与 Agent Window 的输入按 Thread 复用原持久草稿存储，保留文本、模式和用户选择的附件快照；实时来源上下文仍归其生产者。

普通 Workbench 的“Move Chat to Editor Area”与“Move Chat to Side Bar”借用同一个 Chat 画布、会话模型和输入框。Chat 可与文档分组并排；切换布局、隐藏、关闭标签和重启均不会提交消息，重启恢复当前聊天及草稿。画布只能存在于一个编辑器组，分屏或复制到新窗口不会生成第二份 Chat 状态。关闭窗口等待附件准备与存储写入，失败保留草稿并允许重试；输入的 Alt+F1 帮助说明这些操作。

### 输入补全

Ash Code TUI、IDE 和 Agents Window Code 共用三个触发符。候选取自当前入口可用的命令、上下文和 Skills。

| 触发符 | 接受候选后的行为                                                        |
| ------ | ----------------------------------------------------------------------- |
| `/`    | 将命令补全到草稿，保留已有参数。提交草稿后执行命令。                    |
| `@`    | 附加已有对话、文件、文件夹或当前入口提供的其他上下文。                  |
| `$`    | 将所选 Skill 绑定到草稿。后端受理请求时按绑定的 `SkillRef` 加载该版本。 |

- IDE 和 Agents Window Code 的 `@` 候选按对话、文件和文件夹等来源分组。已有对话和已选定主机的新草稿都可以引用该主机上的其他活跃对话。`#` 仍可查找文件等资源，已保存的对话中仍可用 `#session:` 查找对话。
- 桌面补全弹层横向贴齐输入框，优先在光标上方展开。`chatInputSurface.ts` 提供横向对齐边界，通用编辑器的 `suggestWidget.ts` 管理分组呈现和键盘选择，`contentWidgets.ts` 管理弹层定位和视口边界。
- TUI 的文件和文件夹候选来自本地启动工作区，远程 TUI 仍可查找已连接主机上的对话。原有 `@` Plugin 写法继续可用。见 [TUI 命令与补全](../crates/tui/README.md#命令与补全)。

### 截图

截图由 `browser/actions/chatContext.ts` 进入 `IImageEditorService`，框选、预览与确认归注册的图片编辑器 view；`browser/attachments/chatScreenshotContext.ts` 只将确认后的 PNG 转为聊天图片附件。宿主捕获沿 `IHostService.getScreenshot(rect?)` → 平台 Host → Electron Main，返回 PNG `VSBuffer`；平台契约在 `platform/native/common/native.ts`，IPC 校验／字节适配和 Main 捕获各归原 owner。Renderer CSS 像素经窗口缩放转换为 DIP；Web 由浏览器选择共享画面。

菜单与旧预览退出合成后捕获，在冻结原图上按图片像素裁切。鼠标、坐标输入、方向键移动和 Shift+方向键改尺寸共用同一区域；可恢复整图或重新截图。Escape／取消恢复消息焦点，切换草稿或释放输入取消流程，迟到图像不进入新草稿。无障碍帮助提供尺寸、坐标、真实快捷键与 verbosity 控制。

### Input history

[Recall and search](https://chogng.github.io/ash-docs/docs/agents/sessions.html#搜索和复用已发送的输入)
operate on submitted text. Only explicit submission appends a record. Recalling,
restoring, branching and replaying leave history unchanged. Completion takes
priority over history at line boundaries. Accepting a search result fills the
composer without sending. Escape restores the draft until editing resumes.

[ChatWidgetHistoryService](../src/ash/workbench/contrib/chat/common/widget/chatWidgetHistoryService.ts)
owns each composer's cursor and temporary draft, including selection, attachments
and Skill version bindings. Edits, attachment changes, connection replacement
and disposal invalidate pending reads. A late response cannot overwrite a
new draft. A failed write reports an error without blocking submission or retrying.

The [message history port](../src/ash/platform/messageHistory/common/messageHistory.ts)
maps append, read and clear through App Server to the local profile, including
for SSH threads. Extension clients have no access. Code scopes recall to the
current session by default through [the shared composer](../src/ash/workbench/contrib/sessions/browser/chat/sharedChatInputComposer.ts).
Clearing history applies to the whole profile. Thread events and context survive it.

[Storage](../crates/state/src/message_history.rs) serializes operations and
drains accepted writes on shutdown. Reads run newest first with an exclusive
`next_before` cursor. Search matches literal substrings after Unicode lowercasing,
including literal `%` and `_`. Pages hold up to 128 entries or 64 KiB, with an
oversize record on its own page. The [retention policy](../crates/message-history/src/lib.rs)
defaults to 10,000 entries and 8 MiB, preserving the newest entry. IDs continue
to increase after a clear.

## 响应与工具

`ChatListWidget` 将提示和回复交给 `WorkbenchObjectTree`。列表负责滚动容器、动态行高、选区保留、跨行 Tab 和阅读位置恢复。树根据提示行的位置计算吸顶状态。Chat 决定何时跟随新回复、何时保留阅读位置，并渲染提示摘要、时间线和工具内容。屏幕阅读器模式保留所有已加载行。

Markdown 沿 `ChatListWidget` → `ChatMarkdownContentPart` → `MarkdownElement`／`ChatMarkdownDecorationsRenderer`／`CodeBlockPart` 渲染。列表保留阅读锚点，内容组件负责净化内容、处理提供方链接和释放子编辑器。可见代码块通过 `IModelService` 创建只读编辑器使用的模型，复用窗口的语法高亮服务。卡片和行内代码块都使用 `WorkbenchToolBar`。字体和换行沿用编辑器配置，超过 20 行仍可滚动。

`chatCodeblockActions.ts` 注册复制、插入和新文件动作。插入通过实际活动 pane 的控制器和原 Undo 栈完成，拒绝只读输入；新文件使用 Untitled 服务，复制使用宿主剪贴板并保留焦点。消息移除释放模型、编辑器、ResizeObserver 和调度器。流式 Markdown 只处理变化尾部的实现、回退与测量见[数据链路审计第 15 节](research/ash-app-server-data-path-audit.md#15-p1流式-markdown-只处理变化尾部2026-10-17)。

工具条目由 Thread snapshot／通知 adapter 转成领域值，按 Turn＋toolCallId 关联到 `ChatToolInvocationPart`，展示参数、来源、执行目标、stdout／stderr 和结果。Rust transcript 拥有执行状态，组件不创建执行器；结果缺失或 Turn 终止不推断成功。终端关联复用 [Terminal](terminal.md) 的领域契约。

持久图片／音频经已有来源授权取得 bytes。独立只读预览沿 `ChatAttachmentsContentPart` → response resource provider 的 exact bytes association → `IEditorService`／MediaPreview。来源更换即撤回旧 action；音频移交前暂停原行播放，不从任意 URL 抓取宿主文件。隐藏 retained Chat／Cowork 停止自身 Voice、暂停自身 HTMLAudioElement，保留草稿／快照／媒体字节，重显不自动播放；其他 Widget 的媒体不受影响。详见[媒体交付](media-delivery.md)。

工具状态和输出分别由 `ChatToolProgressSubPart` 与 `ChatToolOutputSubPart` 拥有，并直接消费公共 `IChatToolInvocation` 只读快照。普通审批与命令审批分别由 `ToolConfirmationSubPart` 和 `ChatTerminalToolConfirmationSubPart` 呈现，共享 `AbstractToolConfirmationSubPart` 的能力范围和动作生命周期。命令确认保留后端沙箱拒绝证据、精确 argv、输出及退出状态；安全重试仍属执行前授权。输入 owner 保留请求身份和允许决策校验，按钮与快捷键采用同一提交门禁。工具可显式请求执行后结果复核，由 `ChatToolPostExecuteConfirmationPart` 预览已捕获的输出；分享交付原结果，跳过不分享且不撤销修改。Core 持久保留候选结果，恢复不重新执行；未请求复核的结果正常交付。完整目录对应、公开契约缺口及验证边界见[工具调用组件对应](research/chat-tool-invocation-alignment.md)。

图片生成由列表识别原生 `imagegen`，或 MCP 来源明确声明的同名远程工具。列表拥有稳定的 `ChatImageGenerationBatchPart`，按存活的调用成员关联同一 Turn 内连续的图片批次，统一管理 `ChatImageGenerationProgressPart` 动画和 `ChatGeneratedImageResultSubPart` 画廊，在最后一个工具行的可折叠详情之外显示。追加调用或移除原行不会重新读取已有图片；重挂载后只恢复原画廊内部的焦点，不抢占外部控件。失败或轮次停止结束进度，不从轮次结束推断生成成功。恢复已完成历史直接显示图片，不重播生成动画。

`ChatAttachmentsContentPart` 仍是图片读取、原始字节关联、只读预览、下载和地址释放的唯一 owner。生成图片自动读取，保留工具结果中的原始内容索引；只有解码成功才提供预览和下载，移除后迟到的读取不能恢复组件。`ChatImageReveal` 在图片就绪后接管原等待画布，`GlyphSurface` 拥有帧调度，`chatImageTextures.ts` 只提供临时采样与帧契约。动画结束、隐藏、释放、启用减少动态效果或切换高对比度都会移除临时效果并显示原图；图片像素和后端结果不受动画影响。

accepted userContext 的 exact body 默认折叠，作为 literal 只读文本供列表和 Accessible View 读取，不触发文件／网络访问或再次发送模型。条目复用 DOM，保留展开和正文焦点，移除时释放。

### MCP 资源与 App

MCP 嵌入内容保留 annotations／`_meta` sidecar 的原位置，模型文本与 view-only metadata 隔离，并遵守硬预算。资源展开、原始 JSON／CRLF 复制、只读编辑器与外部链接使用现有文件／opener 边界；来源含精确 server／App／Session 身份，Profile 请求不伪造 Thread Session。

`ChatMcpAppModel` 拥有协议、Webview 和异步请求，`ChatMcpAppSubPart` 拥有控制、viewport 与可见性 attachment。MCP App 在隔离 Webview 中完成声明／握手，交付工具输入、结构结果和 `_meta`；本地交互状态不随 Thread 刷新重置。主题、尺寸、CSP 元数据、外部 opener、fullscreen、文件导出和诊断沿原宿主契约。frame-src／base-uri 等策略在真实 iframe 中执行，不能读取 Workbench DOM；未宣告能力返回标准错误。连接退休、来源替换、关闭、隐藏列表或折叠工具详情释放原 App 并处理 teardown ACK。重显复用同一 artifact 已读取的 HTML，重新握手并保持外部焦点；断线撤回缓存。工具调用、读资源及消息/context 通过原 Core 授权路径；sampling、media context 和完整双向 App tools 仍有缺口，不宣告未实现 capability。

## Prompt、Skill 与 Hook

`PromptsService` 统一提供文件解析、目录和 Hook 声明。`PromptFileParser` 保留 exact 原文，`PromptBody` 提供正文及 UTF-16 偏移／范围，CRLF／CR／LF 保留；Instructions 预览显示正文，原文编辑器保留元数据并定位正文开头。YAML AST 支持编辑诊断、目录名／工具值补全、正文引用和字段 Hover；后端 Skill catalog 仍拥有接受、版本和授权判断。

`promptFileAttributes.ts` 对应后端 Skill 的 name／description／license／compatibility／metadata／allowed-tools；根键补全排除已有字段，不把嵌套映射、正文或其他文件当头部。Hover 消费当前 AST 诊断与 schema 说明，Problems 和装饰使用 `promptValidator.ts` 的 `MARKERS_OWNER_ID`；仅编辑器绑定的 Skill 模型发布诊断，共享模型只验证一次，最后一个编辑器脱离、语言改变或释放时移除自身 marker 并取消调度。完整上游 Agent／Prompt 格式按真实 Ash 产品调用决定支持范围。详见 [Skills](skills.md) 与 [Agent 定制](agent-customizations.md)。

正文链接保留资源所属的 scheme／authority、Skill 来源、固定摘要和 Session。普通文件支持文件系统根路径及当前宿主的 `~/`，编码文件名和 fragment 在 URI 解析后分别处理；宿主没有实际 home 时不借用工作区目录，其他宿主的 home 不参与解析。固定版本的 Skill 包只接受包内相对资源，编码后的根路径、home 和越界引用同样拒绝。

Hook 事件类型归 `common/promptSyntax/hookTypes.ts`，读取与变更通知归 `IPromptsService`；配置编辑器和 action 共用服务。Ash 保留 TOML、停用及历史事件语义，可传 Session；不宣称完整 ChatRequestHooks 或 JSON／Claude／Copilot 格式兼容。后端值和 adapter 在 agentHost，复用 `hook/list`／`config/changed`；本机 TOML 编辑走可信 `IWorkbenchHostService.editUserConfiguration`，工作区文件走原文件服务。旧 platform/hooks 和重复听写实现已退出，不保留转发别名。

### promptSyntax 目录对应

本轮对齐 Ash 原生 Prompt／Agent 文件工作流、文件发现与自动 Instructions、语言功能、编辑器内 Agent 操作和原生 Hook 编辑。第三方 harness 兼容与迁移暂缓。实施沿现有领域 owner 补客户端入口与缺失契约；以下“仅上游”表示对应 TypeScript 文件缺失，不能据此判断整个领域尚未实现。

2026-11-02 同时核对 `browser/promptSyntax` 和 `common/promptSyntax`：50 个上游文件中，Ash 现有 23 个同路径文件，没有仅 Ash 文件。此数量只表示路径对应，不表示上游格式或完整产品能力已经实现；以下路径相对各自的 `promptSyntax/`。两个目录没有独立 CSS，显示、键盘、主题和无障碍继续使用现有编辑器、Quick Input 和通知 owner。

| 范围与文件                                                                                                                                                                                            | 当前生产链与契约边界                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| browser · `promptFileContributions.ts`                                                                                                                                                                | 两个窗口宿主共用 contribution，给 Skill、目录 Agent 和原生 Instructions 注册补全、Hover、诊断、定义跳转、链接和 Quick Fix；只为实际编辑器绑定保留诊断，释放取消未完成读取。                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| browser · `newPromptFileActions.ts`、`pickers/askForPromptName.ts`、`pickers/askForPromptSourceFolder.ts`、`agentPromptActions.ts`                                                                    | 在工作区创建 `.ash/agents/*.md`／`.ash/instructions/*.md`，校验内容并通过文件服务原子拒绝覆盖。管理命令打开现有角色目录。当前已保存 Agent 可从后端目录确认来源，在原宿主打开未发送草稿；正常发送仍由后端冻结定义。                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| browser · `runPromptAction.ts`、`skillActions.ts`                                                                                                                                                     | 可复用工作使用原生 Skills，不新增 Prompt 持久对象或目录。列表和当前只读 `SKILL.md` 动作经 Chat navigation、新草稿、输入 owner 和原发送链运行；来源、digest、Session 和 provider 均保留，取消、旧草稿和迟到目录结果不会误发送。管理命令由共享窗口 contribution 注册并释放。                                                                                                                                                                                                                                                                                                                                                                                |
| browser · `promptFileActions.ts`                                                                                                                                                                      | 项目 Instructions 导入消费现有 `instructions/importPreview`／`instructions/import`，支持 Copilot、Claude、Codex、Cursor 的后端已知布局。选择准确来源文件，重新预览绑定摘要，在只读编辑器审阅全文，再显式发布；目标 dirty、来源变化及逐文件失败分别处理。目录授权与导入分开，缺少 Session 目录权限时先明确确认整个 Session 的读、浏览和写访问；不自动授予命令或 Instructions 加载权限。托管网关按正式 `directory.sessionId` 路由到原执行环境。托管工作目录装配后，Turn 分发继续读取当前环境执行器，工作区重新绑定不会保留已退休的目录授权。Copilot 项目导入在 Code 和 Agents 两个窗口均有中英文实机发布及同一 Session／Thread 下一次 Core 请求加载的证据。 |
| browser · `attachInstructionsAction.ts`、`hookActions.ts`                                                                                                                                             | 分别使用原 Instructions attachment 和后端 TOML Hook 配置，不替换目录授权或配置 owner。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| common · `promptTypes.ts`、`promptFileParser.ts`、languageProviders 下的 `promptFileAttributes.ts`、`promptHeaderAutocompletion.ts`、`promptHovers.ts`、`promptLinkProvider.ts`、`promptValidator.ts` | 按原生 Skill／Agent／Instructions 区分 schema。Agent 只提供现有 model、tools、委派、skills 和 instructions 字段；Instructions 保留 global／contextual／on-demand 和 patterns。工具、Skill、Instructions 值补全消费已有目录；不把不支持的上游字段加入 Skill schema。                                                                                                                                                                                                                                                                                                                                                                                       |
| common · languageProviders 下的 `promptBodyAutocompletion.ts`                                                                                                                                         | 原生 `#file:` 引用通过原 URI 的文件服务列出单个目录，支持未完成引用、目录与需要 URI 转义的文件名；取消后丢弃迟到结果，不枚举 opaque Skill 包。普通 Markdown 链接、标题、语法着色及正文语言功能继续由既有 Markdown 扩展和编辑器提供，不重复注册。                                                                                                                                                                                                                                                                                                                                                                                                          |
| common · languageProviders 下的 `PromptHeaderDefinitionProvider.ts`、`promptCodeActions.ts`                                                                                                           | 角色头部的 Skill／Instructions 引用跳转到授权目录资源；Quick Fix 使用文档版本和原撤销历史修复名称或加载策略，不改写不支持的 YAML 块。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| common · `service/promptsService.ts`、`service/promptsServiceImpl.ts`、`hookTypes.ts`                                                                                                                 | 后端目录仍拥有 Skill／Hook 的接受、刷新、授权和版本。当前 Skill 只能解析已发现的 opaque URI；Sessions adapter 以 provider-qualified URI 固定原宿主，并在原 Session 读取相同来源和 digest，正文相对引用保留同一资源绑定。                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 自动 Instructions 与来源                                                                                                                                                                              | `crates/instructions` 与 Core 继续拥有用户／目录来源、三种加载策略、patterns、嵌套 AGENTS.md／ASH.md 及执行上下文。客户端不另建扫描器或自动加载副本；项目导入后的原生规则仍通过同一 Core 路径进入后续请求。                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 剩余语言与编辑器增量                                                                                                                                                                                  | Agent 工具列表可通过 CodeLens 编辑并撤销，Agent 浮层打开当前已保存角色的聊天草稿。Agent 模型补全复用 Ash 模型目录，并校验 provider/model 格式。当前 Markdown 可另存为原生 Agent 或 Instructions。目录匹配诊断、工具集编辑、通用改写和 URL 入口仍待补齐。                                                                                                                                                                                                                                                                                                                                                                                                  |
| 剩余 Hook 格式兼容                                                                                                                                                                                    | `external-agent-migration` 当前识别 Claude Hook 事件与可转换命令组；可读取的 Claude JSON 中，同步 POSIX PreToolUse 命令可审阅并导入为禁用，执行沿用 Ash Hook 授权。Claude 的其他 matcher、事件和输出语义以及 Copilot CLI 转换仍待实现。                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 剩余扩展来源与迁移                                                                                                                                                                                    | 原 SDK／后端仍拥有扩展 Skill 来源。此次只接入已存在的项目 Instructions 审阅导入，不代表用户级、其他定制迁移、扩展来源作者契约和迁移事件记录均已实现；不预建无生产调用方的服务。                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

创建、编辑、Quick Fix、正文原生引用补全及撤销／重做、管理、Skill 执行和当前 Agent 草稿／发送已有定向测试及中英文 Ash Desktop 证据；模型执行场景使用本机脚本化 HTTP 响应，Chat、App Server、授权、Core 与持久 Turn 使用真实实现。27 个仅上游路径继续用于定位差异，不能把文件清单当作实现队列或把整项领域误记为后端缺失。跨产品同场景复核与上述未闭合能力仍未宣告完成。

## 设置、进程归因与窗口邀请

“Chat: Give Model Feedback”使用当前所选模型或聚焦回复的实际模型，打开原问题报告草稿；可检查和编辑内容后再手动提交。已有问题草稿不会被覆盖，不自动附加聊天原文，不记录 Copilot 调查或投票。

`chat.disableAIFeatures` 是 TypeScript UI 的 WINDOW scope boolean 偏好，默认 false，唯一资源是 profile `settings.json`。配置 → `ChatContextKeys.enabled`／model input state → `ChatService` → adapter 共用一条链。禁用阻止 start、queue、steer、Advisor、compaction 和提交说明生成，异步权限读取后再次检查；关闭本窗口活动或待连接 Voice。历史、草稿、停止与已存在 Turn 交互仍归原 owner，重新启用恢复草稿，不改 Rust 权限或停止共享 App Server。底层 Workspace／Folder 支持见 [Configuration](preferences-and-settings.md#configuration-的存储与配置层)，不沿用旧对齐记录中的未迁移状态。

`services/chat/common/chatEntitlementService.ts` 只从该配置投影 `sentiment.hidden`，不保存账号或模型就绪状态。共享的 `browser/chatSetup/chatSetupContributions.ts` 在 Code、Agents 和主题预览中统一更新 `ChatContextKeys.Setup.hidden`／`enabled`；命令面板和模型目录错误提示通过 `workbench.action.chat.triggerSetup` 进入现有模型连接或账号管理。取消、禁用 AI 或关闭窗口释放设置选择器，保留草稿。上游 Copilot 扩展安装、套餐、Microsoft 探测和增长会话没有对应的 Ash 生产调用链，不加入这条配置流程。

`browser/chatStatus/chatStatusEntry.ts` 通过窗口级状态栏显示订阅账号状态，并使用 Quick Input 提供账号管理、模型连接和 Usage 入口。状态来自 `IAccountService`，账号事件淘汰迟到读取；禁用 AI 或释放窗口时撤回入口与选择器。上下文及累计 token 用量仍由原输入框和 Usage 页面拥有，不迁入状态栏，也不表示订阅剩余额度。订阅额度复用后端 `account/rateLimits/read`：窗口剩余百分比与重置时间、ChatGPT credits、xAI 账期和精确 USD 余额分别展示；未知字段不推断为不限量。按账号独立处理加载与失败，选择器内刷新可重试；账号事件、关闭、禁用 AI 和释放取消旧结果写回。未接入上游 Copilot 推广、套餐升级或扩展 Chat 状态项。

订阅额度的 42 项定向测试覆盖中英文 Chromium、账号切换、取消、精确余额和未知额度。2026-11-05 在 Windows 11 23H2 x64 上以 `a5d5bc18d3` 重跑 `pnpm run test:smoke:ui test/smoke/areas/chat/chat-status.spec.ts`，完整 Desktop 构建及中文本地化生成通过，Electron 场景 1/1 通过，覆盖键盘打开、取消、焦点恢复及进入模型连接设置。日志位于 `.build/todo-local-acceptance-20261105/chat-status-desktop.log`。

共享后端同时服务 Agent、手动终端和扩展。`aiAgentEnv.ts`／宿主环境构建器过滤继承的 `AI_AGENT`（含大小写变体），不更改父环境；Rust `ProcessExecutor` 只为 Core 工具、Hook 和认证 Agent ProcessStart 的最终子环境设置 `AI_AGENT=ash`。手动终端默认不继承标记，显式 env 可以覆盖。该值仅作进程归因，不代表授权、身份认证、账号或模型，不另加配置或协议字段。

邀请沿成功的 `ChatService.onDidSubmitRequest` → sender 绑定可信 IPC → Main `AgentsWindowInvitationState` → focused conversation 的现有通知列表。只有后端接受的本窗口请求登记使用；Main 的 Application／Machine storage 仅保存首次使用计数与冷却，不读领域 RPC 或建立会话目录。单窗口等待 30 秒，并行活动等待 15 秒，全局只有一个 claim，真正可见后才记曝光。

邀请 action 捕获精确对话坐标，通过原 openAgentsWindow handoff／ack；成功确认后才清捕获草稿，失败保留重试。选择改变、失焦、AI 禁用、连接退休、reload／关闭、等待审批／输入／capability 均撤回提示。再次邀请同时要求五个新对话与一天；三十天内最近三次 Agents 使用抑制提示，缺日期的旧三次记录也保持抑制。流式 delta 不查询活动，durable invalidation 合并刷新。

## Speech、听写与朗读

在命令面板运行“Chat: Configure Voice Mode Instructions”或“Chat: Configure Dictation Instructions”，可编辑实际语音后端 Profile 的 `voice.md`／`dictation.md`。两者是 UTF-8 Markdown，最大 64 KiB，使用原编辑器的保存、撤销和冲突处理；外部变更仅在 working copy 存活时观察。新语音会话保留原系统规则并追加 voice.md；听写仅向支持的提供方发送原生识别上下文，当前为 OpenAI 实时转写，不调用额外文字模型。SSH 工作区的现有语音端口由本机后端拥有，因此这里编辑本机语音 Profile。未提供语音端口的宿主隐藏入口。

`chat.shared.contribution.ts` 通过 `registerChatSpeechToTextActions()` 为 Code 和 Sessions 注册听写命令；直接导入 action 模块不注册命令，返回的 store 同时释放这组注册。输入按钮与命令共用 `ToggleChatSpeechToTextAction.ID`，录音准备、会话与文本写回仍沿原听写 owner。

内置语音有两条产品链：听写将麦克风音频交给 ASR，按配置使用本地、云端或订阅后端，只把转写写入当前输入，不自动发送；语音模式将音频交给实时语音大模型并播放回复，需要执行任务时通过原 Chat 模型交给 Core。标准扩展 Speech provider 是可选的听写／朗读后端，语音模式不依赖该扩展。上游 VoiceClient 的私有 transport 兼容不作为这两条内置产品链的前置条件。

窗口级 `IChatWidgetService` 只登记活着的 Chat／Cowork widget 和最近焦点，不拥有模型或音频状态。Desktop 的 `workbench.action.chat.startVoiceChat` 通过该服务进入原 widget 的语音模式；听写 toggle／hold 命令使用同一目标选择，拒绝隐藏、已释放、准备阻塞、AI 禁用或其他窗口的目标。输入切换、隐藏和释放取消本次准备与录音。hold 在准备前监听松键：不足半秒取消，长按结束后转写，旧松键不能停止替代录音；脱离按键上下文调用 hold 不启动录音。provider 创建完成但尚未报告 Started 时保留输入绑定。

模型无关的听写链路由现有 owner 闭合：配置在本次录音发布前解析并固定为领域选项，服务协调准备、启动、采音、转写、停止与取消，输入 owner 负责写回及会话隔离。PCM16 使用有符号小端编码，停止先 flush 尾包并排空上传，再取最终结果；本地／云端结果是累计快照，扩展结果按已确认片段累积。最终返回的空文字也具有权威性，本地最终事件等待停止回执；本地等待最终结果最多 8 秒，云端最多 35 秒，超时保留已流式返回的文字，无文字则报告错误并取消资源。取消绕过积压的音频或停止请求，新的后端获取等待旧取消回执；浏览器尚未返回的麦克风权限请求独立清理，迟到媒体流和旧会话事件不能影响替代录音。异步切换麦克风以最新选择为准，退休流立即释放。

Ash 保留现有模型、供应商、推理运行时和凭据归属。当前本地默认是 Rust 后端的 Paraformer 模型包，云端选择是 OpenAI／xAI API 或 Codex 订阅，`dictation.model` 只表示本地模型包；本地服务使用受管缓存并拒绝尚不支持的 Foundry runtime、代理及语言参数。模型准备与缓存操作仍走原服务，未加入运行时或模型迁移。代码测试与真实账户、物理设备及音质的覆盖边界见[历史验证与复测入口](#历史验证与复测入口)。

| 职责             | 唯一 owner 与范围                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 听写编排         | `browser/speechToText/chatSpeechToTextService.ts` 处理会话与累计转写，配置解析归 common constants                                                                   |
| 云端转写         | `voiceCodeTranscriptionClient.ts` 处理连接、发送顺序、PTT 音频、停止确认及断线；领域宿主契约在 `platform/dictation/common/dictation.ts`，adapter 只做 RPC／通知转换 |
| 浏览器采音       | `pcmCaptureWorklet.ts` 输出 PCM16 并提供 flush 屏障；Rust 持有凭据与识别，本地模型使用 `ILocalTranscriptionService`，TUI 可继续后端采音                             |
| 标准扩展 Speech  | `vscode.speech.registerSpeechProvider` → Node／V8 Host capability 和精确注册代次 → MainThreadSpeech → SpeechService                                                 |
| Widget 实时语音  | `browser/voiceClient/voiceSessionController.ts`、ChatWidget／Cowork 的原输入生命周期                                                                                |
| Ash 语音领域适配 | agentHost `agent.ts` 数据契约、`agentService.ts` 服务契约与 `appServerAgentService.ts` adapter；optional `IWorkbenchHost.agentVoice`，不新设 platform/voice         |

标准 provider 唯一拥有 STT／TTS／keyword session。Host bridge 只持有 bounded invoke／read／close、opaque session ID 与取消 token；撤销或关闭释放该精确 registration／incarnation／activationGeneration 的全部会话，迟到创建显式 close，不能把清理送到 replacement。无选择的多 provider 明确拒绝，不按启动顺序抢占。SpeechService 的 availability 只指注册／声明的 Speech provider；原无扩展听写不冒充 TTS／keyword。

`speechLanguageConfigToLanguage` 从 TypeScript `SPEECH_LANGUAGE_CONFIG` 解析语言，同一次 factory 向 Host 递交；auto 使用 display language，未知输入回到 en-US。旧 `dictation.language` 只控制原后端，不双写。onSpeech 激活等待、provider acquisition 和 capture 归原 recording/token；等待时显示 Starting，收到 Started 才显示 Listening，同步取消后不再启动后端。精确 session 事件不写入另一个输入，预取消 keyword 返回 Canceled。

In Chat and Code, the latest completed reply keeps its toolbar visible. Hover over an earlier reply or move keyboard focus into it to reveal its toolbar. On desktop, choose **Read aloud** beside **Copy message**. **Stop reading aloud** stays visible during playback. Escape on the reply also stops playback.

**Retry** appears only on the final answer of the latest completed request that supports replay. It opens a new conversation from just before that request and submits the original text, context and attachments. The original conversation remains available. Starting another turn removes Retry from the previous answer. In Code, **Run another version** remains available on eligible earlier requests with a completed Git checkpoint.

`SpeechService` uses a registered or declared speech extension first. Without one, it selects an installed voice that Electron reports as local, preferring the configured speech language. The toolbar omits Read aloud if neither source is available. Local voices do not enable dictation or keyword recognition. The web app does not register these desktop commands.

`voiceChatActions.ts` converts Markdown to plain text and waits for playback to finish before sending the next chunk. Each chunk fits the host limit of 16,384 UTF-16 code units and preserves surrogate pairs. Changing the text, removing the reply, hiding the chat, or running Stop cancels playback. A failed or retired provider releases the session. Late completion cannot clear a newer session.

标准 HasSpeechProvider／SpeechToTextInProgress／TextToSpeechInProgress context keys 由 SpeechService 的事实驱动，不另存录音状态。无障碍提示、语言偏好、焦点、控制可用性均使用同一窗口服务；fixture 也必须在 window 级注册一次配置、ContextKey、ExtensionService 和 SpeechService。

普通 Chat 工具栏在听写与实时语音均可用时，由 `browser/voiceInputMode/` 显示分段按钮；连接后保留连接开关、麦克风静音与原语音回复打断入口。`VoiceInputModeService` 只拥有 profile UI 选择状态（`chat.voiceInputMode.selected`，默认 `voice`），通过 `IStorageService` 持久化并向 context key 投影；录音、媒体连接和草稿仍由原服务与输入持有。切换模式等待当前输入的另一条录音链退出，隐藏或换输入后不继续启动。common 的监听／静音键由现有 AgentsVoice contribution 从 `IAgentVoiceService` 投影。Compact 输入沿用原布局策略。上游开发演示和专用 VoiceClient transport 未在此链创建平行实现。

### Ash 实时 Voice 的边界

本地 Voice 接通 Call／LiveKit、麦克风门禁、VoiceAgent 和 VoiceModelSession；Core journal 保存无执行 Turn 的转写，agentHost 转换后用纯文本展示。人类任务提议携带来源 Session／Thread、媒体代次与原 Core command ID，经原 model start／queue／steer 进入 Core／Queue，审批、状态和结果仍由后端拥有。

Profile 拥有媒体、模型及供应商；目录 Thread 通过原 gateway 的 canonical executionTarget 找到同一个 Core，不复制 Thread。开始设备前校验来源、archived 和取消；远端 SSH Core bridge 没有现成端口时明确拒绝，不把远端麦克风当作本机设备。每个 Widget 只有取得自己 resource receipt 后才可 stop／interrupt；pending start 用自己的 AbortSignal，早到任务有界缓冲并按 resource／epoch／source 交付。

启动与清理按原请求身份匹配，旧连接的迟到完成不能清除新连接的启动凭据。打断关闭原房间／模型并建立新媒体代次，从 Core 恢复有界上下文。关闭等待 bounded model close，只排空最终 Usage／Closed，拒绝迟到转写／提议；同一 resource 累计 SDK 权威时长，不推断价格。原来错误归到 common VoiceClient 的 Widget 控制器和 platform/voice 已退出；这些 Ash 自有行为不能当成上游 PTT／audio／session-context transport 已兼容。

## 调试日志导出

IDE 与 Agent Window 均可从命令面板运行“开发人员：导出 Agent Host 调试日志…”（`workbench.action.chat.exportAgentHostDebugLogs`）。共享 action 在 `workbench/contrib/chat/browser/actions/exportAgentHostDebugLogsAction.ts`，通过窗口原有的 `IChatSessionNavigationService` 固定当前 Session／Thread；切换聊天不会改变正在导出的目标，没有活动聊天时只导出宿主日志。该命令生成 `ash-agent-host-debug-logs.zip`，不改变消息、草稿或执行状态。

客户端日志沿宿主的 `ILoggerService.files`，仅选本轮 Main、当前窗口及其轮转文件、本地 App Server；Output 补充已保留的日志通道，排除用户另行打开的历史／其他窗口日志缓存。`host/` 另存 Session 所属本地或 SSH 宿主的进程日志和现存数字轮转文件：`IAgentSessionService.collectDebugLogs` → `session/debugLogs/collect` → 该宿主的 daemon 日志 owner。请求只接受 Session ID；内容通过当前连接所属的有期限资源分块读取、验证摘要并释放，不能提交任意路径，也不从本机推测远端路径。

会话执行记录与诊断分页沿原 `IChatDebugService` → `IAgentThreadService` → App Server 读取。模型正文按当前 Thread 及其持久记录中的子 agent 限定，独立 peer Chat 的正文不混入；Session 级事件仍保留为上下文。已保存的 Core 请求、物化请求、完整响应、失败／取消的部分输出与 Hook 正文放入 `session/payloads/`，manifest 用 capture／payload 身份关联原诊断引用。原 TraceReader 校验所属 Session、已保存引用和摘要；导出不自动开启录制，不补造此前未保存的内容，不宣称正文是 HTTP 原始字节。

ZIP 的 `manifest.json` 格式为 2，记录目标、来源、正文索引、录制状态及读取失败、未录制、截断和分页上限。每个文件最多 16 MiB，最多 1,000 个文件、64 MiB，每类会话证据最多 64 页；正文索引最多 1,000 项，完整原引用仍在诊断分页中。daemon 每次只读取该 profile 的最多 32 个日志文件，共最多 64 MiB，不修改生产日志。超过限额的来源和宿主尾读缺口均有标记，不再因旧的 1 MiB 单文件限制丢弃正文。部分来源失败仍导出已有证据并通知用户。取消等待当前有界读取结束后停止并释放尚未读取的资源，不下载半成品；后端连接或 capture 变化拒绝迟到证据，不向新代次续读。复测入口为 `exportAgentHostDebugLogs.test.ts`、`appServerAgentService.test.ts` 和 `test/smoke/areas/chat/chat-debug-logs.spec.ts`。

## 历史验证与复测入口

<details>
<summary>Input history verification</summary>

- 前端导航单元测试覆盖分页、原草稿身份、过期读取、进行中和排队操作的释放，以及搜索确认不追加记录。共享输入回归测试合计 21 项通过。
- 5 项 Chromium integration 覆盖光标、附件、Skill 原版本恢复，分页，中英文搜索、确认不发送、取消、搜索竞态、释放及查询期间继续编辑。
- 真实 Browser / Electron App Server 共 4 项 smoke 覆盖实际提交、窗口重开后读取、搜索确认不发送和清空命令，以及侧栏和 Agents 共享历史但保持草稿独立；Electron 多窗口遵循既有草稿移交流程。
- 3 项 Rust 测试使用实际 SQLite 验证跨连接复用、数据库重新打开后的持久化、字面搜索与稳定游标、清空、权限与参数边界；gateway 测试验证远程 Thread 来源仍使用本机 Profile。
- 协议生成、126 项协议测试、协议及 Renderer 类型检查、Web/Electron 构建、Rust warnings 与依赖检查通过。

窗口重开测试复用同一个 Profile；SQLite 重开测试验证后端持久化。尚未单独跑真实 SSH 主机或在 UI 测试途中强杀 daemon 的场景。

</details>

### 2026-12-02 Widget 复验

回复的文件列表按文件身份恢复焦点。重排保留原操作，删除当前文件后移到相邻文件，列表隐藏后回到回复。计划的无障碍视图与列表共用状态文案，步骤名保留原文，解释按 Markdown 读取。Cowork 在禁用 AI 时的输入帮助同时读出恢复发送的方法。

Ash 的 207 项定向单测及 47 项 Chromium 集成通过。定向测试覆盖计划、权限、MCP 登录、归档及工具输出。集成覆盖多文件 Markdown diff 与 MCP App 重挂载。重挂载另外通过 6 次中英文复测，确认保存的高度先于新 iframe 恢复。macOS Electron 的 IDE 与 Agents Code 均通过回复内的单文件预览及完整 Turn 变更。IDE 的两种审批模式均通过命令输入、标准输出、标准错误和退出状态的独立键盘访问。VS Code 1.149.0 在浅色及高对比主题通过键盘展开和行定位，并可双击打开单文件 diff。运行中列表刷新按本地 VS Code 源码用例对照，Ash 通过中英文 Chromium 断言。

Agents Code 可通过命令面板和快捷键在输入与对话列表间切换，保留未发送的草稿。聚焦可分叉的请求后按 Shift+F10，可从该请求前创建分支。Git 检查点重跑在独立工作树执行，审批使用最新已提交的 Thread 序号，回复的「比较结果」显示两次运行的文件差异。IDE 与 Agents Code 均验证了键盘导航、请求编辑和分支历史。

桌面与浏览器的交互授权跟随显式 Thread 订阅。强制断开桌面窗口后，显示对话的窗口恢复同一待答 MCP 表单，保留已填内容、可选字段省略和显式 `false`。测试挂起另一个 MCP Server 的初始化时，当前轮次仍使用已就绪的工具目录完成回复。MCP 后台发现和新目录的发布独立于该轮次，因此此场景不显示轮次等待提示。

本轮收尾通过 188 项前端单测、36 项 App Server 订阅单测和 47 项中英文 Chromium 集成测试。macOS Electron 的 6 项导航、编辑和分叉用例通过。MCP 重连及后台发现、Git 检查点重跑及结果比较各连续通过 6 次。浏览器与真实 App Server 的 7 项导航、编辑、分叉及版本比较冒烟用例通过。

2026-11-24 在 macOS 验证三种补全入口。`just test-tui-unit` 通过 1,405 项，覆盖分组、命令回填及附加后提交。前端定向测试通过 33 项，覆盖中文分组、按主机筛选、新草稿、撤销和重做。IDE 和 Agents Window Code 的本地命令通过 Electron 冒烟测试，Code 的弹层通过宽窗及窄窗的边界断言。

2026-11-02 在 macOS 验证本轮输入调用链：补全、输入编辑器及命令删除的 3 文件 108 项和完整 composer 323 项通过，包含 en／zh-CN、真实浏览器键盘、只读、焦点、撤销与重做。正常 Desktop 构建通过；Workbench 和 Agents Window 的 host 补全、文件捕获并发送，以及命令补全即时删除的 3 个 Electron＋App Server 场景通过，之前的模型配置与翻译构建阻塞未再复现。Renderer、automation、翻译及触及格式检查通过，记录在 `.build/chat-input-editor-finish/`。此前直接运行本地 VS Code 源码 helper 的 795 组触发词结果相同。随后已通过隔离合成 provider 补上命令和图片鼠标预览的四主题参照，范围见下文；该参照不等同于本地 1.146.0 源码的完整 API／UI 验收。

图片预览的外部打开负责读取系统关联、展示应用并按用户选择拉起。系统默认应用由用户决定和更改，操作系统的关联设置流程不属于 Ash 的验收范围。

2026-11-14，Windows 图片预览通过图标加载、键盘／鼠标选择、勾选同步和重开恢复系统默认项；「照片」和「截图工具」均经 Ash 打开完整的 160×96 合成图片。31 个 Renderer 帧中的图标槽尺寸稳定，未出现通用图标。证据：`.build/ash-playwright-mcp/evidence/windows-image-external-2026-11-14T13-43-22-341Z/report.html`。

2026-11-02 完成现有输入职责迁移后的验证：输入编辑器、完整 composer、附件、host 补全和图片 hover 五个文件共 475 项通过；命令删除的中英文 8 项单独复验通过，合计 483 项。完整运行最初有 5 项命令用例错误地接受了首个 `/new` 候选，改为显式选择目标 `/review` 后该文件 8 项全过，生产逻辑未因测试选择问题放宽。三个 Electron＋App Server 场景通过附件选择／键盘移除、Workbench 与 Sessions Code 图片预览，以及命令补全删除／撤销／重做。Renderer、automation、翻译、样式、格式及 diff 检查通过，证据在 `.build/chat-input-final-ownership/`。下层 Editor hover 在本次迁移中未再修改，此前 10 项 hover 回归与 495 项完整浏览器集成记录仍见 `.build/chat-input-image-hover/`。

本机 VS Code 1.144.0 已通过隔离合成 participant／model provider 完成四主题参照，不需要真实账号：从裸 `/` 与已输入部分命令两种入口接受候选，核对 Backspace、输入焦点、Undo／Redo；同一张 320 × 180 捕获图片通过鼠标预览，预览保留原提示文本。这个对照发现并修正了 Ash 对部分命令补全也执行整词删除的差异。参照运行使用 `defaultChatParticipant` 与 `chatReferenceBinaryData` 测试能力，不发起真实模型请求。图片键盘预览仍由 Ash 本地中英文／四主题用例验证，未把参照中未出现的键盘图片 hover 记为通过。参照版本与本地只读 1.146.0 源码不同，也不代表上表缺失功能或全部上游类型签名兼容。

2026-11-02 在 Windows x64 验证输入编辑器：`chatInputEditor.test.ts`、`chatPasteProviders.test.ts`、`slashCommands.test.ts` 共 86 项通过，含 en／zh-CN × 四主题的真实 Chromium 参数提示、ARIA／帮助、目录更新、文本／焦点／撤销保持与释放；Open Link 的 provider／菜单生命周期和真实编辑器命令另有 2 项补验通过。Renderer、完整 unit 与 automation 类型检查、修改文件格式、CSS 和翻译检查通过。真实 Electron＋App Server 的代码快照粘贴场景通过，键盘命令场景最终通过参数提示换行、参数键入后隐藏及前导空白补全。单测记录为 `.build/desktop/chat-input-verified.log`、`.build/desktop/chat-input-links-verified.log`；两个桌面场景在同一轮最终复验通过，记录为 `.build/desktop/chat-input-smoke-combined.log`。本轮不包含服务端动态输入补全、Chat 行内建议 provider 或上游运行环境验收。

2026-10-30 在 Windows x64 按代码与测试验收语音链路：SpeechService、VoiceClient、听写会话／云端适配器／引导和 Call adapter 共 6 文件 60 项通过，覆盖输入归属、准备／取消、PCM 尾包、停止回执和迟到结果；`just test ash-voice-host --lib --features host` 的 8 项通过，覆盖有符号 PCM、控制帧、设备控制代次、重采样、滤波状态清理、回声参考和增益不削波。重新编译后的最终复验包含于 `.build/todo-code-audit-voice-document-scoped.log`，AudioHost 日志为 `.build/todo-code-audit-audio-host.log`。本轮使用受控账户／音频接口和合成信号，原语音验收待办按代码口径消项；没有新增真实账户、物理采音、主观音质或界面验收。旧麦克风枚举故障仍待定位，完整 Prompt／Agent 格式及缺失 MCP capability 不在本次结论内。

2026-10-20 的内置语音入口验证：macOS 定向单测 324 项／9 文件、分层检查 15 项通过。Chromium 内置 ASR 8 项覆盖中英文 Chat／Cowork 的生产听写服务、本地／云端适配器和原输入，验证 PCM 尾包、停止写回、积压取消及迟到结果隔离；后端识别和物理采音使用受控替身。听写命令 4 项、语音模式 10 项及既有 MCP App 回归 40 项也已通过。Renderer 4445 文件类型检查和触及格式检查通过。对应入口为 `pnpm test:unit --run <file>`、`pnpm test:browser:integration chatTranscript.integration.spec.ts --project=chromium --grep <scenario>` 与 `bun check -p tsconfig.renderer.json --all`；不代替真实账户、物理设备或音质验收，也不表示缺失的 MCP capability 已实现。

下表保留更早实现批次的验证范围，不据此声称当前 HEAD 或完整上游 API 通过：

| 功能／批次             | 记录的通过范围与限制                                                                                                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 输入历史               | 前端 21 项、Chromium 5 项、Rust 存储／权限／路由 3 项、真实 Web／Electron App Server 4 项；详见输入历史文档                                                                                                                             |
| 截图                   | 平台／附件／焦点单测 12 项，浏览器上下文 69 项及最终截图 9 项；真实 Electron 与 App Server 截图 smoke、125% 缩放与三步录制通过；初始化 capability v3／v4 后端回归 24 项                                                                 |
| 隐式附件栏移除         | Chromium en／zh-CN × 四主题 16 项，记录在 `.build/desktop/playwright/editor-browser-Gp8EkJ`                                                                                                                                             |
| AI 开关                | 定向单测 187 项、分层／view 18 项、Chromium 20 项；原完整 unit 编译因任务外 decoder 旧协议引用失败，未计为通过；`.build/chat-settings-*`                                                                                                |
| 进程归因               | macOS exec-server 77 unit＋17 integration、Hooks 17 项；正常 TS runner 最终 9 项及分层 13 项；`.build/ai-agent-env-*`，不代替 Windows／Linux runtime                                                                                    |
| 窗口邀请               | 正常 unit 183 项、分层 13 项、Chromium 7 项和真实 macOS Electron 1 项；`.build/agents-window-invitation-*`，含重载／退出冷却持久化                                                                                                      |
| Markdown／Prompt／媒体 | 原 Markdown／代码块批次 19 unit、11 Chromium、2 Electron；后续独立预览／隐藏生命周期 6 Chromium、23 unit；流式优化另见数据链路审计                                                                                                      |
| 最终 Speech／朗读联动  | Chat 269 项／37 文件、Speech／MainThread／Extensions／Settings／Sessions 265 项／7 文件、agentHost 164 项／14 文件；Transcript／Webview 93 项、Speech／Editor／Terminal 22 项 Chromium；Code／Cowork 开发 HMR 2 项；Node 控制通道 27 项 |

最后一批 Renderer 3846 文件、协议 1477 文件类型检查和触及格式检查通过；CSS 0 错误，仍有原 3 项字体 role 建议。过程中 Logger、Terminal cwd 和 preview fixture 的失败最终由原完整入口恢复，不能把中间失败写成未解决功能。实际音频质量／物理设备、真实账户、完整动态 Speech 注册和上游 VoiceClient 仍未验收。

复测使用原 Chat、Speech、MainThreadSpeech、agentHost 单测，`chatTranscript.integration.spec.ts`／Webview／table 场景，截图和 HMR 对应 smoke；选择范围与命令见[单测 skill](../.agents/skills/unit-tests/SKILL.md)、[浏览器集成 skill](../.agents/skills/integration-tests/SKILL.md)和[smoke skill](../.agents/skills/smoke-tests/SKILL.md)。
