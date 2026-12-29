import { addDisposableListener, getWindow, h, stopEvent } from '../../../../base/browser/dom.js';
import type { ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { ContextView } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { artifactMenuPresentation } from '../../artifact/browser/widget/artifactContextMenu.js';
import { filterRows, isFilterView, type SheetFilterView } from '../common/sheetFilterView.js';
import type { SheetCalculation } from '../common/sheetFormula.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import type { CellAddress, Worksheet } from '../common/worksheet.js';
import { sheetMenuOptions } from './sheetContextMenu.js';
import { filterViewPopover, editViewLabel, newViewLabel, popoverActions } from './sheetFilterPopover.js';
import { SheetViewGrid } from './sheetViewGrid.js';

const exitLabel = localize({ bundle: 'ash.artifacts', key: 'exitFilterView' }, 'Exit view');
const deleteLabel = localize({ bundle: 'ash.artifacts', key: 'deleteFilterView' }, 'Delete view');
const small = { ...defaultButtonStyles, size: 'small', iconOnly: true } as const;

interface ViewHost {
	column(): number;
	calculation(): SheetCalculation;
	inspect(cell: CellAddress | undefined): void;
	changed(active: boolean): void;
	focus(): void;
}

export class SheetFilterViews extends Disposable {
	private menu?: DropdownMenuActionViewItem;
	private trigger?: HTMLElement;
	private readonly popup: ContextView;
	private readonly content = this._register(new DisposableStore());
	private readonly summary: HTMLElement;
	private readonly editButton: Button;
	private current?: SheetFilterView;
	private grid?: SheetViewGrid;
	private readonly sheetNames = new WeakMap<Worksheet, string>();

	constructor(
		private readonly bar: HTMLElement, private readonly parent: HTMLElement,
		private readonly book: WorkbookModel, private readonly host: ViewHost,
		@IStorageService private readonly storage: IStorageService,
		@IConfigurationService private readonly config: IConfigurationService,
		@IContextMenuService private readonly menus: IContextMenuService,
	) {
		super();
		this.popup = this._register(new ContextView(parent));
		const doc = bar.ownerDocument;
		this.summary = h(doc, 'div', { attributes: { role: 'status' } });
		const controls = h(doc, 'div', { className: 'ash-sheet-view-controls' }, this.summary);
		bar.append(controls);
		this.editButton = this._register(new Button(controls, {
			...small, label: editViewLabel, title: editViewLabel, icon: Lxicon.edit,
			onClick: () => this.popup.visible ? this.popup.hide() : this.edit(this.current, this.editButton.element),
		}));
		this._register(new Button(controls, { ...small, label: exitLabel, title: exitLabel, icon: Lxicon.closeLarge, onClick: () => this.exit() }));
		for (const element of [bar, parent]) {
			this._register(addDisposableListener(element, 'keydown', event => {
				if (this.active && event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
					stopEvent(event);
					this.exit();
				}
			}));
		}
	}

	createMenuItem(action: IAction, options: ActionViewItemOptions): DropdownMenuActionViewItem {
		this.menu = new DropdownMenuActionViewItem(action, () => this.actions(), {
			showContextMenu: request => {
				this.trigger = request.dropdownTrigger;
				this.menus.showContextMenu({
					...request, ...artifactMenuPresentation(sheetMenuOptions, request),
					focusRestore: this.trigger, ariaLabel: action.label, getCheckedActionsRepresentation: () => 'radio',
				});
			},
		}, { ...options, iconOnly: true, buttonSize: 'small', buttonClassName: 'ash-sheet-views' });
		return this.menu;
	}

	newView(): void {
		this.edit(undefined, this.bar.querySelector<HTMLElement>('.ash-sheet-views') ?? undefined);
	}

	sort(column: number, descending: boolean): void {
		if (column >= this.book.columnCount) return;
		this.apply({ name: '', filters: [], header: this.book.rows.length > 1, sort: { column, descending } });
	}

	showMenu(): void { this.menu?.show(true); }
	get active(): boolean { return !!this.current; }
	hide(): void { this.menu?.hide(); this.popup.hide(); }
	focus(): void { (this.grid ?? this.editButton).focus(); }
	text(): string { return this.grid?.text() ?? ''; }

	private key(name = this.book.sheet.name): string {
		return 'sessions.sheet.filterViews.' + JSON.stringify([this.book.id, name]);
	}

	private saved(): SheetFilterView[] {
		try {
			const views: unknown = JSON.parse(this.storage.get(this.key(), StorageScope.WORKSPACE, '[]'));
			return Array.isArray(views) ? views.filter(isFilterView) : [];
		} catch { return []; }
	}

	private save(views: SheetFilterView[]): void {
		if (views.length) this.storage.store(this.key(), JSON.stringify(views), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		else this.storage.remove(this.key(), StorageScope.WORKSPACE);
	}

	/** A worksheet switch or external edit invalidates the previous row offsets. */
	refresh(): void {
		this.popup.hide();
		if (this.active) this.exit(false);
		for (const sheet of this.book.sheets) {
			const old = this.sheetNames.get(sheet);
			if (old && old !== sheet.name) {
				const saved = this.storage.get(this.key(old), StorageScope.WORKSPACE);
				if (saved) {
					this.storage.store(this.key(sheet.name), saved, StorageScope.WORKSPACE, StorageTarget.MACHINE);
					this.storage.remove(this.key(old), StorageScope.WORKSPACE);
				}
			}
			this.sheetNames.set(sheet, sheet.name);
		}
	}

	private actions(): IAction[] {
		const entries = this.saved().map((view, i) => ({
			id: 'sheet.view.' + i, label: view.name, tooltip: '', checked: view.name === this.current?.name, enabled: true,
			run: () => this.apply(view),
		}));
		const actions: IAction[] = [{ id: 'sheet.newView', label: newViewLabel, tooltip: '', enabled: true, run: () => this.edit() }];
		if (this.current) {
			actions.push({ id: 'sheet.editView', label: editViewLabel, tooltip: '', enabled: true, run: () => this.edit(this.current) });
			if (this.current.name) actions.push({ id: 'sheet.deleteView', label: deleteLabel, destructive: true, tooltip: '', enabled: true, run: () => this.remove() });
			actions.push({ id: 'sheet.exitView', label: exitLabel, tooltip: '', enabled: true, run: () => this.exit() });
		}
		return Separator.join(entries, actions);
	}

	private show(store: DisposableStore, anchor: HTMLElement, panel: HTMLElement, focus: () => void): void {
		const shown = this.popup.show({
			anchor, content: panel, presentation: 'menu', gap: 4, dropdownTrigger: anchor,
			blockOutsidePointer: false, dismissOnFocusOut: true, focusRestore: anchor,
			getAnchor: () => {
				if (!anchor.getClientRects().length) return undefined;
				const bounds = anchor.getBoundingClientRect();
				const sheet = this.parent.getBoundingClientRect();
				panel.style.maxWidth = Math.max(240, sheet.width - 16) + 'px';
				panel.style.maxHeight = Math.max(0, getWindow(anchor).innerHeight - bounds.bottom - 16) + 'px';
				// Keep the picker over its worksheet even when the editor shares a narrow window with chat.
				const width = panel.getBoundingClientRect().width;
				const left = Math.min(bounds.left, sheet.right - width - 8);
				return { left, width, top: bounds.top, height: bounds.height };
			},
			onHide: () => store.dispose(),
		});
		if (!shown) { store.dispose(); return; }
		focus();
	}

	private edit(view?: SheetFilterView, anchor = this.trigger): void {
		if (!anchor) return;
		const store = new DisposableStore();
		const saved = this.saved();
		const { panel, focus } = filterViewPopover(store, anchor.ownerDocument, this.book, this.host.calculation(), this.host.column(), saved, view, result => {
			this.popup.hide();
			if (result.name) {
				const index = saved.findIndex(entry => entry.name === view?.name);
				if (index < 0) saved.push(result);
				else saved[index] = result;
				this.save(saved);
			}
			this.apply(result);
		}, () => this.popup.hide());
		this.show(store, anchor, panel, focus);
	}

	private remove(): void {
		const view = this.current;
		if (!view?.name || !this.trigger) return;
		const store = new DisposableStore();
		const doc = this.bar.ownerDocument;
		const panel = h(doc, 'form', { className: 'ash-sheet-view-popover ash-sheet-view-footer', attributes: { 'aria-label': deleteLabel } },
			h(doc, 'span', localize({ bundle: 'ash.artifacts', key: 'confirmDeleteView' }, 'Delete the view “{0}”?', view.name)));
		const cancel = popoverActions(store, panel, deleteLabel, () => this.popup.hide(), true);
		store.add(addDisposableListener(panel, 'submit', event => {
			event.preventDefault();
			this.popup.hide();
			this.save(this.saved().filter(entry => entry.name !== view.name));
			this.exit();
		}));
		this.show(store, this.trigger, panel, () => cancel.focus());
	}

	private apply(view: SheetFilterView): void {
		if (view.filters.some(filter => filter.column >= this.book.columnCount) || view.sort && view.sort.column >= this.book.columnCount) {
			this.edit(view);
			return;
		}
		const calculation = this.host.calculation();
		const order = filterRows(this.book.sheet, view, this.book.locale, calculation);
		const count = order.length - Number(view.header);
		const total = this.book.rows.length - Number(view.header);
		const name = view.name || localize({ bundle: 'ash.artifacts', key: 'temporaryView' }, 'Temporary view');
		const detail = localize({ bundle: 'ash.artifacts', key: 'viewRowCount' }, '{0} of {1} rows · Read-only', count, total);
		this.content.clear();
		this.current = view;
		this.host.changed(true);
		this.bar.classList.add('viewing');
		this.parent.classList.add('viewing');
		const doc = this.bar.ownerDocument;
		this.summary.replaceChildren(h(doc, 'strong', name), h(doc, 'span', detail),
			h(doc, 'span', { className: 'compact' }, count + '/' + total));
		this.summary.setAttribute('aria-label', name + ' · ' + detail);
		this.summary.title = name + ' · ' + detail;
		this.grid = order.length ? this.content.add(new SheetViewGrid(this.parent, this.book, this.config, order, name, calculation, this.host.inspect)) : undefined;
		if (!this.grid) this.host.inspect(undefined);
		if (!count) {
			const empty = h(doc, 'div', { className: 'ash-sheet-view-empty', attributes: { role: 'status' } },
				localize({ bundle: 'ash.artifacts', key: 'viewEmpty' }, 'No matching rows'));
			this.parent.append(empty);
			this.content.add(toDisposable(() => empty.remove()));
		}
		this.focus();
	}

	private exit(focus = true): void {
		this.content.clear();
		this.current = this.grid = undefined;
		this.bar.classList.remove('viewing');
		this.parent.classList.remove('viewing');
		this.host.inspect(undefined);
		this.host.changed(false);
		if (focus) this.host.focus();
	}
}
