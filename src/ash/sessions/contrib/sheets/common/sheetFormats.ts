import { formatNumber, formatText, maskKind, MaskKind, parseSerial, serialParts } from '../../../../../../.build/sheet-calc/web/ash_sheet_calc_runtime.js';
import { safeIntl } from '../../../../base/common/date.js';
import { LRUCache } from '../../../../base/common/map.js';
import type { SheetValues } from './sheetFormula.js';
import { isNumeric, parseCellNumber, type SheetMerges, type SheetRange, cellName } from './sheetCells.js';
import { isRecord } from '../../../../base/common/types.js';
import type { Worksheet } from './worksheet.js';

/** Flags are stored only for cells that differ from the default style. */
export const enum CellFormat {
	Automatic = 0,
	Bold = 1,
	Italic = 2,
	Underline = 4,
	Left = 8,
	Center = 16,
	Right = 32,
	Percent = 64,
	Top = 128,
	Middle = 256,
	Bottom = 512,
	Wrap = 1024,
	Clip = 2048,
	Alignment = Left | Center | Right,
	VerticalAlignment = Top | Middle | Bottom,
	Wrapping = Wrap | Clip,
	FontSize = 0x7f << 12,
	Strikethrough = 1 << 19,
	BorderTop = 1 << 20,
	BorderRight = 1 << 21,
	BorderBottom = 1 << 22,
	BorderLeft = 1 << 23,
	Borders = BorderTop | BorderRight | BorderBottom | BorderLeft,
	All = Bold | Italic | Underline | Alignment | Percent | VerticalAlignment | Wrapping | FontSize | Strikethrough | Borders,
}

export const defaultFontSize = 10;
export const cellFontSizes = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];

/** Zero keeps the default size implicit in existing workbooks. Sizes are in points. */
export function fontSizeFormat(points: number): number {
	return points === defaultFontSize ? 0 : points << 12;
}

export function cellFontSize(flags: number): number {
	return ((flags & CellFormat.FontSize) >>> 12) || defaultFontSize;
}

export function cellVerticalAlignment(flags: number): CellFormat {
	return (flags & CellFormat.VerticalAlignment) || CellFormat.Middle;
}

export function isCellFormat(flags: unknown): boolean {
	return typeof flags === 'number' && Number.isInteger(flags) && flags > 0 && flags <= CellFormat.All
		&& (flags & CellFormat.Wrapping) !== CellFormat.Wrapping && cellFontSizes.includes(cellFontSize(flags));
}

/** Explicit document colors are stored as #rrggbb or #rrggbbaa. Omitted channels inherit the sheet defaults. */
export interface CellColors {
	readonly text?: string;
	readonly fill?: string;
}

export function isColor(hex: unknown): hex is string {
	return typeof hex === 'string' && /^#[\da-f]{6}(?:[\da-f]{2})?$/iu.test(hex);
}

export function isCellColors(value: unknown): value is CellColors {
	return isRecord(value) && (value.text !== undefined || value.fill !== undefined)
		&& Object.entries(value).every(([channel, hex]) => (channel === 'text' || channel === 'fill') && isColor(hex));
}

export const borderFlags = { top: CellFormat.BorderTop, right: CellFormat.BorderRight, bottom: CellFormat.BorderBottom, left: CellFormat.BorderLeft };
type BorderSide = keyof typeof borderFlags;
export const borderSides = Object.keys(borderFlags) as BorderSide[];
export const borderLines = ['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'] as const;
type BorderLine = typeof borderLines[number];
export interface BorderStroke {
	readonly line: BorderLine;
	readonly color?: string;
}
export type CellBorders = Partial<Record<BorderSide, BorderStroke>>;

export function validBorders(value: unknown, flags: unknown): boolean {
	return typeof flags === 'number' && isRecord(value) && Object.keys(value).length > 0
		&& Object.entries(value).every(([side, stroke]) => Object.hasOwn(borderFlags, side) && !!(flags & borderFlags[side as BorderSide])
			&& isRecord(stroke) && borderLines.some(line => line === stroke.line)
			&& (stroke.color === undefined || isColor(stroke.color)));
}

export type BorderMode = 'all' | 'outer' | 'inner' | 'horizontal' | 'vertical' | BorderSide | 'clear';

/** A line is available if at least one pair of distinct cells meets along it. */
export function innerBorders(merges: SheetMerges, range: SheetRange): { horizontal: boolean; vertical: boolean; } {
	let horizontal = false, vertical = false;
	for (let column = range.left; range.top < range.bottom && column <= range.right;) {
		const cell = merges.at(range.top, column);
		if (!cell || cell.bottom < range.bottom) { horizontal = true; break; }
		column = cell.right + 1;
	}
	for (let row = range.top; range.left < range.right && row <= range.bottom;) {
		const cell = merges.at(row, range.left);
		if (!cell || cell.right < range.right) { vertical = true; break; }
		row = cell.bottom + 1;
	}
	return { horizontal, vertical };
}

const horizontal = CellFormat.BorderTop | CellFormat.BorderBottom;
const vertical = CellFormat.BorderLeft | CellFormat.BorderRight;
const outerEdges = {
	all: CellFormat.Borders, outer: CellFormat.Borders, inner: 0, horizontal: 0, vertical: 0,
	...borderFlags, clear: 0,
};

function perimeter(range: SheetRange, row: number, column: number): number {
	return (row === range.top ? CellFormat.BorderTop : 0) | (row === range.bottom ? CellFormat.BorderBottom : 0)
		| (column === range.left ? CellFormat.BorderLeft : 0) | (column === range.right ? CellFormat.BorderRight : 0);
}

type BorderState = Pick<Worksheet, 'formats' | 'borderStyles'>;

/** Keep individual edges on the physical cells so they follow row edits and survive unmerging. */
export function withBorders(sheet: BorderState, merges: SheetMerges, range: SheetRange, mode: BorderMode, stroke: BorderStroke = { line: 'thin' }): BorderState {
	const { top, right, bottom, left } = range;
	const { formats, borderStyles } = sheet;
	const style = mode === 'clear' || stroke.line === 'thin' && !stroke.color ? undefined : stroke;
	const outer = outerEdges[mode];
	const inner = mode === 'all' || mode === 'inner' ? CellFormat.Borders
		: mode === 'horizontal' ? horizontal : mode === 'vertical' ? vertical : 0;
	let result = formats;
	let styles = borderStyles;
	const update = (row: number, column: number, edges: number, adjoining = false) => {
		if (!edges) return;
		const key = cellName({ row, column });
		const previous = formats[key] ?? 0;
		if (adjoining && !(previous & edges)) return;
		const value = mode === 'clear' ? previous & ~edges : previous | edges;
		if (value !== previous) {
			if (result === formats) result = { ...formats };
			if (value) result[key] = value;
			else delete result[key];
		}
		const current = borderStyles?.[key];
		if (!style && !current) return;
		const next = { ...current };
		let changed = false;
		for (const side of borderSides) {
			if (!(edges & borderFlags[side])) continue;
			const prior = current?.[side];
			if (prior?.line === style?.line && prior?.color === style?.color) continue;
			changed = true;
			if (style) next[side] = style;
			else delete next[side];
		}
		if (changed) {
			if (!styles || styles === borderStyles) styles = { ...borderStyles };
			if (Object.keys(next).length) styles[key] = next;
			else delete styles[key];
		}
	};
	for (let row = top; row <= bottom; row++) {
		for (let column = left; column <= right; column++) {
			if (mode === 'clear') {
				update(row, column, CellFormat.Borders);
				continue;
			}
			const merge = merges.at(row, column);
			const visible = merge ? perimeter(merge, row, column) : CellFormat.Borders;
			const outside = perimeter(range, row, column);
			update(row, column, visible & ((outside & outer) | (~outside & inner)));
		}
	}
	// Keep an existing opposite edge in sync without creating formats outside the selection.
	const shared = mode === 'clear' ? CellFormat.Borders : outer;
	if (shared & vertical) {
		for (let row = top; row <= bottom; row++) {
			if (left > 0 && shared & CellFormat.BorderLeft) update(row, left - 1, CellFormat.BorderRight, true);
			if (shared & CellFormat.BorderRight) update(row, right + 1, CellFormat.BorderLeft, true);
		}
	}
	if (shared & horizontal) {
		for (let column = left; column <= right; column++) {
			if (top > 0 && shared & CellFormat.BorderTop) update(top - 1, column, CellFormat.BorderBottom, true);
			if (shared & CellFormat.BorderBottom) update(bottom + 1, column, CellFormat.BorderTop, true);
		}
	}
	return result === formats && styles === borderStyles ? sheet : { formats: result, borderStyles: styles };
}

export const currencyCodes = ['USD', 'EUR', 'JPY', 'GBP', 'CNY', 'CHF', 'AUD', 'CAD', 'HKD', 'SGD', 'INR', 'KRW', 'SEK', 'MXN', 'NZD', 'NOK', 'TWD', 'BRL', 'ZAR', 'PLN'] as const;
export const dateFormats = ['date', 'shortMonth', 'longMonth', 'monthDay', 'monthYear', 'time', 'dateTime', 'duration'] as const;
export const maxDecimals = 30;
export const maxPatternLength = 255;
export type DateFormat = typeof dateFormats[number];
export type CurrencyCode = typeof currencyCodes[number];
export type CellNumberFormat =
	| { readonly kind: 'number' | 'parentheses' | 'scientific' | 'percent'; readonly decimals: number; }
	| { readonly kind: 'currency'; readonly decimals: number; readonly currency: CurrencyCode; }
	| { readonly kind: 'text' | DateFormat; }
	| { readonly kind: 'custom'; readonly pattern: string; };

export type DecimalFormat = Extract<CellNumberFormat, { decimals: number; }>;

export function sameNumberFormat(a?: CellNumberFormat, b?: CellNumberFormat): boolean {
	if (a === b) return true;
	if (!a || !b || a.kind !== b.kind) return false;
	if (a.kind === 'custom') return b.kind === 'custom' && a.pattern === b.pattern;
	if ('decimals' in a && (!('decimals' in b) || a.decimals !== b.decimals)) return false;
	return a.kind !== 'currency' || b.kind === 'currency' && a.currency === b.currency;
}

export interface NumberSettings {
	readonly locale: string;
	readonly timeZone: string;
}

export function validNumberSettings(locale: unknown, timeZone: unknown): boolean {
	if (locale === undefined && timeZone === undefined) return true;
	if (locale !== undefined && typeof locale !== 'string' || timeZone !== undefined && typeof timeZone !== 'string') return false;
	try {
		if (locale !== undefined && !Intl.NumberFormat.supportedLocalesOf(locale).length) return false;
		new Intl.DateTimeFormat(locale, { timeZone });
		return true;
	} catch {
		return false;
	}
}

export function validNumberFormat(value: unknown): value is CellNumberFormat {
	if (!isRecord(value)) return false;
	switch (value.kind) {
		case 'custom': return typeof value.pattern === 'string' && !!value.pattern.trim() && value.pattern.length <= maxPatternLength;
		case 'currency':
		case 'number':
		case 'percent':
		case 'parentheses':
		case 'scientific':
			return (value.kind !== 'currency' || currencyCodes.some(code => value.currency === code))
				&& typeof value.decimals === 'number' && Number.isInteger(value.decimals) && value.decimals >= 0 && value.decimals <= maxDecimals;
		default: return value.kind === 'text' || dateFormats.some(kind => kind === value.kind);
	}
}

const dates: Record<Exclude<DateFormat, 'duration'>, Intl.DateTimeFormatOptions> = {
	date: { year: 'numeric', month: 'numeric', day: 'numeric' },
	shortMonth: { year: 'numeric', month: 'short', day: 'numeric' },
	longMonth: { year: 'numeric', month: 'long', day: 'numeric' },
	monthDay: { month: 'short', day: 'numeric' },
	monthYear: { year: 'numeric', month: 'short' },
	time: { hour: 'numeric', minute: '2-digit' },
	dateTime: { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' },
};

function patternKind(pattern: string): MaskKind {
	return pattern.length <= maxPatternLength && pattern.trim() ? maskKind(pattern) : MaskKind.Invalid;
}

export function validPattern(pattern: string): boolean {
	return patternKind(pattern) !== MaskKind.Invalid;
}

export function calendarDate(format: CellNumberFormat): boolean {
	return format.kind === 'date' || format.kind === 'dateTime'
		|| format.kind === 'custom' && patternKind(format.pattern) === MaskKind.Calendar;
}

export function decimalFormat(current: CellNumberFormat | undefined, value: string, percent: boolean): DecimalFormat | undefined {
	if (current) return 'decimals' in current ? current : undefined;
	if (!isNumeric(value)) return undefined;
	const [mantissa, exponent] = value.trim().toLowerCase().split('e');
	const digits = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent ?? 0) - (percent ? 2 : 0);
	return { kind: percent ? 'percent' : 'number', decimals: Math.min(maxDecimals, Math.max(0, digits)) };
}

type Formatter = (value: string) => string | undefined;

// Reuse formatters across edits, but bound the number of custom patterns a workbook can retain.
export class SheetNumbers implements NumberSettings {
	private readonly cache = new LRUCache<string, Formatter>(128);
	private readonly zone;
	private separators?: string;
	private dayFirst?: boolean;
	private monthNames?: string;
	private calendarNames?: string;
	readonly locale: string;
	readonly timeZone: string;

	constructor({ locale, timeZone }: NumberSettings) {
		this.locale = locale;
		this.timeZone = timeZone;
		this.zone = safeIntl.DateTimeFormat('en-US', {
			timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
			hour: 'numeric', minute: 'numeric', second: 'numeric',
		});
	}

	/** In-place edits and dropdowns show literal text. Other views share the calculated presentation. */
	cell(sheet: Worksheet, values: SheetValues, row: number, column: number, key = cellName({ row, column }), literal?: string) {
		const flags = sheet.formats[key] ?? 0;
		const spec = sheet.numberFormats?.[key];
		const base = literal ?? values.display(row, column, !spec && !!(flags & CellFormat.Percent));
		const formatted = literal === undefined && spec ? this.display(base, spec) : undefined;
		const align = flags & CellFormat.Left ? 'left' : flags & CellFormat.Center ? 'center'
			: flags & CellFormat.Right || spec?.kind !== 'text' && (formatted !== undefined || isNumeric(base) || flags & CellFormat.Percent) ? 'right' : 'start';
		return { flags, value: formatted ?? base, align };
	}

	private symbols(): string {
		if (!this.separators) {
			const parts = new Intl.NumberFormat(this.locale).formatToParts(12345.6);
			this.separators = (parts.find(part => part.type === 'decimal')?.value ?? '.') + (parts.find(part => part.type === 'group')?.value ?? ',');
		}
		return this.separators;
	}

	private months(): string {
		if (!this.monthNames) {
			this.monthNames = (['short', 'long'] as const).flatMap(month => {
				const formatter = new Intl.DateTimeFormat(this.locale, { month, timeZone: 'UTC', calendar: 'gregory' });
				return Array.from({ length: 12 }, (_, i) => formatter.format(Date.UTC(2024, i, 1)));
			}).join('|');
		}
		return this.monthNames;
	}

	private calendarLabels(): string {
		if (!this.calendarNames) {
			// The mask renderer takes short and long months followed by short and long weekdays, Sunday first.
			const days = (['short', 'long'] as const).flatMap(weekday => {
				const formatter = new Intl.DateTimeFormat(this.locale, { weekday, timeZone: 'UTC', calendar: 'gregory' });
				return Array.from({ length: 7 }, (_, i) => formatter.format(Date.UTC(2024, 0, 7 + i)));
			});
			this.calendarNames = [this.months(), ...days].join('|');
		}
		return this.calendarNames;
	}

	/** Serial dates and unzoned inputs use wall time. Only explicit instants follow the workbook time zone. */
	private serial(text: string): number | undefined {
		const number = parseCellNumber(text);
		if (number !== undefined) return number;
		if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d.*(?:Z|[+-]\d\d:?\d\d)$/iu.test(text)) {
			const instant = Date.parse(text);
			if (!Number.isFinite(instant)) return undefined;
			const parts = this.zone.value.formatToParts(instant);
			const field = (name: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === name)?.value;
			return parseSerial(field('year') + '-' + field('month') + '-' + field('day') + ' ' + field('hour') + ':' + field('minute') + ':' + field('second'), false, '');
		}
		if (this.dayFirst === undefined) {
			const parts = new Intl.DateTimeFormat(this.locale, { timeZone: 'UTC', calendar: 'gregory' }).formatToParts(0);
			this.dayFirst = parts.findIndex(p => p.type === 'day') < parts.findIndex(p => p.type === 'month');
		}
		return parseSerial(text, this.dayFirst, /[^\d.:/ -]/u.test(text) ? this.months() : '');
	}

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
		const { locale } = this;
		if (spec.kind === 'text') return () => undefined;
		if (spec.kind === 'custom') {
			const { pattern } = spec;
			const kind = patternKind(pattern);
			if (kind === MaskKind.Invalid) return () => undefined;
			const date = kind === MaskKind.Calendar || kind === MaskKind.Time;
			const labels = kind === MaskKind.Calendar && /mmm|ddd/iu.test(pattern) && !/^en(-|$)/iu.test(locale) ? this.calendarLabels() : '';
			return value => {
				const number = date ? this.serial(value) : parseCellNumber(value);
				if (number !== undefined) return formatNumber(pattern, number, this.symbols(), labels);
				return pattern.includes('@') && !value.startsWith('#') ? formatText(pattern, value) : undefined;
			};
		}
		if ('decimals' in spec) {
			if (spec.kind === 'scientific') {
				const pattern = '0' + (spec.decimals ? '.' + '0'.repeat(spec.decimals) : '') + 'E+00';
				return value => {
					const n = parseCellNumber(value);
					return n === undefined ? undefined : formatNumber(pattern, n, this.symbols(), '');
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
			const n = this.serial(value);
			if (n === undefined) return undefined;
			if (!date) return formatNumber('[h]:mm:ss', n, this.symbols(), '');
			const parts = serialParts(n);
			if (!parts) return undefined;
			const [year, month, day, hour, minute, second] = parts;
			return date.format(Date.UTC(year, month - 1, day, hour, minute, second));
		};
	}
}
