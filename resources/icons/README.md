# Agent Window 图标原稿

[20/](20/) 和 [16/](16/) 分别存放 Agent Window 与独立 IDE 的 SVG。两份原稿使用相同的语义 ID，独立维护。

Agent Window 使用 [窗口图标规范](../../src/ash/sessions/STYLE.md#图标与点击区域)。新图标优先在 20 × 20 坐标系中绘制。已有图稿可保留内部坐标，通过 `viewBox` 明确画布留白。例如 `viewBox="-1 -1 18 18"` 让原有 16 单位图稿四周各多留一个单位。

[字体配置](font/sessions.json) 管理线宽与紧凑尺寸的专用轮廓。修改后按 [SVG 图标字体流程](../../.agents/skills/svg-icon-font/SKILL.md) 重建并验证成品。
