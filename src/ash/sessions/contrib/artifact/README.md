# Artifacts

[Library storage and publication](../../../../../docs/artifacts.md) covers catalog ownership, location changes and version recovery.

[作品分区](browser/artifactsWidget.ts) 注册到[资源库](../library/README.md)，默认展示七张彩色新建卡片。右上角的“新建”菜单可以创建作品或文件夹，也可收起或显示新建快捷入口。页面会记住这个选择。搜索、筛选或进入文件夹时，页面会暂时隐藏快捷入口。

Artifacts 用于继续编辑作品。[资源库素材分区](../assets/browser/assetsWidget.ts)与[编辑器素材选择器](../assets/browser/assetPickerWidget.ts)由 [Assets](../assets/README.md) 提供。资源库负责标签入口和分区挂载，[编辑器入口](browser/artifactAssets.ts)将选择器绑定到当前作品。各编辑器处理素材插入。

The seven creation shortcuts select a type in a new chat. Removing the type keeps the message and attachments. Questions and clarifications leave the document uncreated. The model submits a title and initial content with `create_artifact`. An explicitly requested blank document can have empty content. Saving binds the artifact to the conversation. The active conversation opens its editor, while background conversations retain an artifact card. Generated DOCX cards return to the source chat, which can open the file in Ash Docs.

Opening an artifact from the Library keeps the current conversation unchanged. The title bar offers **Expand** or **Collapse** and **Toggle Side Panel** for a linked conversation. Restoring the split, hiding the editor and using **Ask Ash** all prefer the current linked thread, then the most recently viewed available thread. Archived or missing sessions and threads are skipped. A session outside the loaded catalog page is checked by ID.

Adding a tab in an existing conversation links the new artifact to that thread. Standalone tabs, imported documents and independent copies can start without a conversation. If no link is usable, the title bar offers **Chat**. Both **Chat** and **Ask Ash** reuse the document’s draft or open one on demand. The first accepted turn binds the managed document to its thread. A failed submission rolls back the provisional link. A failed catalog lookup alone never starts a draft.

The Library hides the editor tab strip and supports filtering by artifact type. Its catalog comes from generated files, document editors, canvas documents, workbooks and data dashboards without persisting a second index.

## Chat 工具

提交时，前端把当前线程的作品绑定或创建意图放入通用工具选择。Rust 根据工具注册表、窗口能力、用户选择和会话授权生成可用工具范围，并提供模型指令。工具选择器和 Turn 准入共用同一套规则。普通聊天不暴露原生作品工具。外部文档只使用对应连接已授权的工具。

每个 Turn 固定提交时的绑定标识。排队、切换标签和追加指令都不会改写目标。解除绑定再重新连接后，旧请求无法访问新绑定。创建轮次只可继续编辑该轮创建的作品。

本机 Chat 选中作品类型后可创建作品、读取当前作品并调用对应的编辑工具。Docs 使用文档编辑。Sheets 通过 `read_bound_artifact` 读取当前工作表，通过 `edit_bound_sheet` 编辑单元格和行列。Data 使用独立的 `read_bound_data` 和 `edit_bound_data`。其他四类使用画布编辑。创建成功后，同一轮可以用返回的版本继续编辑。后续轮次从当前作品读取最新版本。后台生成的 Docs 仅在创建轮次内允许直接编辑该轮创建的托管草稿，其他 DOCX 需要打开编辑器。

Chat 中的七类作品共用工作区的文件读取、PDF 读取、文件查找、文本搜索和命令执行工具，沿用现有目录授权、沙箱和审批。Code 绑定作品时只提供对应的读取和编辑工具。Chat 在显示时合并同一轮的连续工具调用，保留原始记录供审批和历史回放使用。等待用户操作的调用单独显示。

### Reading the active worksheet

`read_bound_artifact` reads the raw cells of the active worksheet in the bound workbook. Set `object_id` to null. Omitting `sheet` or passing null reads the first page. For example, this request starts at B2 and reads up to 20 rows of columns B through D.

```json
{
  "object_id": null,
  "sheet": {
    "range": "B2:D200",
    "offset": 0,
    "limit": 20,
    "revision": null,
    "columnOffset": null,
    "textOffset": null
  }
}
```

The A1 range is inclusive and clipped to the worksheet. A null range selects all cells. The zero-based row offset is relative to that selection. The default row limit is 100, with allowed values from 1 to 1000. The response keeps the `sheet-rows-json` format, including blanks and formula source. Its `sheet` object reports the name, full row and column counts, and actual A1 range of the returned cells.

Pass the entire `sheet.next` object back as `sheet` until it is absent. Each page holds at most 32 KiB of UTF-8 rows JSON. A wide row can span multiple rectangles. When a single cell spans pages, append its fragments in order. The returned `textOffset` and `textLength` count UTF-16 code units. Page boundaries preserve surrogate pairs.

The revision covers the live workbook, including unsaved changes outside the selection. If it changes or the workbook reopens, discard the partial read and start again. The same revision works with `edit_bound_sheet` using absolute, one-based positions. Only edits archive the full workbook. The existing byte caps still apply to individual tool messages and write batches.

## 会话产物

Agent Window 的 Chat 和 Code 在输入框上方使用共享的 [`SessionArtifacts`](../../../workbench/contrib/sessions/browser/chat/sessionArtifacts.ts)。列表按当前 Session 和 Thread 读取提供方登记的产物。同一资源在列表中只出现一次，每条发布过它的回复保留文件入口。Code 的工作区改动由变更视图管理，只有明确发布的文件才进入产物列表。Agent Window Chat 的活动栏可以打开资源库。作品目录可以收录同一个生成文件，卡片链接到来源对话。

## Session and artifact lifetimes

Chat and Code use the same [session bindings](browser/artifactSessionBindings.ts). The [binding migration](../../../workbench/contrib/sessions/common/artifactSessionBinding.ts) removes legacy mode and thread markers while preserving document links.

An archive or delete confirmation shows an unchecked box only for eligible saved artifacts. Each choice applies to that operation alone. The candidates are managed library items and locally published documents. External files, project files, artifacts with active share links and items referenced by another session are excluded.

- **Archive linked artifacts** hides the linked cards and sidebar pins. Undoing the archive or restoring the session brings them back. Files, folders and version history stay intact.
- **Permanently delete linked artifacts** uses the library's card actions after session deletion succeeds. Each card is checked again for other bindings, sharing, pending edits and recovery data. Deleting a session without selecting this option returns its archived cards to the library.

A confirmed deletion clears the session's bindings and selections. A session missing from a catalog page needs an exact lookup before detaching. An offline provider or failed lookup leaves the bindings intact.

Only an unmodified, untitled draft with no remaining bindings can be discarded automatically. The editor checks its own draft state. Pins, version history, recovery backups and unsaved or external changes protect the draft.

## 作品页的承载关系

作品按资源 URI 打开。Docs、Sheets 和 Data 分别注册 EditorPane，共用作品编辑器工具栏和版本对比弹窗。需要平移、缩放和对象定位的编辑器使用 `canvasEditor`。

The [editor working sets](../../EDITOR_WORKING_SETS.md) keep standalone tabs separate from each conversation. Opening a resource twice selects its existing tab within that working set. **Add Tab** creates a new resource, including when the same type is already open. Standalone documents appear in Library on first save and inherit no conversation. A thread keeps its own active editing target.

| Artifact                   | Editor pane                                               | Body                                                                                                                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Docs                       | [DocsEditorPane](../docs/browser/docsEditorPane.ts)       | A paged document view edits the DOCX working copy.                                                                                                                                                                                                    |
| Slides, Design, Whiteboard | [CanvasEditor](../canvasEditor/browser/canvasEditor.ts)   | A pane mounts one workspace. [CanvasEditorWidget](../canvasEditor/browser/widget/canvasEditorWidget.ts) coordinates tools and [CanvasEditorView](../canvasEditor/browser/widget/canvasEditorView.ts) presents Rust pixels under the editing controls. |
| Motion                     | [MotionEditorPane](../motion/browser/motionEditorPane.ts) | [Motion](../motion/README.md) opens a finite player, storyboard and Tweaks/Style panel independently of `CanvasEditorWidget`.                                                                                                                         |
| Sheets                     | [SheetsEditor](../sheets/browser/sheetsEditor.ts)         | [SheetEditorWidget](../sheets/browser/sheetEditorWidget.ts) renders worksheets, the formula bar, selection and tabs.                                                                                                                                  |
| Data                       | [DataEditor](../data/browser/dataEditor.ts)               | [DataEditorWidget](../data/browser/dataEditorWidget.ts) edits dashboards. The [source preview](../data/browser/dataSourcePreview.ts) shows unfiltered values in read-only pages.                                                                      |

Artifacts share the [editor header](../../LAYOUT.md#editor-group-placement) with Code. [ArtifactEditorTitle](browser/artifactEditorTitle.ts) contributes the document title, rename field and scoped commands below the tabs. The artifact menu owns rename. Properties hosts [Export](browser/artifactExportSection.ts). The [Sessions layout](../../LAYOUT.md#artifacts-conversation-and-editor-composition) puts Chat in `SessionsPart` and switches the properties pane with the active tab.

The contribution registers a properties pane or a shared preset. Its metadata specifies the kind, title and localization key. The entry's `detailsContainerId` identifies the view container when opening or restoring a tab. Tabs of the same kind share a pane bound to the active editor. Each registered properties pane opts into the docked auxiliary bar title header and the shared `Close Properties` action in `MenuId.AuxiliaryBarTitle`; `SlidesPropertiesViewPane` projects its `Properties` and `Animate` tabs into the same header.

- [Docs](../docs/browser/docsPropertiesView.ts), [Sheets](../sheets/browser/sheetsEditor.ts), [Data](../data/browser/dataEditor.ts) and [Motion](../motion/browser/motionEditorPane.ts) use [registerArtifactProperties](browser/artifactProperties.ts). The focused view provides its own keyboard help through `getPropertiesHelp()`. Canvas panes use the same registration and can vary their help with the editor mode.
- [registerCanvasProperties](../canvasEditor/browser/canvasPropertiesView.ts) accepts a [CanvasPropertiesViewPane](../canvasEditor/browser/canvasPropertiesView.ts) constructor. `canvasEditor` owns the optional canvas grid and exposes its `Layout guide` switch only when a workspace opts in through `CanvasDocumentOptions.grid` (currently Design). [Whiteboard](../whiteboard/browser/whiteboard.contribution.ts) shows page, selection and export controls without a grid. [Slides](../slides/browser/slidesPropertiesView.ts) combines those controls with the shared canvas layer tree and an Animate tab. Text presets come from the slide toolbar. The [animation inspector](../slides/browser/slideAnimationInspector.ts) edits canvas keyframes and timing cues. Each object has one editable animation row. Add animation appears until an effect is set, then Preview takes its place. For an object with both an entrance and a later exit, the row edits the entrance. Type reverses that effect and preserves its timing. In Exit mode the later exit stays in the saved document but consumes no playback step. Switching back to Entrance keeps edits to the primary effect and reactivates the later exit with its own timing. Select the object and choose Ask Ash to add, edit or remove a separate exit. The presentation draft includes an attachment with the selected layer IDs and labels. The bound canvas tool uses `slideExit` with `action: "add"` to append an exit to an entrance or `action: "update"` to edit an existing `motion.out`. With `action: "remove"` and the object ID, it deletes only `motion.out`, even while inactive. The primary cue and its keyframes stay intact. The inspector’s Remove animation button and the `clearMotion` tool edit clear both effects. The [slide sequence](../slides/common/slideAnimation.ts) groups parallel effects by step and starts automatic steps after the longest effect. In the presentation, each click advances one group before changing pages. Older keyframes without cues play when the slide opens. [Design](../design/browser/design.contribution.ts) owns its specialized sections and help.
- Design 的导出区下方是[交互设置](../design/browser/interactionEditor.ts)。关闭属性栏后，画板上的播放按钮和已显示的连线仍可用。

`EditorPart` 管布局和切换，编辑器及其模型管内容、交互、保存和导出。`CanvasEditorView` 是画布类作品的正文组件。会话 Canvases 是另一条打开路径，由 [`CanvasEditor`](../../../workbench/contrib/canvases/electron-browser/canvasEditor.ts) 通过 Electron `WebContentsView` 呈现交互网页。

The bottom **Ask Ash** button in Docs, Sheets and Slides toggles a shared [artifact composer](browser/artifactChatInput.ts). Each editor keeps its own draft and supplies selection context. Escape hides the composer. Send uses the [document conversation](browser/artifactSessionEntry.ts) and preserves any unfinished message in the main chat. A successful send closes the composer unless another draft has started.

The [artifact composer](browser/artifactChatInput.ts) adds a context menu selection to the main draft only after the [document conversation](browser/artifactSessionEntry.ts) confirms the editor, selection and conversation owner are still current. The user decides when to send.

A bound turn gets the read tool and one editing tool for its session and thread. Docs edits text fragments, Sheets edits cell ranges and lines, Data edits queries and dashboard controls, and canvas tools address objects by ID. Each model checks the revision and validates the batch before saving through its working copy.

[Docs](../docs/README.md) 在 Chat 中复用 Arkdown，默认创建 `.docx` 文件，草稿保存在个人配置目录的 `Artifacts/docs/<document-id>/` 下。聊天工具与手动编辑共享文档工作副本。`IArtifactAutoSaveService` 负责自动保存，关闭前等待最新修改落盘。Code 的 Markdown 文件不进入作品列表。

[Managed resources](common/artifactStorage.ts) map document IDs to canonical URIs without loading an editor or codec. [ArtifactDraftService](browser/artifactDraftService.ts) owns file revisions and queued saves. [Sheets](../sheets/browser/sheetDraft.ts) and [Data](../data/browser/dataDraft.ts) register their own codecs and creation logic. [ArtifactDraftEditor](browser/artifactDraftEditor.ts) provides the title, pinning, history and popout UI.

Data 草稿使用 `data` 对象。结构和引用校验见 [dataDocument](../data/common/dataDocument.ts)。`sources` 保存各数据源的原始行、表头设置和来源，`activeSourceId` 指定当前选中的数据源。`queries` 按 `sourceId` 选择来源，`dashboard.widgets` 按顺序保存指标、图表、汇总表和文本。文本独立保存，其他组件通过 `queryId` 引用查询。切换源数据保留整页组件，在界面调整共享查询的单个组件时会复制查询。

[查询引擎](../data/common/dataQuery.ts) 先应用当前来源的 `dashboard.controls` 和查询自身的筛选，再按行计算、分组、聚合、比较、排序和截取。日历周从周一开始，缺少基期或分母为零时比较结果留空。纯文本表默认保留首条记录，可从源数据选项中指定首行为标题。CSV 导出始终使用当前来源的完整原始行。导入 CSV、TSV 或粘贴整表覆盖已有内容时，先确认并保存历史版本。

数据源菜单支持添加、重命名、切换、移除和重新关联文件。解除关联会保留快照。刷新仅读取用户关联的本地 CSV 或 TSV，按唯一表头重新匹配筛选和图表字段，无表头时要求列数相同。字段冲突或加载失败时保留原有数据。Agent 发起刷新时需要用户确认。

本机 Data 会话在没有指定其他技能时加载已启用的内置 [ash-data-dashboard](../../../../../crates/skills/assets/ash-data-dashboard/SKILL.md)。读取从 `offset: 0` 开始，`nextOffset` 指向下一页原始行。按查询返回筛选后的结果预览。编辑按稳定 ID 指定数据源、查询和组件，字段列号从 1 开始。`setDashboard` 整体替换查询和组件，`setFilters` 只更新当前来源的筛选。批量校验后按版本保存。刷新单独提交，工具不接收文件路径。

Sheets 默认单表沿用 `rows`，新增工作表、改名、合并单元格、设置格式、隐藏网格线或调整行高、列宽后，Sheets 以 `workbook` 保存所有工作表和当前标签。单元格默认使用 10 磅字号，文字可溢出到相邻空白单元格。行高默认随内容调整。拖动行号下边缘可固定行高，双击可恢复自动行高。工作表只保存手动指定的行高。裁剪只影响显示。每个工作表可单独显示或隐藏网格线。命名区域按工作表保存，可在本表公式中引用。地址栏下拉菜单可跳到各张可见工作表的命名区域。改名时公式同步更新，手动删除名称时公式改用单元格地址。边框颜色和线型按单元格的每条边保存，隐藏网格线会保留边框。条件格式按工作表保存，依次匹配单元格的值或公式计算结果，首条命中的规则决定显示效果。图表按工作表保存类型、数据范围、标题和位置尺寸，显示时重新计算数值。单选有内容的单元格会自动扩展到相邻数据区域，框选时使用指定范围。合并区域只显示左上角的值，取消合并后原有数据重新显示。版本历史保留整本工作簿，聊天工具和 CSV 导出读取当前工作表的原始单元格。工作表标签的菜单可复制、保护、隐藏、重命名或删除工作表，也可更改标签颜色。工作簿至少保留一张可见工作表。受保护的工作表禁止手动和聊天工具编辑，取消保护无需密码。底部加号旁的菜单可恢复隐藏的工作表或导入 CSV。数据直接填入可编辑的空表，其他情况会新建工作表。

Each worksheet stores cell links, protected ranges and frozen row and column counts in the workbook. The grid and bound edits reject writes that overlap protected cells. Removing protection from a selection leaves the rest of the range protected. A row or column change uses one [LengthEdit](../../../editor/common/core/edits/lengthEdit.ts) for formula references, links and worksheet ranges. [Sheet cells](../sheets/common/sheetCells.ts) convert inclusive cell addresses to half-open offsets. Inserting a row just after a range leaves the range unchanged.

[Sheet actions](../sheets/browser/sheetActions.ts) use the same selection and edit checks for menus and shortcuts. [Sheet forms](../sheets/browser/sheetForm.ts) handle submit, cancel and initial focus. [Sheet formats](../sheets/common/sheetFormats.ts) define the cell flags, border rules and locale-sensitive display shared by the grid, clipboard and public page. The workbook reuses its formatters until the locale or time zone changes.

The [calculation scheduler and worker client](../sheets/browser/sheetWorkerClient.ts) choose between Wasm and local idle batches. The client coalesces edits and transfers one [packet](../sheets/common/sheetPacket.ts) at a time through the [worker proxy](../../../base/common/worker/webWorker.ts). A failed transaction retires the worker and the scheduler finishes locally.

[Filter views](../sheets/browser/sheetFilterViews.ts) show a read-only subset of a worksheet. Filtering and sorting reuse the workbook's calculated values and preserve the original row numbers. [Sheet conditions](../sheets/common/sheetConditions.ts) evaluate filters and conditional formatting. Copy uses the visible selection in display order. Named views save their criteria in local workspace storage. Temporary views expire on exit. Neither changes the workbook, undo history or CSV export.

## 画布工作区

[Canvas documents](../canvas/common/model/canvasModel.ts), [rendering](../canvas/browser/rendering/canvasRenderer.ts) and [in-memory export](../canvas/browser/export/canvasBitmapExport.ts) live in `contrib/canvas`. The model has no browser dependency. Renderers consume snapshots and media. The [file exporter](../canvasEditor/browser/export/canvasExport.ts) in `contrib/canvasEditor` handles destination selection, cancellation and progress. Workspace contributions select formats and supply the current page or playhead when available.

Each canvas working copy owns its document, save baseline and undo history. Selection, viewport and tools belong to the editor instance.

[Live editing](../../../../../crates/canvas-render/README.md#editing-a-board) and [static rendering](../../../../../crates/canvas-render/README.md#rendering-a-still) share Rust artwork, typography and compositing. The browser owns input, selection, navigation and playback. Library covers, shared covers, snapshots, slide thumbnails and static presentation pages use independent render targets.

[Slides](../slides/browser/slides.contribution.ts) registers the [cover selection rule](../slides/common/slideCover.ts) for previews and PNG export, and the [page order, labels and navigation](../slides/browser/slidesPages.ts) for public copies. The [canvas model](../canvas/common/model/canvasModel.ts) tracks the cover reference through edits and undo. [Document validation](../canvas/common/model/canvasDocument.ts) and [package storage](../canvas/common/storage/canvasPackage.ts) use the persisted workspace mode to recognize paged documents before an editor opens.

[Design](../design/browser/designExport.ts) maps artboards to website pages and resolves prototype links. [Whiteboard](../whiteboard/browser/whiteboard.contribution.ts) publishes a single board with object links on images. The [HTML renderer](../canvas/browser/export/canvasHtmlRenderer.ts) validates destinations and writes the shared output.

Design and [Motion](../motion/browser/motion.contribution.ts) share a stored workspace mode. The working copy uses the document kind to choose editing behavior. Motion [fits media into empty scenes](../motion/common/motion.ts) and [updates chart layers](../motion/common/motionChart.ts) in the same undo entry as the edit that triggered the change.

| 模式       | 当前操作                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| Design     | Frame presets, size variants, images, vectors, interaction playback, website export, Agent drafts and automatic recovery |
| Whiteboard | 便签、自由绘图、流程图、分区、表格、图片、视频和随对象移动的箭头，支持 PNG、SVG 导出                                     |
| Slides     | 16:9 页面、排序、插入文本、媒体、表格、形状和演示                                                                        |

[Design](../design/browser/designWorkspace.ts) derives previews and Agent drafts from the current document. **Export website** saves `site.html` with navigation and one SVG per visible top-level frame. Existing `ash-artifacts:/sites` resources retain their own autosave location and open in Design. Legacy packages save back in Design format.

[Artifacts](browser/artifactCatalog.ts) connects Library and Chat creation cards to the [Share command](../share/browser/shareActions.ts). Both cards use the same document identity. Each module supplies an optional public snapshot separately from its local export formats. Docs, Sheets and Data also offer Share in their editor toolbars. The canvas title menu uses the document identity to revoke an existing link on deletion.

The [Chat card action](browser/newArtifactAction.ts) resolves the creation in its original thread without changing the active tab. [Export](../../../../../docs/design/export.md#artifact-commands) runs from Properties or directly from a Library or Chat creation card. Cards can export closed documents.

[Canvas HTML output](../canvasEditor/browser/export/canvasPreview.ts) includes visible Design frames, Slides without speaker notes, an entire Whiteboard or a finite [Motion sequence](../motion/README.md) with posters for video layers. [Docs](../docs/browser/docsShare.ts) uses the document export projection. [Sheets](../sheets/browser/sheetDraft.ts) renders visible worksheets with calculated values. [Data](../data/browser/dataShare.ts) renders dashboard visuals using filtered query results. The local `ash://artifact/open/` route opens a document within its workspace. **Copy link** is available only inside **Share** and always copies the public URL.

**Create and copy link** asks [ShareLinkService](../share/browser/shareLinkService.ts) to share the current version with the chosen lifetime and copies its public URL. **Copy link** reuses that URL and keeps later edits private. **Update shared copy** replaces the content without changing the address or expiration. The [share service](../../../../../services/share/README.md) deletes expired pages even when Ash is closed. New links default to 7 days. The owner can change the deadline, choose **No expiration** or select **Stop sharing** to revoke the link.

上表是画布工作区的当前操作。[设计方案](DESIGN.md#画布工作区的-part-分工)记录这些工作区的目标布局和验收要求。

### Design canvas layout

The floating toolbar holds Design's editing tools. Use shortcuts or the canvas context menu to add a frame or import an image. If autosave fails, the menu offers Retry saving. Use [Properties or a card](../../../../../docs/design/export.md#editable-ash-files) to export an editable source file, SVG, PNG or HTML.

### 编辑器工具栏和菜单

See [Artifact context menus](CONTEXT_MENUS.md) for pointer targets, shared commands and workspace registrations. See [Selection toolbars](SELECTION_TOOLBARS.md) for canvas object groups, resize handles and workspace actions. [Text formatting](TEXT_FORMATTING.md) covers shared formatting commands and editor-specific controls. [Links](LINKS.md) explains target providers, commands, navigation and public output.

| 位置                         | 菜单入口                                        | 宿主                                                                           |
| ---------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------ |
| 标签下方的编辑器工具栏       | `Menus.SessionsEditorTitle`                     | [`EditorToolbar`](../../../workbench/browser/parts/editor/editorToolbar.ts)    |
| Docs body and text selection | `Menus.DocsContext` and `Menus.DocsTextContext` | [DocsEditorPane](../docs/browser/docsEditorPane.ts)                            |
| Sheets cells and headers     | `Menus.SheetGridContext`                        | [SheetEditorWidget](../sheets/browser/sheetEditorWidget.ts)                    |
| Data dashboard card          | `Menus.DataCardContext`                         | [DataEditorWidget](../data/browser/dataEditorWidget.ts)                        |
| Canvas background            | `Menus.CanvasContext`                           | [`CanvasObjectContext`](../canvasEditor/browser/widget/canvasObjectContext.ts) |
| Canvas object context        | `Menus.CanvasObjectContext`                     | [`CanvasObjectContext`](../canvasEditor/browser/widget/canvasObjectContext.ts) |
| Canvas inline text           | `Menus.CanvasTextContext`                       | [`CanvasObjectContext`](../canvasEditor/browser/widget/canvasObjectContext.ts) |
| Canvas text selection        | `Menus.CanvasTextToolbar`                       | [`CanvasTextToolbar`](../canvasEditor/browser/widget/canvasTextToolbar.ts)     |
| Canvas object selection      | `Menus.CanvasObjectToolbar`                     | [`CanvasObjectContext`](../canvasEditor/browser/widget/canvasObjectContext.ts) |
| 内容底部的浮动工具栏         | `Menus.ArtifactFloatingToolbar`                 | [`FloatingToolbar`](../../../platform/actions/browser/floatingToolbar.ts)      |

Editors register persistent commands with `registerAction2` and submenus with `MenuRegistry`. Scoped context keys control visibility, availability and checked state. The toolbar forwards the originating editor through `actionContext` and `shouldForwardArgs`. Editors supply custom action views for document-specific dropdowns and split buttons. The floating toolbar shows the `navigation` and `navigation_*` groups directly and places other groups in More Actions.

Every editor header uses a single **More Actions** button. `ArtifactEditorTitle` resolves the current document's actions when the menu opens. Commands that no longer fit in the header appear above the document actions, separated by a divider.

All canvas editors share [Ask Ash](CONTEXT_MENUS.md#ask-ash) and [link commands](LINKS.md). Slides adds fixed and relative destinations, Design adds artboards and Docs adds heading anchors for text and images. Whiteboard pictures support web links.

Sheets and Data register [location navigation](LINKS.md#location-navigation) separately from stored link edits. [Sheets](LINKS.md#sheets-destinations) can target a worksheet, cell, range or named range. [Data](LINKS.md#data-destinations) can target the dashboard, a card or a source preview. Copy link to selection creates a workspace link. Public shares map only visible, published destinations.

Canvas workspaces, Docs, Sheets and Data share `ArtifactContextMenu` and opt into [shared menu groups](CONTEXT_MENUS.md#shared-menu-groups) for comments, Ask Ash, links and clipboard operations. Each editor supplies its commands, selection and local controls such as worksheet tabs, charts and previews. The shared [floating toolbar](../../../base/browser/ui/toolbar/toolbar.design.md#floating-toolbars) owns bottom placement, spacing and available width. `MenuWorkbenchToolBar` renders actions, dropdowns and overflow. Toolbars and context menus share theme colors, icons, shortcut labels and checkmark placement. Canvas tools use radio marks for the current choice. The shared editor toolbar also hosts the Sites page picker and Data view and source actions.

[ArtifactPreview](browser/artifactPreview.ts) displays rendered output inside the editor. It refreshes when the input changes and clears the output on close. [Docs](../docs/browser/docsEditorPane.ts) replaces the document body with the Word layout, keeps the document menu available and returns focus to the editor on Escape.

[Sheets print preview](../sheets/browser/sheetPrintPreview.ts) opens from **More Actions → Print preview** using the same component. It renders the current worksheet on A4 paper with calculated values and formatting. The [page layout](../sheets/common/sheetPrintLayout.ts) selects landscape for wide content and keeps merges and charts together. A filtered view prints only its visible records in display order and omits floating charts. Left and Right change pages, **100%** and **Fit page** switch scale, and Escape returns to the previous selection. A workbook change closes a stale preview.

[ArtifactPresentation](browser/artifactPresentation.ts) manages an active presentation, including full screen, background interaction, Escape and focus restoration. [Design Play](../design/browser/designActions.ts), [Slides Present](../slides/browser/slidesActions.ts) and [Whiteboard Preview](../whiteboard/browser/whiteboardActions.ts) use [artifactPresentationAction](browser/artifactPresentationActions.ts) for the same header position and default icon. Each editor registers its command and checks the originating pane. An optional `presentationMenu` in `editorToolbarOptions` supplies choices when the split button or its overflow submenu opens.

[ArtifactPresentationToolbar](browser/artifactPresentationToolbar.ts) adds full screen and close to the controls supplied by Slides, Design and Whiteboard. Slides supplies page navigation and a read-only thumbnail grid. Design supplies flow controls and keeps on-canvas playback next to the artboard. When the pane is hidden, Slides keeps its position and Design stops playback and cancels timers. [Motion](../motion/README.md) presents its existing stage and playback toolbar. The editor owns both elements throughout the presentation.

Whiteboard opens [Free preview](../whiteboard/browser/whiteboardPresentation.ts) from **Preview** or Ctrl/Cmd+Enter. It fits all visible content, including loose objects. Drag or use the arrow keys to pan, press + or - to zoom and press 0 or select the zoom percentage to fit the board. The preview menu enables **Present frames** when the board has visible top-level sections. [CanvasFrameNavigator](../canvasEditor/browser/canvasFrameNavigator.ts) presents them in document order starting with the first. Left and Right move between sections. Both modes keep the editor camera, selection and undo history intact.

[EditorFooterControl](../../../workbench/browser/parts/editor/editorFooterControl.ts) stacks fixed rows below the viewport. Sheets mounts its worksheet tabs there and keeps its floating toolbar over the grid. The tab list keeps the active sheet visible and moves hidden tabs into its overflow menu. Motion hosts the same floating toolbar between export progress and the storyboard in its player footer.

[Sheet menus](../sheets/browser/sheetActions.ts) share the artifact menu presentation. Footer and floating toolbar menus open upward. Header and cell menus keep their own anchors. When a submenu cannot fit on either side inside the editor, it stacks vertically.

The Sheets header places [the formula bar](../sheets/browser/sheetFormulaBar.ts) between the `sheet.navigation` menu and `Menus.SessionsEditorTitle`. The navigation menu opens filter views. The shared toolbar hosts comments and properties. The formula bar owns the address field, named ranges, function picker and formula input so menu updates preserve the current edit. [View commands](../sheets/browser/sheetActions.ts) control focus and navigation. [Sheet commands](../sheets/browser/sheetActions.ts) edit the workbook. Sheets updates formula references at the selection boundaries when inserting rows or columns.

Slides adds View, Add slide and Present to the shared editor toolbar. Slides registers page ordering and [slide links](../slides/browser/slidesWorkspace.ts) in the shared canvas menus. Slide links use a stable frame ID in the original workspace. The bottom toolbar provides insertion tools. The shared [resize handles](../canvasEditor/browser/widget/canvasObjectContext.ts) follow selected objects and text boxes. The [text toolbar](../canvasEditor/browser/widget/canvasTextToolbar.ts) follows a single selected text box. Character formatting applies to the selected box, selected characters or subsequent typing. Lists and alignment apply to paragraphs. Text and object links open web addresses or jump to slides during presentation and on shared pages. Detached editors keep artifact actions in the window header.

Slides registers a page view before the shared canvas creates its tools. The slide background belongs to the active frame and follows that slide through undo, navigation and presentation. The image placeholder, Insert media, Import image and the I key use the same [media insertion](../slides/browser/slidesTools.ts) path. The Properties pane offers PPTX, PDF, PNG and Ash source. PPTX includes speaker notes and preserves editable text, simple shapes and images. Complex layers render as pictures. PDF includes one image per visible slide. PNG exports the current slide in the editor and the cover in the library. Shared presentations, PDF and PNG omit speaker notes. Exporting the Ash source file retains the full presentation, including speaker notes.

Design keeps its canvas background, frame and component actions, auto layout, pen, vector editing and HTML code export. Page workspaces skip these modes and their shortcuts. Selection, text, appearance, alignment, layer order and image cropping remain shared.

Slides, Motion and the chat timeline share [IndexRail](../../../workbench/contrib/indexRail/browser/indexRail.ts). In One slide view, **View > Slide thumbnails** toggles the sidebar. New editors use the last explicit choice saved on this device for the active profile. Resizing affects only the current editor.

With no saved preference, an editor that opens at 1024 px or wider keeps the sidebar down to 640 px. An editor that starts compact expands at 1024 px and returns to compact at 1008 px. The sidebar scales from 147 to 192 px. Below 640 px, the editor starts compact even if the saved preference is to show thumbnails. Opening the sidebar at that width keeps it visible across resizes for the current editor.

The page moves and scales in the same layout pass as the sidebar. **Fit the slide** centers the page in the remaining area with 24 px on each side when the sidebar is open and 48 px in compact mode. A height limit can leave the scale unchanged. Manual zoom below fit keeps its ratio to fit. Above fit, the page keeps its zoom and scroll position on each overflowing axis until the available space catches up.

Rulers follow the slide edges and mark the selected objects' bounds. Compact navigation reserves another 24 px per side while rulers are visible. At manual zoom, the scales stay in the visible page area. Shape and text formatting tools use that same area and move above the selection when notes leave too little room below it.

The bottom tools center in the same available area as the page. They move with the sidebar layout and stay 12 px above the editor bottom, including when speaker notes are open. Zooming, panning and hovering over compact thumbnails leave the tools in place.

Speaker notes follow the bottom edge of the displayed slide as it moves and scales. The field normally matches the slide width. Text starts at the left edge and wraps at 780 px or sooner. On small slides, the field widens symmetrically to at least 240 px (520 px in short editors), leaving at least 12 px on each side of the stage when widening. The editor reserves 96 px for notes, or 72 px below 520 px of editor height. Long notes scroll within the available space so typing and reflow leave the page still.

In compact mode, arrows change slides. Hovering over the marks opens a preview after 60 ms. Moving from an arrow onto the marks requires a 200 ms pause. Moving more than 3 px vertically restarts that pause. Leaving the preview starts a 100 ms grace period. Returning during the 200 ms closing animation reverses it from the current frame. The slide stays in place throughout.

Click the marks or focus them and press Enter to open the preview immediately. Escape closes it and prevents another hover preview until the pointer leaves the marks.

[Slides](../slides/browser/slidesImportExport.ts) maps canvas objects to and from the presentation data supplied by the [Office extension](../../../../../extensions/office/README.md). Export uses the same ordered steps as presentation playback. PowerPoint presets and motion paths carry the click groups, delays, durations and later exits. Expanded groups animate their exported layers together. Complex layers use pictures, and custom easing and clipped scrolling can look different in PowerPoint. PDF and PNG show the static slide.

Import uses the asset ID for the editable deck. Reopening the same asset acquires the existing working copy first, preserving changes made after import. The original file stays in Assets.

[SlidesWorkspace](../slides/browser/slidesWorkspace.ts) assembles the page navigator, layout picker, tools and [SlidesView](../slides/browser/slidesView.ts). It commits page order and speaker notes to the document. The view owns the grid, rulers, thumbnails, notes UI and zoom. `CanvasEditorWidget.usePageView` scopes rendering, selection and insertion to the current slide. Scrolling changes pages in fit mode or during a presentation and pans the canvas after manual zoom.

[Slides actions](../slides/browser/slidesActions.ts) dispatch edits to the originating workspace and [SlidesTools](../slides/browser/slidesTools.ts). [View actions](../slides/browser/slidesActions.ts) operate on its view. Slides supports images, videos, links and snapshots of other canvas documents. Slides registers the bottom toolbar button with the shared [Ask Ash group](CONTEXT_MENUS.md#ask-ash).

Design and Slides share the [shape picker](../canvasEditor/browser/widget/canvasShapePicker.ts) and [ten shape tools](../canvasEditor/browser/canvasShapeTools.ts). The arrow changes the shape shown on the primary button. The primary button activates placement. [CanvasEditor](../canvasEditor/browser/controller/canvasEditorInputController.ts) places a default shape at the click or sizes it to a drag, then selects it. Escape cancels placement. [Whiteboard](../whiteboard/browser/whiteboardTools.ts) uses the same placement behavior with a single picker that activates the chosen tool.

Every artifact editor contributes the same [Comment split button](browser/artifactComments.ts) to `Menus.SessionsEditorTitle`. The primary button toggles comment mode for the current pane. A filled comment icon marks the active tool. The outline follows the current slide, scene or editing area. The cursor uses the profile initial, falling back to the display name or email of a single connected account. If no identity is available, it shows a plain comment bubble. **Show all comments** starts that mode and opens the [ResourceComments](../../../workbench/contrib/comments/browser/resourceComments.ts) list. Closing the list keeps the mode active. **Hide comment pins** changes marker visibility independently. Escape dismisses the active popup first, then exits comment mode. Selection toolbars can start a discussion directly without changing the mode.

[Comment pins](browser/artifactCommentPin.ts) use the same bubble as the review cursor. Each post records an opaque author ID and the display name available at posting time. A single connected account has the same ID across profiles. With no unique account, the editor uses the local profile ID shared with existing Docs comments. A pin shows the original author's initial even after replies, renames or deletion of the first message. The viewer's own pins are green. Other authors get a stable color from their ID. Legacy messages without an ID use a neutral bubble. Hover previews the discussion and clicking opens its thread. Resolving a thread hides the pin.

Canvas comments follow shapes, pages, motion scenes or canvas points. Sheets stores threads by worksheet and cell. Data stores threads on the dashboard or by stable widget or source ID. Reordering a widget keeps its thread. Removing its target removes the thread. Docs keeps text anchors and document history in Arkdown. All editors use the same popup for adding, reading, editing and resolving discussions. Ask Ash adds a thread or all open threads and their locations to the chat draft. Posting a comment leaves the draft untouched.

Canvas workspaces mount `FloatingToolbar` on the stage with `Menus.ArtifactFloatingToolbar`, keeping `CanvasEditorWidget` independent of bottom chrome. Each workspace registers its own bottom tools, keeps main editing tools visible and moves secondary actions and grouped controls into the overflow menu.

2026-11-14，Windows x64 当前源码构建（`a1e661125e`）通过 Desktop／App Server 自托管三步验收：Design 工具栏水平中心误差小于 2 CSS px，Motion 时间线与工具栏间隔 16 CSS px，切换 Code、Draw、Design 后只保留一条工具栏并隐藏时间线。语言包上限已修复，完整 Desktop 构建通过。复跑脚本为 `.build/ash-playwright-mcp/artifact-toolbar.cjs`，证据为 `.build/ash-playwright-mcp/evidence/artifact-toolbar-2026-11-14T13-22-03-039Z/report.html`；原始双窗口录像与 trace 保留在同目录。缺少 ffmpeg／ffprobe，未生成字幕视频。本轮未重跑完整单测编译。

## 开发与测试

手动测试在开发环境中打开或新建真实文件。自动化测试显式加载[作品夹具](../../test/browser/fixtures/artifactExamples.contribution.ts)，覆盖普通文档、画布和表格的打开、编辑、保存、恢复和删除。

## Ownership and maintenance

Start from the user operation. [Artifacts](browser/artifact.contribution.ts) registers Library navigation, shared actions, draft storage and properties toggles. Each editor registers its own inputs and capabilities. [Canvas Editor](../canvasEditor/browser/canvasEditor.contribution.ts) owns the canvas pane, services, views, keyboard commands and accessibility providers.

Add a tool in its feature contribution. Reuse a workspace when only the tools or presentation differ. Register a new editor pane when the input requires its own loading, editing or save lifecycle. The [layer tests](../../../../../test/architecture/layer-boundaries.test.ts) check dependency direction and static runtime cycles. The [canvas tests](../../test/browser/canvasEditorWidget.test.ts) cover concurrent opens, cancellation, reference disposal, undo and file I/O.

| Change                            | Owner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library card, pin or preview      | [ArtifactCatalog](browser/artifactCatalog.ts) defines cards and sources. Sources opt into pin lookup by identity type. [ArtifactsWidget](browser/artifactsWidget.ts) owns the grid, sorting and draft origin. [Canvas cards](../canvasEditor/browser/canvasEditorCommands.ts) adapt saved packages and standalone workspaces.                                                                                                                                                                                                                                                                                                                                                                                               |
| Chat creation, binding or restore | [Draft providers](common/artifactDraftService.ts) own creation. [Stored drafts](browser/artifactDraftService.ts) share revision checks between edits and version restores. [Session entries](browser/artifactSessionEntry.ts) associate a draft or saved resource with a thread. [Canvas editor commands](../canvasEditor/browser/canvasEditorCommands.ts) construct entries and restore tabs.                                                                                                                                                                                                                                                                                                                              |
| Editor toolbar or context menu    | [ArtifactEditorTitle](browser/artifactEditorTitle.ts) supplies document state and actions to the shared [EditorToolbar](../../../workbench/browser/parts/editor/editorToolbar.ts). [Title actions](browser/artifactTitleActions.ts) supply live document commands for More Actions and register Code handoff. [Toolbar actions](browser/artifactToolbarActions.ts) show Share when a pane explicitly supplies a source. [Context actions](browser/artifactContextActions.ts) register menu entries. [ArtifactContextMenu](browser/artifactContextMenu.ts) opens menus. [Action view items](browser/artifactActionViewItems.ts) render labels, inputs and shortcuts. Each editor validates its target before making changes. |
| Canvas kind or workspace          | [Canvas kinds](../canvas/common/canvasKinds.ts) map persistent identities to modes. [registerCanvasWorkspace](../canvasEditor/browser/canvasEditorCommands.ts) records the constructor and [document options](../canvasEditor/browser/canvasDocumentOptions.ts) in one entry. Motion uses a fixed scene in its own workspace.                                                                                                                                                                                                                                                                                                                                                                                               |
| Per-editor interaction            | [CanvasEditorWidget](../canvasEditor/browser/widget/canvasEditorWidget.ts) owns [contributions](../canvasEditor/browser/canvasEditorBrowser.ts), selection, [input](../canvasEditor/browser/controller/canvasEditorInputController.ts) and the [canvas view](../canvasEditor/browser/widget/canvasEditorView.ts). Each pane owns its [viewport](../canvas/common/canvasGeometry.ts) and [pointer capture](../../../base/browser/globalPointerMoveMonitor.ts). [Configuration](../canvasEditor/common/canvasEditorConfiguration.ts) registers profile preferences.                                                                                                                                                           |
| File format, edit or undo         | [CanvasDocument](../canvas/common/model/canvasDocument.ts) validates and serializes immutable snapshots. [DocumentCommands](../canvas/common/commands/documentCommands.ts) applies edits through [CanvasModel](../canvas/common/model/canvasModel.ts). Use its index for live objects and `replaceShape` for a single edit. [mapCanvasShapes](../canvas/common/model/canvasShapes.ts) supports batch edits on immutable trees. [Canvas edits](../canvas/common/commands/canvasEdits.ts) and [worksheet edits](../sheets/common/worksheet.ts) apply tool requests without a browser.                                                                                                                                         |
| Saving and version history        | [CanvasWorkingCopy](../canvasEditor/browser/workingCopy/canvasWorkingCopy.ts) owns revisions, media and conflict checks. [Version history](browser/artifactVersionHistory.ts) persists revisions. [The dialog](browser/artifactVersionDialog.ts) compares and restores them.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Import and export                 | [Artifacts](browser/artifactExport.ts) builds actions from contributed formats. [Source actions](browser/artifactSource.ts) route files to registered contributors. [Archive I/O](browser/artifactArchive.ts) owns the ZIP envelope. [Canvas source](../canvas/browser/storage/canvasSource.ts) owns native blocks and media. See [export responsibilities](../../../../../docs/design/export.md#responsibilities).                                                                                                                                                                                                                                                                                                         |

[Docs](../docs/browser/docs.contribution.ts), [Sheets](../sheets/browser/sheets.contribution.ts) and [Data](../data/browser/data.contribution.ts) register independent panes. Sheets and Data register a [stored draft and editor](browser/artifactDraftCatalog.ts) and share the [draft pane](browser/artifactDraftEditor.ts).

Register a [canvas contribution](../canvasEditor/browser/canvasEditorBrowser.ts) from the feature's `*.contribution.ts` with its constructor and supported kinds or mode. The widget creates and disposes the instance. Use `getContribution(Constructor)` to access that editor's instance.

[Pointer input](../canvasEditor/browser/controller/canvasEditorInputController.ts) converts coordinates and uses the shared pointer monitor. A matching pointer release commits the preview. Cancellation, lost capture or disposal discards it. [Geometry](../canvas/common/canvasGeometry.ts) stays independent of editor features. The [web canvas host](../../../workbench/contrib/canvases/common/canvas.ts) owns session web pages separately.

[Design](../design/browser/design.contribution.ts) supplies interactions, code and [website export](../design/browser/designExport.ts). [Slides](../slides/browser/slides.contribution.ts) owns page tools and presentation. [Whiteboard](../whiteboard/browser/whiteboard.contribution.ts) owns board tools and connectors. [Motion](../motion/browser/motion.contribution.ts) owns playback and the timeline. Shape and animation data must survive a round trip even when a tool is unavailable.

## 与 Editor 的关系

Design 与 Editor 共用 Base、Platform 提供的生命周期、控件、配置、主题和快捷键设施。文件与窗口关闭通过已有服务接入 Sessions。`CanvasModel` 使用对象层级、空间变换和路径节点表达内容；Editor 的 `TextModel` 使用文本位置与文本编辑语义，两者各自拥有模型和历史。

Text and formatting live in the canvas document. [CanvasTextEditor](../canvasEditor/browser/widget/canvasTextEditor.ts) tracks the caret, selection, pending styles and IME composition for one pane. It uses native text input and commits changes through the document command history. Double-click, Enter or F2 edits existing text. The Text tool creates an auto-width box on click or a fixed box on drag.

Typography 面板面向整层或当前字符选区，显示混合值，支持字体、粗细、斜体、颜色、装饰、大小写、行高／字距及 px／% 换算、段落、列表、方向、换行策略和垂直裁剪。字体列表按用户点击通过 Base 的 `getFonts` 查询；字体、OpenType 特性和可变字体轴使用运行环境实际可用的字体。选区可引用本地或已接受的库样式，局部强调保留引用；复制使用文本和受限富文本，外部 HTML 只读取文本与允许的排版属性。

`canvasTextRendering.ts` 统一画布、编辑覆盖层和 HTML 导出的字体排版。浏览器测量通过模型端口进入 Auto Layout、尺寸限制与交互预览；字体载入后重算当前文档和历史的派生几何，不添加撤销步骤。自动宽度保留显式段落，自动高度随固定宽度换行，固定尺寸允许溢出；截断与最大行数只影响显示。SVG 的文字使用 XHTML `foreignObject` 保留浏览器排版，依赖支持该 SVG 特性及相同字体的查看器；HTML 使用可重排的文本 DOM。

## Canvas document lifetime

[CanvasWorkingCopyService](../canvasEditor/browser/workingCopy/canvasWorkingCopyService.ts) separates discovery from editing. The catalog reads and validates manifests and retains only card metadata. Discovering a saved package never loads embedded media or registers a working copy. A failed directory can be retried while other kinds remain available. Standalone workspaces with an existing autosave pointer can restore their own file. Empty ones are created on first use.

A known `ash-artifacts:/<kind>/<id>` URI selects one package. Legacy commands and pins with only an ID first consult known entries. For an unknown ID the resolver probes candidate paths and requires a unique match. A restored tab can resolve its label without mounting a pane. [CanvasEditor](../canvasEditor/browser/canvasEditor.ts) retains the existing `sessions.editor.artifacts` ID. The standalone `/sites` path keeps its separate storage identity and opens in Design.

Editors, previews, snapshots, Chat tools and Share hold an `IReference<CanvasWorkingCopy>` until their asynchronous operation completes. A hidden pane keeps its reference. Clearing the input releases it. [FileWorkingCopyManager](../../../workbench/services/workingCopy/common/fileWorkingCopyManager.ts) releases an unedited saved package after the last reference closes. The window keeps newly created and edited copies for undo, autosave and retry. Deleting an artifact retires its model while writes are locked.

[CanvasEditorService](../canvasEditor/browser/canvasEditorService.ts) tracks visible editors for Layers and Properties. Each pane owns its selection, viewport and current page. Multiple panes on the same resource share edits and undo history. Hiding a pane cancels gestures and pauses playback. Disposing it releases its widgets, subscriptions and preview URLs.

[Design](../design/browser/designWorkspace.ts) offers Desktop, Phone, Letter, Square, Portrait and Landscape in the first-frame picker. The picker uses `CanvasEditorWidget.addOverlay` to stay outside the viewport transform. On a populated canvas, the **Frame presets** context submenu inserts another frame from the same list.

**Create size variants** copies a selected top-level frame into three editable frames at 1080 × 1080, 1080 × 1920 and 1200 × 628. The copies preserve the artwork’s proportions and center it within each frame. One undo removes the batch. Locked frames, components, instances and motion scenes are excluded.

| 状态                                     | 持有者                              | 保存进文件                     |
| ---------------------------------------- | ----------------------------------- | ------------------------------ |
| 对象内容、几何、层级和绘制顺序           | `CanvasModel` 的文档快照            | 是                             |
| 素材身份、不可变版本、图片引用和裁切     | `CanvasModel` 的文档快照            | 是                             |
| 原始图片字节                             | `CanvasWorkingCopy`                 | 素材文件；恢复备份同时保留字节 |
| 图片预览 URL                             | 每个 Widget 的 `CanvasMediaPreview` | 否；不作为永久引用             |
| 撤销重做历史                             | `CanvasModel`                       | 否                             |
| 选中对象、当前路径节点                   | 每个 Widget 的 `CanvasSelection`    | 否                             |
| 缩放和平移                               | 每个 Widget 的 `CanvasViewport`     | 否                             |
| 指针捕获、视口手势                       | `CanvasEditorInputController`       | 否                             |
| 对象拖拽预览                             | `CanvasEditorInputController`       | 否                             |
| 未提交绘制预览                           | 绘制 contribution                   | 否                             |
| 动画播放时间                             | Motion contribution                 | 否                             |
| 当前工具与模式                           | 每个 Widget                         | 否                             |
| 文件 URI、读取版本、已保存内容和操作状态 | `CanvasWorkingCopy`                 | 否                             |

Library canvases live under `Artifacts/<kind>/<id>/` in the profile. Standalone workspaces use `ash-artifacts:/<mode>` and store a pointer to `Artifacts/<id>/`. The last segment is a UUID. Discovery, ownership checks and automatic saves use that same identity.

The workspace stores the tab order and active identity separately from Code working sets. Shutdown waits for pending saves. A failed save keeps the document open for retry. Export and publish are explicit actions. If a conflict prevents saving on close, Save a copy preserves the local edits.

普通图片查看的类型识别、显示解码和尺寸读取由 [Base 浏览器图片工具](../../../base/browser/image.ts) 提供；`ImageResource` 创建并释放视图所用的对象 URL。[Workbench 图片预览](../../../workbench/contrib/mediaPreview/browser/imagePreviewEditor.ts) 和 Design 共用这套能力。普通文件查看负责适应窗口、原尺寸和缩放。Design 导入通过 [素材服务](../../../platform/assets/common/assetService.ts) 使用 Rust 入库结果，前端不生成正式素材元数据；Design 保留素材版本引用、裁切和文档历史。两种视图分别拥有预览资源，关闭一处不影响另一处；URL 不保存进文件，也不作为素材身份。Library 消费同一模块，预览资源随其页面可见性释放，不需要导入 Design。

Library 面向整个产品收集、查找和整理素材，Design 文档保存采用的确切素材版本及使用方式。设计模型不属于聊天记录，Library 的素材目录也不属于某个 Design Widget。Library 已提供图片目录、导入、搜索、收藏与集合；[Rust 素材领域](../../../../../crates/assets/src/lib.rs) 已提供原件入库、不可变版本与分块读取，Design 从文件导入时使用该领域，原始字节随设计包保存。Library 的“用于 Design”由窗口装配打开设计页并调用编辑器的素材采用入口；Design 通过共享素材服务读取确切版本，将原件纳入工作副本。同一素材版本可产生多个独立图片对象，文档只保存一份素材版本条目。Design 不持有另一份全局目录，Library 不导入 Design 的编辑模型。规划见 [DESIGN.md](DESIGN.md#library-与编辑器的归属)。

## 编辑与几何约定

文档坐标使用设计像素，100% 缩放时一个设计单位对应一个 CSS 像素。网格间隔为 12 个设计单位，显示设备的像素密度不改变文档几何。对象按数组顺序从后向前绘制，命中检测从前向后查找。旋转使用绕对象中心的顺时针角度。

路径节点及其控制点保存为对象宽高的比例；属性面板显示路径局部像素。这样改变对象尺寸时，曲线随对象一起缩放。分组子对象使用组内坐标；当前文件格式支持组的旋转与等比缩放，解组时将组变换合并进子对象的位置、尺寸和旋转。等比缩放保证解组后的子对象仍能用现有几何字段表达。

画板是固定交付范围，拥有背景和裁切开关；子对象使用画板局部坐标。自由布局画板默认在改变宽高时保留子对象几何；子对象可设置水平、垂直约束，分别保留起始边、中心、末端边、两侧边距或按父尺寸比例缩放。组保持等比尺寸，只提供位置约束。移动或旋转画板带着其内容一起变化。图层视图可选择画板内的子对象，画布方向键和拖动使用同一世界坐标方向。分组仍作为整体选中，解组后恢复子对象编辑。

导入支持 PNG、JPEG 和 WebP。图片对象引用素材及其版本，保存自己的位置、尺寸、旋转和归一化源图裁切范围。裁切通过属性区的百分比输入修改，保持原图字节完整；复制图片产生新对象身份，共享同一个素材版本，各处可以独立裁切。当前尚未实现 SVG 素材、视频导入、素材版本替换或 Library 选择器。

图层可重命名、复制、前后移动或置于顶层／底层；复制容器递归分配新对象身份，图片继续引用同一素材版本。多选对齐和等间距分布以同一父级内的旋转包围框为依据，单个对象可相对父画板对齐；自动布局内的位置由画板控制。Ctrl／Command+D 复制，Ctrl／Command+方括号调整层级，加 Shift 移至顶层／底层。属性区的“排列”提供相同操作和对齐、分布入口。

Shift+A 为所选画板添加横向自动布局，或将同级选区包入新画板。属性区支持横向／纵向／网格、间距、四边内边距、主轴与交叉轴对齐、固定尺寸和适应内容；子对象支持固定或填充容器，组保留等比尺寸。填充容器会将父画板的对应尺寸切换为固定；适应内容会将该轴的子对象切换为固定尺寸，避免循环依赖。直接修改宽高也会将该轴切换为固定。移除自动布局保留当前几何与子对象身份。

布局参数 `autoLayout`、子对象 `sizing`／`gridCell`、尺寸限制 `sizeLimits`、自由画板 `constraints` 和图层 `name` 是版本 2 的可选对象字段，旧文档缺省行为保持不变。[layout.ts](../canvas/common/model/layout.ts) 在模型提交时自内向外测量适应内容的画板，再分配填充空间，并在自由画板缩放时应用约束。布局结果与参数在同一个不可变快照内提交；画布、命中、保存和导出读取同一份已解析几何，撤销恢复整次操作。横向布局支持换行，纵向布局支持换列，主轴空间不足时按图层顺序分行，跨行间距单独设置；填充对象以最小尺寸参与换行，并在各行内重新分配空间。最大尺寸可以限制适应内容的画板并触发换行。嵌套布局先分配确定的尺寸，再测量内容变化。自动布局子对象可通过图层层级操作改变顺序；画布拖动重排仍待实现。

网格使用 `autoLayout.grid` 保存行列轨道：固定像素、适应内容、按比例填充；默认自动增加／减少行数，也可保留指定行数。`gridCell` 保存子对象跨行跨列、格内对齐及手动定位的行列。自动定位按图层顺序从左到右、从上到下寻找不重叠的单元格；手动定位保留空格，冲突对象顺延并按需增加行。轨道数量减少时保留所有子对象。网格的“排列”对齐作用于各对象自己的单元格。

`sizeLimits` 为自动布局画板及非分组子对象保存可选最小／最大宽高；清空属性输入可删除限制，最小值大于最大值的输入被拒绝。固定、适应内容和填充均受限制；填充对象达到边界后，剩余空间重新分配给其他填充对象。空间不足时保留最小尺寸，是否裁切由画板决定。画板至少容纳自己的内边距。HTML 导出使用对应的 flex-wrap、grid 轨道／跨格与 min/max CSS，并保留可编辑 JSON；SVG 使用同一份已解析几何。

共享工具栏、属性贡献和键盘修改通过 `DocumentCommands` 到达 `CanvasModel.applyEdit`。模型每次提交一个不可变快照，清除 redo 分支并通知 Widget 更新。撤销与重做由同一个模型执行。

填充色块打开共享 `base/browser/ui/colorPicker` 组件。颜色组件拥有二维选色、色相、不透明度和 Hex、RGB、CSS、HSL、HSB 输入；Design 属性贡献提供文档色板和当前编辑器最近使用的颜色，并拥有填色预览。切换格式不提交文档编辑。拖动只更新当前画布预览，松手时通过公共命令一次提交；取消或隐藏编辑器丢弃尚未提交的预览，其他文档编辑会关闭面板。浮层由窗口 ContextView 托管，键盘帮助和颜色文本视图沿用 Design 的无障碍详细程度设置。

拖拽过程中，共享输入层和绘制贡献只更新预览。指针释放时一次提交全部受影响对象；Escape、取消捕获或取消手势丢弃预览。其他视图提交文档或开始文件操作时，会取消当前视图的预览，保持渲染与已提交状态一致。文件替换会清空编辑历史并重置每个视图的选区；普通编辑保留仍存在的对象选择。

组件继续使用 `frame`，通过 `component.kind` 区分主组件与组件集，实例通过 `instance.componentId` 引用本地或已接受库版本中的主组件。`CanvasModel` 在同一个提交中记录显式覆盖、解析布局并同步实例；继承子对象用 `sourceId` 对应主组件图层，`overrides` 只列出自有字段，值仍保存在对象上。实例展开后的不可变树用于画布、导出和删除来源后的恢复，不另建组件内容仓库。实例子对象保持稳定 ID；主组件结构变更同步增删，实例内部禁止增删、重排、位置及约束编辑。

组件集只包含主组件；命名属性与各变体的属性值组合均需唯一，允许不完整的组合矩阵。实例切换按图层名称和层级匹配覆盖；文字内容保持，原始样式不同的变体采用目标样式。嵌套实例继承外层主组件已应用的覆盖，显式替换才改用新来源；分离保留内层关联。恢复主组件、重置单项或全部覆盖、推送到主组件都经过文档历史。循环引用在文件解析和组件替换／推送边界拒绝。组件能力由 `ComponentCommands` 提供，属性面板与快捷键只调用命令；可编辑 JSON 保留全部关系，HTML/SVG 导出使用已解析的外观。

变量集合、四类变量（颜色、数值、字符串、布尔值）、样式和已接受的组件库版本保存在文档的可选 `resources` 中。集合拥有模式和默认模式；属性绑定只保存变量身份，同类型别名可跨集合，按目标集合的有效模式解析，循环别名在提交前拒绝。页面模式经图层树继承，图层显式模式优先。`CanvasModel` 在同一个提交中解析资源、组件和布局，画布、命中检测、保存与导出共同使用已解析外观。隐藏子图层保留归属，但不占自动布局空间。

填充、文本、阴影和布局网格样式保存属性组合，可在样式内部引用变量。修改样式定义更新所有引用，直接编辑图层属性解除受影响的绑定或样式；删除引用保留当前外观。实例的变量绑定、样式引用和模式覆盖按单个属性记录，避免阻断其他属性从主组件继承。样式、变量和库操作均由 `ResourceCommands` 提交，不在属性控件内维护文档内容。

组件库通过现有文件服务发布为 `.ash-design-library` 文件，包含可复用组件树、变量、样式和媒体；普通画布内容不发布。库快照内已展开依赖，导入前验证结构和媒体摘要。发布不修改消费者；检查更新仅暂存候选版本，属性面板显示定义差异及组件前后预览，接受后一次提交文档历史。停用库只隐藏选择器资源，已有引用仍解析；被新版本移除的资源保留最近外观。库来源为工作区文件，支持已有本地或远程文件服务，不包含团队云目录或权限管理。

## 文件与导出

Choose **Ash source file (.ash)** in Properties or a card's Export picker. Send the file to the recipient, who can open it with **Your library → New → Import Ash file…**. See the [archive layout](../../../../../docs/design/export.md#file-layout-and-validation) and [internal file contract](../../../../../docs/research/canvas-open.md#file-contract).

`fill` 使用 sRGB 六位 `#RRGGBB` 或带不透明度的八位 `#RRGGBBAA`。纯色仍保存六位值，透明色保存八位值，画布、SVG 和 HTML 导出读取同一填色值。颜色输入格式是编辑器显示方式，不改变保存格式。

A save captures a snapshot, writes immutable media and blocks, then writes the manifest with the expected revision. Only the successful manifest write advances the saved baseline. Later edits remain dirty. Export captures the complete snapshot without changing the saved baseline. Import assigns new document and artifact IDs while keeping object identities intact.

File notifications match the physical manifest or an ancestor. Unscoped notifications recheck every saved copy. A burst schedules one read per affected copy. A newer notification or a change to the saved baseline invalidates any pending result. Backups include a JSON snapshot and media bytes. An unloaded movie may reference the exact saved revision. Portable attachments include the movie bytes. Undo history can still refer to removed images, so the working copy keeps the media until disposal.

An object's optional `motion` stores the duration in milliseconds, a loop flag and strictly ordered keyframes between 0 and 1. Each keyframe records the position in parent coordinates, rotation and opacity. Keyframe edits share the document's undo history. The format version identifies the file structure, the edit token identifies the current model state and the file revision guards writes.

The Artifacts picker uses the existing file dialog and file services. Desktop and connected browser windows can access workspace files. Standalone browsers use the folder the user authorizes. Cross-window writes check the saved revision.

[Canvas file actions](../canvasEditor/browser/controller/canvasFileActions.ts) read the formats contributed by each workspace and add the editable Ash package. The initial choices are SVG for Design, PPTX for Slides and PNG for Whiteboard. Exports use document coordinates and embedded media. [SVG export](../canvas/browser/export/canvasSvgExport.ts) retains vector structure, omits editor overlays and includes overflow from unclipped frames.

## 模式与 Agent 使用

底部工具栏位于画布中央，选区与移动画布、矩形与椭圆分别通过组合下拉按钮选择，各组保留最近使用的工具。钢笔、文字与三个模式使用图标按钮，模式切换发生在当前设计标签页内。缩放使用 Ctrl 加滚轮或加减号快捷键。绘制模式的钢笔拖动生成自由线条；设计模式的钢笔点击放置锚点，拖动生成对称曲线控制点，Enter 完成，Escape 取消。图形工具拖动绘制，文字工具点击放置。绘制预览不进入模型，完成时只提交一次。

工具栏提供添加画板和导入图片，快捷键分别为 F 和 I；Motion 模式禁用这两个操作。选中画板后导入放在其中心，否则放在当前视口中心。对象中心落入画板时，新对象转换为对应画板的局部坐标。

Motion 模式选中对象后可添加起止帧、拖动时间滑块添加中间帧、编辑位置、旋转和透明度，设置时长与循环，并播放文档。帧间采用线性插值，拖动时间不产生文档编辑。移动或组合对象时同步转换其关键帧坐标。组合有自身动画时需先移除该动画才能解组，因为现有格式不能无损合并父级和子级动画。播放状态与时间属于每个贡献实例，切换模式、隐藏页面或释放组件停止播放。

## 当前能力与验证入口

已具备矩形、椭圆、文字、贝塞尔路径、画板、PNG/JPEG/WebP 图片导入、独立裁切、多选、分组、图层命名与复制、层级调整、对齐与等间距分布、横向／纵向自动布局、自动换行、行列网格、最小／最大尺寸、主组件与实例、覆盖重置与推送、多属性变体、变量集合与模式、变量别名和属性绑定、四类样式、组件库发布与更新审核、画板尺寸约束、几何与属性编辑、撤销重做、素材包打开保存、关键帧动画编辑与播放、SVG、PNG 与静态网页导出。组尺寸按比例变化，画板尺寸变化保留子对象几何；文字支持画布内编辑、字符级富文本及字体排版。Agent 候选采用、视频和媒体工作流尚未实现。

无障碍入口由 contribution 注册：帮助说明可用工具和快捷键，内容视图以文本描述文档，关闭后恢复原焦点。Widget 提供键盘操作、属性输入标签和选区状态播报；文案沿现有 NLS 加载。

从仓库根目录运行：

```sh
pnpm run typecheck:renderer
pnpm run build:renderer
pnpm run test:unit --run src/ash/sessions/contrib/canvas/test/common/canvasText.test.ts --run src/ash/sessions/contrib/canvasEditor/test/common/canvasModel.test.ts --run src/ash/sessions/contrib/canvasEditor/test/common/canvasComponents.test.ts --run src/ash/sessions/contrib/canvas/test/common/canvasResources.test.ts --run src/ash/sessions/test/browser/canvasEditorWidget.test.ts --run test/architecture/layer-boundaries.test.ts --run test/architecture/ui-styling-ownership.test.ts
pnpm run test:smoke:browser --grep 'Sessions Design'
pnpm run test:smoke:ui --grep 'Sessions Design'
pnpm run test:smoke:desktop --grep 'Sessions Design'
```

单元测试覆盖文档校验、素材引用、历史、分组与画板变换、命中检测、文件冲突、保存期间编辑、另存身份、图片备份、损坏素材拒绝、中文标签、多个视图的状态隔离和释放。Playwright 场景覆盖页面切换、主题与配置、键盘和指针操作、图片导入与独立裁切、素材包重开及 SVG/HTML 导出；桌面场景还验证移动整个包后的媒体读取。每个运行目标只执行适用的场景，分层检查约束空间数学、模型和页面之间的依赖。

### 矢量与路径

`canvasDocument.ts` 保存主轮廓及额外 `subpaths`、控制柄镜像和描边属性；`canvasVector.ts` 负责纯曲线编辑，`VectorCommands` 经 `CanvasModel` 提交拓扑与转换。节点选区和框选留在编辑器选区／输入控制器，不进入文档。钢笔点击闭合、精确插点、角点／平滑、切开／连接／反向和节点多选共用撤销历史。

Boolean groups retain their editable operands. Subtraction uses the bottom layer as its starting shape and other operations take the top appearance. The renderer loads `ash-canvas-geometry` on demand. It computes cubic intersections, outlines, offsets and nested transforms in Rust. The canvas, flatten command and export share contours cached by immutable shape identity. A group can retain one operand. Removing the final operand also removes the group.

[Vector geometry](../canvas/common/model/canvasVector.ts) derives rounded corners from straight segments without moving the original anchors or handles. The smoothing value ranges from 0 to 1. The iOS preset uses 0.6. Short segments limit smoothing first, then radius. [Stroke geometry](../canvas/common/model/canvasVectorStroke.ts) measures width points along each contour in multiples of stroke width. Inserting a point preserves the interpolation slope. Editing, hit testing, outlining and SVG export use the same derived contours. Dashed strokes and branching networks use a constant width.

`canvasVectorStroke.ts` 统一解释闭合轮廓的内外描边和开放端点。SVG 以双倍居中描边和填充规则裁切内／外侧，轮廓化用相同轮廓执行交集／差集，孔洞遵循 nonzero／evenodd。开放子路径保持居中。箭头及独立端帽保存在锚点上，只有网络度数为 1 的顶点生成端点外观；反向与网络转换保留端点归属。宽度轮廓会移除箭头并将描边居中。

路径偏移复用浏览器几何引擎，先处理填充规则和孔洞，再按正负距离及方角／圆角生成路径。`VectorAppearanceWidget` 持有版本和选区约束下的临时预览；确认后重算曲线边界并通过模型提交一次编辑，取消不写入历史。偏移后完全消失的路径在确认时删除，撤销可恢复。

### 交互与播放预览

Design 在带有交互、滚动设置或流程起点的顶层画板右上方显示[播放按钮](../design/browser/artboardPlayButton.ts)。播放从该画板开始，跳转、弹层和滚动都显示在原位。上方的返回、重新开始和停止按钮控制本次播放。Escape 先关闭最上层浮层，再退出播放。「交互」面板中的「播放预览」仍可在整个编辑区播放并选择流程。

图层的 `interactions` 和顶层画板的 `flowStart` 随设计文档保存，共用 `CanvasModel` 的撤销历史；实例继承主组件交互，实例编辑可以覆盖交互。页面跳转目标是顶层画板，Change to 目标是同组件集的其他变体；删除目标同时清除连接，撤销恢复两者。未知外部目标保持不可执行。交互编辑器只通过编辑器的坐标转换与覆盖层接口绘制连线，不让共享 Canvas 依赖 Artifacts。

交互的 `actions` 是有序动作树，条件分支与变量表达式随同保存，表达式引用变量 ID。读取旧版单动作记录时只在文件边界迁移到动作数组；复制、删除目标和实例覆盖均遍历同一动作树。表达式采用受限语法与类型检查，不执行脚本。

`InteractionPlayback` 为每次预览单独持有导航历史、浮层栈、变量覆盖值和模式。变量绑定及别名复用资源解析器；运行时写值不修改资源定义。动作按序求值，浏览器在一个动画完成后才继续迭代下一动作；条件采用首个匹配分支。重启丢弃运行状态，临时悬停/按压恢复快照。自定义弹簧保存质量、刚度、阻尼和初速度，由物理响应决定回弹及收敛时长。Change to 复用组件实例的继承与覆盖解析，只替换触发热点最近的实例，其他实例及文档保持原状。预览不写入文档；关闭、切换工作空间、替换或编辑文档均释放计时器和动画。Smart Animate 在相同父层级内按图层名称匹配，未匹配内容溶解；系统减少动态效果时即时完成过渡。Artifacts 无障碍帮助及可访问内容同时覆盖交互面板和当前播放状态。

画板的 `overflowDirection` 选择无滚动、水平、垂直或双向；图层的 `scrollPosition` 选择随父层滚动、固定或粘性，`layoutPositioning: absolute` 在自动布局中忽略流式尺寸和排布。固定层排在同级滚动内容上方；粘性层保持原有顺序，到视口顶端停住，并受直接父层的下边界约束。`scrollTo` 可指向同屏任意后代图层，属性选择器列出滚动画板的直接子层，连线可指向更深的图层。滚动过渡保存即时或动画设置，复用缓动与自定义弹簧。

滚动偏移仅由 `InteractionPlayback` 持有，按画板记忆并纳入临时交互快照；同名或名称包含共同 `/` 前缀的屏幕按相同父路径和图层名共享位置。导航动作的 `resetScroll` 清空目标及嵌套画板偏移，重启清空会话。预览支持滚轮、嵌套边界传递、拖动及键盘滚动，明确的 On drag 动作优先；滚动动画逐帧派生固定和粘性位置，不插值或回写设计坐标。可访问区域和热点遵循裁切范围，输入滚动不会重启延时动作。

### 分叉矢量网络与文字轮廓

路径可以切换为共享顶点与独立三次贝塞尔边组成的网络。`canvasVectorNetwork.ts` 拥有拓扑、精确拆分、节点移动及面遍历；网络模式不再保存原始 contour 坐标。区域填充引用边界标识，渲染时推导封闭面和孔洞，描边按分支连续遍历一次。画布钢笔可从任意节点分叉或连接已有节点，属性区提供节点、线段控制柄、区域填充与拆分／删除的键盘入口。所有修改经 CanvasModel 提交并进入同一撤销历史。

`canvasTextOutlines.ts` 在明确转换操作时读取本地字体，或使用用户加载的字体文件。浏览器的文本范围保留换行与对齐，HarfBuzz 负责字形替换、OpenType 特性和定位，Fontkit 读取字体变体与二次／三次轮廓。扁平化形成一个复合矢量层，轮廓化按字形生成子图层；字体不可用或字形只有位图时保留原文本并显示原因。异步操作检查文档版本和选区，保存结果只包含路径，不依赖字体文件。字体解析依赖按需加载。

### 渐变、多重填充与混合

`canvasPaint.ts` 定义从上到下排列的 `fills`；每项独立保存可见性、不透明度和混合模式。未提供 `fills` 的旧文件继续使用 `fill`；显式空数组表示无填充，设置填充叠层后不再回写旧颜色。填充样式、变量、组件实例和库更新沿用同一模型和撤销历史。线性、径向、角度、菱形渐变保存稳定色标 ID 和三个归一化控制柄；色标允许重合形成硬边，透明颜色采用预乘插值。

`PaintPropertiesWidget` 提供填充增删、复制、排序、色标与数值控制；选中的色标共用颜色选择器。画布控制柄、色标拖拽和轴上插点只预览派生结果，结束时提交一次编辑；键盘可以移动或删除色标。图层默认穿透，填充默认正常；图层正常模式隔离内部混合，填充不能选择穿透。引用颜色样式时禁用单独修改填充混合模式。

The SVG fallback, interactive previews and vector exports use `canvasPaintRendering.ts`. Linear and radial fills use SVG gradients. Angular and diamond fills embed PNG textures up to 2048 pixels on the long edge. Chromium renders Plus darker through an sRGB backdrop filter with embedded media. SVG viewers need CSS backdrop filter support for that mode.

行为依据：[Figma 渐变](https://help.figma.com/hc/en-us/articles/34208860210199-Use-gradients-as-a-fill-or-stroke)、[填充叠层](https://help.figma.com/hc/en-us/articles/360041003694-Guide-to-fills)、[混合与穿透](https://help.figma.com/hc/en-us/articles/360040667874-Apply-blend-modes-to-layers-fills-and-effects)。

### 阴影与模糊

`canvasEffects.ts` 拥有从上到下排列的效果列表。每个图层最多包含八个投影、八个内阴影、一个图层模糊和一个背景模糊；隐藏效果仍占用对应名额。阴影保存颜色与透明度、偏移、模糊、正负扩展及混合模式，投影另有透明区域后方显示开关。旧的单投影对象继续按原有外观渲染，第一次编辑时转换成列表。效果样式、库更新、组件覆盖、保存和撤销共用这个字段。

`EffectPropertiesWidget` 提供增删、复制、排序、显隐、数值输入和颜色选择器，所有控制可用键盘操作。矩形和椭圆支持扩展；画框、组件及实例需要启用内容裁切，并具有至少 1% 不透明度的可见填充。其他图层保留扩展参数，但不应用到渲染。

`canvasEffectRendering.ts` 在填充后、整层混合前组合 SVG 效果。投影位于内容后方，内阴影位于填充上方和路径描边下方，图层模糊作用于合成后的图层。背景模糊采样前方图层出现前的场景，排除已有背景模糊后再按当前轮廓裁切，避免重叠模糊累加。嵌入的背景快照保留旋转和容器坐标；预览滚动和动画重绘时重新采样。阴影与蒙版副本不携带交互图层标识。

支持均匀与渐进式图层／背景模糊。渐进式效果保存起点半径、终点半径和相对图层的两端位置；允许反向模糊、相等半径和范围外端点。属性面板可键盘输入半径与百分比坐标；画布支持端点与轴线拖动、Shift 方向吸附、Enter 切换端点、方向键微调及 Escape 取消，一次拖动形成一次撤销。方向重合时使用终点半径。SVG 使用最多 33 个高斯采样和权重插值近似连续半径，超出轴线两端采用对应端点半径，半径相同时直接使用均匀模糊。此近似共享于各输出，不宣称与 Figma 私有渲染器逐像素一致。画布、交互预览、SVG 和生成代码共用效果渲染；包含效果列表的图层及其容器在生成的 HTML 中使用 SVG，以保留叠加与裁切结果。导出边界包含阴影、模糊和未裁切子层的扩展范围。

行为依据：[Figma 图层效果](https://help.figma.com/hc/en-us/articles/360041488473-Apply-effects-to-layers)、[效果数据约束](https://developers.figma.com/docs/plugins/api/Effect/)。
