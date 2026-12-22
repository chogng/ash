import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactPropertiesView.js';
import { DataEditor } from './dataEditor.js';
import { labels } from './dataLabels.js';

export class DataPropertiesViewPane extends ArtifactPropertiesViewPane {
	public static readonly properties = {
		kind: 'data',
		title: 'Data properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.data.properties' },
	} as const;

	public static getHelp(): string { return labels.properties; }

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		const widget = pane instanceof DataEditor && pane.editorWidget;
		if (!widget) return;
		const { source } = widget;
		const name = this.field(labels.sources);
		const loaded = this.field(labels.updated);
		const rows = this.field(labels.rows);
		const columns = this.field(labels.columns);
		const filtered = this.field(labels.filtered);
		const visuals = this.field(labels.visuals);
		const fields = this.field(labels.fields);
		store.add(autorun(reader => {
			source.version.read(reader);
			const link = source.current.source;
			const kind = link && labels[link.kind];
			name.textContent = [link?.name ?? labels.manual, kind !== link?.name && kind].filter(Boolean).join(' · ');
			loaded.textContent = link?.updatedAt ? new Date(link.updatedAt).toLocaleString() : '—';
			rows.textContent = String(source.rows.length);
			columns.textContent = String(source.columnCount);
			filtered.textContent = String(source.analysis.filtered.length);
			visuals.textContent = String(source.dashboard.widgets.length);
			fields.textContent = source.analysis.columns.map(column => column.name + ' · ' + labels[column.type]).join('\n');
		}));
	}
}
