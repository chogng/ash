---
name: agent-plugin-details
description: 在 Ash 自定义页面接入或修改插件详情模板，按插件贡献展示连接器、技能和工具权限。适用于新增内置 Agent 插件、接入随包技能或排查详情页缺项、同名技能串包和权限控件不一致。
---

# 接入插件详情页

从「自定义 → 插件」沿 `customizePluginsSection.ts` 追到 Workbench 的 `extensionPackageDetails.ts` 和 `ExtensionDetailWidget`。IDE 的 `ExtensionEditor` 和 Agent Window 的 `CustomizeWidget` 共用详情组件和提供者。宿主提供导航、会话范围、帮助和样式。公共组件负责页头、字段顺序、页签、焦点、异步结果和释放。

- 新包优先声明已有能力。新增包内功能时参考 `agentPluginEditor/pluginFeatures.ts`，在功能的贡献入口通过 `extensionFeaturesRegistry.register` 注册。根据当前包和窗口决定是否提供页签、概览控件或信息区块。没有内容时返回 `undefined`。异步读取使用当前详情的生命周期，控件随详情释放。
- 独立资源可以通过 `extensionDetailRegistry.register` 绑定自己的输入类和详情提供者。新增目录分类和独立详情的例子见 `customizeSection.contribution.ts` 测试夹具。
- 需要产品账号的内置插件参考 `githubPlugin.contribution.ts`，通过 `builtInPluginRegistry` 绑定内置 ID、账号提供方和对应市场包。窗口专属的本地连接参考 `docs.contribution.ts`，通过 `registerLocalPluginConnection` 注册连接器能力 ID。提供者校验安装记录和关联的 MCP 能力。标准市场连接器由连接目录装配。

## 选择插件来源

- 内置插件在 `extensions/<name>/package.json` 的 `ashUiTargets` 包含 `agents` 时使用 `ashAgentPlugin`。用 `getBuiltInAgentPlugin` 一次集中校验清单。图标使用已注册的 Ash Icon，简介和工具显示名使用包 NLS。发布日按日历日期显示。
- 本地插件先解析用户选择的版本和摘要，只有生效的包才能贡献本地技能。市场插件用当前安装记录中的技能能力。两者都从当前会话的 `IPromptsService.readSkillManagement` 取技能详情，保留禁用项。
- 只在真实技能目录中匹配完整来源和名称。随包来源对应 `crates/utils/plugins/src/lib.rs` 的 `PluginSkillRoot::source_id`。插件页和独立技能列表共用 `belongsToPlugin`。随包技能只在所属插件内展示，侧栏和「你的技能」保留同名的独立技能。独立技能包不归入插件。

## 套用模板

以 `extensions/github/package.json` 为可运行示例。下例是其中的可选展示字段。

```json
{
  "ashAgentPlugin": {
    "icon": "github",
    "overview": "%overview%",
    "skills": ["github-workflow"]
  }
}
```

1. 概览使用包的本地化简介和安装信息。新增连接器时把账号行为留在对应服务及独立组件中。清单里的公开服务地址只用于展示。
2. 功能由实际能力生成。只有后端提供工具策略时才显示权限。复用 `PluginToolPermissions` 和 Base `SegmentedControl`。清单的 `tools` 提供本地化名称和完整说明，`inputDescriptions` 可按参数名提供插件内通用的本地化解释。只展示 App Server 实际返回的参数。
3. 内置 `skills` 只引用随 Ash 发布的技能名称。新增工作流先核实发布源及实际打包结果，避免复制已有 SKILL.md。各分类通过 `CustomizeSection` 提供资源和动作，`CustomizeItemsModel` 负责共享已安装目录、分页去重和筛选，`CustomizeToolbar` 承载搜索、筛选、排序和添加。插件内技能、发现页和已安装条目共用 `CustomizationListWidget` 的布局、行操作、键盘导航和焦点恢复。宽窗口双列，窄窗口单列。只在同列相邻条目间绘制细分隔线，从标题文字起点延伸至内容区右缘，右侧留白与行首图标的左侧留白一致。悬停正文或操作区时隐藏同列紧邻的上下分隔线，移开后恢复，行距保持不变。用 `getSkillSummary` 取摘要，打开已有的技能详情，保留来源、名称和会话。技能启停与插件开关各自独立。
4. 复用现有标签页、无障碍帮助与主题变量。列表使用 32 px 无外框图标，插件详情保留 48 px 细线框。发现列表省略来源标签和版本号。技能、连接器和插件的正文始终打开详情。「＋」和「→」共用行内 WorkbenchToolBar 的方形点击区和独立悬停底色。按完整包 ID 判断安装状态。可安装的条目用「＋」打开安装确认。已安装、等待移除和仅可查看的条目用「→」打开详情，与正文共用一个 Tab 停靠点。整行悬停底色覆盖操作区。市场图标通过 `IExtensionManagementService.getPackageIcon` 按完整来源 ID 和版本读取，列表和详情共享同一份已验证的图片。通过 `setRegistryIcon` 显示，深色主题将近黑单色图标显示为白色，彩色图标保留原色。缺图或读取失败时保留默认图标。内置插件沿用注册的 Ash Icon。图标分段按钮保持正方形，权限页标题和行末箭头用 12 px 紧凑图标。悬停背景与列表边缘对齐。
5. 工具行收起时说明单行省略，展开时在原位显示全文。首次展开通过 `IExtensionManagementService.getToolDetails` 读取工具定义，按原始输入 Schema 展示类型和必填标记。原始 Schema 可独立展开。切换权限不改变工具行的展开状态。

## 验证

内置插件清单随开发包发布。修改清单后运行 `pnpm prepare:backend` 和 `pnpm build`，再启动新的 Ash 测试实例。只重建渲染器可能仍会读到旧清单。

- 检查三类资源的安装确认、取消和失败重试。确认安装成功后「＋」换成「→」，键盘焦点回到原条目。
- 对同名异源、禁用、缺失、插件切换和目录刷新做定向检查。无技能时确认没有空的技能页签。
- 在 Ash 自身验证中文界面，键盘打开技能并查看指令。检查工具行和原始 Schema 的展开收起、单项与批量设置、重启恢复和只读状态。可从 `test/smoke/areas/sessions/sessions-customize.spec.ts` 的内置插件用例开始。
