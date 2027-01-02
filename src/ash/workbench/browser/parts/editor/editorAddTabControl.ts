import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import type { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { SubmenuAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { getWindowIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { type IMenu, MenuId } from '../../../../platform/actions/common/actions.js';
import { getFlatContextMenuActions } from '../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { type IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

const recentEntryKey = `editor.addTabMenu.recentEntry.${MenuId.EditorTabsBarAddTab.id}`;

/** Opens the editor group's menu of tab types. */
export class EditorAddTabControl extends Disposable {
	readonly element: HTMLElement;

	constructor(container: HTMLElement, menu: IMenu, contextMenus: IContextMenuProvider, groupId?: number, recentEntries?: IStorageService) {
		super();
		this._register(menu);
		const label = localize({ bundle: 'ash.regions', key: 'addEditorTab' }, 'Add Tab');
		const actions = () => getFlatContextMenuActions(menu.getActions({
			arg: groupId === undefined ? undefined : { groupId },
			renderShortTitle: true,
		}));
		const menuEntries = () => {
			const entries = actions();
			const recent = recentEntries?.get(recentEntryKey, StorageScope.PROFILE);
			const index = recent ? entries.findIndex(entry => entry.id === recent) : -1;
			if (index >= 0) {
				const [entry] = entries.splice(index, 1);
				entries.unshift(Object.assign(entry!, { menuHint: localize('workbench.editor.addTab.recent', 'Recently Used') }));
			}
			return entries;
		};
		const toolbar = this._register(new WorkbenchToolBar(container, contextMenus, {
			ariaLabel: label,
			actionViewItemProvider: (action, options) => action instanceof SubmenuAction
				? new DropdownMenuActionViewItem(action, menuEntries, contextMenus, { ...options, defaultAction: !!recentEntries })
				: undefined,
		}));
		this.element = toolbar.element;
		this.element.classList.add('ash-editor-add-tab');
		if (recentEntries) {
			this._register(toolbar.actionRunner.onWillRun(({ action }) => {
				recentEntries.store(recentEntryKey, action.id, StorageScope.PROFILE, StorageTarget.MACHINE);
			}));
		}
		// The trigger stays the same when only the available tab types change.
		let visible = false;
		const render = () => {
			const hasEntries = actions().length > 0;
			if (recentEntries) this.element.hidden = !hasEntries;
			if (visible === hasEntries) return;
			visible = hasEntries;
			toolbar.setActions(visible ? [new SubmenuAction('workbench.editor.addTab', label, [], getWindowIcon(this.element.ownerDocument, Lxicon.add, Lxicon.addLarge))] : []);
		};
		this._register(menu.onDidChange(render));
		render();
	}
}
