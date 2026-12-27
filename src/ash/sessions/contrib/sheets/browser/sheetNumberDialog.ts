import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { numberLabels } from './numberLabels.js';
import { maxPatternLength, type NumberSettings } from '../common/numberFormats.js';
import { isNumeric } from '../common/sheetFormula.js';
import { SheetNumbers, validPattern } from '../common/sheetNumbers.js';

export const numberDialogs = {
	custom: numberLabels.custom,
	date: localize({ bundle: 'ash.artifacts', key: 'sheetPickDate' }, 'Pick a date'),
	locale: localize({ bundle: 'ash.artifacts', key: 'sheetLocale' }, 'Locale'),
	timeZone: localize({ bundle: 'ash.artifacts', key: 'sheetTimeZone' }, 'Time zone'),
};

export const sheetSettings = localize({ bundle: 'ash.artifacts', key: 'sheetNumberSettings' }, 'Sheet settings');
export type NumberDialog = keyof typeof numberDialogs;
type Result = NumberSettings | { pattern: string; } | { date: string; };

const locales = ['en-US', 'en-GB', 'en-CA', 'en-AU', 'en-IN', 'zh-CN', 'zh-TW', 'zh-HK', 'ja-JP', 'ko-KR', 'fr-FR', 'fr-CA', 'de-DE', 'de-CH', 'es-ES', 'es-MX', 'it-IT', 'nl-NL', 'pt-BR', 'pt-PT', 'da-DK', 'sv-SE', 'nb-NO', 'pl-PL', 'ru-RU', 'tr-TR', 'ar-SA', 'he-IL', 'hi-IN', 'id-ID', 'th-TH', 'vi-VN'];

export async function editSheetNumber(accessor: ServicesAccessor, owner: HTMLElement, type: NumberDialog, settings: NumberSettings,
	value: string, pattern?: string,
): Promise<Result | undefined> {
	using store = new DisposableStore();
	const doc = owner.ownerDocument;
	const container = accessor.get(ILayoutService).getContainer(getWindow(owner));
	const form = h(doc, 'form', { className: 'ash-sheet-format-form' });
	const field = (caption: string) => {
		const label = h(doc, 'label', caption);
		const row = h(doc, 'div', { className: 'ash-sheet-format-field' }, label);
		form.append(row);
		return { row, label };
	};
	const error = h(doc, 'div', { attributes: { role: 'alert' } });
	const numbers = new SheetNumbers(settings);
	let first: InputBox | SelectBox;
	let read: () => Result | undefined;
	const settingsDialog = type === 'locale' || type === 'timeZone';
	if (settingsDialog) {
		const names = new Intl.DisplayNames(getNLSLanguage(), { type: 'language' });
		const select = (ariaLabel: string, selectedValue: string, options: { value: string; label: string; }[]) =>
			store.add(new SelectBox(field(ariaLabel).row, { ariaLabel, selectedValue, options, presentation: 'field' }, defaultSelectBoxStyles));
		const locale = select(numberDialogs.locale, settings.locale,
			Array.from(new Set([...locales, settings.locale]), value => ({ value, label: names.of(value) ?? value })));
		const zone = select(numberDialogs.timeZone, settings.timeZone,
			Array.from(new Set(['UTC', settings.timeZone, ...Intl.supportedValuesOf('timeZone')]), value => ({ value, label: value.replaceAll('_', ' ') })));
		first = type === 'locale' ? locale : zone;
		read = () => ({ locale: locale.value ?? settings.locale, timeZone: zone.value ?? settings.timeZone });
	} else {
		const date = type === 'date';
		const host = field(date ? numberLabels.date : localize({ bundle: 'ash.artifacts', key: 'sheetFormatPattern' }, 'Format pattern'));
		const box = first = store.add(new InputBox(host.row, {
			type: date ? 'date' : 'text', inputBoxStyles: defaultInputBoxStyles, presentation: 'field',
		}));
		host.label.htmlFor = box.inputElement.id = generateUuid();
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
	const dialog = store.add(new Dialog(container, settingsDialog ? sheetSettings : numberDialogs[type],
		[localize({ bundle: 'ash.artifacts', key: 'sheetApplyColor' }, 'Apply'), localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
		}, accessor.get(IHostService))));
	let result: Result | undefined;
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		result = read();
		if (result) dialog.dispose();
		else first.focus();
	}));
	const shown = dialog.show();
	first.focus();
	await shown;
	return result;
}
