# Sheets

[Sheets](browser/sheets.contribution.ts) registers the workbook editor and [draft provider](browser/sheetDraft.ts). The [shared draft service](../artifact/README.md#drafts-and-history) publishes saves. The workbook owns worksheets, edits and undo. The active worksheet determines what the grid, CSV export and chat tools read.

## Workbook and worksheet edits

[WorkbookModel](common/workbookModel.ts) keeps at least one visible worksheet. The [worksheet format](common/worksheet.ts) supports a simple grid of raw rows as well as a workbook with multiple sheets, sheet metadata and an active tab. [WorkbookJournal](common/workbookJournal.ts) can store a row snapshot with a journal of edits. Reopening validates the snapshot and reconstructs the original cell text, including filled formulas. History covers the entire workbook.

[Sheet actions](browser/sheetActions.ts) share edit checks between menus and shortcuts. [Tabs](browser/sheetTabs.ts) manage visibility, protection, ordering and the active sheet. [CSV import](browser/sheetImport.ts) fills an editable empty sheet or creates another sheet.

- A protected worksheet or range blocks both manual and bound edits. Removing part of a protected range leaves the rest protected. Unprotecting a sheet needs no password.
- [Cell addressing](common/sheetCells.ts) converts inclusive ranges to half-open offsets. A row or column change applies the same length edit to formulas, [links](common/sheetLinks.ts) and worksheet ranges. Insertion immediately after a range leaves its end unchanged.
- Named ranges belong to a sheet. The address picker can navigate to names on visible sheets. Renaming a range updates references. Deleting a name replaces its uses with cell addresses.
- A merge displays the upper-left value and preserves the covered cells for unmerge. Hiding gridlines leaves explicit cell borders intact. Only manually sized rows need stored heights. Double-clicking the row boundary restores automatic sizing.

## Calculation and display

The [formula bar](browser/sheetFormulaBar.ts) owns the address field, function picker and edit buffer. Rebuilding the surrounding navigation and [artifact toolbar](../artifact/TOOLBARS.md) must preserve an in-progress formula. The worksheet tabs sit below the grid, with floating controls over the viewport.

The [worker client](browser/sheetWorkerClient.ts) coalesces edits and sends one [calculation packet](common/sheetPacket.ts) at a time. A failed worker transaction retires the worker. The scheduler can finish locally in idle batches. [Formats](common/sheetFormats.ts) supply locale-sensitive display for the grid, clipboard and public page. [Conditions](common/sheetConditions.ts) match calculated values in rule order. The first matching conditional format wins. [Charts](common/sheetCharts.ts) store their range, type, title and geometry and derive values from the worksheet.

[Filter views](browser/sheetFilterViews.ts) present a read-only subset in display order and retain original row numbers. Named views use local workspace storage. Temporary views expire on exit. Filtering leaves the workbook and undo history unchanged.

| Operation                                     | Data used                                                                                                                                                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Copy from a filtered view                     | Visible selection in display order                                                                                                                                                                      |
| CSV export                                    | All raw cells of the active worksheet                                                                                                                                                                   |
| [Print preview](browser/sheetPrintPreview.ts) | Calculated values and formatting on [A4 pages](common/sheetPrintLayout.ts). Filtered views print visible records in display order and omit floating charts. A workbook change closes the stale preview. |
| Share                                         | Calculated values from visible worksheets                                                                                                                                                               |

## Reading the active worksheet

[`read_bound_artifact`](../../../../../crates/ext/app-tools/src/tools/catalog.rs) returns raw cells, including blanks and formula source, as `sheet-rows-json`. Set `object_id` to null. Omitting `sheet` or passing null starts at the first page. This [page request](../../../../../crates/app-server-protocol/src/protocol/app_tools.rs) reads up to 20 rows starting at B2.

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

[Page selection](common/sheetPage.ts) clips the inclusive A1 range to the worksheet. A null range selects the entire sheet. The zero-based row offset is relative to the selection. The row limit defaults to 100 and accepts 1 through 1000. The response reports the sheet name, full dimensions and actual range returned.

Pass the complete `sheet.next` object back as `sheet` until it is absent. Each page holds at most 32 KiB of UTF-8 rows JSON. A wide row can span rectangles. Append fragments of an oversized cell in order. `textOffset` and `textLength` count UTF-16 code units and page boundaries preserve surrogate pairs.

The revision includes the live workbook identity, active sheet and edit version. An unsaved edit outside the range or a reopened workbook invalidates the read. Discard partial results and restart on conflict. `edit_bound_sheet` accepts the same revision with **absolute, one-based** cell positions. Only an edit needs a full history snapshot.

## Verification

[Page tests](test/common/sheetPage.test.ts) exercise continuation and text boundaries. [Workbook tests](test/common/workbookModel.test.ts) and [journal tests](test/common/workbookJournal.test.ts) cover edits and persistence. Check the [editor](test/browser/sheetEditorWidget.test.ts), [calculation scheduler](test/browser/sheetCalculationScheduler.test.ts), [filter views](test/common/sheetFilterView.test.ts) and [print layout](test/common/sheetPrintLayout.test.ts) when changing displayed values.
