# Data dashboards

[Data](browser/data.contribution.ts) registers the [dashboard editor](browser/dataEditorWidget.ts) and [draft provider](browser/dataDraft.ts). A dashboard retains its source snapshots, queries and widgets together. [Artifact drafts](../artifact/README.md#drafts-and-history) provide revision checks, queued saves and history.

## Sources, queries and widgets

The [document validator](common/dataDocument.ts) checks the structure and references. [DataModel](common/dataModel.ts) applies edits.

- Each source stores raw rows, a header choice and provenance. `activeSourceId` selects the source for preview and export. Switching sources leaves the dashboard intact.
- A query refers to a source by `sourceId`. A metric, chart or summary table refers to a query by `queryId`. Text widgets store their own content. The widget list determines display order.
- When an editor change targets one widget that shares a query, it copies the query for that widget. Comments follow stable widget and source IDs through reorder. Removing a target removes its threads.

The [query engine](common/dataQuery.ts) combines the source's dashboard controls with the query filters before row calculations, grouping, aggregation, comparison, sorting and limiting. Calendar weeks start on Monday. A missing baseline or zero denominator gives an empty comparison.

[Source preview](browser/dataSourcePreview.ts) shows the underlying rows. Plain text tables keep the first record unless the source treats it as a header. CSV export uses all original rows of the active source. [Public sharing](browser/dataShare.ts) renders dashboard results.

## Replacing and refreshing data

Replacing existing data with a CSV import, TSV import or whole-table paste requires confirmation and a history checkpoint. [Source operations](common/dataSources.ts) can preserve a snapshot after unlinking the original file.

[Refresh](browser/dataRefresh.ts) reads a local CSV or TSV explicitly linked by the user. With headers, it remaps fields used by filters and charts by unique header names. Without headers, the column count must match. Ambiguous fields and read failures leave the previous snapshot intact.

## Bound tools

For a Data request in a root thread with no explicit skill, [Chat](../../../workbench/contrib/sessions/browser/chat/chatWidgetModel.ts) can select the bundled [dashboard guide](../../../../../crates/skills/assets/ash-data-dashboard/SKILL.md) if enabled and compatible.

[Data tool operations](browser/dataEdits.ts) use stable source, query and widget IDs. Field positions are one-based.

1. `read_bound_data` starts at `offset: 0`. Follow `nextOffset` until it is null. Each page contains original rows for the active source. Query results carry a separate preview of filtered values. Local file paths stay in the host.
2. `edit_bound_data` stages the batch against a copy and validates the references before saving against the read revision. `setFilters` changes the current source's filters. `setDashboard` replaces the query and widget lists together.
3. Refresh runs as a separate confirmed operation. The tool can request a refresh of the linked source without supplying a file path.

[Data model tests](test/common/dataModel.test.ts) cover source changes, query evaluation and dashboard edits. For a refresh change, exercise a reordered header, a conflicting header and a failed file read. Check that the last two preserve the prior dashboard.
