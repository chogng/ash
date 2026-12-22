import { addDisposableListener, stopEvent } from '../../../../base/browser/dom.js';
import { ButtonWithDropdown } from '../../../../base/browser/ui/button/button.js';
import { AnchorPosition } from '../../../../base/browser/ui/contextview/contextview.js';
import { TabList } from '../../../../base/browser/ui/tablist/tabList.js';
import { Separator, SubmenuAction, type IAction } from '../../../../base/common/actions.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { Worksheet } from '../common/worksheet.js';
import { pickSheetColor, sheetColorActions } from './sheetColorMenu.js';

interface SheetTabHost {
	activate(index: number): void;
	change(run: () => void): void;
	focusGrid(): void;
	importCsv(): Promise<void>;
}

export class SheetTabs extends Disposable {
	private readonly tabs: TabList<number>;
	private state = '';

	constructor(
		footer: HTMLElement,
		private readonly source: WorkbookModel,
		private readonly host: SheetTabHost,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super();
		const label = localize({ bundle: 'ash.artifacts', key: 'addSheet' }, 'Add sheet');
		const add = this._register(new ButtonWithDropdown(footer, {
			...defaultButtonStyles, label, title: label, icon: Lxicon.add, iconOnly: true, size: 'small',
			contextMenuProvider: menus, actions: { getActions: () => this.addActions() },
			onClick: () => {
				host.change(() => source.addSheet());
				host.focusGrid();
			},
		}));
		const options = localize({ bundle: 'ash.artifacts', key: 'addSheetOptions' }, 'Add sheet options');
		add.dropdownButton.setTitle(options);
		add.dropdownButton.element.setAttribute('aria-label', options);
		this.tabs = this._register(new TabList<number>(footer, {
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'worksheets' }, 'Worksheets'), presentation: 'flush',
			onActivate: index => host.activate(index),
		}));
		const menu = (event: MouseEvent | KeyboardEvent) => {
			const tab = (event.target as HTMLElement).closest<HTMLElement>('.ash-tab');
			if (!tab) return;
			stopEvent(event);
			this.showMenu(tab, event.type !== 'contextmenu');
		};
		this._register(addDisposableListener(this.tabs.element, 'contextmenu', menu));
		this._register(addDisposableListener(this.tabs.element, 'keydown', event => {
			if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) menu(event);
		}));
		this._register(addDisposableListener(this.tabs.element, 'dblclick', event => {
			if ((event.target as HTMLElement).closest('[role="tab"][aria-selected="true"]')) void this.rename(source.sheet);
		}));
	}

	update(): void {
		const { activeSheet, sheets, id } = this.source;
		const state = JSON.stringify([activeSheet, ...sheets.map(sheet => [sheet.name, sheet.hidden, sheet.protected, sheet.tabColor])]);
		if (state === this.state) return;
		this.state = state;
		const label = localize({ bundle: 'ash.artifacts', key: 'sheetTabMenu' }, 'Sheet actions for {0}', sheets[activeSheet].name);
		const menu: IAction = {
			id: 'sheet.tabMenu', label, tooltip: label, icon: Lxicon.chevronDownCompact, enabled: true,
			run: () => {
				const tab = this.tabs.element.querySelector<HTMLElement>('.ash-tab.checked');
				if (tab) this.showMenu(tab, true);
			},
		};
		this.tabs.setTabs(sheets.flatMap((sheet, index) => sheet.hidden ? [] : [{
			id: String(index), label: sheet.name, value: index, tabId: 'sheet-' + id + '-' + index,
			icon: sheet.protected ? Lxicon.lock : undefined,
			ariaDescription: sheet.protected ? localize({ bundle: 'ash.artifacts', key: 'sheetProtected' }, 'Protected sheet') : undefined,
			primaryAction: index === activeSheet ? menu : undefined,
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
			{ id: 'sheet.import', label: localize({ bundle: 'ash.artifacts', key: 'importCsvAction' }, 'Import CSV…'), tooltip: '', enabled: true, run: () => this.host.importCsv() },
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
				{ id: 'sheet.rename', label: localize({ bundle: 'ash.artifacts', key: 'renameSheetAction' }, 'Rename Sheet…'), icon: Lxicon.edit, tooltip: '', enabled: !sheet.protected, run: () => this.rename(sheet) },
				new SubmenuAction('sheet.tabColor', localize({ bundle: 'ash.artifacts', key: 'sheetTabColor' }, 'Tab Color'),
					sheetColorActions('tab', () => sheet.tabColor?.toLowerCase(), apply, customize), Lxicon.symbolColor),
				{ id: 'sheet.delete', label: localize({ bundle: 'ash.artifacts', key: 'deleteSheetAction' }, 'Delete Sheet…'), icon: Lxicon.trash, tooltip: '', destructive: true, enabled: canHide && !sheet.protected, run: () => this.deleteSheet(sheet) },
			]),
		});
	}

	private async rename(sheet: Worksheet): Promise<void> {
		if (sheet.protected) return;
		const result = await this.dialogs.input({
			message: localize({ bundle: 'ash.artifacts', key: 'renameSheet' }, 'Rename sheet'), inputs: [{ value: sheet.name }],
		});
		if (!result.confirmed || this.isDisposed || !this.source.sheets.includes(sheet) || sheet.protected) return;
		const name = result.values?.[0]?.trim() ?? '';
		if (name === sheet.name) return;
		if (!this.source.canRenameSheet(name, sheet)) {
			this.notifications.warn(localize({ bundle: 'ash.artifacts', key: 'invalidSheetName' }, 'Enter a unique sheet name of up to 100 characters.'));
			return;
		}
		this.host.change(() => this.source.renameSheet(name, sheet));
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
