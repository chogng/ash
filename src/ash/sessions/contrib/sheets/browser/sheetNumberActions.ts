import { h } from '../../../../base/browser/dom.js';
import type { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import type { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { numberLabels, cellFormatLabels } from './sheetLabels.js';
import { maxPatternLength, type NumberSettings, currencyCodes, dateFormats, maxDecimals, sameNumberFormat, type CellNumberFormat, type CurrencyCode, type DecimalFormat, CellFormat } from '../common/sheetFormats.js';
import { isNumeric } from '../common/sheetCells.js';
import { SheetNumbers, validPattern } from '../common/sheetNumbers.js';
import { sheetInput, sheetSelect, showSheetDialog } from './sheetForm.js';
import { ActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { MenuActionViewItem, type MenuActionViewItemOptions } from '../../../../base/browser/ui/menu/menu.js';
import { Separator, type IAction } from '../../../../base/common/actions.js';
import { Event } from '../../../../base/common/event.js';
import type { Icon } from '../../../../base/common/icon.js';
import { observableValue } from '../../../../base/common/observable.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ToolBarMenu } from '../../../../platform/actions/browser/toolbar.js';
import { SheetMenuInput, SheetValueMenu } from './sheetMenu.js';

const numberDialogs = {
	custom: numberLabels.custom,
	date: localize({ bundle: 'ash.artifacts', key: 'sheetPickDate' }, 'Pick a date'),
	locale: localize({ bundle: 'ash.artifacts', key: 'sheetLocale' }, 'Locale'),
	timeZone: localize({ bundle: 'ash.artifacts', key: 'sheetTimeZone' }, 'Time zone'),
};

const sheetSettings = localize({ bundle: 'ash.artifacts', key: 'sheetNumberSettings' }, 'Sheet settings');
export type NumberDialog = keyof typeof numberDialogs;
type Result = NumberSettings | { pattern: string; } | { date: string; };

const locales = ['en-US', 'en-GB', 'en-CA', 'en-AU', 'en-IN', 'zh-CN', 'zh-TW', 'zh-HK', 'ja-JP', 'ko-KR', 'fr-FR', 'fr-CA', 'de-DE', 'de-CH', 'es-ES', 'es-MX', 'it-IT', 'nl-NL', 'pt-BR', 'pt-PT', 'da-DK', 'sv-SE', 'nb-NO', 'pl-PL', 'ru-RU', 'tr-TR', 'ar-SA', 'he-IL', 'hi-IN', 'id-ID', 'th-TH', 'vi-VN'];

export async function editSheetNumber(accessor: ServicesAccessor, owner: HTMLElement, type: NumberDialog, settings: NumberSettings,
	value: string, pattern?: string,
): Promise<Result | undefined> {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	const numbers = new SheetNumbers(settings);
	let first: InputBox | SelectBox;
	let read: () => Result | undefined;
	const settingsDialog = type === 'locale' || type === 'timeZone';
	if (settingsDialog) {
		const names = new Intl.DisplayNames(getNLSLanguage(), { type: 'language' });
		const locale = sheetSelect(store, form, numberDialogs.locale,
			Array.from(new Set([...locales, settings.locale]), value => ({ value, label: names.of(value) ?? value })), settings.locale);
		const zone = sheetSelect(store, form, numberDialogs.timeZone,
			Array.from(new Set(['UTC', settings.timeZone, ...Intl.supportedValuesOf('timeZone')]), value => ({ value, label: value.replaceAll('_', ' ') })), settings.timeZone);
		first = type === 'locale' ? locale : zone;
		read = () => ({ locale: locale.value ?? settings.locale, timeZone: zone.value ?? settings.timeZone });
	} else {
		const date = type === 'date';
		const label = date ? numberLabels.date : localize({ bundle: 'ash.artifacts', key: 'sheetFormatPattern' }, 'Format pattern');
		const box = first = sheetInput(store, form, label, '', date ? 'date' : 'text').box;
		if (date) {
			box.value = /^\d{4}-\d\d-\d\d$/u.test(value) ? value : '';
			read = () => {
				if (box.value) return { date: box.value };
				error.textContent = localize({ bundle: 'ash.artifacts', key: 'sheetEnterDate' }, 'Choose a date.');
				return undefined;
			};
		} else {
			box.inputElement.maxLength = maxPatternLength;
			box.value = pattern ?? '#,##0.00';
			const preview = h(doc, 'output', { className: 'ash-sheet-number-preview' });
			form.append(preview);
			read = () => {
				const pattern = box.value.trim();
				const sample = isNumeric(value) ? value : '1234.5';
				const output = validPattern(pattern) ? numbers.display(sample, { kind: 'custom', pattern }) : undefined;
				preview.hidden = output === undefined;
				preview.textContent = localize({ bundle: 'ash.artifacts', key: 'sheetFormatPreview' }, 'Preview · {0}', output ?? '');
				error.textContent = output === undefined ? localize({ bundle: 'ash.artifacts', key: 'sheetPatternError' }, 'Enter a format such as #,##0.00 or yyyy-mm-dd.') : '';
				return output === undefined ? undefined : { pattern };
			};
			store.add(box.onDidChange(read));
			read();
		}
	}
	form.append(error);
	return await showSheetDialog(accessor, form, {
		title: settingsDialog ? sheetSettings : numberDialogs[type],
		onShow: () => first.focus(),
		read: () => {
			const result = read();
			if (!result) first.focus();
			return result;
		},
	});
}

interface NumberMenuOptions extends NumberSettings {
	readonly current?: CellNumberFormat;
	readonly mixed: boolean;
	readonly precision?: DecimalFormat;
	readonly hasNumbers: boolean;
	readonly dropdown?: IAction[];
	readonly sample: () => string;
	readonly apply: (spec?: CellNumberFormat, keepOpen?: boolean) => void;
	readonly edit: (dialog: NumberDialog) => void;
	readonly ask?: (description: string) => void;
}

class NumberRow implements IAction {
	readonly tooltip = '';
	constructor(
		readonly id: string, readonly label: string, readonly icon: Icon | undefined, readonly menuHint: string,
		readonly run: () => void, private readonly selected?: () => boolean, readonly onDidChange?: Event<void>, readonly enabled = true,
	) { }
	get checked(): boolean | undefined { return this.selected?.(); }
}

class DecimalStep implements IAction {
	readonly tooltip = '';
	constructor(readonly id: string, readonly label: string, readonly icon: Icon, private readonly available: () => boolean,
		readonly run: () => void, readonly onDidChange: Event<void>) { }
	get enabled(): boolean { return this.available(); }
}

// Keep the submenu and keyboard focus in place for repeated precision changes.
class DecimalStepItem extends MenuActionViewItem {
	override runAction(): void {
		if (this.action.enabled) this.action.run();
	}
}

const settingsHeader: IAction = { id: 'sheet.numbers.settings', label: sheetSettings, tooltip: '', enabled: false, run: () => { } };

class SettingsHeaderItem extends ActionViewItem {
	constructor() { super(settingsHeader); }
	override render(container: HTMLElement): void {
		container.classList.add('ash-sheet-number-section');
		container.setAttribute('role', 'presentation');
		container.textContent = this.action.label;
	}
	override setTabbable(): void { }
}

export function getNumberMenuItem(action: IAction, options: MenuActionViewItemOptions): ActionViewItem | undefined {
	if (action === settingsHeader) return new SettingsHeaderItem();
	if (action instanceof DecimalStep) return new DecimalStepItem(action, options);
	if (action instanceof NumberRow) return new MenuActionViewItem(action, { ...options, checkedActionRepresentation: 'radio' });
	return undefined;
}

function iconFor(kind?: CellNumberFormat['kind']): Icon {
	switch (kind) {
		case 'text': return Lxicon.text;
		case 'percent': return Lxicon.percent;
		case 'currency': return Lxicon.currencyDollar;
		case 'scientific': return Lxicon.scientific;
		case 'duration':
		case 'time': return Lxicon.clockface;
		default: return dateFormats.some(date => date === kind) ? Lxicon.calendarLarge : Lxicon.numberFormat;
	}
}

function groupFor(kind?: CellNumberFormat['kind']): string | undefined {
	if (kind === 'scientific' || kind === 'parentheses') return 'number';
	return dateFormats.some(date => date === kind) ? 'dateTime' : kind;
}

function example(spec: CellNumberFormat): string {
	switch (spec.kind) {
		case 'percent': return '0.125';
		case 'parentheses': return '-1234.5';
		case 'duration': return '25:01:03';
		case 'text': return '007';
		default: return groupFor(spec.kind) === 'dateTime' ? '46096.604166667' : '1234.5';
	}
}

const currencyByRegion: Record<string, CurrencyCode> = {
	US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', CN: 'CNY', TW: 'TWD', HK: 'HKD', JP: 'JPY', KR: 'KRW', IN: 'INR',
	NZ: 'NZD', SG: 'SGD', SE: 'SEK', NO: 'NOK', MX: 'MXN', BR: 'BRL', CH: 'CHF', ZA: 'ZAR', PL: 'PLN',
	DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', PT: 'EUR', IE: 'EUR', AT: 'EUR', FI: 'EUR', BE: 'EUR',
};

// Changing the selection should not reconstruct the currency and date formatters.
function catalog(locale: string) {
	const language = getNLSLanguage();
	const names = new Intl.DisplayNames(language, { type: 'currency' });
	const region = new Intl.Locale(locale).maximize().region ?? 'US';
	const currencies = currencyCodes.map(currency => ({
		label: currency + ' · ' + names.of(currency),
		spec: {
			kind: 'currency' as const, currency,
			decimals: new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2,
		},
	}));
	return { language, locale, currencies, defaultCurrency: currencyByRegion[region] ?? 'USD', numbers: new SheetNumbers({ locale, timeZone: 'UTC' }) };
}

let cached: ReturnType<typeof catalog> | undefined;

export function sheetNumberMenu(options: NumberMenuOptions): ToolBarMenu {
	const { current, mixed, precision, locale, apply, edit } = options;
	if (!cached || cached.locale !== locale || cached.language !== getNLSLanguage()) cached = catalog(locale);
	const { currencies, defaultCurrency, numbers } = cached;
	const selection = observableValue<CellNumberFormat | undefined>(options, current);
	const changed = Event.map(selection.onDidChange, () => undefined);
	const rows: NumberRow[] = [];
	const sample = (spec: CellNumberFormat) => numbers.display(example(spec), spec) ?? example(spec);
	const choice = (id: string, spec: CellNumberFormat, label = numberLabels[spec.kind], icon?: Icon) => {
		const checked = () => !mixed && sameNumberFormat(selection.get(), spec);
		const row = new NumberRow('sheet.numbers.' + id, label, icon, sample(spec), () => apply(spec), checked, changed);
		rows.push(row);
		return row;
	};
	const submenu = (kind: 'number' | 'percent' | 'currency' | 'dateTime', choices: IAction[]) => {
		if (precision && !mixed && groupFor(precision.kind) === kind) {
			let decimals = precision.decimals;
			const step = (delta: number) => {
				decimals += delta;
				const next = { ...precision, decimals };
				selection.set(next);
				apply(next, true);
			};
			choices.push(new Separator(),
				new DecimalStep('sheet.numbers.increase', localize({ bundle: 'ash.artifacts', key: 'sheetIncreaseDecimals' }, 'Increase decimal places'),
					Lxicon.decimalIncrease, () => options.hasNumbers && decimals < maxDecimals, () => step(1), changed),
				new DecimalStep('sheet.numbers.decrease', localize({ bundle: 'ash.artifacts', key: 'sheetDecreaseDecimals' }, 'Decrease decimal places'),
					Lxicon.decimalDecrease, () => options.hasNumbers && decimals > 0, () => step(-1), changed));
		}
		const hint = selection.map(active => active && kind === groupFor(active.kind) && !mixed ? sample(active) : '');
		return new SheetValueMenu('sheet.numbers.' + kind + '.menu', numberLabels[kind], iconFor(kind), hint, choices);
	};
	const automatic = new NumberRow('sheet.numbers.auto', cellFormatLabels.get(CellFormat.Automatic)!, Lxicon.alignAutomatic, '1234.5',
		() => apply(), () => !mixed && !selection.get(), changed);
	rows.push(automatic);
	const currency = current?.kind === 'currency' ? current.currency : defaultCurrency;
	const otherCurrencies = new SheetValueMenu('sheet.numbers.currencies',
		localize({ bundle: 'ash.artifacts', key: 'sheetOtherCurrencies' }, 'Other currencies'), Lxicon.currencyDollar, currency,
		currencies.map(({ label, spec }) => choice(spec.currency, spec, label)));
	const pick = new NumberRow('sheet.numbers.datePicker', numberDialogs.date, Lxicon.calendarLarge, '', () => edit('date'));
	const custom = new NumberRow('sheet.numbers.custom', numberLabels.custom, Lxicon.edit, current?.kind === 'custom' ? current.pattern : '', () => edit('custom'));
	const region = new NumberRow('sheet.numbers.locale', numberDialogs.locale, Lxicon.translate, locale, () => edit('locale'));
	const zone = new NumberRow('sheet.numbers.timeZone', numberDialogs.timeZone, Lxicon.clockface, options.timeZone.replaceAll('_', ' '), () => edit('timeZone'));
	const root: IAction[] = [
		automatic, choice('text', { kind: 'text' }, numberLabels.text, Lxicon.text), new Separator(),
		submenu('number', [
			choice('number', { kind: 'number', decimals: 2 }),
			choice('integer', { kind: 'number', decimals: 0 }, localize({ bundle: 'ash.artifacts', key: 'sheetRoundedNumber' }, 'Number (rounded)')),
			choice('parentheses', { kind: 'parentheses', decimals: 2 }),
			choice('scientific', { kind: 'scientific', decimals: 2 }),
		]),
		submenu('percent', [
			choice('percent', { kind: 'percent', decimals: 2 }),
			choice('roundedPercent', { kind: 'percent', decimals: 0 }, localize({ bundle: 'ash.artifacts', key: 'sheetRoundedPercent' }, 'Percent (rounded)')),
		]),
		submenu('currency', [
			choice('currency', { kind: 'currency', currency, decimals: 2 }),
			choice('roundedCurrency', { kind: 'currency', currency, decimals: 0 }, localize({ bundle: 'ash.artifacts', key: 'sheetRoundedCurrency' }, 'Currency (rounded)')),
			new Separator(), otherCurrencies,
		]),
		submenu('dateTime', [...dateFormats.map(kind => choice(kind, { kind })), new Separator(), pick]),
		new Separator(), custom,
		...options.dropdown ? [new Separator(), ...options.dropdown] : [],
		new Separator(), settingsHeader, region, zone,
	];
	if (locale === 'en-US' || locale === 'en-CA') {
		const pattern = '[<=9999999]###-####;(###) ###-####';
		rows.push(new NumberRow('sheet.numbers.phone', localize({ bundle: 'ash.artifacts', key: 'sheetPhone' }, 'Phone number'),
			undefined, '(415) 555-0123', () => apply({ kind: 'custom', pattern })));
	}
	rows.push(pick, custom, region, zone);
	const search = new SheetMenuInput('sheet.numbers.search', options.ask
		? localize({ bundle: 'ash.artifacts', key: 'sheetSearchFormat' }, 'Find a format or describe one')
		: localize({ bundle: 'ash.artifacts', key: 'sheetFindFormat' }, 'Find a format'), query => {
			if (!query) return root;
			const matches = rows.filter(row => (row.label + ' ' + row.menuHint).toLowerCase().includes(query.toLowerCase()));
			if (validPattern(query)) {
				const spec = { kind: 'custom' as const, pattern: query };
				const hint = numbers.display(options.sample(), spec) ?? sample(spec);
				matches.unshift(new NumberRow('sheet.numbers.pattern', query, Lxicon.numberFormat, hint, () => apply(spec)));
			}
			if (matches.length) return matches;
			if (options.ask) return [new NumberRow('sheet.numbers.ask', localize({ bundle: 'ash.artifacts', key: 'askAsh' }, 'Ask Ash'),
				Lxicon.chatSession, '', () => options.ask?.(query))];
			return [new NumberRow('sheet.numbers.none', localize({ bundle: 'ash.artifacts', key: 'sheetNoFormats' }, 'No matching formats'), undefined, '', () => { }, undefined, undefined, false)];
		});
	return new ToolBarMenu('sheet.numberFormat', localize({ bundle: 'ash.artifacts', key: 'sheetNumberFormat' }, 'Number format'),
		[search, ...root], iconFor(mixed ? undefined : current?.kind));
}
