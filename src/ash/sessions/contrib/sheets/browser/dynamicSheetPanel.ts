import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { isResult, parameterLabel, sliderRange, dynamicSnapshot, updateDynamic } from '../common/dynamicSheet.js';
import { SheetCalculation, supportsFormula } from '../common/sheetFormula.js';
import { isNumeric, type CellAddress } from '../common/sheetCells.js';
import type { WorkbookModel } from '../common/workbookModel.js';
import { cellProtected, type Worksheet } from '../common/worksheet.js';
import { cellName, parseAddress, parseSheetRange, type SheetRange, rangeLabel } from '../common/sheetRanges.js';
import { maxTableCells as maxSheetCells } from '../../../common/delimitedText.js';
import { invalidRange } from './sheetLabels.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { sheetInput, showSheetDialog } from './sheetForm.js';

interface DynamicHost {
	display(at: CellAddress, calculation?: SheetCalculation): string;
	select(at: CellAddress): void;
	change(run: () => void, adjusting?: boolean): void;
	finish(): void;
}

export class DynamicSheetPanel extends Disposable {
	readonly element: HTMLElement;
	private readonly result: Button;
	private readonly use: Button;
	private readonly reset: Button;
	private readonly previous: Button;
	private readonly next: Button;
	private readonly hint: HTMLElement;
	private readonly fields;
	private active!: CellAddress;
	private sheet?: Worksheet;
	private inputs?: Record<string, string>;
	private keys: string[] = [];
	private baseline = '';
	private offset = 0;

	constructor(doc: Document, private readonly book: WorkbookModel, private readonly host: DynamicHost) {
		super();
		this.element = h(doc, 'section', { className: 'ash-sheet-dynamic', attributes: { 'aria-label': localize({ bundle: 'ash.artifacts', key: 'dynamicSheet' }, 'Dynamic sheet') } });
		const header = h(doc, 'div', { className: 'ash-sheet-dynamic-header' });
		this.hint = h(doc, 'span', { className: 'ash-sheet-dynamic-hint' });
		const fields = h(doc, 'div', { className: 'ash-sheet-dynamic-fields' });
		this.element.append(header, fields);
		const options = { ...defaultButtonStyles, presentation: 'quiet', size: 'small' } as const;
		this.result = this._register(new Button(header, {
			...options, icon: Lxicon.chart, label: '', onClick: () => {
				const key = book.sheet.dynamic?.result;
				if (key) host.select(parseAddress(key)!);
			}
		}));
		header.append(this.hint);
		this.use = this._register(new Button(header, {
			...options, label: localize({ bundle: 'ash.artifacts', key: 'dynamicUse' }, 'Use selected formula'),
			onClick: () => host.change(() => book.setDynamicResult(this.active))
		}));
		this.reset = this._register(new Button(header, {
			...options, label: localize({ bundle: 'ash.artifacts', key: 'dynamicReset' }, 'Reset inputs'),
			onClick: () => host.change(() => book.resetDynamic())
		}));
		const page = (by: number) => {
			this.offset += by;
			this.update(this.active);
		};
		this.previous = this._register(new Button(header, {
			...options, iconOnly: true, icon: Lxicon.chevronLeftLarge,
			label: localize({ bundle: 'ash.artifacts', key: 'dynamicPrevious' }, 'Previous inputs'), onClick: () => page(-2)
		}));
		this.next = this._register(new Button(header, {
			...options, iconOnly: true, icon: Lxicon.chevronRightLarge,
			label: localize({ bundle: 'ash.artifacts', key: 'dynamicNext' }, 'Next inputs'), onClick: () => page(2)
		}));
		this.fields = Array.from({ length: 2 }, () => {
			const title = h(doc, 'span');
			const value = h(doc, 'span');
			const slider = h(doc, 'input', { attributes: { type: 'range' } });
			const row = h(doc, 'label', h(doc, 'span', title, value), slider);
			fields.append(row);
			this._register(addDisposableListener(slider, 'input', () => {
				const key = slider.dataset.cell;
				if (!key || !book.sheet.dynamic?.inputs[key] || book.sheet.protected) return;
				host.change(() => book.setDynamicInput(key, String(Number(slider.valueAsNumber.toPrecision(15)))), true);
			}));
			this._register(addDisposableListener(slider, 'change', () => host.finish()));
			this._register(addDisposableListener(slider, 'blur', () => host.finish()));
			return { row, title, value, slider };
		});
	}

	update(active: CellAddress): void {
		this.active = active;
		const { sheet } = this.book;
		const dynamic = sheet.dynamic;
		this.element.hidden = !dynamic;
		if (this.sheet !== sheet) this.offset = 0;
		this.sheet = sheet;
		if (!dynamic) {
			this.keys = [];
			this.inputs = undefined;
			return;
		}
		const result = dynamic.result && parseAddress(dynamic.result);
		if (dynamic.inputs !== this.inputs) {
			this.inputs = dynamic.inputs;
			this.keys = Object.keys(dynamic.inputs);
			this.baseline = result ? this.host.display(result, SheetCalculation.forSheet(sheet,
				(at, raw) => dynamic.inputs[cellName(at)] ?? raw)) : '';
		}
		const keys = this.keys;
		if (this.offset >= keys.length || this.offset < 0) this.offset = 0;
		this.result.element.hidden = !result;
		const output = result ? this.host.display(result) : '';
		if (result) this.result.label = localize({ bundle: 'ash.artifacts', key: 'dynamicResult' }, 'Result · {0}  {1}', dynamic.result, output);
		this.hint.textContent = !keys.length ? localize({ bundle: 'ash.artifacts', key: 'dynamicEmpty' }, 'Enter a formula that uses numeric cells to show sliders.')
			: this.baseline === output ? '' : localize({ bundle: 'ash.artifacts', key: 'dynamicOriginal' }, 'Original {0}', this.baseline);
		this.use.element.hidden = !!sheet.protected || !isResult(sheet, active) || dynamic.result === cellName(active);
		this.reset.element.hidden = keys.length === 0 || !!sheet.protected;
		this.previous.element.hidden = this.next.element.hidden = keys.length <= this.fields.length;
		this.previous.enabled = this.offset > 0;
		this.next.enabled = this.offset + this.fields.length < keys.length;
		for (const [i, { row, title, value, slider }] of this.fields.entries()) {
			const key = keys[this.offset + i];
			row.hidden = !key;
			if (!key) continue;
			const address = parseAddress(key)!;
			const current = Number(sheet.rows[address.row][address.column]);
			const { min, max, step } = sliderRange(dynamic.inputs[key]);
			title.textContent = parameterLabel(sheet, address);
			value.textContent = this.host.display(address);
			slider.setAttribute('aria-label', title.textContent);
			slider.setAttribute('aria-valuetext', value.textContent);
			slider.dataset.cell = key;
			slider.disabled = cellProtected(sheet, address);
			slider.min = String(Math.min(min, current));
			slider.max = String(Math.max(max, current));
			slider.step = String(step);
			slider.value = String(current);
		}
	}
}

export async function createDynamicSheet(accessor: ServicesAccessor, owner: HTMLElement, source: Worksheet, selection: SheetRange, active: CellAddress, canAsk: boolean) {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const data = sheetInput(store, form, localize({ bundle: 'ash.artifacts', key: 'dynamicSource' }, 'Copy data from {0}', source.name), rangeLabel(selection)).box;
	const formula = sheetInput(store, form, localize({ bundle: 'ash.artifacts', key: 'dynamicFormula' }, 'Result formula (optional)')).box;
	formula.placeholder = '=B2*(C2-D2)';
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	form.append(h(doc, 'div', { className: 'ash-sheet-dynamic-hint' }, localize({ bundle: 'ash.artifacts', key: 'dynamicHint' },
		'The copy starts at A1. Enter a formula using the new addresses or keep an existing formula. Sliders adjust its numeric inputs without changing the original sheet.')), error);
	const read = (ask: boolean) => {
		const range = parseSheetRange(data.value);
		if (!range) {
			error.textContent = invalidRange;
			data.focus();
			return;
		}
		const value = formula.value.trim();
		const sheet = dynamicSnapshot(source, range, active, localize({ bundle: 'ash.artifacts', key: 'dynamicSheet' }, 'Dynamic sheet'));
		if (value) {
			if (!value.startsWith('=') || !supportsFormula(value.slice(1), sheet.namedRanges) || (sheet.rows.length + 1) * sheet.rows[0].length > maxSheetCells) {
				error.textContent = localize({ bundle: 'ash.artifacts', key: 'invalidDynamicFormula' }, 'Enter a supported formula such as =B2*C2 and leave room for a result row.');
				formula.focus();
				return;
			}
			const line = Array<string>(sheet.rows[0].length).fill('');
			line[0] = value;
			sheet.rows.push(line);
			sheet.dynamic = { result: 'A' + sheet.rows.length, inputs: {} };
			const output = updateDynamic(sheet);
			if (output && !isNumeric(output)) {
				error.textContent = localize({ bundle: 'ash.artifacts', key: 'dynamicFormulaError' }, 'The formula returns {0}. Check the cell references and values.', output);
				formula.focus();
				return;
			}
			if (!Object.keys(sheet.dynamic.inputs).length) {
				error.textContent = localize({ bundle: 'ash.artifacts', key: 'dynamicNeedsNumber' }, 'Reference a numeric cell in the copied data.');
				formula.focus();
				return;
			}
		}
		return { sheet, range, ask };
	};
	return await showSheetDialog(accessor, form, {
		title: localize({ bundle: 'ash.artifacts', key: 'dynamicSheetTitle' }, 'New dynamic sheet'),
		apply: localize({ bundle: 'ash.artifacts', key: 'dynamicCreate' }, 'Create sheet'),
		alternative: canAsk ? localize({ bundle: 'ash.artifacts', key: 'dynamicAsk' }, 'Create and ask Ash…') : undefined,
		onShow: () => formula.focus(), read,
	});
}
