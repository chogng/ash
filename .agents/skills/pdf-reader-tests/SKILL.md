---
name: pdf-reader-tests
description: 调试和验证 Ash PDF 阅读器的快速滚动、空白页、清晰度、文字选区和缩放。提供桌面性能对照、原生 PDF 集成测试和压力样本。
---

# Ash PDF 阅读器测试

在 Ash 仓库根目录运行命令。优先用出现问题的 PDF。没有原件时，可以生成可重复的千页文本和 42 MiB 扫描样本。

```sh
python3 scripts/pdf-stress.py --generate-only --documents 1
```

## 桌面滚动与清晰度

使用当前 checkout 的 Desktop 和 App Server。首次准备运行 `pnpm prepare:backend && pnpm build`。已有可用的开发构建时，修改阅读器后运行 `pnpm build:renderer`。启动日志出现协议指纹不匹配时，同步准备这个 checkout 的后端和前端再测。

```sh
node .agents/skills/pdf-reader-tests/scripts/scroll.mjs --pdf "/path/to/article.pdf" --from 4 --pages 9 --text
```

脚本打开 PDF 的临时副本，使用独立配置和真实桌面窗口。默认在起始页切到适合宽度后立即滚动，单程约 0.6 秒，每组往返两次。第二组沿用已访问的页面。省略 `--pdf` 可直接使用已生成的千页样本。`--pages` 以起始页高度换算距离，混合纸张尺寸时按结果中的 `pagesObserved` 核实实际经过的页。

- 对照首滚和回滚时，比较 `first.json` 和 `repeat.json`。用 `--idle-ms 1200` 单独测在起始页短暂停留后再滚的情况。
- 用 `--one-way --text` 测停在新页后高清图和可选文字的就绪时间。图片型 PDF 省略 `--text`。测文字时，起始页和落点应包含正文。
- 比较改动前后时，`--desktop PATH` 可指定准备好的基线 Desktop 开发目录。使用同一文件、起始页、窗口、缩放和手势，交替运行多个新窗口。汇报各次结果及范围。
- 用 `--record` 单独生成桌面录像。需要分步骤截图、选区手势和报告时，使用 [桌面场景验证](../validate-ui-scenario/SKILL.md)。

每次运行会打印 `.build/pdf-reader-tests/scroll-*` 下的结果目录。原始帧包含时间、滚动位置、中心页码、图像状态和文字层状态。先检查实际滚动距离、返回位置和经过的页码，再解释以下指标。

| 指标 | 含义 |
| --- | --- |
| `longestBlankMs` | 视口中心连续缺少页面图像的最长采样时长。正常页间距单列为 `gap`。 |
| `previewSamples` | 中心位置显示预览或图块、整页图仍未就绪的采样数。 |
| `nearCssDensitySamples` | 中心位置的图像达到每 CSS 像素至少 0.8 个图像像素的采样数，包含预览和图块。该指标不等同于 HiDPI 清晰度。 |
| `displayDensitySamples` / `movingContentSamples` | 从首次到最后一次位移之间，中心位置达到屏幕像素密度的采样占比。排除页间距，包含白页。允许 0.5% 的像素取整差异。 |
| `p95Ms` | 手势期间渲染线程动画帧回调的第 95 百分位间隔。屏幕实际呈现帧率需要另外测量。 |
| `fullAfterStopMs`、`textAfterStopMs` | 从最后一次滚动位置变化到中心页整页图像、文字层就绪的时间。高倍率的细节清晰度要另查可见图块。 |

## 功能回归

原生服务和阅读器的浏览器集成用例集中在 `extensions/pdf-preview/test/integration/pdfPreview.integration.spec.ts`。按症状选取用例，扩大验证时去掉 `--grep`。

```sh
pnpm test:browser:integration pdfPreview.integration.spec.ts --project=chromium --grep 'fast.scroll|fast reversals|recently visited|adjacent page previews'
pnpm test:browser:integration pdfPreview.integration.spec.ts --project=chromium --grep 'selection|selectable|pinch|wheel zoom'
ASPDF_STRESS=1 pnpm test:browser:integration pdfPreview.integration.spec.ts --project=chromium --grep 'thousand page turns|42 MiB'
```

- 滚动卡顿可在 `PdfContinuousView.updateViewport` 记录可见页与候选请求，在 `AppServerPdfDocument.requestPage/read` 记录原生渲染与读回，在 `PdfPageView.render/renderPreview` 记录解码和挂载。按页码、请求尺寸和手势时间对齐，能区分等待文档队列、传输图像和渲染线程停顿。验证优先级时，在集成用例中延迟对应请求，检查哪一页先出现、旧请求何时取消。
- 选区问题用原件固定页码和首尾词，在同一列正向、反向拖选，再缩放复核。分别检查复制文本、原生选区端点和逐行高亮范围。双栏、上下标和行末断词可暴露矩形过宽或跨栏的问题。
- 与 Edge 比较时，使用安装版 Edge、独立配置和可见窗口。按 Ash 输出的 `paperWidth`、`viewport` 和 `excursion` 匹配纸张宽度、视口和滚动距离。通过 CDP 的 `Target.getTargets` 查找实际承载 PDF 的目标；若为内嵌 `webview`，在其中确认 PDF 插件的滚动容器，并验证它的滚动位置确实改变。Edge 的空白需另用画面核实，Ash 的 DOM 图像指标只用于 Ash。
