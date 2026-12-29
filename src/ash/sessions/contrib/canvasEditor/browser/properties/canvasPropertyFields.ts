import { h } from '../../../../../base/browser/dom.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox, type SelectOption } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import type { Icon } from '../../../../../base/common/icon.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { defaultSelectBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';

/** Page properties use a shared label column and keep the full accessible name on each control. */
export function propertyRow(parent: HTMLElement, label: string): HTMLElement {
	const doc = parent.ownerDocument;
	const fields = h(doc, 'div', { className: 'ash-canvas-property-values' });
	parent.append(h(doc, 'div', { className: 'ash-canvas-property-row' }, h(doc, 'span', {}, label), fields));
	return fields;
}

export function propertyInput(store: DisposableStore, fields: HTMLElement, ariaLabel: string, unit?: string | Text, leadingIcon?: Icon): HTMLInputElement {
	const box = store.add(new InputBox(fields, {
		presentation: 'compact', ariaLabel, leadingIcon, tooltip: leadingIcon ? ariaLabel : undefined,
		type: unit === undefined ? 'text' : 'number', selectOnFocus: true,
	}));
	if (unit !== undefined) {
		box.step = 'any';
		box.element.append(h(fields.ownerDocument, 'span', { className: 'ash-canvas-property-unit', attributes: { 'aria-hidden': 'true' } }, unit));
	}
	return box.inputElement;
}

export function propertySelect(store: DisposableStore, parent: HTMLElement, label: string, options: readonly SelectOption[]): SelectBox {
	return store.add(new SelectBox(propertyRow(parent, label), {
		ariaLabel: label, presentation: 'field', compactIndicator: true, options,
	}, { ...defaultSelectBoxStyles, selectBackground: undefined, selectBorder: undefined }));
}

/** Keep imported values and mixed selections visible without adding them to the preset list. */
export function setPropertySelection(select: SelectBox, options: readonly SelectOption[], value: string, fallback: string): void {
	if (options.some(option => option.value === value)) {
		if (select.options.length !== options.length) select.setOptions(options);
	} else if (select.value !== value) {
		select.setOptions([...options, { value, label: fallback }]);
	}
	if (select.value !== value) select.value = value;
}
