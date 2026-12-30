import { addDisposableListener, h, getWindow, stopEvent } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { SelectBox, SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { DisposableStore, Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { type SheetFilter, type SheetFilterView, filterRows, isFilterView } from '../common/sheetFilterView.js';
import type { SheetCalculation } from '../common/sheetFormula.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { getColumnName } from '../../../common/delimitedText.js';
import { conditionFields, sheetSelect } from './sheetForm.js';
import { SheetGrid } from './sheetGrid.js';
import { cellRange } from '../common/sheetRanges.js';
import type { ActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { ContextView } from '../../../../base/browser/ui/contextview/contextview.js';
import { DropdownMenuActionViewItem } from '../../../../base/browser/ui/dropdown/dropdownMenuActionViewItem.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { artifactMenuPresentation } from '../../artifact/browser/artifactContextMenu.js';
import type { CellAddress } from '../common/sheetCells.js';
import type { Worksheet } from '../common/worksheet.js';
import { sheetMenuOptions } from './sheetMenu.js';

const newViewLabel = localize({ bundle: 'ash.artifacts', key: 'newFilterView' }, 'New view');
const editViewLabel = localize({ bundle: 'ash.artifacts', key: 'editFilterView' }, 'Edit view');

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
	private grid?: SheetGrid;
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
	focus(): void { if (this.grid) this.grid.activeInput?.focus({ preventScroll: true }); else this.editButton.focus(); }
	text(): string { return this.grid?.displayText() ?? ''; }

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
		const doc = anchor.ownerDocument;
		const { sheet, merges } = this.book;
		const calculation = this.host.calculation();
		const activeColumn = this.host.column();
		const body = h(doc, 'div', { className: 'ash-sheet-format-form ash-sheet-view-body' });
		const panel = h(doc, 'form', {
			className: 'ash-sheet-view-popover', attributes: { 'aria-label': view ? editViewLabel : newViewLabel },
		});
		const error = h(doc, 'div', { attributes: { role: 'alert' } });
		const search = localize({ bundle: 'ash.artifacts', key: 'viewSearch' }, 'Which rows to show');
		const query = store.add(new InputBox(panel, {
			ariaLabel: search, placeholder: search, presentation: 'filter', inputBoxStyles: defaultInputBoxStyles,
		}));
		query.value = view?.query ?? '';
		panel.append(body);
		const empty = sheet.rows.length === 1 && !sheet.rows[0].some(Boolean);
		if (empty) body.append(h(doc, 'span', { className: 'ash-sheet-view-muted' },
			localize({ bundle: 'ash.artifacts', key: 'viewNoTable' }, 'No table here to filter')));
		const header = store.add(new Checkbox(body, {
			...defaultCheckboxStyles, label: localize({ bundle: 'ash.artifacts', key: 'filterViewHeader' }, 'First row is a header'),
			checked: view?.header ?? sheet.rows.length > 1,
		}));
		header.element.hidden = empty;
		const columns = () => sheet.rows[0].map((_, column) => {
			const title = header.checked && !merges.covered(0, column) ? calculation.display(0, column).trim() : '';
			return { value: String(column), label: [getColumnName(column), title].filter(Boolean).join(' · ') };
		});
		let choices = columns();
		const select = (controls: DisposableStore, parent: HTMLElement, label: string, options: SelectOption[], selectedValue: string) =>
			sheetSelect(controls, parent, label, options, selectedValue, true);
		const list = h(doc, 'div', { className: 'ash-sheet-view-filters' });
		body.append(list);
		const entries = new Map<SelectBox, () => SheetFilter | undefined>();
		const add = (filter?: SheetFilter) => {
			const controls = store.add(new DisposableStore());
			const group = h(doc, 'div', { className: 'ash-sheet-rule-values' });
			const row = h(doc, 'div', { className: 'ash-sheet-view-filter' }, group);
			list.append(row);
			const column = select(controls, group, localize({ bundle: 'ash.artifacts', key: 'filterColumn' }, 'Filter by'),
				choices, String(Math.min(filter?.column ?? activeColumn, choices.length - 1)));
			const fields = conditionFields(controls, row, error, filter ?? { condition: 'contains' }, group);
			entries.set(column, () => {
				const condition = fields.read();
				return condition && { column: Number(column.value), ...condition };
			});
			const remove = localize({ bundle: 'ash.artifacts', key: 'removeViewFilter' }, 'Remove filter');
			controls.add(new Button(group, {
				...defaultButtonStyles, label: remove, title: remove, size: 'small', icon: Lxicon.closeLarge, iconOnly: true,
				onClick: () => {
					entries.delete(column);
					row.remove();
					controls.dispose();
					error.textContent = '';
					addButton.focus();
				},
			}));
			if (!filter) column.focus();
		};
		const addButton = store.add(new Button(body, {
			...defaultButtonStyles, label: localize({ bundle: 'ash.artifacts', key: 'addViewFilter' }, 'Add filter'),
			icon: Lxicon.addLarge, size: 'small', onClick: () => add(),
		}));
		addButton.element.hidden = empty;
		for (const filter of view?.filters ?? []) add(filter);
		const sortHeading = h(doc, 'div', { className: 'ash-sheet-view-sort ash-sheet-view-muted' },
			h(doc, 'span', localize({ bundle: 'ash.artifacts', key: 'viewSort' }, 'Sort')),
			h(doc, 'span', localize({ bundle: 'ash.artifacts', key: 'viewSortScope' }, 'This view only')));
		const sort = h(doc, 'div', { className: 'ash-sheet-rule-values' });
		sort.hidden = !view?.sort;
		body.append(sortHeading, sort);
		const custom = store.add(new Button(body, {
			...defaultButtonStyles, label: localize({ bundle: 'ash.artifacts', key: 'viewCustomSort' }, 'Custom sort'), size: 'small',
			onClick: () => {
				custom.element.hidden = true;
				sort.hidden = false;
				by.focus();
			},
		}));
		custom.element.hidden = !sort.hidden;
		const original = { value: 'none', label: localize({ bundle: 'ash.artifacts', key: 'viewOriginalOrder' }, 'Original order') };
		const by = select(store, sort, localize({ bundle: 'ash.artifacts', key: 'viewSortBy' }, 'Sort by'),
			[original, ...choices], view?.sort && view.sort.column < choices.length ? String(view.sort.column) : original.value);
		const direction = select(store, sort, localize({ bundle: 'ash.artifacts', key: 'viewSortOrder' }, 'Order'), [
			{ value: 'asc', label: localize({ bundle: 'ash.artifacts', key: 'viewAscending' }, 'Ascending') },
			{ value: 'desc', label: localize({ bundle: 'ash.artifacts', key: 'viewDescending' }, 'Descending') },
		], view?.sort?.descending ? 'desc' : 'asc');
		const syncSort = () => { direction.enabled = by.value !== original.value; };
		store.add(by.onDidSelect(syncSort));
		syncSort();
		store.add(addDisposableListener(header.input, 'change', () => {
			choices = columns();
			for (const column of entries.keys()) column.setOptions(choices);
			by.setOptions([original, ...choices]);
		}));
		const footer = h(doc, 'footer', { className: 'ash-sheet-view-footer' });
		panel.append(footer);
		const name = store.add(new InputBox(footer, {
			ariaLabel: localize({ bundle: 'ash.artifacts', key: 'filterViewName' }, 'View name'),
			placeholder: localize({ bundle: 'ash.artifacts', key: 'filterViewPlaceholder' }, 'Enter a name to save this view locally'),
			presentation: 'field', inputBoxStyles: defaultInputBoxStyles,
		}));
		name.value = view?.name ?? '';
		store.add(name.onDidChange(() => { error.textContent = ''; }));
		footer.append(error);
		this.popoverActions(store, footer, localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'));
		store.add(addDisposableListener(panel, 'submit', event => {
			event.preventDefault();
			const title = name.value.trim();
			if ((!title && view?.name) || saved.some(entry => entry.name !== view?.name && entry.name.toLowerCase() === title.toLowerCase())) {
				error.textContent = localize({ bundle: 'ash.artifacts', key: 'filterViewUnique' }, 'Enter a unique view name.');
				name.focus();
				return;
			}
			const filters: SheetFilter[] = [];
			for (const read of entries.values()) {
				const filter = read();
				if (!filter) return;
				filters.push(filter);
			}
			const result: SheetFilterView = {
				name: title, header: header.checked, filters, query: query.value.trim() || undefined,
				sort: direction.enabled ? { column: Number(by.value), descending: direction.value === 'desc' } : undefined
			};
			this.popup.hide();
			if (result.name) {
				const index = saved.findIndex(entry => entry.name === view?.name);
				if (index < 0) saved.push(result);
				else saved[index] = result;
				this.save(saved);
			}
			this.apply(result);
		}));
		this.show(store, anchor, panel, () => query.focus());
	}

	private popoverActions(store: DisposableStore, parent: HTMLElement, label: string, danger = false) {
		const actions = h(parent.ownerDocument, 'div', { className: 'ash-sheet-view-actions' });
		parent.append(actions);
		const back = store.add(new Button(actions, {
			...defaultButtonStyles, label: localize('dialog.cancel', 'Cancel'), size: 'small', onClick: () => this.popup.hide(),
		}));
		store.add(new Button(actions, { ...defaultButtonStyles, label, presentation: danger ? 'danger' : 'primary', size: 'small', type: 'submit' }));
		return back;
	}

	private remove(): void {
		const view = this.current;
		if (!view?.name || !this.trigger) return;
		const store = new DisposableStore();
		const doc = this.bar.ownerDocument;
		const panel = h(doc, 'form', { className: 'ash-sheet-view-popover ash-sheet-view-footer', attributes: { 'aria-label': deleteLabel } },
			h(doc, 'span', localize({ bundle: 'ash.artifacts', key: 'confirmDeleteView' }, 'Delete the view “{0}”?', view.name)));
		const cancel = this.popoverActions(store, panel, deleteLabel, true);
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
		this.grid = order.length ? this.createGrid(order, name, calculation) : undefined;
		if (!this.grid) this.host.inspect(undefined);
		if (!count) {
			const empty = h(doc, 'div', { className: 'ash-sheet-view-empty', attributes: { role: 'status' } },
				localize({ bundle: 'ash.artifacts', key: 'viewEmpty' }, 'No matching rows'));
			this.parent.append(empty);
			this.content.add(toDisposable(() => empty.remove()));
		}
		this.focus();
	}

	/** Selection in a filtered view stays in display coordinates until inspection or copy. */
	private createGrid(order: readonly number[], label: string, calculation: SheetCalculation): SheetGrid {
		const grid = this.content.add(new SheetGrid(this.parent.ownerDocument, this.book, this.config, { order, calculation }));
		const { element } = grid;
		element.classList.add('ash-sheet-view-grid');
		element.setAttribute('aria-label', label);
		this.parent.prepend(element);
		this.content.add(toDisposable(() => element.remove()));
		grid.refresh(true);
		const all = { bottom: order.length - 1, right: this.book.columnCount - 1 };
		let start = { row: 0, column: 0 };
		let end = start;
		const select = (next: CellAddress, extend = false, reveal = true) => {
			if (!extend) start = next;
			end = next;
			grid.update(start, cellRange(start, end), false, reveal ? end : undefined);
			this.host.inspect({ row: order[start.row], column: start.column });
			grid.activeInput?.focus({ preventScroll: true });
		};
		select(start);
		grid.bindSelection(select, target => {
			const { sheetRow, sheetColumn } = target.dataset;
			start = { row: Number(sheetRow ?? 0), column: Number(sheetColumn ?? 0) };
			select({ row: Number(sheetRow ?? all.bottom), column: Number(sheetColumn ?? all.right) }, true, false);
		});
		this.content.add(addDisposableListener(element, 'keydown', event => {
			if (event.isComposing || event.altKey) return;
			let { row, column } = event.shiftKey ? end : start;
			const primary = event.metaKey || event.ctrlKey;
			if (primary && event.key.toLowerCase() === 'a') {
				stopEvent(event);
				start = { row: 0, column: 0 };
				select({ row: all.bottom, column: all.right }, true, false);
				return;
			}
			switch (event.key) {
				case 'ArrowLeft': column = primary ? 0 : column - 1; break;
				case 'ArrowRight': column = primary ? all.right : column + 1; break;
				case 'ArrowUp': row = primary ? 0 : row - 1; break;
				case 'ArrowDown': row = primary ? all.bottom : row + 1; break;
				case 'Enter': row += event.shiftKey ? -1 : 1; break;
				default: return;
			}
			stopEvent(event);
			select({ row: Math.max(0, Math.min(row, all.bottom)), column: Math.max(0, Math.min(column, all.right)) },
				event.shiftKey && event.key !== 'Enter');
		}));
		this.content.add(addDisposableListener(element, 'copy', event => {
			if (!event.clipboardData) return;
			event.preventDefault();
			event.clipboardData.setData('text/plain', grid.displayText(cellRange(start, end)));
		}));
		return grid;
	}

	exit(focus = true): void {
		this.content.clear();
		this.current = this.grid = undefined;
		this.bar.classList.remove('viewing');
		this.parent.classList.remove('viewing');
		this.host.inspect(undefined);
		this.host.changed(false);
		if (focus) this.host.focus();
	}
}
