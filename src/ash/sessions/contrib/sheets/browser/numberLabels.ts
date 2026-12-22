import { localize } from '../../../../nls.js';
import type { CellNumberFormat, DateFormat } from '../common/numberFormats.js';

export const dateLabels: Record<DateFormat, string> = {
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
