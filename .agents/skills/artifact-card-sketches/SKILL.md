---
name: artifact-card-sketches
description: 为 Ash Artifacts 首页的「创建新作品」卡片设计中心图标和手绘彩铅底纹。新增作品类型、扩展 chatCreationKinds、重绘 NewArtifactWidget 的图标或调整背景图案时使用。已有作品封面、编辑器画布和通用图标不在此范围。
---

# Artifacts 新建卡片的图标与底纹

第一眼认出图标，第二眼在底纹里看见创作的痕迹。把新卡放回整组比较，保留相近的笔触重量和留白，让每种作品有自己的轮廓。

![新建作品卡片的构图参考，右下角为音频试画](references/creation-cards.png)

右下角的「音频」是试画示例。实际入口以当前代码为准。构图以横向色块为准，标准尺寸为 120 × 84 CSS 像素，宽高比 10∶7，水平间距 8 像素。标签在色块下方，单独计算高度。

## 先画中心图标

选一个能代表作品的物件，用干净的单色轮廓画出最有辨识度的部分。把标签和底纹遮住，检查轮廓能否独立传达含义。底纹再补上创作动作。比如白板中央是斜放的铅笔和一小段落笔线，背后是随手画出的回环箭头。

- 在 `viewBox="0 0 40 40"` 上按实际显示尺寸绘制，以 (20, 20) 为视觉中心。含描边的长边通常占 33–37 个单位。横向的投影幕可以更宽，竖向的纸张可以更窄。保留形状自然的宽高比，按整组的视觉重量调整留白。
- 用 `fill="none"`、`stroke="currentColor"`、圆头和圆角连接。疏朗轮廓从 2.65 开始，内部分隔多时略减线宽，避免交点积墨。矩形外框的圆角半径约 5。只在有辨识作用的细节上用实心色块，如调色盘的三点颜料。颗粒、抖动和低透明度都留给底纹。
- 对照下面的原稿选最接近的结构。缩到卡片实际尺寸看一排，优先精简内线、拉开空隙，再调整描边。保持字体常规字重，避免用阴影、描边叠加或放大小号工具栏图标补粗。

| 参考原稿 | 线宽 | 保留的特征 |
| --- | --- | --- |
| [文档](../../../src/ash/sessions/contrib/artifact/browser/media/creation/docs.svg)、[幻灯片](../../../src/ash/sessions/contrib/artifact/browser/media/creation/slides.svg) | 2.65 | 圆弧折页，投影幕顶杆与两条支腿 |
| [设计](../../../src/ash/sessions/contrib/artifact/browser/media/creation/design.svg)、[动效](../../../src/ash/sessions/contrib/artifact/browser/media/creation/motion.svg) | 2.65 | 调色盘内凹与三颗实心点，圆角播放键与三条速度线 |
| [白板](../../../src/ash/sessions/contrib/artifact/browser/media/creation/whiteboard.svg)、[数据](../../../src/ash/sessions/contrib/artifact/browser/media/creation/data.svg) | 2.5 | 笔尖旁的短线，圆柱的椭圆顶面和一条分层弧线 |
| [电子表格](../../../src/ash/sessions/contrib/artifact/browser/media/creation/sheet.svg) | 2.45 | 窄首列、三行和圆角外框 |

## 从创作过程选底纹

1. 想象用户刚在空白画布上完成了一次操作。留下了什么？文档留下连写的笔迹，幻灯片留下错开的页面，设计留下带控制点的选框。前景已经有调色盘，背景再放一个大调色盘会让两层争夺注意力。
2. 看相邻卡片，挑出最容易混淆的一张，换一种线条组织方式。例如表格用纵横相交的线，数据用起伏的折线与参差的柱子。即使去掉颜色，两者也能分开。
3. 画一个主要轮廓，必要时补少量短笔。把转折、交点和密集细节放到图标两侧，中心可以有轻线穿过。让长线从边缘进出，或让轮廓贴近圆角。用略有偏斜的边、变化的间距和不完全对称的曲线表现手势，颗粒交给共享滤镜。

## 接入现有卡片

从 [chatCreationKinds](../../../src/ash/workbench/services/sessions/common/session.ts) 取实际类型键。核对 [NewArtifactWidget](../../../src/ash/sessions/contrib/artifact/browser/newArtifactWidget.ts) 的插图节点，按钮上是 `data-creation-kind`，插图上是 `data-artifact-kind`。

### 中心图标

将 `<类型键>.svg` 放在 [icons.json](../../../src/ash/sessions/contrib/artifact/browser/media/creation/icons.json) 旁边。新增时在清单末尾追加同名 `id`、下一个可用码点和源文件名。重绘时保留原有映射。按 [svg-icon-font](../svg-icon-font/SKILL.md#构建普通-svg) 准备构建环境，在仓库根目录重建卡片专用字体。

```sh
assets=src/ash/sessions/contrib/artifact/browser/media/creation
python3 .agents/skills/svg-icon-font/scripts/build_font.py "$assets/icons.json" --out .build/artifact-creation-icons &&
  cp .build/artifact-creation-icons/AshArtifactCreation.woff2 "$assets/"
```

`NewArtifactWidget` 从清单注册 `artifact-create-<类型键>`，用 Ash 的 `appendIcon` 渲染。图标继承卡片主题色。只有中心图标变化时，保留现有底纹、共享图标字体和已有作品封面。

### 彩铅底纹

- 在 [newArtifactSketches.svg](../../../src/ash/sessions/contrib/artifact/browser/newArtifactSketches.svg) 的 `pencil` 滤镜组内为新类型画一条带唯一 `id` 的 `path`。用多个 `M` 表达断开的笔画。文件用 `path:not(:target)` 隐藏其他路径，直接打开不带片段的 SVG 会是空白。沿用现有圆头描边和纸张颗粒。SVG 的 104 × 88 坐标系会铺满横向色块，图标中心在 (52, 44)。按最终显示比例检查线条疏密。
- 在 [newArtifactWidget.css](../../../src/ash/sessions/contrib/artifact/browser/newArtifactWidget.css) 给插图的 `::before` 指向同名片段。复用现有 `currentColor`、透明度、圆角和层叠顺序。底纹过重时先减笔、移动交点或拉开间距，避免为了单张卡片改整组滤镜或透明度。

### 试画一个音频入口

先画麦克风。圆角拾音头、U 形支架和短底座就足够了。再把声波的两个波峰分置左右，中间留出停顿给麦克风。用断开的竖笔，和「文档」的连续曲线区分开。下方依次是独立图标、底纹路径和底纹选择器。

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
  <rect x="13" y="3.75" width="14" height="20.5" rx="7"/>
  <path d="M7 17.25a13 13 0 0 0 26 0M20 30.25v6M14 36.25h12"/>
</svg>
```

```svg
<path id="audio" d="M-2 38 L-1 51 M7 31 L8 58 M17 12 Q15 40 18 75 M26 24 L27 63 M35 36 L36 51 M68 39 L69 49 M77 26 Q76 43 78 60 M86 17 L88 72 M96 31 L97 56 M105 38 L106 49"/>
```

```css
.ash-new-artifact-illustration[data-artifact-kind="audio"]::before {
	mask-image: url("./newArtifactSketches.svg#audio");
}
```

若同时新增产品入口，在 [artifactKindPresentation.ts](../../../src/ash/sessions/contrib/artifact/browser/artifactKindPresentation.ts) 核对名称、已有作品封面和聊天输入框所用的小图标，在 [artifactKindPresentation.css](../../../src/ash/sessions/contrib/artifact/browser/artifactKindPresentation.css) 核对共享主题色。

## 在 Ash 里验收

- 逐项核对类型键、字形 ID、插图选择器、URL 片段和路径 ID。运行 [浏览器测试](../../../src/ash/sessions/test/browser/sessionsLayout.test.ts) 中的 `Artifacts ownership uses`，确认专用字体加载。看构建后的实际截图，确认每张卡都有独立的图标和笔迹。仅检查 `mask-image` 的计算值无法发现空白片段。
- 在浅色和深色主题下按实际尺寸看整组。第一眼若看到底纹，先检查图标大小和中心留白。字体图标的 `--ash-icon-font-size` 优先于 `--ash-lxiconFontSize`。高对比度主题与系统强制颜色下应隐藏底纹。
- 在实际窗口移开指针，直接测量 `.ash-new-artifact-illustration` 的宽高与相邻色块的间距。外层按钮的宽度包含边框和内边距，通用按钮样式可能把色块挤成方形。空间不足时优先换行，检查最后一张仍保持横向比例、标签完整且页面无横向溢出。
- 检查悬停、减少动态效果和键盘焦点，确认图标和底纹都不截获点击或进入可访问名称。有定稿时逐个对比中心 40 × 40 区域，注意折角、开口、实心点和视觉重心。
- 增加类型时查找 [组件测试](../../../src/ash/sessions/test/browser/artifactEditorWidget.test.ts) 和 [桌面测试](../../../test/smoke/areas/sessions/sessions-navigation.spec.ts) 中固定的数量、顺序与名称。按实际创建流程验证新入口。交付时附上整组截图，说明图案取自哪个创作动作。
