# IDE 设置编辑器

- 从 `workbench/services/preferences/browser/preferencesService.ts` 的 `PreferencesService` 追踪 `SettingsEditorInput`、`workbench/contrib/preferences/browser/settingsEditor.ts` 的 `SettingsEditor`，再检查 `settingsLayout.ts` 与 `settingsTreeModels.ts`。这些路径均相对于 `src/ash/`。
- 用户、工作区、文件夹和语言配置目标由设置编辑器选择并应用到设置树。切换目标时复用已有输入和编辑器视图状态。独立编辑的设置文件沿用现有资源编辑器入口。
- 作用于当前设置编辑器的命令走编辑器标题菜单，并通过活动编辑器上下文限定可见范围。对照 `preferencesActions.ts` 中 UI 与 JSON 的切换命令。分类或服务表单的操作沿用设置树与表单入口。
- 对照本地 `../vscode/src/vs/workbench/contrib/preferences/browser/` 下的 `settingsEditor2.ts`、`settingsTreeModels.ts`、`settingsTree.ts` 和 `preferences.contribution.ts`，核对目标选择、节点构造、控件委派和标题操作的职责。
