import { Lxicon } from '../../../../base/common/lxicons.js';
import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox, type SelectOption } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { subscribeCancellation } from '../../../../base/common/cancellation.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultButtonStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { conditions, validOperands, type CellCondition, type Condition } from '../common/conditionalFormats.js';
import { parseDisplayNumber } from '../common/sheetCells.js';
import { rangeLabel, type SheetRange } from '../common/sheetRanges.js';
import { conditionLabels } from './sheetLabels.js';

export function sheetField(parent: HTMLElement, label: string) {
	const title = h(parent.ownerDocument, 'label', label);
	const row = h(parent.ownerDocument, 'div', { className: 'ash-sheet-format-field' }, title);
	parent.append(row);
	return { title, row };
}

export function sheetInput(store: DisposableStore, parent: HTMLElement, label: string, value = '', type: 'date' | 'text' = 'text') {
	const { row, title } = sheetField(parent, label);
	const box = store.add(new InputBox(row, { type, presentation: 'field', inputBoxStyles: defaultInputBoxStyles }));
	title.htmlFor = box.inputElement.id = generateUuid();
	box.value = value;
	return { row, title, box };
}

export function sheetSelect(store: DisposableStore, parent: HTMLElement, label: string, options: SelectOption[], selectedValue: string, compactIndicator = false) {
	return store.add(new SelectBox(sheetField(parent, label).row, {
		ariaLabel: label, presentation: 'field', options, selectedValue, compactIndicator,
	}, defaultSelectBoxStyles));
}

export function sheetRangeInput(store: DisposableStore, form: HTMLElement, current: SheetRange, selection: SheetRange | { sheet: string; read(): SheetRange; }): InputBox {
	const named = 'sheet' in selection;
	const label = named ? localize({ bundle: 'ash.artifacts', key: 'rangeAddress' }, 'Range') : localize({ bundle: 'ash.artifacts', key: 'ruleRange' }, 'Applies to');
	const format = (range: SheetRange) => named ? selection.sheet + '!' + rangeLabel(range) : rangeLabel(range);
	const { row, box } = sheetInput(store, form, label, format(current));
	row.classList.add('range');
	const useLabel = localize({ bundle: 'ash.artifacts', key: 'ruleSelection' }, 'Use selection');
	const use = store.add(new Button(row, {
		...defaultButtonStyles, size: 'small', label: useLabel,
		...(named ? { title: useLabel, icon: Lxicon.sheets, iconOnly: true } : {}),
		onClick: () => { box.value = format(named ? selection.read() : selection); box.focus(); },
	}));
	// A named range can follow the live grid. A modal dialog keeps its initial selection.
	if (!named) {
		const selected = format(selection);
		use.enabled = box.value !== selected;
		store.add(box.onDidChange(() => { use.enabled = box.value !== selected; }));
	}
	return box;
}

export function conditionFields(store: DisposableStore, form: HTMLElement, error: HTMLElement, current: CellCondition, group = form) {
	const condition = sheetSelect(store, group, localize({ bundle: 'ash.artifacts', key: 'ruleCondition' }, 'Condition'),
		Object.entries(conditionLabels).map(([value, label]) => ({ value, label })), current.condition, group !== form);
	const pair = h(form.ownerDocument, 'div', { className: 'ash-sheet-rule-values' });
	form.append(pair);
	const valueLabel = localize({ bundle: 'ash.artifacts', key: 'ruleValue' }, 'Value');
	const value = sheetInput(store, pair, valueLabel, current.value);
	const upper = sheetInput(store, pair, localize({ bundle: 'ash.artifacts', key: 'ruleTo' }, 'To'), current.upper);
	for (const { box } of [value, upper]) store.add(box.onDidChange(() => { error.textContent = ''; }));
	const sync = () => {
		const type = conditions[condition.value as Condition];
		pair.hidden = type === 'none';
		upper.row.hidden = type !== 'pair';
		value.title.textContent = type === 'pair' ? localize({ bundle: 'ash.artifacts', key: 'ruleFrom' }, 'From') : valueLabel;
		error.textContent = '';
	};
	store.add(condition.onDidSelect(sync));
	sync();
	const read = (): CellCondition | undefined => {
		const key = condition.value as Condition;
		const type = conditions[key];
		const operands = {
			...(type !== 'none' && { value: value.box.value.trim() }),
			...(type === 'pair' && { upper: upper.box.value.trim() }),
		};
		if (!validOperands(key, operands.value, operands.upper)) {
			error.textContent = type === 'pair' ? localize({ bundle: 'ash.artifacts', key: 'ruleInvalidPair' }, 'Enter two numbers in ascending order.')
				: type === 'number' ? localize({ bundle: 'ash.artifacts', key: 'ruleInvalidNumber' }, 'Enter a number or percentage.') : localize({ bundle: 'ash.artifacts', key: 'ruleInvalidText' }, 'Enter a value.');
			(type === 'pair' && parseDisplayNumber(value.box.value) !== undefined ? upper : value).box.focus();
			return undefined;
		}
		return { condition: key, ...operands };
	};
	return { read, focus: pair.hidden ? undefined : value.box };
}

/** Returning undefined from read keeps the form open for correction. */
export async function showSheetDialog<T>(accessor: ServicesAccessor, form: HTMLFormElement, options: {
	title: string;
	apply?: string;
	alternative?: string;
	signal?: AbortSignal;
	onShow(submit: Button): void;
	read(alternative: boolean): T | undefined;
}): Promise<T | undefined> {
	if (options.signal?.aborted) return undefined;
	const container = accessor.get(ILayoutService).getContainer(getWindow(form));
	const buttons = [options.apply ?? localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), localize('dialog.cancel', 'Cancel')];
	if (options.alternative) buttons.push(options.alternative);
	let result: T | undefined;
	const submit = (alternative: boolean) => {
		result = options.read(alternative);
		if (result !== undefined) dialog.dispose();
	};
	using dialog = new Dialog(container, options.title, buttons, createWorkbenchDialogOptions({
		form, cancelId: 1,
		buttonOptions: options.alternative ? [undefined, undefined, { run: () => submit(true) }] : undefined,
	}, accessor.get(IHostService)));
	using listener = addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		if (dialog.getButton(0).enabled) submit(false);
	});
	using cancellation = options.signal && subscribeCancellation(options.signal, () => dialog.dispose());
	const shown = dialog.show();
	options.onShow(dialog.getButton(0));
	await shown;
	return result;
}
