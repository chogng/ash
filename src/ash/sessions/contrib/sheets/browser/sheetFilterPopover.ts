import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox, type SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { SheetFilter, SheetFilterView } from '../common/sheetFilterView.js';
import type { SheetCalculation } from '../common/sheetFormula.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { getColumnName } from '../common/worksheet.js';
import { ruleFields } from './sheetRuleFields.js';

export const newViewLabel = localize({ bundle: 'ash.artifacts', key: 'newFilterView' }, 'New view');
export const editViewLabel = localize({ bundle: 'ash.artifacts', key: 'editFilterView' }, 'Edit view');

export function filterViewPopover(store: DisposableStore, doc: Document, book: WorkbookModel, calculation: SheetCalculation,
	activeColumn: number, saved: readonly SheetFilterView[], view: SheetFilterView | undefined,
	apply: (view: SheetFilterView) => void, cancel: () => void) {
	const { sheet, merges } = book;
	const body = h(doc, 'div', { className: 'ash-sheet-format-form ash-sheet-view-body' });
	const panel = h(doc, 'form', {
		className: 'ash-sheet-view-popover', attributes: { 'aria-label': view ? editViewLabel : newViewLabel },
	});
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	const { field } = ruleFields(store, body, error);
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
		controls.add(new SelectBox(field(label, parent).row, {
			ariaLabel: label, presentation: 'field', compactIndicator: true, options, selectedValue,
		}, defaultSelectBoxStyles));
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
		const fields = ruleFields(controls, row, error).conditionFields(filter ?? { condition: 'contains' }, group);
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
	popoverActions(store, footer, localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), cancel);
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
		apply({
			name: title, header: header.checked, filters, query: query.value.trim() || undefined,
			sort: direction.enabled ? { column: Number(by.value), descending: direction.value === 'desc' } : undefined
		});
	}));
	return { panel, focus: () => query.focus() };
}

export function popoverActions(store: DisposableStore, parent: HTMLElement, label: string, cancel: () => void, danger = false) {
	const actions = h(parent.ownerDocument, 'div', { className: 'ash-sheet-view-actions' });
	parent.append(actions);
	const back = store.add(new Button(actions, {
		...defaultButtonStyles, label: localize('dialog.cancel', 'Cancel'), size: 'small', onClick: cancel,
	}));
	store.add(new Button(actions, { ...defaultButtonStyles, label, presentation: danger ? 'danger' : 'primary', size: 'small', type: 'submit' }));
	return back;
}
