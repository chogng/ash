import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { rangeLabel, type SheetRange, parseSheetRange } from '../common/sheetRanges.js';
import { ruleKinds, ruleLabel, invalidRange } from './sheetLabels.js';
import type { ConditionalFormat } from '../common/conditionalFormats.js';
import { parseDisplayNumber } from '../common/sheetCells.js';
import { SheetValueMenu } from './sheetMenu.js';
import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { sheetAccentColors } from './sheetColorMenu.js';
import { conditionFields, sheetField, sheetInput, sheetRangeInput, showSheetDialog } from './sheetForm.js';

const icons = { highlight: Lxicon.highlightCells, colorScale: Lxicon.colorScale, dataBar: Lxicon.dataBar };

export function sheetRuleMenu(
	rules: readonly ConditionalFormat[],
	edit: (kind: ConditionalFormat['kind'], index?: number) => void,
	save: (next: ConditionalFormat[]) => void,
): ToolBarMenu {
	const create = (kind: ConditionalFormat['kind']): IAction => ({
		id: 'sheet.rules.' + kind, label: ruleKinds[kind], icon: icons[kind], tooltip: '', enabled: true, run: () => edit(kind),
	});
	const entries = rules.map((rule, index) => {
		const id = 'sheet.rule.' + index;
		const move = (direction: number) => {
			const next = [...rules];
			next.splice(index, 1);
			next.splice(index + direction, 0, rule);
			save(next);
		};
		const up = localize({ bundle: 'ash.artifacts', key: 'ruleUp' }, 'Move up');
		const down = localize({ bundle: 'ash.artifacts', key: 'ruleDown' }, 'Move down');
		const remove = localize({ bundle: 'ash.artifacts', key: 'ruleDelete' }, 'Remove rule');
		const inlineActions: IAction[] = [
			{ id: id + '.up', label: up, tooltip: up, icon: Lxicon.arrowUp, enabled: index > 0, run: () => move(-1) },
			{ id: id + '.down', label: down, tooltip: down, icon: Lxicon.arrowDown, enabled: index < rules.length - 1, run: () => move(1) },
			{ id: id + '.remove', label: remove, tooltip: remove, icon: Lxicon.trash, enabled: true, run: () => save(rules.filter((_, i) => i !== index)) },
		];
		return {
			id, label: ruleLabel(rule), labelDescription: rangeLabel(rule.range), enabled: true, tooltip: '',
			class: 'ash-sheet-rule-row ash-sheet-swatch', icon: Lxicon.primitiveSquareFilled, iconColor: rule.color,
			inlineActions, run: () => edit(rule.kind, index),
		};
	});
	const show = localize({ bundle: 'ash.artifacts', key: 'ruleList' }, 'Show rules');
	return new ToolBarMenu('sheet.conditionalFormat', localize({ bundle: 'ash.artifacts', key: 'conditionalFormat' }, 'Conditional formatting'), [
		create('highlight'), create('colorScale'), create('dataBar'), new Separator(),
		entries.length ? new SheetValueMenu('sheet.rules.list', show, Lxicon.listUnordered, String(entries.length), entries)
			: { id: 'sheet.rules.list', label: show, enabled: false, icon: Lxicon.listUnordered, tooltip: '', run: () => { } },
	], Lxicon.conditionalFormat, { indicator: 'automatic' });
}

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
	const form = h(document, 'form', { className: 'ash-sheet-format-form' });
	const error = h(document, 'div', { attributes: { role: 'alert' } });
	const cells = sheetRangeInput(store, form, rule?.range ?? selection, selection);
	store.add(cells.onDidChange(() => { error.textContent = ''; }));
	let focus = cells;
	let build: (range: SheetRange, preset: Preset) => ConditionalFormat | undefined;
	if (kind === 'highlight') {
		const fields = conditionFields(store, form, error, rule?.kind === 'highlight' ? rule : { condition: 'greater' });
		focus = fields.focus ?? focus;
		build = (range, { color }) => {
			const operands = fields.read();
			return operands && { kind, range, ...operands, color };
		};
	} else if (kind === 'dataBar') {
		const limit = sheetInput(store, form, localize({ bundle: 'ash.artifacts', key: 'ruleMax' }, 'Full at'), rule?.kind === 'dataBar' && rule.maximum ? String(rule.maximum) : '').box;
		store.add(limit.onDidChange(() => { error.textContent = ''; }));
		limit.placeholder = localize({ bundle: 'ash.artifacts', key: 'sheetAutomaticColor' }, 'Automatic');
		build = (range, { color }) => {
			if (!limit.value.trim()) return { kind, range, color };
			const maximum = parseDisplayNumber(limit.value);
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
	sheetField(form, format).row.append(samples);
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
	return await showSheetDialog(accessor, form, {
		title, onShow: () => focus.focus(),
		read: () => {
			const range = parseSheetRange(cells.value);
			if (!range || kind !== 'highlight' && !hasNumbers(range)) {
				error.textContent = !range ? invalidRange : localize({ bundle: 'ash.artifacts', key: 'ruleNoNumbers' }, 'Select a range containing numbers.');
				cells.focus();
				return;
			}
			return build(range, picked);
		},
	});
}
