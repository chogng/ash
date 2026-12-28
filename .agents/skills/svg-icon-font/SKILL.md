---
name: svg-icon-font
description: 选用、注册、绘制、精修或删除 Ash 图标，构建 WOFF2 字体并在实际控件中验收字形。
---

# Ash 图标

按入口语义优先复用已注册的 `Lxicon`。需让主题单独覆盖图标时，用 `registerIcon` 注册语义 ID 和默认图标。

- 业务代码传 `Icon` 或语义 ID。控件用 `appendIcon` 或 `IconLabel` 渲染，保持 `font-synthesis: none`。
- 选择器用 `getWindowLxicons(document)`。动态 ID 用 `getRegisteredIcon(id, document) ?? defaultIcon`，禁止跨窗口借用字体或回退到 SVG。
- 控件提供点击区域、键盘焦点和无障碍名称。装饰字形对读屏隐藏。

## 图稿

Choose the window first. The [IDE artwork](../../../resources/icons/ide/) and [Agent Window artwork](../../../resources/icons/agent-window/) directories define icon IDs. Give each SVG a unique kebab-case filename directly in its window directory. Each basename generates its own `Lxicon` name and codepoint. Controls select drawings by name.

For Agent Window icons with multiple drawings, use `-micro` at 8px, `-compact` at 12px, the base name at 16px, `-large` at 20px, and `-32` or `-40` at those sizes. Keep single drawings under their original names.

[IDE](references/ide.md) 用 16px 静态字体，只有[截图工具栏](references/font-build.md#截图工具栏)用独立字体。Agent Window 的截图工具栏和其他控件都用 20px 可变字体。新增和重绘 Agent Window 图标时，遵循 [20px 图标设计语言](references/agent-window.md#design-language)。

- Preserve licenses. Matching IDs across windows share codepoints. The build appends codepoints and reserves existing mappings when artwork changes or disappears.
- 品牌用仓库原稿或供应商矢量图，仅允许等比缩放和平移。保留轮廓、裁剪、配色、透明度和图层 ID。
- 动画层的 ID、顺序和变换中心跨窗口一致，叠放后还原完整图标。

### 精修标准

- 根据形状和细节密度调整比例与留白，做到视觉居中、整组轻重均衡。
- 同组统一线宽、端点、圆角和间距。线框与实心态的外轮廓和重心保持一致。
- 保留辨识特征，删去小尺寸下看不清的装饰。线条交接处不积黑，内部留白清晰。

## 删除

1. 查桌面端和浏览器端调用、`$(id)`、外部契约、主题、持久化配置、SVG 清单、别名和动画层。自动注册、选择器枚举和测试引用不算生产用途。
2. 按窗口删除闲置图稿和专属配置。两边都不用时再清理注册、别名和测试夹具。

## 构建产品字体

图稿或配置变更后运行 `pnpm icons:build && pnpm icons:check && pnpm test:icons`。打包用已提交的字体，禁止手改生成清单、`lxiconsLibrary.ts` 和 WOFF2。

- 对照图稿和分层清单核对码点。只改一个窗口时，另一套图稿和字体保持不变。
- 在实际控件和图标选择器中核对成品字体、字形和显示尺寸。按精修标准与相邻图标对照，检查与文字的对齐及选中前后有无偏移。
- 覆盖浅色、深色、高对比主题及选中、禁用状态。共享控件在两窗口分别验收。

## 构建普通 SVG

在独立 Python 环境安装[依赖](requirements.txt)。[组件字体构建与编译器测试](references/font-build.md)共用此环境。
