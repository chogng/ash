import type { IContextMenuDelegate, IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { TabList, type TabListOptions } from '../../../../base/browser/ui/tablist/tabList.js';
import { Action, Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Keybinding, logicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { artifactDropdownProvider } from '../../artifact/browser/artifactContextMenu.js';
import type { SheetEditorWidget } from './sheetEditorWidget.js';
import type { Worksheet } from '../common/worksheet.js';
import { pickSheetColor, sheetColorActions, sheetMenuOptions } from './sheetMenu.js';

export class SheetTabs extends Disposable {
	static readonly addKey = resolveKeybinding(Keybinding.single(logicalKey('F11', { shiftKey: true })));
	private readonly tabs: TabList<number>;
	private readonly dropdown: IContextMenuProvider;
	private readonly renameSession = this._register(new MutableDisposable<DisposableStore>());
	private state = '';
	private readOnly = false;

	constructor(
		footer: HTMLElement,
		private readonly editor: SheetEditorWidget,
		@IContextMenuService menus: IContextMenuService,
		@IDialogService private readonly dialogs: IDialogService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const label = localize({ bundle: 'ash.artifacts', key: 'addSheet' }, 'Add sheet');
		const add: IAction = {
			id: 'sheet.add', label, tooltip: label, enabled: true,
			run: () => this.addBlank(),
		};
		const options = localize({ bundle: 'ash.artifacts', key: 'addSheetOptions' }, 'Add sheet options');
		const dropdown: IAction = { id: 'sheet.addOptions', label: options, tooltip: options, enabled: true, run() { } };
		this.dropdown = artifactDropdownProvider({
			showContextMenu: delegate => {
				// Keep each menu aligned with its trigger, but measure its gap from the top of the footer.
				const inset = footer.clientTop + (footer.clientHeight - this.tabs.element.offsetHeight) / 2;
				menus.showContextMenu({ ...delegate, gap: inset + (delegate.gap ?? 0) });
			},
		}, sheetMenuOptions);
		const toolbar = this._register(new WorkbenchToolBar(footer, this.dropdown, {
			ariaLabel: label,
			actionViewItemProvider: (action, viewOptions) => new DropdownWithPrimaryActionViewItem(
				action, dropdown, () => [
					{ ...add, keybinding: SheetTabs.addKey, label: localize({ bundle: 'ash.artifacts', key: 'addBlankSheet' }, 'Add blank sheet'), icon: Lxicon.file },
					new Separator(), ...this.addActions(),
				], this.dropdown,
				{ ...viewOptions, iconOnly: true, openMenuOnVerticalArrows: true },
			),
		}));
		toolbar.setActions([{ ...add, icon: Lxicon.addLarge }]);
		this.tabs = this._register(new TabList<number>(footer, {
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'worksheets' }, 'Worksheets'), presentation: 'inset',
			overflowMenu: { provider: this.dropdown },
			onActivate: index => editor.activateSheet(index),
			renderTab: this.renderTab,
		}));
		const menu = (event: MouseEvent | KeyboardEvent) => {
			if (this.readOnly) return;
			const tab = (event.target as HTMLElement).closest<HTMLElement>('.ash-tab:not(.renaming)');
			if (!tab) return;
			stopEvent(event);
			this.showMenu(tab, { autoSelectItem: event.type !== 'contextmenu', getActions: () => this.tabActions(tab) });
		};
		this._register(addDisposableListener(this.tabs.element, 'contextmenu', menu));
		this._register(addDisposableListener(this.tabs.element, 'keydown', event => {
			if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) menu(event);
		}));
		this._register(addDisposableListener(this.tabs.element, 'dblclick', event => {
			if (this.readOnly) return;
			const tab = (event.target as HTMLElement).closest('[role="tab"]')?.closest<HTMLElement>('.ash-tab.checked');
			if (tab) this.rename(tab, editor.source.sheet);
		}));
	}

	setReadOnly(value: boolean): void {
		this.readOnly = value;
		this.update();
	}

	addBlank(): void {
		this.editor.changeWorkbook(() => this.editor.source.addSheet());
		this.editor.focus();
	}

	update(): void {
		const { activeSheet, sheets, id } = this.editor.source;
		const state = JSON.stringify([activeSheet, this.readOnly, ...sheets.map(sheet => [sheet.name, sheet.hidden, sheet.protected, sheet.tabColor, !!sheet.dynamic])]);
		if (state === this.state) return;
		this.state = state;
		this.tabs.setTabs(sheets.flatMap((sheet, index) => sheet.hidden ? [] : [{
			id: String(index), label: sheet.name, value: index, tabId: 'sheet-' + id + '-' + index,
			icon: sheet.protected ? Lxicon.lock : sheet.dynamic ? Lxicon.chart : undefined,
			ariaDescription: sheet.protected ? localize({ bundle: 'ash.artifacts', key: 'sheetProtected' }, 'Protected sheet') : undefined,
		}]), String(activeSheet));
	}

	private readonly renderTab: NonNullable<TabListOptions<number>['renderTab']> = (tab, button, action, store) => {
		const menu = store.add(new Action('sheet.tabMenu'));
		const split = store.add(new DropdownWithPrimaryActionViewItem(action, menu,
			() => this.tabActions(tab),
			{
				showContextMenu: request => this.showMenu(tab, {
					...request, focusRestore: button === button.ownerDocument.activeElement ? button : request.dropdownTrigger,
				})
			},
			{ primaryButton: button, iconOnly: true, separateButtons: true, highlightChecked: true, openMenuOnVerticalArrows: true },
		));
		split.render(tab);
		let name: string | undefined;
		let color: string | undefined;
		return () => {
			menu.enabled = action.checked === true && !this.readOnly;
			if (name !== action.label) {
				name = action.label;
				menu.label = localize({ bundle: 'ash.artifacts', key: 'sheetTabMenu' }, 'Sheet actions for {0}', name);
				menu.tooltip = name;
			}
			const sheet = this.editor.source.sheets[Number(action.id)];
			if (color !== sheet.tabColor) {
				color = sheet.tabColor;
				tab.style.boxShadow = color ? 'inset 0 -3px ' + color : '';
			}
		};
	};

	private addActions(): IAction[] {
		const hidden = this.editor.source.sheets.flatMap((sheet, index) => sheet.hidden ? [{
			id: 'sheet.show.' + index, label: sheet.name, tooltip: '', enabled: true,
			run: () => {
				this.editor.changeWorkbook(() => this.editor.source.showSheet(sheet));
				this.editor.focus();
			},
		}] : []);
		return Separator.join([
			{ id: 'sheet.importExcel', label: localize({ bundle: 'ash.artifacts', key: 'importExcelAction' }, 'Import from Excel…'), icon: Lxicon.excel, tooltip: '', enabled: true, run: () => this.editor.importSheet('excel') },
			{ id: 'sheet.importCsv', label: localize({ bundle: 'ash.artifacts', key: 'importSheetCsvAction' }, 'Import CSV…'), icon: Lxicon.fileUpload, tooltip: '', enabled: true, run: () => this.editor.importSheet('csv') },
		], [
			{ id: 'sheet.dynamic', label: localize({ bundle: 'ash.artifacts', key: 'addDynamicSheet' }, 'Add dynamic sheet…'), icon: Lxicon.settings, tooltip: '', enabled: true, run: () => this.editor.addDynamic() },
		], hidden.length ? [new SubmenuAction('sheet.show', localize({ bundle: 'ash.artifacts', key: 'unhideSheet' }, 'Unhide Sheet'), hidden)] : []);
	}

	private showMenu(tab: HTMLElement, request: Omit<IContextMenuDelegate, 'getAnchor'>): void {
		const trigger = request.dropdownTrigger ?? tab.querySelector<HTMLElement>('.ash-split-action-dropdown button:enabled');
		this.dropdown.showContextMenu({
			...request,
			getAnchor: () => tab,
			menuTarget: { element: tab, getExpandedTrigger: () => trigger },
			getCheckedActionsRepresentation: () => 'radio',
		});
	}

	private tabActions(tab: HTMLElement): IAction[] {
		const sheet = this.editor.source.sheets[Number(tab.dataset.actionId)];
		const canHide = this.editor.source.canHideSheet(sheet);
		const change = (run: () => void) => {
			if (this.isDisposed || !this.editor.source.sheets.includes(sheet)) return;
			this.editor.changeWorkbook(run);
			this.tabs.focusSelected();
		};
		const apply = (color?: string) => {
			if (sheet.tabColor !== color) change(() => this.editor.source.setTabColor(sheet, color));
		};
		const customize = async () => {
			const color = await this.instantiation.invokeFunction(pickSheetColor, tab, 'tab', sheet.tabColor);
			if (color) apply(color);
		};
		const protection = sheet.protected ? localize({ bundle: 'ash.artifacts', key: 'unprotectSheet' }, 'Unprotect Sheet')
			: localize({ bundle: 'ash.artifacts', key: 'protectSheet' }, 'Protect Sheet');
		return Separator.join([
			{ id: 'sheet.copyLocationLink', label: localize('sessions.artifacts.links.copySheet', 'Copy link to sheet'), icon: Lxicon.link, tooltip: '', enabled: true, run: () => this.instantiation.get(ICommandService).executeCommand('sheet.copyLocationLink', this.editor, sheet) },
			{ id: 'sheet.duplicate', label: localize({ bundle: 'ash.artifacts', key: 'duplicateSheet' }, 'Duplicate'), icon: Lxicon.copyLarge, tooltip: '', enabled: true, run: () => change(() => this.editor.source.duplicateSheet(sheet)) },
		], [
			{ id: 'sheet.protect', label: protection, icon: Lxicon.lock, tooltip: '', enabled: true, run: () => change(() => this.editor.source.toggleProtection(sheet)) },
			{ id: 'sheet.hide', label: localize({ bundle: 'ash.artifacts', key: 'hideSheet' }, 'Hide Sheet'), icon: Lxicon.eye, tooltip: '', enabled: canHide, run: () => change(() => this.editor.source.hideSheet(sheet)) },
		], [
			{ id: 'sheet.rename', label: localize({ bundle: 'ash.artifacts', key: 'renameSheetAction' }, 'Rename Sheet…'), icon: Lxicon.edit, tooltip: '', enabled: !sheet.protected, run: () => this.rename(tab, sheet) },
			new SubmenuAction('sheet.tabColor', localize({ bundle: 'ash.artifacts', key: 'sheetTabColor' }, 'Tab Color'),
				sheetColorActions('tab', () => sheet.tabColor?.toLowerCase(), apply, customize), Lxicon.symbolColor),
			{ id: 'sheet.delete', label: localize({ bundle: 'ash.artifacts', key: 'deleteSheetAction' }, 'Delete Sheet…'), icon: Lxicon.trash, tooltip: '', destructive: true, enabled: canHide && !sheet.protected, run: () => this.deleteSheet(sheet) },
		]);
	}

	private rename(tab: HTMLElement, sheet: Worksheet): void {
		if (this.isDisposed || this.renameSession.value || !tab.isConnected || sheet.protected || this.editor.source.sheets[Number(tab.dataset.actionId)] !== sheet) return;
		const session = this.renameSession.value = new DisposableStore();
		tab.classList.add('renaming');
		session.add(toDisposable(() => tab.classList.remove('renaming')));
		session.add(this.instantiation.createInstance(InlineEditInputBox, tab, renameData({
			name: sheet.name,
			validate: name => this.editor.source.canRenameSheet(name, sheet) ? undefined
				: localize({ bundle: 'ash.artifacts', key: 'invalidSheetName' }, 'Enter a unique sheet name of up to 100 characters.'),
			rename: async name => this.editor.changeWorkbook(() => this.editor.source.renameSheet(name, sheet)),
			finish: restoreFocus => {
				if (this.renameSession.value !== session) return;
				this.renameSession.clear();
				if (restoreFocus) tab.querySelector<HTMLElement>('[role="tab"]')?.focus();
			},
		}), { ...inlineRenameOptions, ariaLabel: localize({ bundle: 'ash.artifacts', key: 'renameSheet' }, 'Rename sheet') }));
	}

	private async deleteSheet(sheet: Worksheet): Promise<void> {
		const result = await this.dialogs.confirm({
			message: localize({ bundle: 'ash.artifacts', key: 'confirmDeleteSheet' }, 'Delete “{0}” and all its cells?', sheet.name),
			primaryButton: localize({ bundle: 'ash.artifacts', key: 'deleteSheet' }, 'Delete sheet'), destructive: true,
		});
		if (result.confirmed && !this.isDisposed && this.editor.source.canHideSheet(sheet) && !sheet.protected) {
			this.editor.changeWorkbook(() => this.editor.source.deleteSheet(sheet));
			this.tabs.focusSelected();
		}
	}
}
