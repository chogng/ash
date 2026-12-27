import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactPropertiesView.js';
import { SheetsEditor } from './sheetsEditor.js';
import { getColumnName } from '../common/worksheet.js';

export class SheetPropertiesViewPane extends ArtifactPropertiesViewPane {
	public static readonly properties = {
		kind: 'sheet',
		title: 'Sheets properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.sheets.properties' },
	} as const;

	public static getHelp(): string {
		return localize('sessions.artifacts.sheets.propertiesHelp', 'Properties shows the row and column counts, the active cell and its value. Select a cell to inspect or edit its value.');
	}

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		const widget = pane instanceof SheetsEditor && pane.editorWidget;
		if (!widget || widget.source.kind !== this.contribution.kind) return;
		const { source, activeCell } = widget;
		const rows = this.field(localize('sessions.artifacts.sheets.rows', 'Rows'));
		const columns = this.field(localize('sessions.artifacts.sheets.columns', 'Columns'));
		const cell = this.field(localize('sessions.artifacts.sheets.activeCell', 'Active cell'));
		const value = this.field(localize('sessions.artifacts.sheets.value', 'Value'));
		store.add(autorun(reader => {
			source.version.read(reader);
			rows.textContent = String(source.rows.length);
			columns.textContent = String(source.columnCount);
			const { row, column } = widget.viewCell.read(reader) ?? activeCell.read(reader);
			cell.textContent = `${getColumnName(column)}${row + 1}`;
			value.textContent = source.merges.covered(row, column) ? '' : source.rows[row]?.[column] ?? '';
		}));
	}
}
