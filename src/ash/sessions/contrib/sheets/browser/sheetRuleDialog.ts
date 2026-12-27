import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { ruleFields } from './sheetRuleFields.js';
import { rangeLabel, ruleKinds } from './ruleLabels.js';
import { ruleNumber, type ConditionalFormat } from '../common/conditionalFormats.js';
import type { SheetRange } from '../common/sheetRanges.js';
import { parseSheetRange } from '../common/worksheet.js';
import { sheetAccentColors } from './sheetColorMenu.js';

interface Preset {
	readonly label: string;
	readonly color: string;
	readonly low?: string;
	readonly middle?: string;
}

function presets(kind: ConditionalFormat['kind']): Preset[] {
	const choices: Preset[] = sheetAccentColors.map(({ label, text, fill }) => ({
		label, color: kind === 'highlight' ? fill : text, low: kind === 'colorScale' ? fill : undefined,
	}));
	if (kind === 'colorScale') {
		choices.unshift(
			{ label: localize({ bundle: 'ash.artifacts', key: 'ruleScaleForward' }, 'Red to green'), low: '#e77770', middle: '#fff0b5', color: '#50b386' },
			{ label: localize({ bundle: 'ash.artifacts', key: 'ruleScaleReverse' }, 'Green to red'), low: '#50b386', middle: '#fff0b5', color: '#e77770' },
		);
	}
	return choices;
}

export async function editSheetRule(accessor: ServicesAccessor, owner: HTMLElement, selection: SheetRange,
	kind: ConditionalFormat['kind'], rule: ConditionalFormat | undefined, hasNumbers: (range: SheetRange) => boolean,
): Promise<ConditionalFormat | undefined> {
	using store = new DisposableStore();
	const document = owner.ownerDocument;
	const container = accessor.get(ILayoutService).getContainer(getWindow(owner));
	const form = h(document, 'form', { className: 'ash-sheet-format-form' });
	const error = h(document, 'div', { attributes: { role: 'alert' } });
	const { field, input, conditionFields } = ruleFields(store, form, error);
	const cells = input(localize({ bundle: 'ash.artifacts', key: 'ruleRange' }, 'Applies to'), rangeLabel(rule?.range ?? selection));
	const useSelection = store.add(new Button(cells.row, {
		...defaultButtonStyles, label: localize({ bundle: 'ash.artifacts', key: 'ruleSelection' }, 'Use selection'), size: 'small',
		onClick: () => { cells.box.value = rangeLabel(selection); cells.box.focus(); },
	}));
	cells.row.classList.add('range');
	const syncSelection = () => { useSelection.enabled = cells.box.value !== rangeLabel(selection); };
	store.add(cells.box.onDidChange(syncSelection));
	syncSelection();
	let result: ConditionalFormat | undefined;
	let focus = cells.box;
	let build: (range: SheetRange, preset: Preset) => ConditionalFormat | undefined;
	if (kind === 'highlight') {
		const fields = conditionFields(rule?.kind === 'highlight' ? rule : { condition: 'greater' });
		focus = fields.focus ?? focus;
		build = (range, { color }) => {
			const operands = fields.read();
			return operands && { kind, range, ...operands, color };
		};
	} else if (kind === 'dataBar') {
		const limit = input(localize({ bundle: 'ash.artifacts', key: 'ruleMax' }, 'Full at'), rule?.kind === 'dataBar' && rule.maximum ? String(rule.maximum) : '').box;
		limit.placeholder = localize({ bundle: 'ash.artifacts', key: 'sheetAutomaticColor' }, 'Automatic');
		build = (range, { color }) => {
			if (!limit.value.trim()) return { kind, range, color };
			const maximum = ruleNumber(limit.value);
			if (maximum === undefined || maximum <= 0) {
				error.textContent = localize({ bundle: 'ash.artifacts', key: 'ruleInvalidMax' }, 'Enter a positive number or leave it blank.');
				limit.focus();
				return undefined;
			}
			return { kind, range, color, maximum };
		};
	} else {
		build = (range, { color, low, middle }) => ({ kind, range, color, low: low!, ...(middle && { middle }) });
	}

	const format = localize({ bundle: 'ash.artifacts', key: 'ruleAppearance' }, 'Format');
	const options = presets(kind);
	const samples = h(document, 'div', { className: 'ash-sheet-rule-samples', attributes: { role: 'group', 'aria-label': format } });
	field(format).row.append(samples);
	const currentPreset = options.find(item => item.color === rule?.color
		&& (rule?.kind !== 'colorScale' || item.low === rule.low && item.middle === rule.middle));
	let picked: Preset = currentPreset ?? (rule ? { ...rule, label: rule.color.toUpperCase() } : options[0]);
	if (rule && !currentPreset) options.push(picked);
	const buttons: Button[] = [];
	for (const preset of options) {
		const button = store.add(new Button(samples, {
			...defaultButtonStyles, label: '', title: preset.label, ariaLabel: preset.label,
			onClick: () => {
				picked = preset;
				for (const item of buttons) item.checked = item === button;
			},
		}));
		buttons.push(button);
		button.checked = picked === preset;
		const sample = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
		sample.style.background = kind === 'colorScale' ? 'linear-gradient(to right, ' + [preset.low, preset.middle, preset.color].filter(Boolean).join(', ') + ')'
			: kind === 'dataBar' ? 'linear-gradient(to right, ' + preset.color + '70 66%, transparent 66%)' : preset.color;
		if (kind === 'highlight') {
			sample.textContent = 'Aa';
			sample.style.color = 'contrast-color(' + preset.color + ')';
		}
		button.element.append(sample);
	}
	form.append(error);
	const title = rule ? localize({ bundle: 'ash.artifacts', key: 'ruleEdit' }, 'Edit rule') : ruleKinds[kind];
	const dialog = store.add(new Dialog(container, title,
		[localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
		}, accessor.get(IHostService))));
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		const range = parseSheetRange(cells.box.value);
		if (!range || kind !== 'highlight' && !hasNumbers(range)) {
			error.textContent = !range ? localize({ bundle: 'ash.artifacts', key: 'ruleInvalidRange' }, 'Enter a cell or range such as C2:C10.') : localize({ bundle: 'ash.artifacts', key: 'ruleNoNumbers' }, 'Select a range containing numbers.');
			cells.box.focus();
			return;
		}
		result = build(range, picked);
		if (result) dialog.dispose();
	}));
	const shown = dialog.show();
	focus.focus();
	await shown;
	return result;
}
