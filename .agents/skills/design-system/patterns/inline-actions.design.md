---
title: "行内操作的悬停层次"
kind: "pattern"
---

# 行内操作的悬停层次

当整行或整张卡片能打开详情，行内按钮又能直接完成另一项操作时，用两层底色标明点击目标。例如，在插件列表中点击行主体查看详情，点击加号安装插件。指针移向加号时，整行继续高亮，只有加号所在的区域加深。

## 两层底色

浅色和深色主题默认以主题前景色绘制半透明底色。下表中的百分比是每一层自己的不透明度。

| 指针位置或操作 | 行主体 | 行内按钮 |
| --- | --- | --- |
| 离开整行 | 透明 | 透明 |
| 悬停在行主体 | 4% | 5% |
| 悬停在按钮 | 保持 4% | 8% |
| 按下按钮 | 保持 4% | 12% |
| 按下行主体 | 12% | 5% |

按钮绘制在行底色上。按钮从 5% 切换到 8% 时，8% 替换 5%，行底色仍然可见。按下反馈只加深当前目标。移回行主体后，按钮恢复到 5%。标题、描述和图标保持原色，行高和点击区域保持不变。

[主题注册表](../../../../src/ash/platform/theme/common/colors/componentColors.ts)用 `actionRow.hoverBackground` 控制整行，`actionRow.actionBackground` 和 `actionRow.actionHoverBackground` 控制按钮的两档悬停反馈。两种点击目标共用 `actionRow.pressedBackground`。高对比度主题使用实色和可见边界，键盘焦点环独立显示。

## 组件接入

- 在共同容器上使用 `ash-action-row`。将铺满行的 quiet 按钮和覆盖在行尾的[工具栏](../../../../src/ash/base/browser/ui/toolbar/toolbar.ts)作为容器的两个直接子元素，避免嵌套按钮。宿主负责几何布局和文字避让，[共享样式](../../../../src/ash/base/browser/ui/toolbar/toolbar.css)负责悬停与按下反馈。
- 行内独立操作使用 `presentation: 'inline-action'`。直接提供动作时用 `WorkbenchToolBar`，从菜单注册表获取动作时用 `MenuWorkbenchToolBar`。两者共用这套外观。
- 每个独立操作提供可访问名称和键盘入口。禁用时停止显示该按钮的交互反馈。操作替换了当前按钮时，将焦点还给同一条目中的可用目标。
- [Customize 列表](../../../../src/ash/workbench/contrib/extensions/browser/customizationListWidget.ts)的安装加号使用此变体。重复打开详情的箭头保留普通工具栏外观，已有强调色的更新按钮保留自身外观。普通独立按钮、只展示内容的卡片和具有持续选中状态的导航行沿用各自的交互规则。
