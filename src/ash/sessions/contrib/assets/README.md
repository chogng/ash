# Assets

[Assets](browser/assets.contribution.ts) 注册[本地素材存储](browser/assetLibraryService.ts)、[轮次素材上下文](browser/artifactAssetContextService.ts)、[素材操作](browser/assetsActions.ts)和[筛选与布局操作](browser/assetsViewActions.ts)。

The [Library section](browser/assetsWidget.ts) and [editor picker](browser/assetPickerWidget.ts) share queries from the [asset store](browser/assetLibraryService.ts). The section hosts Library search, filters and the [asset folder toolbar](browser/assetFolderToolbar.ts). The picker sends selected assets to the current editor independently of the section.

[引用解析](browser/assetReferences.ts)处理 `@` 提及语法与重名消歧，[工具搜索适配器](browser/artifactAssetSearch.ts)负责 `search_artifact_assets` 的查询分页、文本分片和缩略图编码。

## 资源库

The Library keeps search, filters and scroll position when its editor is inactive. Switching sections suspends paste and drag handling. Opening an existing card hides the catalog and adds a tab to the same group as Sheets, Docs and canvas documents. PNG, JPEG and WebP images open in the image viewer. Text and files without an available viewer use the [asset form](browser/assetForm.ts). Pasted text opens the form in the catalog.

The [asset editor](browser/assetEditor.ts) routes files by their original name and content type. Resource editors such as the PDF reader read the original through a [read-only file provider](browser/assetFileSystemProvider.ts). The card menu always offers **Save as** for the original file, including after a failed import.

In grid view, visible cards and folder covers show the first PDF page or the PowerPoint cover. Slides uses the embedded thumbnail when available and otherwise renders the first slide in presentation order. Previewing a PPT or PPTX creates no editable copy. Legacy PPT files support previews and saving the original. Files without a usable preview keep their icons.

The [Office extension](../../../../../extensions/office/browser/powerPoint/api.ts) reads the ZIP directory and the embedded cover from the original PPTX. The presentation worker receives a list of XML paths and requests individual parts from the host. The host validates the XML, strips external relationships and reads referenced media separately. Each operation allows up to 128 MiB of compressed parts and 128 MiB of expanded data. Unused parts do not count toward these limits.

The first successful [PPTX import](../slides/browser/slidesImportExport.ts) creates an editable Slides artifact with the first slide and the original page numbers of the remaining slides. Navigation loads pages in presentation order, even after a reorder. Autosave preserves loaded pages, edits and unresolved references. Opening the same card again uses the saved copy. Export, sharing and copying resolve the remaining pages first. Removing the source from Assets also saves the remaining pages before removing the file.

Slides imports layout and master artwork, styled text, basic geometry, pictures, speaker notes, local MP4 and WebM video, and supported animation cues. It discards embedded object payloads and reads supported previews separately. Equation previews can become groups of glyphs and lines. Original pictures remain pictures. Font substitutions, charts, effects, complex timing and unsupported objects may change or lose information during conversion.

在聊天中选中文字或加载图片后，选择“存到资源库”即可收藏。在画布编辑器中，右键点击文本框或图片，选择“存到资源库”即可保存文字或原图。[画布扩展](../canvasEditor/browser/controller/canvasObjectActions.ts)和[素材操作](browser/assetsActions.ts)分别提取选区内容，共用保存流程。素材保存在当前设备的用户配置中。打开文本可编辑名称和内容。悬停或聚焦素材时会显示复选框和“更多操作”按钮。点击按钮、右键点击素材或按 Shift+F10 可置顶、移除素材或重命名图片。

Each [image preview](browser/assetImagePreview.ts) uses the shared [ImageViewer](../../../workbench/contrib/mediaPreview/browser/imageViewer.ts). Left and Right open the previous or next matching image. Use the wheel or Plus and Minus to zoom, 1 for actual size, 0 to fit, and drag or Shift with arrow keys to pan. Copy and Save use the original image. Escape closes the active preview. The last tab returns focus to the catalog. The editor working set records asset IDs and tab metadata. Image bytes stay in the local asset library.

素材分区将素材集显示为文件夹，未加入素材集的素材直接显示在旁边。可将素材拖入文件夹，或勾选多张卡片加入已有素材集或新建素材集。在文件夹内导入文件或新建文本会直接加入该集。同一素材可加入多个素材集，编辑内容会在各集同步。从最后一个素材集移除素材或删除该集时，原素材会重新出现在素材分区。

## 在作品对话中使用素材

保存到资源库的素材默认可信，无需再次授权。七类原生作品都支持在聊天输入框中输入 @，从候选项选择素材集、图片或文本。普通文本里的 @ 和邮箱地址不会自动选中素材。

聊天草稿记录所选素材的 ID。改名后引用仍指向原素材。原素材被删除，或旧草稿只有 `@「名称」` 而没有 ID 时，输入框会提示重新选择。同名素材不会自动替代原素材。

固定的素材集会作为当前作品的对话默认值。用 @ 选中的素材只在本轮替代默认值。取消固定或删除该集即可清除默认值。

资源库暂时不可用时，普通消息照常发送，本轮跳过默认素材集。消息中明确选择的素材无法读取时，系统会保留草稿并提示重新选择。

没有选择素材且作品没有默认素材集时，模型不会收到资源库中的素材。模型通过 `search_artifact_assets` 搜索本轮选定的素材，获取文本、图片预览和素材 ID。Docs、Sheets 和 Data 可据此编写内容。Slides、Design、Whiteboard 和 Motion 还可以用 `libraryImage` 将原图副本插入画布。其他文件保留在资源库中。

## 作品编辑器

[Artifacts](../artifact/browser/artifactAssets.ts) 注册工具栏入口，在首次打开时将[编辑器素材选择器](browser/assetPickerWidget.ts)挂载到当前编辑器。各编辑器负责将素材插入作品。临时切换其他集不会更改固定设置，重新打开选择器会恢复固定的集。

在 Slides、Design、Whiteboard 和 Motion 中，点击卡片或将它拖到画布上即可插入副本。图片可拖到占位符或已有图片上。Docs 支持在文档中插入文字和图片。Sheets 将文字粘贴到选区，Data 将文字添加为看板卡片。Sheets 和 Data 的图片卡片可将图片复制到剪贴板。修改或移除素材不会改变已插入的副本。
