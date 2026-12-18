import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactPropertiesView.js';
import { ArtifactTableEditor } from './artifactTableEditor.js';
import { type ArtifactTableEditorWidget, getColumnName } from './artifactTableEditorWidget.js';

export abstract class TablePropertiesViewPane extends ArtifactPropertiesViewPane {
	public static getHelp(): string {
		return localize('sessions.artifacts.table.propertiesHelp', 'Properties shows the row and column counts, the active cell and its value. Select a cell in the table to inspect or edit its value.');
	}

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		const widget = pane instanceof ArtifactTableEditor && pane.tableWidget;
		if (!widget || widget.source.kind !== this.contribution.kind) return;
		this.renderTableProperties(widget, store);
	}

	protected abstract renderTableProperties(widget: ArtifactTableEditorWidget, store: DisposableStore): void;

	protected renderDimensions({ source }: ArtifactTableEditorWidget, store: DisposableStore): void {
		const rows = this.field(localize('sessions.artifacts.table.rows', 'Rows'));
		const columns = this.field(localize('sessions.artifacts.table.columns', 'Columns'));
		store.add(autorun(reader => {
			source.version.read(reader);
			rows.textContent = String(source.rows.length);
			columns.textContent = String(source.columnCount);
		}));
	}

	protected renderActiveCell({ source, activeCell }: ArtifactTableEditorWidget, store: DisposableStore): void {
		const cell = this.field(localize('sessions.artifacts.table.activeCell', 'Active cell'));
		const value = this.field(localize('sessions.artifacts.table.value', 'Value'));
		store.add(autorun(reader => {
			source.version.read(reader);
			const { row, column } = activeCell.read(reader);
			cell.textContent = `${getColumnName(column)}${row + 1}`;
			value.textContent = source.rows[row]?.[column] ?? '';
		}));
	}
}
