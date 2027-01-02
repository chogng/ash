import { loadSheetRuntime } from './sheetRuntime.js';
import { cellName } from '../common/sheetCells.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import type { IEditorPane, IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactProperties.js';
import { sheetLinkProperties } from './sheetActions.js';
import type { ArtifactEditorToolbarOptions } from '../../artifact/browser/artifactEditorToolbar.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import { ISheetWorkerStartup } from './sheetWorkerClient.js';
import { workbookVersions } from './sheetDraft.js';

export class SheetsEditor extends ArtifactDraftEditor<SheetEditorWidget> {
	private static widgetType: typeof SheetEditorWidget | undefined;

	static isWidget(value: unknown): value is SheetEditorWidget {
		return !!SheetsEditor.widgetType && value instanceof SheetsEditor.widgetType;
	}

	protected override readonly versions = workbookVersions;
	protected override readonly editorToolbarOptions: ArtifactEditorToolbarOptions = {
		responsiveBehavior: {
			// Reserve space for filter views, the address and formula input before fitting the actions.
			getAvailableWidth: () => Math.max(0, (this.getTitleControl()?.clientWidth ?? 0) - 180),
		},
	};
	private readonly worker = this.instantiation.get(ISheetWorkerStartup);

	override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		this.worker.prepare();
		const [{ SheetEditorWidget }] = await Promise.all([import('./sheetEditorWidget.js'), loadSheetRuntime()]);
		if (signal.aborted) return;
		SheetsEditor.widgetType = SheetEditorWidget;
		return super.setInput(input, signal);
	}

	protected override createWidget(document: Document, title: string, source: SheetEditorWidget['source']): SheetEditorWidget {
		return this.instantiation.createInstance(SheetsEditor.widgetType!, document, title, source, this.artifactEditorToolbar, () => this.showVersions(source));
	}
}

export class SheetPropertiesViewPane extends ArtifactPropertiesViewPane {
	public static readonly properties = {
		kind: 'sheet',
		title: 'Sheets properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.sheets.properties' },
	} as const;

	public getPropertiesHelp(): string {
		return localize('sessions.artifacts.sheets.propertiesHelp', 'Properties shows the row and column counts, the active cell and its value. Select a cell to inspect its value and link. Use Go to or Copy link to selection for ranges.');
	}

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		if (!(pane instanceof SheetsEditor)) return;
		const widget = pane.editorWidget;
		if (!widget) return;
		const { source, activeCell } = widget;
		const rows = this.field(localize('sessions.artifacts.sheets.rows', 'Rows'));
		const columns = this.field(localize('sessions.artifacts.sheets.columns', 'Columns'));
		const cell = this.field(localize('sessions.artifacts.sheets.activeCell', 'Active cell'));
		const value = this.field(localize('sessions.artifacts.sheets.value', 'Value'));
		const title = localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link');
		const container = this.section(title);
		const links = store.add(pane.createLinkProperties(container, sheetLinkProperties, title, widget));
		this.renderExport(pane.getExportSource(widget), store);
		store.add(autorun(reader => {
			container.hidden = !!widget.viewCell.read(reader);
			links.update(widget.linkLabel.read(reader));
			source.version.read(reader);
			rows.textContent = String(source.rows.length);
			columns.textContent = String(source.columnCount);
			const { row, column } = widget.viewCell.read(reader) ?? activeCell.read(reader);
			cell.textContent = cellName({ row, column });
			value.textContent = source.merges.covered(row, column) ? '' : source.rows[row]?.[column] ?? '';
		}));
	}
}
