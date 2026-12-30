import { dateFromSerial, dateToSerial, format, isDateFormat, isValidFormat, parseDate, parseTime, tokenize } from 'numfmt';
import { maxDecimals, maxPatternLength, type CellNumberFormat, type DateFormat, type DecimalFormat, type NumberSettings } from './sheetFormats.js';
import { isNumeric, parseCellNumber } from './sheetCells.js';

const dates: Record<Exclude<DateFormat, 'duration'>, Intl.DateTimeFormatOptions> = {
	date: { year: 'numeric', month: 'numeric', day: 'numeric' },
	shortMonth: { year: 'numeric', month: 'short', day: 'numeric' },
	longMonth: { year: 'numeric', month: 'long', day: 'numeric' },
	monthDay: { month: 'short', day: 'numeric' },
	monthYear: { year: 'numeric', month: 'short' },
	time: { hour: 'numeric', minute: '2-digit' },
	dateTime: { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' },
};

export function validPattern(pattern: string): boolean {
	if (!pattern.trim() || pattern.length > maxPatternLength) return false;
	try {
		if (!isValidFormat(pattern)) return false;
		let points = 0, value = false, date = false;
		for (const token of tokenize(pattern)) {
			if (token.type === 'BREAK') {
				points = 0;
				date = false;
			} else if (token.type === 'DATETIME' || token.type === 'DURATION') {
				date = value = true;
			} else if (token.type === 'POINT' && !date && ++points > 1) return false;
			else if (token.type === 'CHAR' && /[a-z]/iu.test(token.value)) return false;
			else if (['ZERO', 'HASH', 'QMARK', 'GENERAL', 'TEXT'].includes(token.type)) value = true;
		}
		return value;
	} catch {
		return false;
	}
}

export function decimalFormat(current: CellNumberFormat | undefined, value: string, percent: boolean): DecimalFormat | undefined {
	if (current) return 'decimals' in current ? current : undefined;
	if (!isNumeric(value)) return undefined;
	const [mantissa, exponent] = value.trim().toLowerCase().split('e');
	const digits = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent ?? 0) - (percent ? 2 : 0);
	return { kind: percent ? 'percent' : 'number', decimals: Math.min(maxDecimals, Math.max(0, digits)) };
}

/** Serial dates and unzoned inputs use wall time. Only explicit instants follow the workbook time zone. */
function serial(text: string, settings: NumberSettings): number | undefined {
	const number = parseCellNumber(text);
	if (number !== undefined) return number;
	if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(?:Z|[+-]\d\d:?\d\d)$/iu.test(text)) {
		const instant = Date.parse(text);
		if (!Number.isFinite(instant)) return undefined;
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: settings.timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
			hour: 'numeric', minute: 'numeric', second: 'numeric',
		}).formatToParts(instant);
		return dateToSerial(['year', 'month', 'day', 'hour', 'minute', 'second'].map(name => Number(parts.find(part => part.type === name)?.value)));
	}
	const options = { locale: settings.locale };
	return parseTime(text, options)?.value ?? parseDate(text.replace(/(\d)T(?=\d)/u, '$1 '), options)?.value;
}

type Formatter = (value: string) => string | undefined;

// Reuse Intl formatters across all visible cells with the same format.
export class SheetNumbers {
	private readonly cache = new Map<string, Formatter>();

	constructor(private readonly settings: NumberSettings) { }

	public display(value: string, spec: CellNumberFormat): string | undefined {
		if (!value.trim() || spec.kind === 'text') return undefined;
		const key = JSON.stringify(spec);
		try {
			let render = this.cache.get(key);
			if (!render) {
				render = this.create(spec);
				this.cache.set(key, render);
			}
			return render(value);
		} catch {
			// Unsupported patterns and dates outside the calendar range retain their original value.
			return undefined;
		}
	}

	private create(spec: CellNumberFormat): Formatter {
		const { locale } = this.settings;
		if (spec.kind === 'text') return () => undefined;
		if (spec.kind === 'custom') {
			const { pattern } = spec;
			if (!validPattern(pattern)) return () => undefined;
			const date = isDateFormat(pattern);
			return value => {
				const number = date ? serial(value, this.settings) : parseCellNumber(value);
				if (number !== undefined) return format(pattern, number, { locale });
				return pattern.includes('@') && !value.startsWith('#') ? format(pattern, value, { locale }) : undefined;
			};
		}
		if ('decimals' in spec) {
			if (spec.kind === 'scientific') {
				const pattern = '0' + (spec.decimals ? '.' + '0'.repeat(spec.decimals) : '') + 'E+00';
				return value => {
					const n = parseCellNumber(value);
					return n === undefined ? undefined : format(pattern, n, { locale });
				};
			}
			const formatter = new Intl.NumberFormat(locale, {
				minimumFractionDigits: spec.decimals, maximumFractionDigits: spec.decimals,
				style: spec.kind === 'percent' || spec.kind === 'currency' ? spec.kind : 'decimal',
				currency: spec.kind === 'currency' ? spec.currency : undefined,
				useGrouping: spec.kind !== 'percent',
			});
			return value => {
				const n = parseCellNumber(value);
				if (n === undefined) return undefined;
				return spec.kind === 'parentheses' && n < 0 ? '(' + formatter.format(-n) + ')' : formatter.format(n);
			};
		}
		const date = spec.kind === 'duration' ? undefined : new Intl.DateTimeFormat(locale, { ...dates[spec.kind], timeZone: 'UTC' });
		return value => {
			const n = serial(value, this.settings);
			if (n === undefined) return undefined;
			if (!date) return format('[h]:mm:ss', n, { locale });
			const [year, month, day, hour, minute, second] = dateFromSerial(n);
			return date.format(Date.UTC(year, month - 1, day, hour, minute, second));
		};
	}
}
