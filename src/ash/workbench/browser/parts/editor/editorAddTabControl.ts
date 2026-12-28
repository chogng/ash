import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { SubmenuAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { getWindowIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import type { IMenu } from '../../../../platform/actions/common/actions.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';

/** Opens the editor group's menu of tab types. */
export class EditorAddTabControl extends Disposable {
	readonly element: HTMLElement;

	constructor(container: HTMLElement, menu: IMenu, contextMenus: IContextMenuProvider, groupId?: number) {
		super();
		this._register(menu);
		const label = localize({ bundle: 'ash.regions', key: 'addEditorTab' }, 'Add Tab');
		const menuEntries = () => getFlatContextMenuActions(menu.getActions({
			arg: groupId === undefined ? undefined : { groupId },
			renderShortTitle: true,
		}));
		const toolbar = this._register(new WorkbenchToolBar(container, contextMenus, {
			ariaLabel: label,
			actionViewItemProvider: (action, options) => action instanceof SubmenuAction
				? new DropdownMenuActionViewItem(action, menuEntries, contextMenus, options)
				: undefined,
		}));
		this.element = toolbar.element;
		this.element.classList.add('ash-editor-add-tab');
		// The trigger stays the same when only the available tab types change.
		let visible = false;
		const render = () => {
			const hasEntries = menuEntries().length > 0;
			if (visible === hasEntries) return;
			visible = hasEntries;
			toolbar.setActions(visible ? [new SubmenuAction('workbench.editor.addTab', label, [], getWindowIcon(this.element.ownerDocument, Lxicon.add, Lxicon.addLarge))] : []);
		};
		this._register(menu.onDidChange(render));
		render();
	}
}
