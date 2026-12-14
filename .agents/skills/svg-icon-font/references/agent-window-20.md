# Agent Window 20px 可变图标

Agent Window 使用 `Ash UI Variable`（`lxicon-variable.woff2`），包括显示为 16px 的控件。普通图标支持 `wght` 400～700，默认 **400**。

## 绘制

- 在 `resources/icons/20/` 直接绘制，固定 `viewBox="0 0 20 20"`。禁止缩放 IDE 图稿、偏移画布或套用 `transform`。
- 常规外轮廓 14～16px，加号、关闭等简单图形 12～14px。同组统一圆角、端点和间距。线框与实心态保持同一视觉中心。
- 20px 默认线宽取 SVG `stroke-width`，常用 1.25。组件用 `--ash-icon-font-weight` 调字重。悬停和选中保持线宽，选中可换实心字形。
- 品牌 ID 在 `resources/icons/font/sessions.json` 的 `fixedBrands` 中同步增删。标志及分层跳过有损优化、线宽补偿和字重插值。

## 字重与光学尺寸

- 普通图标及其动画层、颜色层和光学替代字形自动插值。700 时轮廓单侧偏移目标线宽的 10%，常规描边约 1.5px。
- 仅专用中心线母版登记到 `resources/icons/variable/sidebar/manifest.yaml`，700 线宽为原稿的 1.2 倍。用 `scripts/build_sidebar_variable.py` 检查两端母版的画布、中心、字宽和轮廓对应关系。计算差值前校正各母版的左侧边距。
- 其他尺寸在 `sessions.json` 的 `opticalSizes` 登记，由 `opsz` 选择。`strokeWidth` 默认 1.25 CSS px，24px 时为 1.5 CSS px。画布线宽 = 目标线宽 × 20 ÷ 显示尺寸。
- `centerlines` 重绘中心线，`filledPaths` 指定实心轮廓和镂空，`aliases` 复用紧凑字形。单色字形使用 COLRv1 前景色图层。

## 特殊轮廓

按可见元素从 0 编号，跳过 `defs`、`mask` 和 `clipPath` 内部。换稿时清理失效索引。

| `sessions.json` 字段 | 用途 |
| --- | --- |
| `outlinedFills`、`sourceWidths` | 标记填充路径形成的线框，按原画布单位记录已确认的线宽 |
| `insetStrokes` | 校正遮罩内侧描边 |
| `outlineShapes` | 将实心形状改为线框 |
| `omitShapes` | 排除重复装饰 |

## 验收

- 逐个检查 400、500、600、700。普通图标逐档加粗，字格和基线不动，轮廓不越界，镂空不闭合。品牌与原稿一致，各档像素相同。
- 在 100% 和 125% 缩放下核对控件的留白、重心和光学线宽。
