import type { CurrencyCode } from './sheetFormats.js';

const currencyByRegion: Record<string, CurrencyCode> = {
	US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', CN: 'CNY', TW: 'TWD', HK: 'HKD', JP: 'JPY', KR: 'KRW', IN: 'INR',
	NZ: 'NZD', SG: 'SGD', SE: 'SEK', NO: 'NOK', MX: 'MXN', BR: 'BRL', CH: 'CHF', ZA: 'ZAR', PL: 'PLN',
	DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', PT: 'EUR', IE: 'EUR', AT: 'EUR', FI: 'EUR', BE: 'EUR',
};

export function currencyForLocale(locale: string): CurrencyCode {
	return currencyByRegion[new Intl.Locale(locale).maximize().region ?? 'US'] ?? 'USD';
}

// Send the two currency layouts and separators once when constructing a worksheet.
// Excel places the sign after the yuan symbol on Windows.
export function currencyLayout(locale: string): string {
	const currency = currencyForLocale(locale);
	const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2 });
	const parts = formatter.formatToParts(12345.6);
	const pattern = (n: number) => formatter.formatToParts(n).map(p => {
		if (p.type === 'integer') return '#';
		return ['group', 'decimal', 'fraction'].includes(p.type) ? '' : p.value;
	}).join('').replace(/#+/gu, '#');
	const positive = pattern(1);
	const negative = currency === 'CNY' ? positive.replace('#', '-#') : currency === 'USD' ? '(' + positive + ')' : pattern(-1);
	return [positive, negative, parts.find(p => p.type === 'decimal')?.value ?? '.', parts.find(p => p.type === 'group')?.value ?? ','].join(';');
}
