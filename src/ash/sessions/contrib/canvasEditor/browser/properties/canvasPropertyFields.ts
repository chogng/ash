import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox, type SelectOption } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import type { Icon } from '../../../../../base/common/icon.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';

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

type FieldChoices = readonly (readonly [string, string])[];

/** Bind the inspector's native form rows to their current selection and the section's refresh cycle. */
export function bindPropertyFields(store: DisposableStore, parent: HTMLElement, updates: (() => void)[], editable: () => boolean, refresh: () => void, layout: 'wide' | 'paired' = 'wide') {
	const document = parent.ownerDocument;
	const always = () => true;
	const row = (label: string, control: HTMLInputElement | HTMLSelectElement) => {
		const field = h(document, 'label', { className: layout === 'wide' ? 'ash-design-property-wide' : '' }, label, control);
		if (control.type === 'checkbox' && layout === 'wide') field.prepend(control);
		parent.append(field);
		return field;
	};
	const select = (label: string, choices: FieldChoices | (() => FieldChoices), value: () => string, change: (value: string) => void, visible = always, enabled = always) => {
		const input = h(document, 'select', { attributes: { 'aria-label': label } });
		const field = row(label, input);
		const setOptions = (options: FieldChoices) => {
			if (options.length === input.length && options.every(([id, text], i) => input.options[i].value === id && input.options[i].text === text)) return;
			input.replaceChildren(...options.map(([value, text]) => h(document, 'option', { properties: { value } }, text)));
		};
		if (typeof choices !== 'function') setOptions(choices);
		store.add(addDisposableListener(input, 'change', () => {
			if (!editable() || !visible() || !enabled()) return;
			change(input.value);
			refresh();
		}));
		updates.push(() => {
			field.hidden = !visible();
			input.disabled = !editable() || !enabled();
			if (typeof choices === 'function') setOptions(choices());
			input.value = value();
		});
		return input;
	};
	const number = (label: string, value: () => number | undefined, change: (value: number) => void, visible = always, options: { min?: number; max?: number; digits?: number; } = {}) => {
		const { min, max, digits } = options;
		const precision = digits === undefined ? undefined : 10 ** digits;
		const input = h(document, 'input', { properties: { type: 'number', step: 'any' }, attributes: { 'aria-label': label } });
		if (min !== undefined) input.min = String(min);
		if (max !== undefined) input.max = String(max);
		const field = row(label, input);
		const commit = () => {
			if (!editable() || !visible()) return;
			if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber)) {
				input.reportValidity();
				return;
			}
			change(input.valueAsNumber);
			refresh();
		};
		store.add(addDisposableListener(input, 'change', commit));
		store.add(addDisposableListener(input, 'keydown', event => {
			if (event.key === 'Enter' && !event.isComposing) {
				commit();
				event.preventDefault();
			}
		}));
		updates.push(() => {
			field.hidden = !visible();
			input.disabled = !editable();
			if (document.activeElement === input) return;
			const next = value();
			input.value = next === undefined ? '' : String(precision ? Math.round(next * precision) / precision : next);
		});
		return input;
	};
	const checkbox = (label: string, value: () => boolean, change: (value: boolean) => void, visible = always, enabled = always) => {
		const input = h(document, 'input', { properties: { type: 'checkbox' }, attributes: { 'aria-label': label } });
		const field = row(label, input);
		store.add(addDisposableListener(input, 'change', () => {
			if (!editable() || !visible() || !enabled()) return;
			change(input.checked);
			refresh();
		}));
		updates.push(() => {
			field.hidden = !visible();
			input.disabled = !editable() || !enabled();
			input.checked = value();
		});
	};
	const action = (label: string, run: () => void, enabled: () => boolean, visible = always, pressed?: () => boolean) => {
		const button = store.add(new Button(parent, {
			...defaultButtonStyles, presentation: 'secondary', label, ariaLabel: label,
			onClick: () => {
				if (!editable() || !visible() || !enabled()) return;
				run();
				refresh();
			},
		}));
		updates.push(() => {
			button.element.hidden = !visible();
			button.enabled = editable() && enabled();
			if (pressed) button.element.setAttribute('aria-pressed', String(pressed()));
		});
	};
	return { select, number, checkbox, action };
}
