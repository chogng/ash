# Agent Window 的 18px 独立图稿

[18/](18/) 中有 14 个图标使用 Agent Window 专用图稿。其余 365 个与 [16/](16/) 中的同名 SVG 共用相同的绘图内容。

## 18 × 18 画布（12 个）

- [`add`](18/add.svg)
- [`check`](18/check.svg)
- [`chevron-down`](18/chevron-down.svg)
- [`close`](18/close.svg)
- [`diff-changes`](18/diff-changes.svg)
- [`ellipsis`](18/ellipsis.svg)
- [`menu`](18/menu.svg)
- [`mic`](18/mic.svg)
- [`search`](18/search.svg)
- [`terminal`](18/terminal.svg)
- [`verified-filled`](18/verified-filled.svg)
- [`voice-mode`](18/voice-mode.svg)

## 24 × 24 画布（2 个）

这两个新建会话图标使用 24 × 24 坐标系，在 Agent Window 中按 18px 显示。专用图稿见提交 `fac048bdd8`。

- [`new-session-filled`](18/new-session-filled.svg)
- [`new-session`](18/new-session.svg)

## 如何复核

对比两份同名 SVG 时，忽略根元素的 `width` 和 `height`，保留 `viewBox`，再检查路径、几何形状和描边。仅将宽高设为 18px 不算独立绘制。
