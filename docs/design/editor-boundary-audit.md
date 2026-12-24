# Stanza 编辑能力边界审计（M0）

2026-10-18，对当前工作区（包括暂停中的未提交段落改动）做静态职责与调用链审计。本报告摘录迁移前的文本内核和代码编辑调查，保留原编号；这些编号不再作为当前实施阶段。当前设计见[编辑器设计与演进](editor-roadmap.md)，未完成工作见[根 TODO](../../TODO.md)。静态调查不包含运行时验收或性能结论。

## 审计范围与证据口径

清点 `src/ash/editor` 下全部生产 `.ts`／`.css` 文件，排除任意 `test` 目录，共 **649 个**：`common` 230、`browser` 184、`contrib` 202、`standalone` 28、根入口 5。`contrib` 涉及 62 个直接子项，完整列在后文。数字用于检查清单覆盖，不是代码质量、迁移比例或运行时包大小。

对模型、事务、Schema、投影、输入、视图、注册、扩展装载、资源模型、工作副本、协作、Sessions／IDE 入口及测试调用方检查关键实现；其余按目录与静态依赖归组。本审计不是对 649 个文件的逐方法行为验收。静态引用包括类型引用，不能据此判定构建产物是否实际包含某个模块；M5 仍须检查实际加载集合。

## 产品宿主与依赖方向

| 所有者               | 目标职责                                                                                       | 不承担的职责                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Stanza 通用文本内核  | 唯一文本、稳定位置、原子提交、版本／历史、基础选区与平台输入、基础文本几何、通用数据映射及释放 | 语言算法、富文档 Schema、段落／表格规则、Word 布局、Sessions 工作流 |
| 客户端 Code 编辑功能 | 语言与代码交互、代码视图附加能力；内部 contrib 按行为内聚                                      | 新建另一份正文、接管宿主工作副本或会话状态                          |

依赖遵守 [Sessions 分层](../../src/ash/sessions/LAYERS.md)：`sessions → workbench → editor → platform/base`；编辑能力包依赖公开契约，内核不导入包实现。Workbench 不反向导入 Sessions，Sessions 服务不导入其产品 contrib。现有 Workbench 服务若含格式语义，拆出语义后复用原 owner，不在 Sessions 复制同名服务。

## M0 迁移前装配链

| 链路               | 当前事实与证据                                                                                                                                                                                                                                                        | 审计结论                                                                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Sessions 服务      | [browser/workbench.ts](../../src/ash/sessions/browser/workbench.ts) 注册 `IModelService`、`ICodeEditorService`、`IWorkingCopyService`、`IDocumentEditorTextModelService`、`AppServerExtensionService`、`IEditorService` 等                                            | 模型、工作副本、编辑器及扩展目录已有复用点；语言相关装配仍须按使用者拆分，不能整体删除。       |
| 编辑器默认 bundle  | [editor.code.all.ts](../../src/ash/editor/editor.code.all.ts) 继续导入 [editor.all.ts](../../src/ash/editor/editor.all.ts)，后者同时注册 Code 功能与 `documentEditor.contribution`；`editor.main` 又装配完整 bundle                                                   | 当前无已经验收的纯文本独立装载闭包；更名 bundle 不会解除耦合。                                 |
| customEditors 装载 | [appServerExtensionService.ts](../../src/ash/workbench/services/extensions/browser/appServerExtensionService.ts) 仅为 `builtIn` 包查找 `getBuiltinEditorPaneFactory`，没有 factory 时跳过；[editor.ts](../../src/ash/workbench/browser/editor.ts) 保存静态 factory 表 | 现有路径不能直接承诺任意外部包注入 Renderer 视图，也不能把缺少实现静默跳过作为新能力失败策略。 |

## 混合职责、目标归属与退出条件

下表编号用于后续迁移追踪。阶段沿路线图 M1–M5；同一行中的共享机制和业务实现须分别处理，不能整目录搬走。

| 编号／现有位置                                                                                                                                  | 现有混合职责                                                                                                         | 目标归属                                                                                                                       | 顺序与旧入口退出条件                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| A14 `workbench/services/documentEditor/*`、`textmodelResolver/common/textModelResourceService.ts`                                               | 资源去重引用、dirty／save／backup／conflict 正确集中；输入和工作副本又直接耦合 DocumentSchema／默认 parse／serialize | 原服务继续拥有资源、引用和工作副本；包提供领域 codec／创建／附加数据契约                                                       | M1 定义服务接入，M2 验证同 URI 多视图只一份工作副本，M3 去默认 Schema。迁移不能丢 Save As、恢复、外部修订冲突与协作保存基线。 |
| A17 `common/{languages,tokens}`、`model/{tokens,bracketPairsTextModelPart,guidesTextModelPart,languageRequestCoordinator,languageResultStore}*` | Code 算法／缓存和通用模型／视图服务直接相连                                                                          | 客户端 Code 模型分析与语言服务适配；通用身份／版本／取消契约可复用                                                             | M2 验证客户端 Code 行为，M4 核对分词、语义 token、诊断、括号与 guides 的实际 owner，不迁入可执行扩展包。                      |
| A19 `browser/{view,viewParts,gpu}`、`common/{viewLayout,viewModel,config}`、`widget/codeEditor`                                                 | 基础行视图／几何与 Minimap、margin、代码装饰、语言设置、Code Widget 装配交织                                         | 基础文本呈现／输入机制留内核；Code 视图贡献归 Code；配置按消费者拆分                                                           | M1 核对基础文本必需项，M4 迁附加视图，M5 验证无 Code 环境；不为达成目录隔离重写第二份基础渲染器。                             |
| A20 `common/diff`、`widget/{diffEditor,multiDiffEditor}`、`widget/markdownRenderer`、contrib UI 工具                                            | 可选比较算法／视图和宿主工厂、代码片段渲染、通用交互混合                                                             | 可选比较／文本模块；Code 及 Sessions Changes 按需消费；宿主工厂归适配层                                                        | M4／M5 拆依赖，不要求纯文本内核装载 Diff。保留现有 Changes、只读比较和 Markdown 代码块消费者，不将 Word 修订等同于文本 Diff。 |
| A21 `standalone/*`、`common/services/*`、`browser/services/*`                                                                                   | 独立宿主、模型服务、worker、语言／marker／格式化／默认粘贴 provider 统一装配                                         | Standalone 是单独宿主适配；模型引用／通用 Worker 端口可共享；通用 Code／formatter 交互归客户端，语言专属 Provider 可来自扩展包 | M1 契约与调用清单，M4 拆服务，M5 收敛公开入口。Standalone 当前直接引用 contrib，不能当成纯内核已存在的证据。                  |

## 全量目录覆盖

### 非 contrib 模块

| 清点范围                                                 | 文件数    | 已审计的归属分界                                                                                                                |
| -------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 根入口                                                   | 5         | A01；`editor.worker.start.ts` 的通用端口／资源生命周期可保留，语言 bootstrap 随 Code。                                          |
| `common/core`                                            | 38        | 坐标、文本编辑／映射、分段等留内核；document selection／position 的结构解释按 A04／A05 迁；主题值等工具不因此自动成为启动依赖。 |
| `common/model`                                           | 55        | piece tree、文本编辑／历史／搜索／跟踪范围按通用机制保留；Schema／结构与语言分支分别按 A02–A05、A11、A17 迁。                   |
| `common/commands`                                        | 6         | replace／trim 等文本原语可留；shift／surround 中语言策略归 Code；两类 document 命令按 A06 迁。                                  |
| `common/cursor`                                          | 12        | A18，通用移动、组合输入、替换与语言编辑策略分离。                                                                               |
| `common/config`、`common/viewLayout`、`common/viewModel` | 7／7／15  | A19，文本几何／测量可留；语言 token、guides、Code 装饰及专有配置按消费者拆。                                                    |
| `common/languages`、`common/tokens`                      | 19／6     | A17，Code；可复用中立结果映射机制不能携带语言算法。                                                                             |
| `common/diff`                                            | 9         | A20，可选比较模块，非基础启动要求。                                                                                             |
| `common/services`                                        | 30        | A15／A17／A21，模型服务、worker／同步端口和语言、markers、Tree-sitter、collaboration 分开判归属。                               |
| `common` 根文件、`common/standalone`                     | 25／1     | 模型／事件／输入公共类型与语言注册、token、bracket／guide 契约混合，按 A02／A17–A21 分；公开枚举兼容面按真实消费者保留。        |
| `browser/controller`、`browser/config`                   | 22／7     | A18／A19，输入事件与策略分离；字体测量等机制不随语言能力搬走。                                                                  |
| `browser/view`、`browser/viewParts`、`browser/gpu`       | 8／52／25 | A19，基础文本几何与 Code 可选视图分离；Canvas／GPU 是实现手段，不按技术名判业务归属。                                           |
| `browser/widget`                                         | 51        | A08／A09／A19／A20，富文档、Code、Diff／multiDiff、Markdown 代码块分别有 owner。                                                |
| `browser/services`、`browser` 根文件                     | 10／9     | A07／A18／A21，Editor 注册／生命周期、语言／marker／worker 服务及 Code 命令装配分离。                                           |
| `standalone/browser`、`standalone/common`                | 22／6     | A21，独立宿主、颜色／主题机制与语言 Monarch／token 检查、quick access、provider 装配分离。                                      |

以上覆盖 447 个非 contrib 文件，和下面 202 个 contrib 文件合计 649。目录归组中的“分离”是有明确 owner 的迁移工作，不表示可以不核对该组剩余方法就直接整目录移动。

### 代码编辑相关 contrib 子项

括号为生产 `.ts`／`.css` 文件数。这里的“可选文本”是按实际消费者装配的模块，不是新的默认内核；“Code UI 支撑”也不因能被复用而自动成为基础入口依赖。

| 现有子项                                                                                                                                 | 目标 owner／拆分要求                                                                  | 阶段   |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------ |
| `languageAnalysis` (1)、`tokenization` (2)、`bracketMatching` (4)、`wordHighlighter` (4)                                                 | Code 分析／token／括号／符号高亮                                                      | M2／M4 |
| `suggest` (5)、`inlineCompletions` (5)、`parameterHints` (5)、`inlayHints` (2)、`codelens` (5)                                           | Code 对应交互；Provider 与结果取消／版本一起迁                                        | M4     |
| `gotoSymbol` (11)、`documentSymbols` (2)、`gotoError` (2)、`rename` (3)、`codeAction` (10)                                               | Code 符号／诊断／重命名／代码操作；资源编辑路由由宿主适配                             | M4     |
| `comment` (3)、`indentation` (3)、`format` (3)、`snippet` (4)、`folding` (9)、`stickyScroll` (8)、`sectionHeaders` (3)                   | Code；宿主 snippets／format provider 接线不能反向留进内核                             | M4     |
| `find` (12)、`multicursor` (2)、`anchorSelect` (2)、`caretOperations` (3)、`cursorUndo` (1)、`lineSelection` (1)、`linesOperations` (4)  | 可选文本交互；通用编辑原语保留，行操作中的代码策略归 Code，不能直接套用结构文档坐标   | M4     |
| `clipboard` (1)、`insertFinalNewLine` (2)、`unicodeHighlighter` (4)、`unusualLineTerminators` (4)、`longLinesHelper` (1)、`wordWrap` (1) | 可选文本交互／保存策略；平台 clipboard 机制留原 owner，结构内容与 Code 策略按消费者拆 | M4     |
| `contextmenu` (1)、`fontZoom` (1)、`middleScroll` (3)、`placeholderText` (3)、`readOnlyMessage` (1)、`toggleTabFocusMode` (1)            | 可选文本 UI；保留底层输入／焦点机制，产品文案与菜单适配归宿主                         | M4     |
| `quickAccess` (3)                                                                                                                        | 行定位可选文本；符号／编辑器命令导航依能力与宿主装配                                  | M4     |
| `peekView` (2)、`zoneWidget` (2)、`message` (2)、`inlineProgress` (2)、`editorState` (2)、`textEditorCapabilities.ts` (1)                | Code UI 支撑／实例能力辅助，按调用者复用；不是必须独立安装的包                        | M4–M5  |
| `diffEditorBreadcrumbs` (1)                                                                                                              | 可选 Diff 与宿主导航适配                                                              | M4     |

`formatting` 是富文档格式控件，`format` 是 Code formatter 交互，不能因为名字相似合并。两个直接文件项也计入 62 项，避免只清点目录而漏掉全局文档注册和能力辅助。

当前还存在以下非 contrib → contrib 的直接引用：富文档 Widget → collaboration controller；Standalone services → format／dropOrPasteInto；Standalone quick access → documentSymbols 和 quickAccess（后者为类型引用）。M3／M4 须更新真实调用者，M5 才能去掉例外。只禁止新增反向 import 无法消除当前闭包。

## 目标 contrib 拆分与注释要求

以下是逻辑职责，不是本轮要创建的空目录／API，也不要求每项独立安装。实际目录以 M2 调用链与构建、打包约束落定。

| 贡献 owner                 | 内聚范围                                                             | 关键注释必须解释                                                   |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 通用扩展桥与 Sessions 消费 | 共享宿主投影能力与绑定 Pane；Sessions 消费入口、布局、恢复与会话关联 | 包注册不归 Sessions；视图与会话寿命、切换布局和关闭文档的区别      |
| Code 功能 contrib          | 上表逐项完整交互，含 Provider 适配、命令、视图和资源                 | 请求身份／模型版本、语言 Provider 代次、取消、旧结果拒绝及实例释放 |
| 可选文本／Diff 模块        | 有真实消费者的查找、多光标、比较等                                   | 能力选择与挂载、共享状态和实例状态、结构文档是否支持该坐标体系     |

把注册／释放、格式 codec 或输入语义拆到不同文件时，注释应指向唯一 owner，解释调用顺序和失败边界；不能让读者靠追踪多个全局副作用猜出装配。包的停用、升级或加载失败不允许留下旧命令／NodeView／请求写回新模型。脏文档不能靠自动关闭或强制降级来满足停用；M1 必须明确保留实例、拒绝停用或受控重载等具体生命周期策略，M2 再验收选定策略。
