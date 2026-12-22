import { isRecord } from '../../../../base/common/types.js';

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
