---
name: settings-tree
description: 在 Ash Workbench 或 Agent Window 新增、迁移或排查设置项、分类、服务表单和复合区块时使用。核对配置 ID、树节点 ID、命令、渲染和关闭生命周期各自的职责。
---

# Ash 设置树

先从用户实际点击的设置入口追踪到同一宿主的 `openSettings`、分类、节点和控件。对照本地 `../vscode/src/vs/workbench/contrib/preferences/browser/settingsTreeModels.ts` 中配置到节点的构造过程，以及 `settingsTree.ts` 中树委派到控件类型 renderer 的过程。只借鉴职责和可观察行为。

1. **普通配置**通过 Configuration Registry 声明 key、默认值、校验和作用域。分类布局引用 key，设置树为每个配置建一个节点，共享 `SettingsRenderer` 选择控件。选项或写入流程依赖服务时，在共享渲染入口解析绑定，沿用已注册的 key 和标准控件。检查 `settingsLayout.ts`、`preferencesModels.ts` 和 `settingsWidgets.ts`。
2. **服务字段**通过已有服务模型提供数据和操作。用 `registerSettingsSection` 声明宿主和分类，由宿主从同一注册表取用。能独立搜索和操作的字段或记录各用一个稳定的节点 ID，交给 `ManagementFormRenderer` 投影。异步读取的 App Server 只读数据复用 `ManagementSnapshot` 处理刷新及请求失效。节点 ID 用于 `@id:`，配置 key 才参与 `settings.json` 和 `@modified`。
3. **复合区块**通过注册模型提供配置、表单、分组或组件描述，由共享设置树生成节点并决定显隐。能独立搜索的目录记录各提供一个节点。独立交互组件交给 `SettingsSection` 挂载，凭据和草稿由所属服务或组件持有，关闭确认走共享契约。窗口只提供布局、焦点和跨页面操作，无需实例化功能 renderer。
4. **命令**负责寻址，复用 `openSettings({ section })`。设置页内的跨区块跳转通过节点 ID 请求定位，由宿主清理搜索过滤，再由设置树展开和聚焦。碰到重复页面时分别追踪命令目标和节点生成来源。只有真正持久化的普通配置需要配置 schema，补一个命令或配置 ID 不会修复重复渲染。
5. **验证**从真实入口打开分类，经 `@id:` 搜索同一节点，切走后再打开。涉及引用时验证已打开的页面能接收新请求；涉及草稿时验证取消关闭保留输入、确认关闭释放页面。移除旧适配文件之前检查两个宿主、夹具和测试的引用。
