# Agent Window 设置

- 从 `src/ash/sessions/contrib/preferences/browser/sessionsPreferences.ts` 的命令、`SessionsPreferences.openSettings`、`SessionsSettingsEditor` 和侧栏分类追踪到注册模型。工作区、文件夹和语言目标沿用 Workbench 设置编辑器入口。两边共用设置树和控件。
- 分类包含多个配置作用域、且操作作用于当前分类时，复用 `SessionsSettingsEditor` 通过 `createEditorToolbar` 挂载的 EditorPart 顶部槽位。左侧呈现作用域标签，右侧呈现刷新等分类操作。搜索、状态、可独立定位的节点和列表留在正文滚动区。
- 分类的稳定根表单通过 `editorToolbar: true` 声明顶部控件。共享表单渲染器负责作用域标签、标题操作和无障碍关联。宿主只在相应分类激活时挂载控件，跨分类搜索和离开设置时卸载。切换作用域沿用设置的 `EditorInput`，选中项和操作由分类模型持有。
- 参照「设置 → 钩子」。验证标签的左右方向键和激活键、刷新后的焦点和选中项、正文滚动时的顶部位置，以及切换分类和进入全局搜索时的显隐。在相同主题与缩放下，用一个职责相近的 Agent Window 控件对照选中态、字号、间距和按钮点击区域。
