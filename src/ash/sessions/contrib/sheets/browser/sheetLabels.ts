import type { ChartError, ChartType } from '../common/sheetCharts.js';
import { localize } from '../../../../nls.js';
import type { ConditionalFormat, Condition } from '../common/sheetConditions.js';
import { rangeLabel } from '../common/sheetCells.js';
import { type CellNumberFormat, type DateFormat, borderFlags, borderSides, CellFormat, cellFontSize, type CellColors, type CellBorders } from '../common/sheetFormats.js';
import { horizontalTextAlignments, textMarkNames, textMarks } from '../../artifact/browser/artifactTextActions.js';

export const invalidRange = localize({ bundle: 'ash.artifacts', key: 'ruleInvalidRange' }, 'Enter a cell or range such as C2:C10.');

export const dropdownLabel = localize({ bundle: 'ash.artifacts', key: 'sheetDropdown' }, 'Dropdown');
export const printPreviewLabel = localize({ bundle: 'ash.artifacts', key: 'sheetPrintPreview' }, 'Print preview');
export const closePrintPreviewLabel = localize({ bundle: 'ash.artifacts', key: 'sheetClosePrintPreview' }, 'Close print preview');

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

export function ruleLabel(rule: ConditionalFormat): string {
	if (rule.kind !== 'highlight') return ruleKinds[rule.kind];
	const value = rule.upper === undefined ? rule.value : rule.value + ' – ' + rule.upper;
	return [conditionLabels[rule.condition], value].filter(Boolean).join(' ');
}

export function describeRule(rule: ConditionalFormat): string {
	return [rangeLabel(rule.range), ruleLabel(rule), ...(rule.kind === 'colorScale' ? [rule.low, rule.middle] : []),
	rule.color, rule.kind === 'dataBar' ? rule.maximum : undefined].filter(Boolean).join(' · ');
}

export const chartErrors: Record<ChartError, string> = {
	numeric: localize({ bundle: 'ash.artifacts', key: 'chartInvalid' }, 'Select a range with numeric values.'),
	positive: localize({ bundle: 'ash.artifacts', key: 'chartPositive' }, 'Select a column of nonnegative numbers with at least one positive value.'),
	dates: localize({ bundle: 'ash.artifacts', key: 'chartDates' }, 'Select labels, start dates and end dates in three columns. Use YYYY-MM-DD or numbers.'),
	groups: localize({ bundle: 'ash.artifacts', key: 'chartGroups' }, 'Select two columns containing item names and statuses.'),
	large: localize({ bundle: 'ash.artifacts', key: 'chartLarge' }, 'Select a smaller range for this chart.'),
};

export const chartLabels: Record<ChartType, string> = {
	bar: localize({ bundle: 'ash.artifacts', key: 'chart_bar' }, 'Bar chart'),
	line: localize({ bundle: 'ash.artifacts', key: 'chart_line' }, 'Line chart'),
	horizontal: localize({ bundle: 'ash.artifacts', key: 'chart_horizontal' }, 'Horizontal bar chart'),
	stacked: localize({ bundle: 'ash.artifacts', key: 'chart_stacked' }, 'Stacked bar chart'),
	normalized: localize({ bundle: 'ash.artifacts', key: 'chart_normalized' }, '100% stacked bar chart'),
	area: localize({ bundle: 'ash.artifacts', key: 'chart_area' }, 'Area chart'),
	pie: localize({ bundle: 'ash.artifacts', key: 'chart_pie' }, 'Pie chart'),
	timeline: localize({ bundle: 'ash.artifacts', key: 'chart_timeline' }, 'Timeline'),
	board: localize({ bundle: 'ash.artifacts', key: 'chart_board' }, 'Status board'),
	kpi: localize({ bundle: 'ash.artifacts', key: 'chart_kpi' }, 'KPI tiles'),
	funnel: localize({ bundle: 'ash.artifacts', key: 'chart_funnel' }, 'Funnel'),
	progress: localize({ bundle: 'ash.artifacts', key: 'chart_progress' }, 'Progress bars'),
	waterfall: localize({ bundle: 'ash.artifacts', key: 'chart_waterfall' }, 'Waterfall'),
	heatmap: localize({ bundle: 'ash.artifacts', key: 'chart_heatmap' }, 'Heatmap'),
	sparklines: localize({ bundle: 'ash.artifacts', key: 'chart_sparklines' }, 'Sparklines'),
};

const dateLabels: Record<DateFormat, string> = {
	date: localize({ bundle: 'ash.artifacts', key: 'sheetDate' }, 'Date'),
	shortMonth: localize({ bundle: 'ash.artifacts', key: 'sheetDateShort' }, 'Date (short month)'),
	longMonth: localize({ bundle: 'ash.artifacts', key: 'sheetDateLong' }, 'Date (full month)'),
	monthDay: localize({ bundle: 'ash.artifacts', key: 'sheetMonthDay' }, 'Month and day'),
	monthYear: localize({ bundle: 'ash.artifacts', key: 'sheetMonthYear' }, 'Month and year'),
	time: localize({ bundle: 'ash.artifacts', key: 'sheetTime' }, 'Time'),
	dateTime: localize({ bundle: 'ash.artifacts', key: 'sheetDateTime' }, 'Date and time'),
	duration: localize({ bundle: 'ash.artifacts', key: 'sheetDuration' }, 'Duration'),
};

export const numberLabels = {
	...dateLabels,
	number: localize({ bundle: 'ash.artifacts', key: 'sheetNumber' }, 'Number'),
	text: localize({ bundle: 'ash.artifacts', key: 'sheetPlainText' }, 'Plain text'),
	percent: localize({ bundle: 'ash.artifacts', key: 'sheetPercent' }, 'Percent'),
	currency: localize({ bundle: 'ash.artifacts', key: 'sheetCurrency' }, 'Currency'),
	parentheses: localize({ bundle: 'ash.artifacts', key: 'sheetParentheses' }, 'Number (parentheses)'),
	scientific: localize({ bundle: 'ash.artifacts', key: 'sheetScientific' }, 'Scientific'),
	custom: localize({ bundle: 'ash.artifacts', key: 'sheetCustomFormat' }, 'Custom format'),
};

export function describeNumberFormat(format: CellNumberFormat): string {
	const label = numberLabels[format.kind];
	if (format.kind === 'custom') return label + ' · ' + format.pattern;
	if (!('decimals' in format)) return label;
	return [label, format.kind === 'currency' ? format.currency : '', localize({ bundle: 'ash.artifacts', key: 'sheetDecimalCount' }, 'Decimal places {0}', format.decimals)].filter(Boolean).join(' · ');
}

export const lineLabels = {
	thin: localize({ bundle: 'ash.artifacts', key: 'borderThin' }, 'Thin'),
	medium: localize({ bundle: 'ash.artifacts', key: 'borderMedium' }, 'Medium'),
	thick: localize({ bundle: 'ash.artifacts', key: 'borderThick' }, 'Thick'),
	dashed: localize({ bundle: 'ash.artifacts', key: 'borderDashed' }, 'Dashed'),
	dotted: localize({ bundle: 'ash.artifacts', key: 'borderDotted' }, 'Dotted'),
	double: localize({ bundle: 'ash.artifacts', key: 'borderDouble' }, 'Double'),
};

export const colorLabels = {
	text: localize({ bundle: 'ash.artifacts', key: 'cellTextColor' }, 'Text color'),
	fill: localize({ bundle: 'ash.artifacts', key: 'cellFillColor' }, 'Fill color'),
};

export const wrappingLabels = new Map<number, string>([
	[0, localize({ bundle: 'ash.artifacts', key: 'wrapOverflow' }, 'Overflow')],
	[CellFormat.Wrap, localize({ bundle: 'ash.artifacts', key: 'wrapLines' }, 'Wrap')],
	[CellFormat.Clip, localize({ bundle: 'ash.artifacts', key: 'wrapClip' }, 'Clip')],
]);

export const sheetMarkFlags = {
	bold: CellFormat.Bold, italic: CellFormat.Italic, underline: CellFormat.Underline, strikethrough: CellFormat.Strikethrough,
};

const horizontalFlags = { left: CellFormat.Left, center: CellFormat.Center, right: CellFormat.Right };
export const cellAlignments = horizontalTextAlignments.map(([name, label, icon]) => ({ name, label, icon, flag: horizontalFlags[name] }));

export const cellFormatLabels = new Map<CellFormat, string>([
	...textMarkNames.map(mark => [sheetMarkFlags[mark], textMarks[mark]] as const),
	...cellAlignments.map(({ flag, label }) => [flag, label] as const),
	[CellFormat.Automatic, localize({ bundle: 'ash.artifacts', key: 'alignAutomatic' }, 'Automatic')],
	[CellFormat.Top, localize({ bundle: 'ash.artifacts', key: 'alignTop' }, 'Top')],
	[CellFormat.Middle, localize({ bundle: 'ash.artifacts', key: 'alignMiddle' }, 'Middle')],
	[CellFormat.Bottom, localize({ bundle: 'ash.artifacts', key: 'alignBottom' }, 'Bottom')],
	[CellFormat.Percent, localize({ bundle: 'ash.artifacts', key: 'percent' }, 'Percentage')],
	[CellFormat.BorderTop, localize({ bundle: 'ash.artifacts', key: 'borderTop' }, 'Top border')],
	[CellFormat.BorderRight, localize({ bundle: 'ash.artifacts', key: 'borderRight' }, 'Right border')],
	[CellFormat.BorderBottom, localize({ bundle: 'ash.artifacts', key: 'borderBottom' }, 'Bottom border')],
	[CellFormat.BorderLeft, localize({ bundle: 'ash.artifacts', key: 'borderLeft' }, 'Left border')],
]);

export function describeCellFormat(flags: number, colors?: CellColors, borders?: CellBorders): string[] {
	const labels = Array.from(cellFormatLabels).filter(([flag]) => flags & flag && !(flag & CellFormat.Borders)).map(([, label]) => label);
	for (const side of borderSides) {
		if (!(flags & borderFlags[side])) continue;
		const stroke = borders?.[side];
		const label = cellFormatLabels.get(borderFlags[side])!;
		labels.push(stroke ? [label, lineLabels[stroke.line], stroke.color].filter(Boolean).join(' ') : label);
	}
	if (flags & CellFormat.FontSize) labels.push(cellFontSize(flags) + ' pt');
	if (flags & CellFormat.Wrapping) labels.push(wrappingLabels.get(flags & CellFormat.Wrapping)!);
	if (colors?.text) labels.push(colorLabels.text + ' ' + colors.text);
	if (colors?.fill) labels.push(colorLabels.fill + ' ' + colors.fill);
	return labels;
}
