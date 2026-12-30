import { ColorPicker, type ColorPickerInputOptions } from '../../../../../base/browser/ui/colorPicker/colorPicker.js';
import { ContextViewFocusRestore, ContextViewHideReason } from '../../../../../base/browser/ui/contextview/contextview.js';
import { Color } from '../../../../../base/common/color.js';
import { AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../../nls.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { SelectBox, type SelectOption } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import type { Icon } from '../../../../../base/common/icon.js';
import type { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';

/** Supplies the canvas popup host and accessibility scope; all controls and color state belong to ColorPicker. */
export function createCanvasColorPicker(instantiation: IInstantiationService, document: Document, labels: Omit<ColorPickerInputOptions, 'getPalettes' | 'popup'> & { readonly getDocumentColors?: () => readonly Color[]; }): ColorPicker {
	return instantiation.invokeFunction(accessor => {
		const contextViews = accessor.get(IContextViewService);
		const contextKeys = accessor.get(IContextKeyService);
		const configuration = accessor.get(IConfigurationService);
		return new ColorPicker(document, 'input', {
			...labels,
			getPalettes: () => [{ label: localize('sessions.design.documentColors', 'Document colors'), colors: labels.getDocumentColors?.() ?? [] }],
			popup: {
				show: (anchor, panel, onHide) => contextViews.show({ anchor, content: panel, presentation: 'dialog', focusRestore: ContextViewFocusRestore.Previous, onHide: reason => onHide(reason === ContextViewHideReason.OutsidePointer) }),
				hide: () => contextViews.hide(),
				configure: panel => {
					const scoped = contextKeys.createScoped(panel);
					scoped.createKey('sessionsDesignColorPickerFocused', true);
					const title = localize('colorPicker.title', 'Color picker');
					panel.setAttribute('aria-label', configuration.getValue<boolean>(AccessibilityVerbositySettingId.DesignCanvas) ? `${title}. ${localize('sessions.design.colorHelpHint', 'Press Alt+F1 for color picker help.')}` : title);
					return scoped;
				},
			},
		});
	});
}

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

type FieldChoices<T extends string> = readonly (readonly [T, string])[];
type NumberOptions = { min?: number; max?: number; digits?: number; nudge?: boolean; integer?: boolean; enabled?: () => boolean; };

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
	const select = <T extends string>(label: string, choices: FieldChoices<T> | (() => FieldChoices<T>), value: () => string, change: (value: T) => void, visible = always, enabled = always) => {
		const input = h(document, 'select', { attributes: { 'aria-label': label } });
		const field = row(label, input);
		let current: FieldChoices<T> = [];
		const setOptions = (options: FieldChoices<T>) => {
			if (current === options) return;
			current = options;
			if (options.length === input.length && options.every(([id, text], i) => input.options[i].value === id && input.options[i].text === text)) return;
			input.replaceChildren(...options.map(([value, text]) => h(document, 'option', { properties: { value } }, text)));
		};
		if (typeof choices !== 'function') setOptions(choices);
		store.add(addDisposableListener(input, 'change', () => {
			if (!editable() || !visible() || !enabled()) return;
			const option = current[input.selectedIndex];
			if (!option) return;
			change(option[0]);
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
	// The label is one-based, the stored index is zero-based. Large paths keep their option list across edits.
	const index = (label: string, count: () => number, value: () => number, change: (index: number) => void, enabled = always) => {
		let items: FieldChoices<string> = [];
		return select(label, () => {
			const length = count();
			if (items.length !== length) items = Array.from({ length }, (_, i) => [String(i), String(i + 1)]);
			return items;
		}, () => String(value()), next => change(Number(next)), always, enabled);
	};
	const optionalNumber = (label: string, value: () => number | undefined, change: (value: number | undefined) => void | string, visible = always, options: NumberOptions & { placeholder?: string; } = {}) => {
		const { min, max, digits, placeholder, enabled = always } = options;
		const precision = digits === undefined ? undefined : 10 ** digits;
		const input = h(document, 'input', { properties: { type: 'number', step: options.integer ? '1' : 'any', required: placeholder === undefined }, attributes: { 'aria-label': label } });
		if (min !== undefined) input.min = String(min);
		if (max !== undefined) input.max = String(max);
		if (placeholder !== undefined) input.placeholder = placeholder;
		const field = row(label, input);
		const resetError = () => { input.setCustomValidity(''); input.removeAttribute('aria-invalid'); };
		const commit = () => {
			if (!editable() || !visible() || !enabled() || input.disabled) return;
			resetError();
			if (input.checkValidity()) {
				const error = change(input.value === '' ? undefined : input.valueAsNumber);
				if (typeof error !== 'string') { refresh(); return; }
				input.setCustomValidity(error);
			}
			input.setAttribute('aria-invalid', 'true');
			input.reportValidity();
		};
		store.add(addDisposableListener(input, 'input', resetError));
		store.add(addDisposableListener(input, 'change', commit));
		store.add(addDisposableListener(input, 'keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'Enter') {
				commit();
				event.preventDefault();
			} else if (options.nudge && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && editable() && visible()) {
				const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : value() ?? 0;
				const next = current + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1);
				input.value = String(Math.max(min ?? -Infinity, Math.min(max ?? Infinity, next)));
				commit();
				event.preventDefault();
				event.stopPropagation();
			}
		}));
		updates.push(() => {
			field.hidden = !visible();
			input.disabled = !editable() || !enabled();
			if (document.activeElement === input) return;
			resetError();
			const next = value();
			input.value = next === undefined ? '' : String(precision ? Math.round(next * precision) / precision : next);
		});
		return input;
	};
	const number = (label: string, value: () => number | undefined, change: (value: number) => void | string, visible = always, options: NumberOptions = {}) =>
		optionalNumber(label, value, next => next === undefined ? undefined : change(next), visible, options);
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
		return input;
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
	const color = (services: IInstantiationService, labels: { value: string; opacity: string; color?: string; },
		read: () => { value: string; id: string; } | undefined, change: (hex: string) => void, enabled = always) => {
		const picker = store.add(createCanvasColorPicker(services, document, { color: labels.value, ...labels }));
		picker.domNode.classList.add('ash-design-property-wide');
		parent.append(picker.domNode);
		store.add(picker.onDidCommitColor(value => {
			if (editable() && enabled()) change(Color.Format.CSS.formatHexA(value, true));
		}));
		updates.push(() => {
			const current = read();
			picker.domNode.hidden = !current;
			picker.enabled = !!current && editable() && enabled();
			picker.setColor(Color.Format.CSS.parseHex(current?.value ?? '#000000')!, current?.id);
		});
	};
	return { select, index, number, optionalNumber, checkbox, action, color };
}
