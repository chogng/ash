import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { IArtifactWorkspace } from '../../artifact/browser/artifactWorkspaceRegistry.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import { csvExport } from '../../../common/delimitedText.js';
import { ArtifactDraftEditor } from '../../artifact/browser/artifactDraftEditor.js';
import type { ArtifactDraft } from '../../artifact/common/artifactDraftService.js';
import { DataEditorWidget, DataViewItem, sourceOptions, sourcesMenu, viewMenu } from './dataEditorWidget.js';
import { dataVersions } from './dataVersions.js';
import { dataEditorId } from './dataDraft.js';

export class DataEditor extends ArtifactDraftEditor<DataEditorWidget> {
	public static readonly ID = dataEditorId;
	protected override readonly editorToolbarOptions: IArtifactWorkspace['editorToolbarOptions'] = {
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
			}, { ...options, iconOnly: !picker, buttonClassName: picker?.options.buttonClassName, indicator: 'visible' });
		},
	};
	protected override readonly kind = 'data' as const;
	protected override readonly exportFormat = csvExport;

	protected override createWidget(document: Document, title: string, source: ArtifactDraft): DataEditorWidget {
		if (source.kind !== 'data') throw new TypeError('Unexpected artifact kind');
		return this.instantiation.createInstance(DataEditorWidget, document, title, source, this.artifactEditorToolbar);
	}

	protected override versions(source: ArtifactDraft) {
		if (source.kind !== 'data') throw new TypeError('Unexpected artifact kind');
		return dataVersions(this.store, source);
	}
}
