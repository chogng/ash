# 构建组件字体

清单含 `family` 和 `glyphs`。每项指定 `id`、`unicode`（十六进制私用区码点）和 `source`（相对清单的 SVG 路径）。

```sh
python3 .agents/skills/svg-icon-font/scripts/build_font.py path/to/icons.json --out .build/icon-font
```

核对 `index.html` 预览和 `validation.json` 后再替换 WOFF2。

## 截图工具栏

`agentWindow` 为真时，[工具栏](../../../../src/ash/workbench/contrib/screenshotTool/browser/screenshotAnnotation.ts)用 `screenshotIcons` 中的 `Lxicon`。否则用[组件清单](../../../../src/ash/workbench/contrib/screenshotTool/browser/media/icons.json)，可引用 16px 图稿。专属 SVG 放在清单旁。

清单或引用的图稿变更后，重建 `AshSnapshotIcons.woff2` 并放回清单目录。内联字体时保留 `font-src 'self' data:`。

用[组件测试](../../../../src/ash/workbench/contrib/screenshotTool/test/browser/screenshotToolService.test.ts)和[截图冒烟测试](../../../../test/smoke/areas/chat/chat-screenshot.spec.ts)验证 Workbench 和原生截图窗口。

## 修改编译器

改动后运行 `python3 .agents/skills/svg-icon-font/scripts/test_build_font.py`。

- 保留比例和留白，按字体单位展开描边、端点、连接和变换。不支持的效果须在构建时报错。
- 字宽和上升部取 UPM，下降部和行距取 0，左侧边距取 `xMin`。
- 单色继承 `currentColor`，多色用 COLRv1/CPAL 保留调色板和透明度。

### Agent Window 可变字体

- 画布线宽 = 目标线宽 × 20 ÷ 显示尺寸。单色字形用 COLRv1 前景色图层。
- 字重 700 时，普通图标及其动画层、颜色层和光学替代字形的轮廓每侧偏移目标线宽的 10%，常规描边约 1.5px。品牌及其分层跳过有损优化、线宽补偿和字重插值。
- 专用中心线母版在 700 时线宽为原稿的 1.2 倍。用 [build_sidebar_variable.py](../scripts/build_sidebar_variable.py) 核对两端母版的画布、中心、字宽和轮廓对应关系。计算差值前校正各母版的左侧边距。
