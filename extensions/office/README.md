# Office formats

`ash.office` is a built-in [Agent Window format package](../../src/ash/workbench/services/extensions/README.md).
The [manifest](package.json) identifies the package with `ashBuiltinFormats: true`.
The desktop and web editors compile the same modules into the application.
The binary Excel and PowerPoint libraries load in dedicated workers on demand.

Editors use `import type` from [common/api.ts](common/api.ts) for the three format
contracts. These declarations work in common code and workers without a DOM.
Browser code imports functions and classes directly from the public modules
listed in the table. Each format owns its `browser/<format>/api.ts` entry.
Other modules, including the shared package reader and worker entry points, are private.
The SDK supplies host utilities, including
[worker startup](../../sdk/builtin-editor/worker.ts) and
[cell addressing](../../sdk/builtin-editor/cellAddress.ts).

| Format                                  | Extension                                                                                                                                                                                   | Native editor                                                                                                                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Word](browser/word/api.ts)             | Reads, writes and patches DOCX, checks protection and renders the paginated Word preview.                                                                                                   | [Docs](../../src/ash/sessions/contrib/docs/browser/docsWorkingCopy.ts) owns Arkdown edits, undo, revision checks, the preview pane and the decision to restore a private draft.                                                  |
| [Excel](browser/excel/api.ts)           | Decodes selected XLS, XLSX and XLSM sheets, preserves formula anchors and cached values and converts calendar serials. The binary reader retains the workbook until the caller disposes it. | [Sheets](../../src/ash/sessions/contrib/sheets/browser/sheetImport.ts) owns selection, reference translation, formula support, format fallback, grid limits and undo.                                                            |
| [PowerPoint](browser/powerPoint/api.ts) | Reads covers and selected pages, converts legacy PPT for previews and writes PPTX layers and timing.                                                                                        | [Slides](../../src/ash/sessions/contrib/slides/browser/slidesImportExport.ts) maps presets to editable objects, reports approximations, supplies sampled curves and resolves outstanding pages before the source can be removed. |

[Assets](../../src/ash/sessions/contrib/assets/README.md) retains the original file.
Editors own their working copies and decide when to release a reader. A preview
does not create a working copy. All three formats use the same [Office package reader](browser/officePackage.ts).

Keep parser types and objects inside this extension. The PowerPoint worker
[projects each slide](browser/powerPoint/drawing.ts) into the
[presentation model](common/powerPoint.ts) before
posting it to the editor. Bounds use pixels, group children use local coordinates,
and pictures have media identifiers, a visible crop and a placement rectangle. The host reads media on demand.
Slides matches sampled motion to editable Canvas curves. It sends pixel offsets and
normalized times back to the extension, which encodes DrawingML timing and paths.
Both Excel readers return the same [worksheet data](common/excel.ts).
[Sheets](../../src/ash/sessions/contrib/sheets/common/importExcelWorksheet.ts)
builds a native worksheet, keeps formulas it can calculate and uses saved
values for unsupported formulas. It collects skipped formats after reading the
last cell because the XML reader decodes cells on demand.

The [Word text contract](common/word.ts) uses UTF-16
offsets into a single snapshot. The [patcher](browser/word/docxDocument.ts) preserves
unchanged runs and opaque parts. Package XML, relationships and field markers
stay private. Only opening a [Word preview](browser/word/layout.ts) loads the
pagination code and its styles. The editor supplies an image decoder and a mounted
preview container. HTML images carry positive pixel dimensions via standard HTML or CSS.
Docs supplies the source part name and namespace, and restores matching data only
for managed files. External imports read the standard document body.

The [layer checker](../../build/checker/layersChecker.ts) follows Office dependencies
through SDK re-exports and workers.
Office code must remain independent of editor implementations.

## Agent access

This package has no skills or agent tools. [Artifact context](../../crates/ext/app-tools/src/tools/artifacts.rs)
identifies the edit target. A native task uses the working copy even when it
was imported from an Office file. A confirmed desktop connection uses the bound
provider. The marketplace Word, Excel and PowerPoint skills describe external
file and application operations. A file supplied as reference material does
not change the destination of a native edit.
