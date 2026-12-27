import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Keybinding, logicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { DropdownWithPrimaryActionViewItem } from '../../../../platform/actions/browser/dropdownWithPrimaryActionViewItem.js';
import { WorkbenchToolBar } from '../../../../platform/actions/browser/toolbar.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { InlineEditInputBox, inlineRenameOptions, renameData } from '../../../../workbench/browser/parts/views/inlineEditInputBox.js';
import { artifactDropdownProvider } from '../../artifact/browser/widget/artifactContextMenu.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { Worksheet } from '../common/worksheet.js';
import type { SheetImportSource } from './sheetImport.js';
import { pickSheetColor, sheetColorActions } from './sheetColorMenu.js';

interface SheetTabHost {
	activate(index: number): void;
	change(run: () => void): void;
	focusGrid(): void;
	importSheet(source: SheetImportSource): Promise<void>;
	addDynamic(): Promise<void>;
}

export class SheetTabs extends Disposable {
	static readonly addKey = resolveKeybinding(Keybinding.single(logicalKey('F11', { shiftKey: true })));
	private readonly tabs: TabList<number>;
	private readonly renameSession = this._register(new MutableDisposable<DisposableStore>());
	private state = '';
	private readOnly = false;

	constructor(
		footer: HTMLElement,
		private readonly source: WorkbookModel,
		private readonly host: SheetTabHost,
		@IContextMenuService private readonly menus: IContextMenuService,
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
		const toolbar = this._register(new WorkbenchToolBar(footer, menus, {
			ariaLabel: label,
			actionViewItemProvider: (action, viewOptions) => new DropdownWithPrimaryActionViewItem(
				action, dropdown, () => [
					{ ...add, keybinding: SheetTabs.addKey, label: localize({ bundle: 'ash.artifacts', key: 'addBlankSheet' }, 'Add blank sheet'), icon: Lxicon.file },
					new Separator(), ...this.addActions(),
				], artifactDropdownProvider(menus, { menuClassName: 'ash-sheet-menu' }),
				{ ...viewOptions, iconOnly: true, separateButtons: true, openMenuOnVerticalArrows: true },
			),
		}));
		toolbar.setActions([{ ...add, icon: Lxicon.add }]);
		this.tabs = this._register(new TabList<number>(footer, {
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'worksheets' }, 'Worksheets'), revealOnResize: true,
			onActivate: index => host.activate(index),
		}));
		const menu = (event: MouseEvent | KeyboardEvent) => {
			if (this.readOnly) return;
			const tab = (event.target as HTMLElement).closest<HTMLElement>('.ash-tab:not(.renaming)');
			if (!tab) return;
			stopEvent(event);
			this.showMenu(tab, event.type !== 'contextmenu');
		};
		this._register(addDisposableListener(this.tabs.element, 'contextmenu', menu));
		this._register(addDisposableListener(this.tabs.element, 'keydown', event => {
			if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) menu(event);
		}));
		this._register(addDisposableListener(this.tabs.element, 'dblclick', event => {
			if (this.readOnly) return;
			const tab = (event.target as HTMLElement).closest('[role="tab"]')?.closest<HTMLElement>('.ash-tab.checked');
			if (tab) this.rename(tab, source.sheet);
		}));
	}

	setReadOnly(value: boolean): void {
		this.readOnly = value;
		this.update();
	}

	addBlank(): void {
		this.host.change(() => this.source.addSheet());
		this.host.focusGrid();
	}

	update(): void {
		const { activeSheet, sheets, id } = this.source;
		const state = JSON.stringify([activeSheet, this.readOnly, ...sheets.map(sheet => [sheet.name, sheet.hidden, sheet.protected, sheet.tabColor, !!sheet.dynamic])]);
		if (state === this.state) return;
		this.state = state;
		const label = localize({ bundle: 'ash.artifacts', key: 'sheetTabMenu' }, 'Sheet actions for {0}', sheets[activeSheet].name);
		const menu: IAction = {
			id: 'sheet.tabMenu', label, tooltip: label, icon: Lxicon.chevronDown, enabled: true,
			run: () => {
				const tab = this.tabs.element.querySelector<HTMLElement>('.ash-tab.checked');
				if (tab) this.showMenu(tab, true);
			},
		};
		this.tabs.setTabs(sheets.flatMap((sheet, index) => sheet.hidden ? [] : [{
			id: String(index), label: sheet.name, value: index, tabId: 'sheet-' + id + '-' + index,
			icon: sheet.protected ? Lxicon.lock : sheet.dynamic ? Lxicon.chart : undefined,
			ariaDescription: sheet.protected ? localize({ bundle: 'ash.artifacts', key: 'sheetProtected' }, 'Protected sheet') : undefined,
			primaryAction: !this.readOnly && index === activeSheet ? menu : undefined,
		}]), String(activeSheet));
		for (const tab of this.tabs.element.querySelectorAll<HTMLElement>('.ash-tab')) {
			const color = sheets[Number(tab.dataset.actionId)].tabColor;
			tab.style.boxShadow = color ? 'inset 0 -3px ' + color : '';
			tab.querySelector('.ash-tab-actions button')?.setAttribute('aria-haspopup', 'menu');
		}
	}

	private addActions(): IAction[] {
		const hidden = this.source.sheets.flatMap((sheet, index) => sheet.hidden ? [{
			id: 'sheet.show.' + index, label: sheet.name, tooltip: '', enabled: true,
			run: () => {
				this.host.change(() => this.source.showSheet(sheet));
				this.host.focusGrid();
			},
		}] : []);
		return Separator.join([
			{ id: 'sheet.importExcel', label: localize({ bundle: 'ash.artifacts', key: 'importExcelAction' }, 'Import from Excel…'), icon: Lxicon.excel, tooltip: '', enabled: true, run: () => this.host.importSheet('excel') },
			{ id: 'sheet.importCsv', label: localize({ bundle: 'ash.artifacts', key: 'importSheetCsvAction' }, 'Import CSV…'), icon: Lxicon.fileUpload, tooltip: '', enabled: true, run: () => this.host.importSheet('csv') },
		], [
			{ id: 'sheet.dynamic', label: localize({ bundle: 'ash.artifacts', key: 'addDynamicSheet' }, 'Add dynamic sheet…'), icon: Lxicon.settings, tooltip: '', enabled: true, run: () => this.host.addDynamic() },
		], hidden.length ? [new SubmenuAction('sheet.show', localize({ bundle: 'ash.artifacts', key: 'unhideSheet' }, 'Unhide Sheet'), hidden)] : []);
	}

	private showMenu(tab: HTMLElement, autoSelectFirstItem: boolean): void {
		const sheet = this.source.sheets[Number(tab.dataset.actionId)];
		const canHide = this.source.canHideSheet(sheet);
		const change = (run: () => void) => {
			if (this.isDisposed || !this.source.sheets.includes(sheet)) return;
			this.host.change(run);
			this.tabs.focusSelected();
		};
		const apply = (color?: string) => {
			if (sheet.tabColor !== color) change(() => this.source.setTabColor(sheet, color));
		};
		const customize = async () => {
			const color = await this.instantiation.invokeFunction(pickSheetColor, tab, 'tab', sheet.tabColor);
			if (color) apply(color);
		};
		const protection = sheet.protected ? localize({ bundle: 'ash.artifacts', key: 'unprotectSheet' }, 'Unprotect Sheet')
			: localize({ bundle: 'ash.artifacts', key: 'protectSheet' }, 'Protect Sheet');
		const trigger = tab.querySelector<HTMLElement>('.ash-tab-actions button');
		this.menus.showContextMenu({
			getAnchor: () => tab, anchorPosition: AnchorPosition.Above,
			menuTarget: { element: tab, getExpandedTrigger: () => trigger },
			getMenuClassName: () => 'ash-sheet-menu', submenuClassName: 'ash-sheet-menu',
			autoSelectFirstItem, iconPlacement: 'leading-with-trailing-check',
			getCheckedActionsRepresentation: () => 'radio',
			getActions: () => Separator.join([
				{ id: 'sheet.duplicate', label: localize({ bundle: 'ash.artifacts', key: 'duplicateSheet' }, 'Duplicate'), icon: Lxicon.copy, tooltip: '', enabled: true, run: () => change(() => this.source.duplicateSheet(sheet)) },
			], [
				{ id: 'sheet.protect', label: protection, icon: Lxicon.lock, tooltip: '', enabled: true, run: () => change(() => this.source.toggleProtection(sheet)) },
				{ id: 'sheet.hide', label: localize({ bundle: 'ash.artifacts', key: 'hideSheet' }, 'Hide Sheet'), icon: Lxicon.eye, tooltip: '', enabled: canHide, run: () => change(() => this.source.hideSheet(sheet)) },
			], [
				{ id: 'sheet.rename', label: localize({ bundle: 'ash.artifacts', key: 'renameSheetAction' }, 'Rename Sheet…'), icon: Lxicon.edit, tooltip: '', enabled: !sheet.protected, run: () => this.rename(tab, sheet) },
				new SubmenuAction('sheet.tabColor', localize({ bundle: 'ash.artifacts', key: 'sheetTabColor' }, 'Tab Color'),
					sheetColorActions('tab', () => sheet.tabColor?.toLowerCase(), apply, customize), Lxicon.symbolColor),
				{ id: 'sheet.delete', label: localize({ bundle: 'ash.artifacts', key: 'deleteSheetAction' }, 'Delete Sheet…'), icon: Lxicon.trash, tooltip: '', destructive: true, enabled: canHide && !sheet.protected, run: () => this.deleteSheet(sheet) },
			]),
		});
	}

	private rename(tab: HTMLElement, sheet: Worksheet): void {
		if (this.isDisposed || this.renameSession.value || !tab.isConnected || sheet.protected || this.source.sheets[Number(tab.dataset.actionId)] !== sheet) return;
		const session = this.renameSession.value = new DisposableStore();
		tab.classList.add('renaming');
		session.add(toDisposable(() => tab.classList.remove('renaming')));
		session.add(this.instantiation.createInstance(InlineEditInputBox, tab, renameData({
			name: sheet.name,
			validate: name => this.source.canRenameSheet(name, sheet) ? undefined
				: localize({ bundle: 'ash.artifacts', key: 'invalidSheetName' }, 'Enter a unique sheet name of up to 100 characters.'),
			rename: async name => this.host.change(() => this.source.renameSheet(name, sheet)),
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
		if (result.confirmed && !this.isDisposed && this.source.canHideSheet(sheet) && !sheet.protected) {
			this.host.change(() => this.source.deleteSheet(sheet));
			this.tabs.focusSelected();
		}
	}
}
