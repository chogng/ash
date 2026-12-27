import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { dynamicSnapshot, updateDynamic } from '../common/dynamicSheet.js';
import { isNumeric, supportsFormula } from '../common/sheetFormula.js';
import type { SheetRange } from '../common/sheetRanges.js';
import { maxSheetCells, parseSheetRange, type CellAddress, type Worksheet } from '../common/worksheet.js';
import { rangeLabel } from './ruleLabels.js';

export async function createDynamicSheet(accessor: ServicesAccessor, owner: HTMLElement, source: Worksheet, selection: SheetRange, active: CellAddress, canAsk: boolean) {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const field = (title: string) => {
		const label = h(doc, 'label', title);
		const row = h(doc, 'div', { className: 'ash-sheet-format-field' }, label);
		const box = store.add(new InputBox(row, { presentation: 'field', inputBoxStyles: defaultInputBoxStyles }));
		label.htmlFor = box.inputElement.id = generateUuid();
		form.append(row);
		return box;
	};
	const data = field(localize({ bundle: 'ash.artifacts', key: 'dynamicSource' }, 'Copy data from {0}', source.name));
	data.value = rangeLabel(selection);
	const formula = field(localize({ bundle: 'ash.artifacts', key: 'dynamicFormula' }, 'Result formula (optional)'));
	formula.placeholder = '=B2*(C2-D2)';
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	form.append(h(doc, 'div', { className: 'ash-sheet-dynamic-hint' }, localize({ bundle: 'ash.artifacts', key: 'dynamicHint' },
		'The copy starts at A1. Enter a formula using the new addresses or keep an existing formula. Sliders adjust its numeric inputs without changing the original sheet.')), error);
	let result: { sheet: Worksheet; range: SheetRange; ask: boolean; } | undefined;
	const submit = (ask: boolean) => {
		const range = parseSheetRange(data.value);
		if (!range) {
			error.textContent = localize({ bundle: 'ash.artifacts', key: 'ruleInvalidRange' }, 'Enter a cell or range such as C2:C10.');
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
		result = { sheet, range, ask };
		dialog.dispose();
	};
	const dialog = store.add(new Dialog(accessor.get(ILayoutService).getContainer(getWindow(owner)),
		localize({ bundle: 'ash.artifacts', key: 'dynamicSheetTitle' }, 'New dynamic sheet'),
		[localize({ bundle: 'ash.artifacts', key: 'dynamicCreate' }, 'Create sheet'), localize('dialog.cancel', 'Cancel'), ...(canAsk ? [localize({ bundle: 'ash.artifacts', key: 'dynamicAsk' }, 'Create and ask Ash…')] : [])],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
			buttonOptions: [undefined, undefined, { run: () => submit(true) }],
		}, accessor.get(IHostService))));
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		submit(false);
	}));
	const shown = dialog.show();
	formula.focus();
	await shown;
	return result;
}
