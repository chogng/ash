---
name: svg-icon-font
description: 选用、注册、绘制或删除 Ash 图标，构建和验证 WOFF2 字体。
---

# Ash 图标

优先复用 `Lxicon`。需让主题单独覆盖图标时，用 `registerIcon` 注册语义 ID 和默认图标。

- 业务代码传 `Icon` 或语义 ID。控件用 `appendIcon` 或 `IconLabel` 渲染，保持 `font-synthesis: none`。
- 选择器用 `getWindowLxicons(document)`。动态 ID 用 `getRegisteredIcon(id, document) ?? defaultIcon`，禁止跨窗口借用字体或回退到 SVG。
- 控件提供点击区域、键盘焦点和无障碍名称。装饰字形对读屏隐藏。

## 图稿

[IDE](references/ide-16.md) 用 16px 静态字体，只有[截图工具栏](references/font-build.md#截图工具栏)用独立字体。[Agent Window](references/agent-window-20.md) 的截图工具栏和其他控件都用 20px 可变字体。

- SVG 文件名用小写 kebab-case，保留许可。两窗口共用 ID 和码点。构建时自动追加码点，换稿和删除保留映射。
- 品牌用仓库原稿或供应商矢量图，仅允许等比缩放和平移。保留轮廓、裁剪、配色、透明度和图层 ID。
- 动画层的 ID、顺序和变换中心跨窗口一致，叠放后还原完整图标。

## 删除

1. 查桌面端和浏览器端调用、`$(id)`、外部契约、主题、持久化配置、SVG 清单、别名和动画层。自动注册、选择器枚举和测试引用不算生产用途。
2. 按窗口删除闲置图稿和专属配置。两边都不用时再清理注册、别名和测试夹具。

## 构建产品字体

图稿或配置变更后运行 `pnpm icons:build && pnpm icons:check && pnpm test:icons`。打包用已提交的字体，禁止手改生成清单、`lxiconsLibrary.ts` 和 WOFF2。

- 对照图稿和分层清单核对码点。只改一个窗口时，另一套图稿和字体保持不变。
- 用成品字体检查控件和选择器，覆盖浅色、深色、高对比主题及选中、禁用状态。共享控件在两窗口分别验收。

## 构建普通 SVG

在独立 Python 环境安装[依赖](requirements.txt)。[组件字体构建与编译器测试](references/font-build.md)共用此环境。
