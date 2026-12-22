import { localize } from '../../../../nls.js';
import type { ConditionalFormat, Condition } from '../common/conditionalFormats.js';
import type { SheetRange } from '../common/sheetRanges.js';
import { cellName } from '../common/worksheet.js';

export const ruleKinds = {
	highlight: localize({ bundle: 'ash.artifacts', key: 'ruleHighlight' }, 'Highlight'),
	colorScale: localize({ bundle: 'ash.artifacts', key: 'ruleScale' }, 'Color scale'),
	dataBar: localize({ bundle: 'ash.artifacts', key: 'ruleBar' }, 'Data bar'),
};

export const conditionLabels: Record<Condition, string> = {
	greater: localize({ bundle: 'ash.artifacts', key: 'rule_greater' }, 'Greater than'),
	atLeast: localize({ bundle: 'ash.artifacts', key: 'rule_atLeast' }, 'Greater than or equal to'),
	less: localize({ bundle: 'ash.artifacts', key: 'rule_less' }, 'Less than'),
	atMost: localize({ bundle: 'ash.artifacts', key: 'rule_atMost' }, 'Less than or equal to'),
	between: localize({ bundle: 'ash.artifacts', key: 'rule_between' }, 'Between'),
	equal: localize({ bundle: 'ash.artifacts', key: 'rule_equal' }, 'Equal to'),
	notEqual: localize({ bundle: 'ash.artifacts', key: 'rule_notEqual' }, 'Not equal to'),
	contains: localize({ bundle: 'ash.artifacts', key: 'rule_contains' }, 'Text contains'),
	notContains: localize({ bundle: 'ash.artifacts', key: 'rule_notContains' }, 'Text does not contain'),
	startsWith: localize({ bundle: 'ash.artifacts', key: 'rule_startsWith' }, 'Text starts with'),
	endsWith: localize({ bundle: 'ash.artifacts', key: 'rule_endsWith' }, 'Text ends with'),
	blank: localize({ bundle: 'ash.artifacts', key: 'rule_blank' }, 'Is blank'),
	notBlank: localize({ bundle: 'ash.artifacts', key: 'rule_notBlank' }, 'Is not blank'),
	duplicate: localize({ bundle: 'ash.artifacts', key: 'rule_duplicate' }, 'Duplicate values'),
	maximum: localize({ bundle: 'ash.artifacts', key: 'rule_maximum' }, 'Highest value'),
	minimum: localize({ bundle: 'ash.artifacts', key: 'rule_minimum' }, 'Lowest value'),
	error: localize({ bundle: 'ash.artifacts', key: 'rule_error' }, 'Is an error'),
};

export function rangeLabel({ top, left, bottom, right }: SheetRange): string {
	const from = cellName({ row: top, column: left });
	return top === bottom && left === right ? from : from + ':' + cellName({ row: bottom, column: right });
}

export function ruleLabel(rule: ConditionalFormat): string {
	if (rule.kind !== 'highlight') return ruleKinds[rule.kind];
	const value = rule.upper === undefined ? rule.value : rule.value + ' – ' + rule.upper;
	return [conditionLabels[rule.condition], value].filter(Boolean).join(' ');
}

export function describeRule(rule: ConditionalFormat): string {
	return [rangeLabel(rule.range), ruleLabel(rule), ...(rule.kind === 'colorScale' ? [rule.low, rule.middle] : []),
	rule.color, rule.kind === 'dataBar' ? rule.maximum : undefined].filter(Boolean).join(' · ');
}
