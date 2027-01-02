import { structuralEquals } from '../../../../../base/common/equals.js';
import type { ICanvasEditor } from '../canvasEditorBrowser.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputbox.js';
import { SegmentedControl } from '../../../../../base/browser/ui/segmentedControl/segmentedControl.js';
import { SelectBox, type SelectOption } from '../../../../../base/browser/ui/selectbox/selectbox.js';
import { Checkbox } from '../../../../../base/browser/ui/toggle/toggle.js';
import { Color } from '../../../../../base/common/color.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { paragraphAlignments } from '../../../artifact/browser/artifactTextActions.js';
import { createCanvasColorPicker, propertyFieldGroup, propertyInput, propertyRow, propertySelect, propertySelectStyles, sameSelectOptions, setPropertySelection } from './canvasPropertyFields.js';
import { defaultButtonStyles, defaultCheckboxStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { getFonts } from '../../../../../base/browser/fonts.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import type { CanvasWorkingCopy } from '../workingCopy/canvasWorkingCopy.js';
import { getCanvasResourceCatalog } from '../../../canvas/common/model/canvasResources.js';
import { parseCanvasTextStyle, type CanvasTextProperties, type CanvasTextShape, type CanvasTextStyle } from '../../../canvas/common/model/canvasText.js';
import './textPropertiesWidget.css';

type TextControl =
	| { readonly kind: 'input'; readonly input: HTMLInputElement | HTMLTextAreaElement; readonly box?: InputBox<boolean>; }
	| { readonly kind: 'select'; readonly select: SelectBox; readonly options: readonly SelectOption[]; }
	| { readonly kind: 'checkbox'; readonly checkbox: Checkbox; };

/** Keeps the canvas character selection while controls own keyboard focus. */
export class TextPropertiesWidget extends Disposable {
	public readonly domNode: HTMLElement;
	private readonly controls = new Map<keyof CanvasTextProperties | 'text', TextControl>();
	private readonly selectionLabel: HTMLElement;
	private readonly styleSelect: SelectBox;
	private readonly fontList: HTMLDataListElement;
	private readonly fontFamilies = new Set(['sans-serif', 'serif', 'monospace']);
	private shape: CanvasTextShape | undefined;
	private readonly pageControls: ((shape: CanvasTextShape, styles: readonly CanvasTextStyle[]) => void)[] = [];

	constructor(
		private readonly editor: ICanvasEditor,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const { ownerDocument: document } = editor;
		this.domNode = h(document, 'div', { className: 'ash-design-text-properties ash-design-property-wide' });
		const page = editor.workingCopy.pageViewOptions;
		const detailsLabel = localize('sessions.design.typeDetails', 'Type details');
		const summary = h(document, 'summary', {}, page ? localize('sessions.design.text', 'Text') : detailsLabel);
		const advanced = h(document, 'div', { className: 'ash-design-text-properties' });
		const details = h(document, 'details', { className: 'ash-design-text-details ash-design-property-wide' }, summary, advanced);
		const secondary = page ? advanced : this.domNode;
		if (page) {
			summary.setAttribute('aria-description', detailsLabel);
			summary.append(h(document, 'span', { className: 'ash-design-property-disclosure', attributes: { 'aria-hidden': 'true' } }));
			this.domNode.append(details);
			this.createPresets(page);
		}
		this.selectionLabel = h(document, 'div', { className: 'ash-design-text-selection ash-design-property-wide', attributes: { role: 'status' } });
		secondary.append(this.selectionLabel);
		const contentLabel = localize('sessions.design.textContent', 'Text content');
		const { field: textField } = propertyFieldGroup(secondary, contentLabel, true);
		const textBox = this._register(new InputBox(textField, {
			ariaLabel: contentLabel, flexibleHeight: true, presentation: 'form', multiline: { sizing: 'auto' },
		}));
		const text = textBox.inputElement;
		this.controls.set('text', { kind: 'input', input: text, box: textBox as unknown as InputBox<boolean> });
		this._register(addDisposableListener(text, 'change', () => { if (this.shape) { editor.text.finish(); editor.commands.updateShape({ ...this.shape, text: text.value }); } }));
		const font = this.input('fontFamily', localize('sessions.design.fontFamily', 'Font family'), true, page ? localize('sessions.design.propertyFont', 'Font') : undefined);
		font.placeholder = 'sans-serif';
		this.fontList = h(document, 'datalist', { attributes: { id: `ash-design-fonts-${generateUuid()}` } });
		font.setAttribute('list', this.fontList.id); this.domNode.append(this.fontList);
		const fonts = h(document, 'div', { className: 'ash-design-property-wide' });
		const loadFonts = this._register(new Button(fonts, {
			...defaultButtonStyles,
			presentation: 'secondary',
			label: localize('sessions.design.loadFonts', 'Load installed fonts'),
		}));
		const fontMessage = h(document, 'div', { attributes: { role: 'status' } }); fonts.append(fontMessage); secondary.append(fonts);
		this._register(loadFonts.onDidClick(async () => {
			loadFonts.enabled = false;
			const families = await getFonts(); if (this.isDisposed) { return; }
			for (const family of families) { if (family.trim() && family.length <= 256) { this.fontFamilies.add(family); } }
			this.updateFonts(); loadFonts.enabled = true;
			fontMessage.textContent = families.length ? localize('sessions.design.fontsLoaded', '{0} font families available.', new Set(families).size) : localize('sessions.design.fontsUnavailable', 'Font access is unavailable. You can enter a font family name.');
		}));
		this.updateFonts();
		if (page) this.createWeight();
		this.number('fontSize', localize('sessions.design.fontSize', 'Font size'), 0.001, undefined, page ? propertyRow(this.domNode, localize('sessions.design.propertySize', 'Size')) : this.domNode, false, page ? 'px' : undefined);
		this.number('fontWeight', localize('sessions.design.fontWeight', 'Font weight'), 1, 1000, secondary);
		this.select('fontStyle', localize('sessions.design.fontStyle', 'Font style'), [['normal', localize('sessions.design.textRegular', 'Regular')], ['italic', localize('sessions.design.textItalic', 'Italic')]], false, false, secondary);
		if (!page) this.input('fill', localize('sessions.design.textColor', 'Text color'));
		const spacing = page ? propertyRow(this.domNode, localize('sessions.design.propertySpacing', 'Spacing')) : this.domNode;
		this.number('lineHeight', localize('sessions.design.lineHeight', 'Line height'), 0, undefined, spacing, false, page ? 'px' : undefined).placeholder = localize('sessions.design.textAuto', 'Auto');
		this.select('lineHeightUnit', localize('sessions.design.lineHeightUnit', 'Line height unit'), [['px', 'px'], ['percent', '%']], false, false, secondary);
		this.number('letterSpacing', localize('sessions.design.letterSpacing', 'Letter spacing'), undefined, undefined, spacing, false, page ? 'px' : undefined);
		this.select('letterSpacingUnit', localize('sessions.design.letterSpacingUnit', 'Letter spacing unit'), [['px', 'px'], ['percent', '%']], false, false, secondary);
		const cases = [['original', localize('sessions.design.textOriginalCase', 'Original')], ['upper', localize('sessions.design.textUppercase', 'Uppercase')], ['lower', localize('sessions.design.textLowercase', 'Lowercase')], ['title', localize('sessions.design.textTitleCase', 'Title case')], ['small-caps', localize('sessions.design.textSmallCaps', 'Small caps')]] as const;
		const resizing = [['width', localize('sessions.design.textAutoWidth', 'Auto width')], ['height', localize('sessions.design.textAutoHeight', 'Auto height')], ['none', localize('sessions.design.textFixedSize', 'Fixed size')]] as const;
		if (page) {
			this.createColorAndAlignment(instantiation);
			this.pageSelect('textCase', localize('sessions.design.propertyCase', 'Case'), cases, value => this.style({ textCase: value }));
			this.pageSelect('textAutoResize', localize('sessions.design.propertyResize', 'Resize'), resizing, value => this.layer({ textAutoResize: value }));
		} else {
			this.select('textAutoResize', localize('sessions.design.textResizing', 'Text resizing'), resizing, true, true);
			this.select('textAlign', localize('sessions.design.textAlign', 'Text alignment'), paragraphAlignments.map(([value, label]) => [value, label]));
		}
		this.select('textVerticalAlign', localize('sessions.design.textVerticalAlign', 'Vertical alignment'), [['top', localize('sessions.design.textTop', 'Top')], ['center', localize('sessions.design.textCenter', 'Center')], ['bottom', localize('sessions.design.textBottom', 'Bottom')]], true, false, secondary);
		const rangeStyleLabel = localize('sessions.design.rangeTextStyle', 'Text selection style');
		const { field: styleField } = propertyFieldGroup(secondary, rangeStyleLabel, true);
		this.styleSelect = this._register(new SelectBox(styleField, {
			ariaLabel: rangeStyleLabel, presentation: 'field', compactIndicator: true, options: [],
		}, propertySelectStyles));
		this._register(this.styleSelect.onDidSelect(({ value }) => {
			if (this.shape) editor.text.applyStyle(this.shape, value);
		}));
		if (!page) this.domNode.append(details);
		this.select('textDecoration', localize('sessions.design.textDecoration', 'Decoration'), [['none', localize('sessions.design.textNone', 'None')], ['underline', localize('sessions.design.textUnderline', 'Underline')], ['line-through', localize('sessions.design.textStrikethrough', 'Strikethrough')], ['underline line-through', localize('sessions.design.textBothDecorations', 'Underline and strikethrough')]], false, true, advanced);
		if (!page) this.select('textCase', localize('sessions.design.textCase', 'Letter case'), cases, false, false, advanced);
		this.select('textDirection', localize('sessions.design.textDirection', 'Text direction'), [['auto', localize('sessions.design.textAuto', 'Auto')], ['ltr', localize('sessions.design.textLtr', 'Left to right')], ['rtl', localize('sessions.design.textRtl', 'Right to left')]], false, false, advanced);
		this.select('textWrap', localize('sessions.design.textWrap', 'Wrap style'), [['auto', localize('sessions.design.textAuto', 'Auto')], ['balance', localize('sessions.design.textBalance', 'Balance')], ['pretty', localize('sessions.design.textPretty', 'Pretty')]], false, false, advanced);
		this.select('textTrim', localize('sessions.design.textTrim', 'Vertical trim'), [['none', localize('sessions.design.textNone', 'None')], ['cap-height', localize('sessions.design.textCapHeight', 'Cap height to baseline')]], false, true, advanced);
		this.number('paragraphSpacing', localize('sessions.design.paragraphSpacing', 'Paragraph spacing'), 0, undefined, advanced);
		this.number('paragraphIndent', localize('sessions.design.paragraphIndent', 'Paragraph indent'), undefined, undefined, advanced);
		this.select('listType', localize('sessions.design.textList', 'List'), [['none', localize('sessions.design.textNone', 'None')], ['bullet', localize('sessions.design.textBulleted', 'Bulleted')], ['number', localize('sessions.design.textNumbered', 'Numbered')]], false, true, advanced);
		for (const [key, label, hint] of [['fontFeatures', localize('sessions.design.fontFeatures', 'OpenType features'), 'liga=1, kern=1'], ['fontVariations', localize('sessions.design.fontVariations', 'Variable font axes'), 'wght=600, wdth=100']] as const) {
			const { field } = propertyFieldGroup(advanced, label, true);
			const box = this._register(new InputBox(field, { presentation: 'compact', ariaLabel: label, placeholder: hint }));
			const input = box.inputElement;
			this.controls.set(key, { kind: 'input', input, box });
			this._register(addDisposableListener(input, 'input', () => box.showValidation('')));
			this._register(addDisposableListener(input, 'change', () => {
				try {
					const entries = input.value.trim() ? input.value.split(',').map(entry => { const match = /^\s*([a-z\d]{4})\s*=\s*(-?\d+(?:\.\d+)?)\s*$/iu.exec(entry); if (!match) { throw new Error(); } return [match[1], Number(match[2])] as const; }) : [];
					this.style(parseCanvasTextStyle({ [key]: Object.fromEntries(entries) }));
					box.showValidation('');
				} catch {
					box.showValidation(localize('sessions.design.invalidAxisFormat', 'Use comma-separated tag=value pairs.'));
				}
			}));
		}
		const truncateLabel = localize('sessions.design.textTruncate', 'Truncate text');
		const truncate = this._register(new Checkbox(advanced, {
			...defaultCheckboxStyles, label: truncateLabel, ariaLabel: truncateLabel,
			onChange: checked => this.layer({ textTruncate: checked }),
		}));
		this.controls.set('textTruncate', { kind: 'checkbox', checkbox: truncate });
		const lines = this.number('maxLines', localize('sessions.design.textMaxLines', 'Max lines'), 1, 10000, advanced, true); lines.step = '1'; lines.placeholder = localize('sessions.design.textAuto', 'Auto');
		this._register(editor.text.onDidChangeSelection(() => this.update(this.shape ? editor.commands.getTextShape(this.shape.id) : undefined)));
	}

	private createPresets({ textPresets: presets }: NonNullable<CanvasWorkingCopy['pageViewOptions']>): void {
		const options = presets.map(({ label, fontSize }) => ({ label, value: String(fontSize) }));
		const select = propertySelect(this._store, this.domNode, localize('sessions.design.propertyTextStyle', 'Text style'), options);
		this._register(select.onDidSelect(({ value }) => {
			const preset = presets.find(item => item.fontSize === Number(value));
			if (preset) this.style({ fontSize: preset.fontSize, fontWeight: preset.fontWeight });
		}));
		this.pageControls.push((_shape, styles) => {
			const preset = presets.find(item => styles.every(style => style.fontSize === item.fontSize && (style.fontWeight ?? 400) === item.fontWeight));
			const value = preset ? String(preset.fontSize) : '';
			setPropertySelection(select, options, value, localize('sessions.design.propertyCustom', 'Custom'));
			select.enabled = !this.editor.workingCopy.isBusy;
		});
	}

	private createWeight(): void {
		const options = [
			{ value: '300', label: localize('sessions.design.weightLight', 'Light') },
			{ value: '400', label: localize('sessions.design.textRegular', 'Regular') },
			{ value: '500', label: localize('sessions.design.weightMedium', 'Medium') },
			{ value: '600', label: localize('sessions.design.weightSemiBold', 'Semibold') },
			{ value: '700', label: localize('sessions.design.weightBold', 'Bold') },
			{ value: '900', label: localize('sessions.design.weightBlack', 'Black') },
		];
		const select = propertySelect(this._store, this.domNode, localize('sessions.design.propertyWeight', 'Weight'), options);
		this._register(select.onDidSelect(({ value }) => { if (value) this.style({ fontWeight: Number(value) }); }));
		this.pageControls.push((_shape, styles) => {
			const weight = styles[0].fontWeight ?? 400;
			const value = styles.every(style => (style.fontWeight ?? 400) === weight) ? String(weight) : '';
			select.enabled = !this.editor.workingCopy.isBusy;
			setPropertySelection(select, options, value, value || localize('sessions.design.textMixed', 'Mixed'));
		});
	}

	private createColorAndAlignment(instantiation: IInstantiationService): void {
		const label = localize('sessions.design.textColor', 'Text color');
		const picker = this._register(createCanvasColorPicker(instantiation, this.domNode.ownerDocument, { color: label, value: label, compact: true }));
		const mixed = h(this.domNode.ownerDocument, 'span', {}, localize('sessions.design.textMixed', 'Mixed'));
		propertyRow(this.domNode, localize('sessions.design.propertyColor', 'Color')).append(picker.domNode);
		this._register(picker.onDidCommitColor(color => this.style({ fill: Color.Format.CSS.formatHexA(color, true) })));
		const align = this._register(new SegmentedControl(propertyRow(this.domNode, localize('sessions.design.propertyAlign', 'Align')), {
			ariaLabel: localize('sessions.design.textAlign', 'Text alignment'), presentation: 'icon',
			items: paragraphAlignments.map(([id, label, icon]) => ({ id, label, icon })), selectedId: undefined,
			onActivate: textAlign => this.style({ textAlign }),
		}));
		this.pageControls.push((shape, styles) => {
			const fill = styles[0].fill ?? shape.fill;
			picker.setColor(Color.Format.CSS.parseHex(fill)!, shape.id);
			picker.setValueContent(styles.every(style => (style.fill ?? shape.fill) === fill) ? undefined : mixed);
			const alignment = styles[0].textAlign ?? 'left';
			align.setSelection(styles.every(style => (style.textAlign ?? 'left') === alignment) ? alignment : undefined);
			picker.enabled = align.enabled = !this.editor.workingCopy.isBusy;
		});
	}

	private pageSelect<T extends string>(key: 'textCase' | 'textAutoResize', label: string, choices: readonly (readonly [T, string])[], change: (value: T) => void): void {
		const options = choices.map(([value, label]) => ({ value, label }));
		const select = propertySelect(this._store, this.domNode, label, options);
		this._register(select.onDidSelect(({ index }) => { if (choices[index]) change(choices[index][0]); }));
		this.pageControls.push((shape, styles) => {
			const first = styles[0].textCase ?? 'original';
			const value = key === 'textAutoResize' ? shape.textAutoResize ?? 'none' : styles.every(style => (style.textCase ?? 'original') === first) ? first : '';
			setPropertySelection(select, options, value, localize('sessions.design.textMixed', 'Mixed'));
			select.enabled = !this.editor.workingCopy.isBusy;
		});
	}

	private updateFonts(): void {
		this.fontList.replaceChildren(...[...this.fontFamilies].sort().map(family => h(this.domNode.ownerDocument, 'option', { properties: { value: family } })));
	}

	private input(key: keyof CanvasTextStyle, label: string, wide = false, row?: string): HTMLInputElement {
		let input: HTMLInputElement;
		let box: InputBox | undefined;
		if (row) {
			input = propertyInput(this._store, propertyRow(this.domNode, row), label);
		} else {
			const { field } = propertyFieldGroup(this.domNode, label, wide);
			box = this._register(new InputBox(field, { presentation: 'compact', ariaLabel: label }));
			input = box.inputElement;
		}
		this.controls.set(key, { kind: 'input', input, box });
		this._register(addDisposableListener(input, 'input', () => { input.removeAttribute('aria-invalid'); box?.showValidation(''); }));
		this._register(addDisposableListener(input, 'change', () => {
			try {
				this.style(parseCanvasTextStyle({ [key]: input.value }));
				input.removeAttribute('aria-invalid');
				box?.showValidation('');
			} catch {
				if (box) box.showValidation(localize('sessions.design.invalidValue', 'Enter a valid value.'));
				else input.setAttribute('aria-invalid', 'true');
			}
		}));
		return input;
	}

	private number(key: keyof CanvasTextProperties, label: string, min?: number, max?: number, parent = this.domNode, layer = false, unit?: string): HTMLInputElement {
		const icon = key === 'lineHeight' ? Lxicon.sort : key === 'letterSpacing' ? Lxicon.font : undefined;
		const suffix = unit && parent.ownerDocument.createTextNode(unit);
		let input: HTMLInputElement;
		let box: InputBox | undefined;
		if (suffix) {
			input = propertyInput(this._store, parent, label, suffix, icon);
			if (key === 'lineHeight' || key === 'letterSpacing') {
				this.pageControls.push((_shape, styles) => {
					const first = styles[0][`${key}Unit`] ?? 'px';
					const mixed = styles.some(style => (style[`${key}Unit`] ?? 'px') !== first);
					suffix.data = mixed ? '' : first === 'percent' ? '%' : 'px';
				});
			}
		} else {
			const { field } = propertyFieldGroup(parent, label);
			box = this._register(new InputBox(field, { presentation: 'compact', type: 'number', ariaLabel: label, selectOnFocus: true }));
			box.step = 'any';
			input = box.inputElement;
		}
		if (min !== undefined) { input.min = String(min); }
		if (max !== undefined) { input.max = String(max); }
		this.controls.set(key, { kind: 'input', input, box });
		this._register(addDisposableListener(input, 'input', () => { input.removeAttribute('aria-invalid'); box?.showValidation(''); }));
		this._register(addDisposableListener(input, 'change', () => {
			const value = input.value === '' ? undefined : input.valueAsNumber;
			if (!input.checkValidity() || (value !== undefined && !Number.isFinite(value)) || (key === 'fontSize' && value === undefined)) {
				if (box) box.showValidation(input.validationMessage || localize('sessions.design.invalidNumber', 'Enter a valid number.'));
				else input.setAttribute('aria-invalid', 'true');
				return;
			}
			input.removeAttribute('aria-invalid');
			box?.showValidation('');
			if (layer) { this.layer({ [key]: value }); } else { this.style({ [key]: value }); }
		}));
		return input;
	}

	private select(key: keyof CanvasTextProperties, label: string, choices: readonly (readonly [string, string])[], layer = false, wide = false, parent = this.domNode): void {
		const { field } = propertyFieldGroup(parent, label, wide);
		const options: SelectOption[] = [
			{ value: '', label: localize('sessions.design.textMixed', 'Mixed'), disabled: true },
			...choices.map(([value, name]) => ({ value, label: name })),
		];
		const select = this._register(new SelectBox(field, {
			ariaLabel: label, presentation: 'field', compactIndicator: true, options, selectedValue: choices[0]?.[0],
		}, propertySelectStyles));
		this.controls.set(key, { kind: 'select', select, options });
		this._register(select.onDidSelect(({ value }) => layer ? this.layer({ [key]: value }) : this.style({ [key]: value })));
	}

	private style(style: CanvasTextStyle): void {
		if (this.shape) this.editor.text.format(this.shape, style);
	}

	private layer(properties: CanvasTextProperties): void {
		if (!this.shape || this.editor.workingCopy.isBusy) { return; }
		let shape = { ...this.shape, ...properties };
		if (properties.maxLines !== undefined && shape.sizeLimits?.maxHeight !== undefined) { const { maxHeight: _maxHeight, ...sizeLimits } = shape.sizeLimits; shape = { ...shape, sizeLimits }; }
		if (properties.textAutoResize) { shape = { ...shape, sizing: { width: properties.textAutoResize === 'width' ? 'fixed' : shape.sizing?.width ?? 'fixed', height: 'fixed' }, ...(properties.textAutoResize === 'none' ? { maxLines: undefined } : {}) }; }
		this.editor.commands.updateShape(shape);
	}

	public update(shape: CanvasTextShape | undefined): void {
		this.shape = shape; if (!shape) { return; }
		if (shape.fontFamily && !this.fontFamilies.has(shape.fontFamily)) { this.fontFamilies.add(shape.fontFamily); this.updateFonts(); }
		const { range, styles, styleId } = this.editor.text.getFormatting(shape);
		for (const update of this.pageControls) update(shape, styles);
		const defaults: CanvasTextProperties = { fontFamily: 'sans-serif', fontWeight: 400, fontStyle: 'normal', letterSpacing: 0, lineHeightUnit: 'px', letterSpacingUnit: 'px', textAutoResize: 'none', textAlign: 'left', textVerticalAlign: 'top', textDecoration: 'none', textCase: 'original', textDirection: 'auto', textWrap: 'auto', textTrim: 'none', listType: 'none', paragraphSpacing: 0, paragraphIndent: 0 };
		this.selectionLabel.textContent = range ? range.start === range.end ? localize('sessions.design.textTypingStyle', 'Style for new text') : localize('sessions.design.textSelectionCount', '{0} characters selected', range.end - range.start) : localize('sessions.design.textAll', 'All text');
		for (const [key, control] of this.controls) {
			const disabled = this.editor.workingCopy.isBusy || (key === 'maxLines' && (!shape.textTruncate || !shape.textAutoResize || shape.textAutoResize === 'none'));
			const values = ['text', 'textAutoResize', 'textVerticalAlign', 'maxLines', 'textTruncate'].includes(key) ? [Reflect.get(shape, key) ?? Reflect.get(defaults, key)] : styles.map(style => Reflect.get(style, key) ?? Reflect.get(defaults, key));
			const mixed = values.some(value => !structuralEquals(value, values[0]));
			const value = mixed ? undefined : values[0];
			if (control.kind === 'checkbox') {
				control.checkbox.enabled = !disabled;
				control.checkbox.checked = !!value;
			} else if (control.kind === 'select') {
				control.select.enabled = !disabled;
				const target = value === undefined ? '' : String(value);
				if (control.select.value !== target) control.select.setOptions(control.options, target);
			} else {
				if (control.box) control.box.enabled = !disabled;
				else control.input.disabled = disabled;
				if (control.input.ownerDocument.activeElement === control.input) { continue; }
				control.input.value = value === undefined ? '' : typeof value === 'object' ? Object.entries(value).map(([tag, number]) => `${tag}=${number}`).join(', ') : String(value);
				if (mixed) { control.input.placeholder = localize('sessions.design.textMixed', 'Mixed'); }
				control.input.removeAttribute('aria-invalid');
				control.box?.showValidation('');
			}
		}
		const stylesAvailable = getCanvasResourceCatalog(this.editor.workingCopy.model.value.resources, true).styles.filter(style => style.kind === 'text');
		const styleOptions: SelectOption[] = [
			{ value: '', label: localize('sessions.design.textChooseStyle', 'Choose text style') },
			...stylesAvailable.map(style => ({ value: style.id, label: style.name })),
		];
		const selectedStyle = styleId ?? '';
		if (!sameSelectOptions(this.styleSelect.options, styleOptions) || this.styleSelect.value !== selectedStyle) {
			this.styleSelect.setOptions(styleOptions, styleOptions.some(option => option.value === selectedStyle) ? selectedStyle : '');
		}
		this.styleSelect.enabled = !this.editor.workingCopy.isBusy;
	}
}
