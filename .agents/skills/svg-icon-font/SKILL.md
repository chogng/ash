---
name: svg-icon-font
description: 维护 Ash 图标的选用、绘制、注册、清理、WOFF2 构建与验收。适用于 IDE、Agent Window、共享控件和截图工具栏。
---

# Ash 图标

按宿主窗口选用 [IDE 16px](references/ide-16.md) 或 [Agent Window 20px](references/agent-window-20.md)。共享控件分别验收。截图工具栏见 16px 规范。

## 选用与清理

- 优先复用 `Lxicon`。需要独立主题覆盖时用 `registerIcon` 声明语义 ID 和默认图标。组件通过 `appendIcon` 或 `IconLabel` 渲染，业务代码只传 `Icon` 或语义 ID。
- 选择器用 `getWindowLxicons(document)`，动态 ID 用 `getRegisteredIcon` 解析。缺失时用控件默认图标，禁止跨窗口借用字体或回退到 SVG。
- 删除前核对桌面端和浏览器端调用、`$(id)`、外部契约、主题与持久化配置、SVG 清单、别名和动画分层。自动注册、选择器枚举和测试引用不算生产用途。
- 按窗口删除未使用的图稿和专属配置。两边都不用时清理失效注册、别名和测试夹具，保留已分配码点。

## 图稿与渲染

- 文件名用小写 kebab-case，保留原稿许可。同一图标跨窗口共用 ID 和码点。换稿不改映射，新码点只追加。
- 品牌使用仓库原稿或供应商矢量资产，只允许等比换算和平移。保留轮廓、裁剪、配色、透明度和图层标识，禁止重描或简化。
- 保留比例和留白，在字体单位下展开描边、端点、连接和变换。字宽与上升部均为 UPM，下降部和行距为 0，左侧边距取 `xMin`。
- 单色继承 `currentColor`。多色用 COLRv1/CPAL 保留调色板和透明度。不支持的效果须在构建时明确报错。
- 动画分层的 ID、顺序和变换中心跨窗口一致，叠放后还原完整图标。
- 设置 `font-synthesis: none`。点击区域、键盘焦点和无障碍名称由控件提供，装饰字形对读屏隐藏。

## 构建与验收

- 修改产品字体的图稿或配置后运行 `pnpm icons:build`、`pnpm icons:check`、`pnpm test:icons`。禁止手改生成清单、`lxiconsLibrary.ts` 和 WOFF2。打包使用已提交的字体。
- 核对字体码点与图稿、分层清单一致。用成品 WOFF2 检查实际控件和选择器，覆盖深浅色、高对比、选中和禁用状态。只改一个窗口时，另一套图稿和字体保持不变。
- 修改编译脚本后，在技能的 Python 环境运行 `python3 .agents/skills/svg-icon-font/scripts/test_build_font.py`。

## 构建普通 SVG

独立组件字体在隔离 Python 环境中构建，依赖见 `requirements.txt`。清单指定 `family` 和 `glyphs`，每项包含 `id`、`unicode` 和相对清单的 `source`。

```sh
python3 .agents/skills/svg-icon-font/scripts/build_font.py path/to/manifest.json --out .build/icon-font
```

核对 `index.html` 预览和 `validation.json` 后再替换组件字体。
