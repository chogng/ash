# Agent Window 20px 可变图标

`Ash UI Variable`（`lxicon-variable.woff2`）的 `wght` 为 400～700，默认 400。用 `--ash-icon-font-weight` 调字重。悬停和选中保持线宽，选中可换实心字形。

## 绘制

- 在 `resources/icons/20/` 按 `viewBox="0 0 20 20"` 绘制。禁止缩放 IDE 图稿、偏移画布或使用 `transform`。
- 32px 和 40px 专用图稿分别放在 `resources/icons/32/` 和 `resources/icons/40/`。按对应尺寸绘制，沿用同名 20px 图标的码点。构建时保留原稿线宽。
- 外轮廓一般为 14～16px，加号、关闭等为 12～14px。线宽取 SVG 的 `stroke-width`，通常为 1.25。
- 线框默认用圆头和圆角连接。

## 配置

普通图标自动插值。仅专用中心线母版需登记到 `resources/icons/variable/sidebar/manifest.yaml`。

在 [sessions.json](../../../../resources/icons/font/sessions.json) 中按需配置。

| 用途 | 字段 |
| --- | --- |
| 增删品牌 ID | `fixedBrands` |
| 按 `opsz` 适配其他尺寸 | `opticalSizes` 下的 `strokeWidth` 默认 1.25 CSS px，24px 时为 1.5 CSS px |
| 只给有专用图稿的图标增加尺寸 | `nativeOnly` 为真时，其他图标沿用原本的尺寸选择，`strokeWidth` 用于计算专用图稿的加粗幅度 |
| 按尺寸换稿 | `centerlines` 重绘中心线，`filledPaths` 指定实心轮廓和镂空，`aliases` 复用紧凑字形 |
| 填充路径画出的线框 | `outlinedFills` 标记路径，`sourceWidths` 记录原画布线宽 |
| 校正遮罩内侧描边 | `insetStrokes` |
| 实心改线框 | `outlineShapes` |
| 去掉重复装饰 | `omitShapes` |

图形索引从 0 开始，跳过 `defs`、`mask` 和 `clipPath` 的内容。换稿时清理失效索引。

## 验收

- 检查 400、500、600、700。普通图标逐档加粗，字格和基线不动，轮廓不越界，镂空不闭合。品牌与原稿一致，各档像素相同。
- 在 100% 和 125% 缩放下核对留白、重心和光学线宽。
