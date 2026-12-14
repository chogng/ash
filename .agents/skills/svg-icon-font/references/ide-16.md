# IDE 16px 静态图标

IDE 使用 `Ash UI Icons`（`lxicon.woff2`），字重 400。大号按钮仍用同一字体，紧凑控件可选紧凑字形。

- 在 `resources/icons/16/` 新建图稿，使用 `viewBox="0 0 16 16"`。线宽、比例和留白与相邻图标一致。既有图稿保留原始描边。
- 验收常规 16px 控件及受影响的 12px、18px 控件。确认 IDE 未加载可变字体。

## 复用 16px 图稿的截图工具栏

两个窗口的截图工具栏共用独立字体 `AshSnapshotIcons.woff2`。只改截图图标时，在[组件清单](../../../../src/ash/workbench/contrib/screenshotTool/browser/media/icons.json)中替换 `source`，专属图稿放在组件内。

清单或引用的图稿变更后，按「构建普通 SVG」重建字体，放回清单所在目录。打包内联字体时保留 `font-src 'self' data:`。用[组件测试](../../../../src/ash/workbench/contrib/screenshotTool/test/browser/screenshotToolService.test.ts)和[截图冒烟测试](../../../../test/smoke/areas/chat/chat-screenshot.spec.ts)检查 Workbench 与原生截图窗口。
