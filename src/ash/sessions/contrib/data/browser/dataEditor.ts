import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import type { IEditorPane } from '../../../../workbench/common/editor.js';
import { ArtifactPropertiesViewPane } from '../../artifact/browser/artifactProperties.js';
import { localize } from '../../../../nls.js';
import { dataLinkProperties } from './dataLinkActions.js';
import { labels } from './dataLabels.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { ArtifactEditorToolbarOptions } from '../../artifact/browser/artifactEditorToolbar.js';
import { artifactMenuPresentation } from '../../artifact/browser/artifactContextMenu.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import { DataEditorWidget, DataViewItem, sourceOptions, sourcesMenu, viewMenu } from './dataEditorWidget.js';
import { dataVersions } from './dataDraft.js';

export class DataEditor extends ArtifactDraftEditor<DataEditorWidget> {
	protected override readonly versions = dataVersions;
	protected override readonly editorToolbarOptions: ArtifactEditorToolbarOptions = {
		responsiveBehavior: {
			enabled: true,
			getOverflowAction: item => item instanceof SubmenuItemAction && item.item.submenu === sourcesMenu
				? this.editorWidget?.sourcePicker(item.actions) ?? item : item,
		},
		actionViewItemProvider: (item, options) => {
			if (!(item instanceof SubmenuItemAction)) return undefined;
			if (item.item.submenu === viewMenu) return new DataViewItem(item);
			if (item.item.submenu !== sourcesMenu && item.item.submenu !== sourceOptions) return undefined;
			const picker = item.item.submenu === sourcesMenu ? this.editorWidget?.sourcePicker(item.actions) : undefined;
			const menu = picker ?? item;
			return new DropdownMenuActionViewItem(menu, menu.actions, {
				showContextMenu: delegate => this.instantiation.get(IContextMenuService).showContextMenu({ ...delegate, ...artifactMenuPresentation({}, delegate) }),
			}, { ...options, iconOnly: !picker, buttonClassName: picker?.options.buttonClassName, indicator: 'visible', compactIndicator: true });
		},
	};

	protected override createWidget(document: Document, title: string, source: DataEditorWidget['source']): DataEditorWidget {
		return this.instantiation.createInstance(DataEditorWidget, document, title, source, this.artifactEditorToolbar);
	}
}

export class DataPropertiesViewPane extends ArtifactPropertiesViewPane {
	public static readonly properties = {
		kind: 'data',
		title: 'Data properties', localizationKey: { bundle: 'ash', key: 'sessions.artifacts.data.properties' },
	} as const;

	public getPropertiesHelp(): string { return labels.properties; }

	protected override renderProperties(pane: IEditorPane, store: DisposableStore): void {
		if (!(pane instanceof DataEditor)) return;
		const widget = pane.editorWidget;
		if (!widget) return;
		const { source } = widget;
		const name = this.field(labels.sources);
		const loaded = this.field(labels.updated);
		const rows = this.field(labels.rows);
		const columns = this.field(labels.columns);
		const filtered = this.field(labels.filtered);
		const visuals = this.field(labels.visuals);
		const title = localize({ bundle: 'ash.artifacts', key: 'sheetLink' }, 'Link');
		const links = store.add(pane.createLinkProperties(this.section(title), dataLinkProperties, title, widget));
		const fields = this.field(labels.fields);
		this.renderExport(pane.getExportSource(widget), store);
		store.add(autorun(reader => {
			links.update(widget.linkLabel.read(reader));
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
