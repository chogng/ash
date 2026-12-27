import { h } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { conditions, ruleNumber, validOperands, type CellCondition, type Condition } from '../common/conditionalFormats.js';
import { conditionLabels } from './ruleLabels.js';

export function ruleFields(store: DisposableStore, form: HTMLElement, error: HTMLElement) {
	const document = form.ownerDocument;
	const field = (label: string, parent: HTMLElement = form) => {
		const title = h(document, 'label', {}, label);
		const row = h(document, 'div', { className: 'ash-sheet-format-field' }, title);
		parent.append(row);
		return { title, row };
	};
	const input = (label: string, value: string, parent: HTMLElement = form) => {
		const { row, title } = field(label, parent);
		const box = store.add(new InputBox(row, { presentation: 'field', inputBoxStyles: defaultInputBoxStyles }));
		title.htmlFor = box.inputElement.id = generateUuid();
		box.value = value;
		store.add(box.onDidChange(() => { error.textContent = ''; }));
		return { row, title, box };
	};
	const conditionFields = (current: CellCondition, group: HTMLElement = form) => {
		const label = localize({ bundle: 'ash.artifacts', key: 'ruleCondition' }, 'Condition');
		const condition = store.add(new SelectBox(field(label, group).row, {
			ariaLabel: label, presentation: 'field', compactIndicator: group !== form, selectedValue: current.condition,
			options: Object.entries(conditionLabels).map(([value, label]) => ({ value, label })),
		}, defaultSelectBoxStyles));
		const pair = h(document, 'div', { className: 'ash-sheet-rule-values' });
		form.append(pair);
		const valueLabel = localize({ bundle: 'ash.artifacts', key: 'ruleValue' }, 'Value');
		const value = input(valueLabel, current.value ?? '', pair);
		const upper = input(localize({ bundle: 'ash.artifacts', key: 'ruleTo' }, 'To'), current.upper ?? '', pair);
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
				(type === 'pair' && ruleNumber(value.box.value) !== undefined ? upper : value).box.focus();
				return undefined;
			}
			return { condition: key, ...operands };
		};
		return { read, focus: pair.hidden ? undefined : value.box };
	};
	return { field, input, conditionFields };
}
