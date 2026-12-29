import './colorPicker.css';
import { addDisposableListener, h } from '../../dom.js';
import { GlobalPointerMoveMonitor } from '../../globalPointerMoveMonitor.js';
import { Color, HSLA, HSVA, RGBA } from '../../../common/color.js';
import { Emitter } from '../../../common/event.js';
import { Disposable, DisposableStore, type IDisposable } from '../../../common/lifecycle.js';
import { Button } from '../button/button.js';
import { InputBox } from '../inputbox/inputbox.js';
import { localize } from '../../../../nls.js';

type ColorFormat = 'hex' | 'rgb' | 'css' | 'hsl' | 'hsb';
const focusedPickers = new WeakMap<HTMLElement, ColorPicker>();

/** Host placement stays outside the base control; configuration runs once when its panel is created. */
export interface ColorPickerInputOptions {
	readonly color: string;
	readonly value: string;
	/** Show only the color button. The popup still offers the full editor. */
	readonly swatchOnly?: boolean;
	/** Match compact property fields while keeping the full popup editor. */
	readonly compact?: boolean;
	/** Omit to keep opacity editing in the popup only. */
	readonly opacity?: string;
	readonly getPalettes?: () => readonly { readonly label: string; readonly colors: readonly Color[]; }[];
	readonly popup: {
		show(anchor: HTMLElement, panel: HTMLElement, onHide: (commit: boolean) => void): boolean;
		hide(): void;
		configure(panel: HTMLElement): IDisposable;
		renderActions?(heading: HTMLElement, close: () => void): IDisposable;
	};
}

/** One color/alpha editor for an input row with a popup, a dialog, or an embedded panel. */
export class ColorPicker extends Disposable {
	public readonly domNode: HTMLElement;
	private areaDomNode!: HTMLElement;
	private markerDomNode!: HTMLElement;
	private hueInput!: HTMLInputElement;
	private alphaInput!: HTMLInputElement;
	private alphaNumberInput!: HTMLInputElement;
	private formatInput!: HTMLSelectElement;
	private valueInput!: HTMLInputElement;
	private channelInputs!: readonly HTMLInputElement[];
	private channelLabels!: readonly HTMLElement[];
	private channelsDomNode!: HTMLElement;
	private valuesDomNode!: HTMLElement;
	private messageDomNode!: HTMLElement;
	private palettesDomNode!: HTMLElement;
	private readonly paletteResources = this._register(new DisposableStore());
	private readonly changeEmitter = this._register(new Emitter<Color>());
	public readonly onDidChangeColor = this.changeEmitter.event;
	private readonly commitEmitter = this._register(new Emitter<Color>());
	public readonly onDidCommitColor = this.commitEmitter.event;
	private readonly closeEmitter = this._register(new Emitter<void>());
	public readonly onDidRequestClose = this.closeEmitter.event;
	private readonly closedEmitter = this._register(new Emitter<void>());
	public readonly onDidClose = this.closedEmitter.event;
	private panelDomNode: HTMLElement | undefined;
	private swatch: Button | undefined;
	private swatchDomNode: HTMLElement | undefined;
	private compactValueInput: InputBox | undefined;
	private compactAlphaInput: InputBox | undefined;
	private inputFieldsDomNode: HTMLElement | undefined;
	private inputContentDomNode: HTMLElement | undefined;
	private readonly editedInputs = new Set<HTMLInputElement>();
	private popupVisible = false;
	private committing = false;
	private changing = false;
	private target = '';
	private committedColor = Color.white;
	private readonly recentColors: Color[] = [];
	private selectedColor = Color.white;
	private format: ColorFormat = 'hex';
	private readonly areaDrag = this._register(new GlobalPointerMoveMonitor());
	private rangeOriginal: Color | undefined;

	constructor(private readonly ownerDocument: Document, private readonly variant: 'dialog' | 'embedded' | 'input' = 'dialog', private readonly input?: ColorPickerInputOptions) {
		super();
		if (variant === 'input') {
			if (!input) { throw new TypeError('Input color picker requires labels and a popup host'); }
			this.domNode = h(ownerDocument, 'div', { className: 'ash-color-picker-input', attributes: { role: 'group', 'aria-label': input.color } });
			focusedPickers.set(this.domNode, this);
			this.swatch = this._register(new Button(this.domNode, { label: '', ariaLabel: input.color, iconOnly: true, onClick: () => this.openPopup() }));
			this.swatch.element.classList.add('ash-color-picker-input-swatch');
			this.swatch.element.setAttribute('aria-haspopup', 'dialog');
			this.swatch.element.setAttribute('aria-expanded', 'false');
			this.swatchDomNode = h(ownerDocument, 'span', { className: 'ash-color-picker-input-preview', attributes: { 'aria-hidden': 'true' } });
			this.swatch.element.append(this.swatchDomNode);
			if (input.swatchOnly) {
				this.domNode.classList.add('swatch-only');
				this.render();
				return;
			}
			// The composed row owns the shared frame and focus indicator; InputBox retains each field's validation.
			const presentation = input.compact ? 'compact' : 'field';
			this.domNode.classList.toggle('compact', !!input.compact);
			const inputBoxStyles = { inputBackground: 'transparent', inputForeground: 'inherit', inputBorder: 'transparent' };
			this.inputFieldsDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-input-fields' });
			this.inputContentDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-input-content', properties: { hidden: true } });
			this.domNode.append(this.inputFieldsDomNode, this.inputContentDomNode);
			this.compactValueInput = this._register(new InputBox(this.inputFieldsDomNode, {
				presentation, ariaLabel: input.value, inputBoxStyles, selectOnFocus: true,
			}));
			this.compactValueInput.element.classList.add('ash-color-picker-input-value');
			this.compactValueInput.inputElement.maxLength = 9;
			if (input.opacity !== undefined) {
				const percent = h(ownerDocument, 'div', { className: 'ash-color-picker-input-percent' });
				this.inputFieldsDomNode.append(percent);
				this.compactAlphaInput = this._register(new InputBox(percent, {
					type: 'number', presentation, ariaLabel: input.opacity, inputBoxStyles, selectOnFocus: true,
				}));
				this.compactAlphaInput.element.classList.add('ash-color-picker-input-alpha');
				this.compactAlphaInput.inputElement.min = '0';
				this.compactAlphaInput.inputElement.max = '100';
				this.compactAlphaInput.step = '0.1';
				percent.append(h(ownerDocument, 'span', { attributes: { 'aria-hidden': 'true' } }, '%'));
			}
			for (const inputBox of [this.compactValueInput, this.compactAlphaInput]) {
				if (!inputBox) continue;
				const field = inputBox.inputElement;
				// Native input events distinguish user edits from values projected by render().
				this._register(addDisposableListener(field, 'input', () => {
					this.editedInputs.add(field);
					field.setCustomValidity('');
					inputBox.showValidation('');
				}));
				this._register(addDisposableListener(field, 'change', () => this.handleValueInput(field)));
				this._register(inputBox.onKeyDown(event => {
					if (event.key === 'Enter') { event.preventDefault(); this.handleValueInput(field); }
					else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.setColor(this.committedColor, this.target); this.render(); }
				}));
			}
		} else { this.domNode = this.createPanel(); }
		this.render();
	}

	private createPanel(): HTMLElement {
		const ownerDocument = this.ownerDocument;
		const variant = this.variant === 'embedded' ? 'embedded' : 'dialog';
		const panel = this.panelDomNode = h(ownerDocument, 'div', { className: `ash-color-picker ${variant}`, attributes: { role: variant === 'dialog' ? 'dialog' : 'group', 'aria-label': localize('colorPicker.title', 'Color picker') } });
		if (variant === 'dialog') { panel.setAttribute('aria-modal', 'false'); }
		focusedPickers.set(panel, this);
		const heading = h(ownerDocument, 'div', { className: 'ash-color-picker-heading' }, h(ownerDocument, 'span', {}, localize('colorPicker.title', 'Color picker')));
		if (variant === 'dialog') {
			const close = () => this.requestClose();
			this._register(this.input?.popup.renderActions?.(heading, close)
				?? new Button(heading, { label: localize('colorPicker.close', 'Close'), size: 'small', onClick: close }));
			panel.append(heading);
		}
		this.markerDomNode = h(ownerDocument, 'span', { className: 'ash-color-picker-marker', attributes: { 'aria-hidden': 'true' } });
		this.areaDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-area', attributes: { role: 'slider', tabindex: '0', 'aria-label': localize('colorPicker.area', 'Saturation and brightness'), 'aria-valuemin': '0', 'aria-valuemax': '100' } }, this.markerDomNode);
		this.hueInput = h(ownerDocument, 'input', { className: 'ash-color-picker-hue', attributes: { type: 'range', min: '0', max: '360', step: '1', 'aria-label': localize('colorPicker.hue', 'Hue') } });
		this.alphaInput = h(ownerDocument, 'input', { className: 'ash-color-picker-alpha', attributes: { type: 'range', min: '0', max: '100', step: '0.1', 'aria-label': localize('colorPicker.opacity', 'Opacity') } });
		this.alphaNumberInput = h(ownerDocument, 'input', { attributes: { type: 'number', min: '0', max: '100', step: '0.1', 'aria-label': localize('colorPicker.opacityPercent', 'Opacity (%)') } });
		this.formatInput = h(ownerDocument, 'select', { attributes: { 'aria-label': localize('colorPicker.format', 'Color format') } }, ...(['hex', 'rgb', 'css', 'hsl', 'hsb'] as const).map(format => h(ownerDocument, 'option', { properties: { value: format } }, format === 'hex' ? 'Hex' : format.toUpperCase())));
		this.valueInput = h(ownerDocument, 'input', { className: 'ash-color-picker-value', attributes: { type: 'text', spellcheck: 'false', 'aria-label': localize('colorPicker.value', 'Color value') } });
		const channels = [0, 1, 2].map(() => {
			const label = h(ownerDocument, 'span');
			const input = h(ownerDocument, 'input', { attributes: { type: 'number', min: '0', step: '0.1' } });
			return { label, input, domNode: h(ownerDocument, 'label', { className: 'ash-color-picker-channel' }, input, label) };
		});
		this.channelInputs = channels.map(channel => channel.input);
		this.channelLabels = channels.map(channel => channel.label);
		this.channelsDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-channels' }, ...channels.map(channel => channel.domNode));
		this.valuesDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-values' }, this.valueInput, this.channelsDomNode);
		this.messageDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-message', attributes: { role: 'status' }, properties: { hidden: true } });
		this.palettesDomNode = h(ownerDocument, 'div', { className: 'ash-color-picker-palettes' });
		panel.append(this.areaDomNode, this.hueInput, h(ownerDocument, 'div', { className: 'ash-color-picker-checker' }, this.alphaInput), h(ownerDocument, 'div', { className: 'ash-color-picker-fields' }, this.formatInput, this.valuesDomNode, h(ownerDocument, 'label', { className: 'ash-color-picker-opacity' }, this.alphaNumberInput, h(ownerDocument, 'span', {}, '%'))), this.messageDomNode, this.palettesDomNode);
		this._register(addDisposableListener(this.formatInput, 'change', () => {
			this.format = this.formatInput.value as ColorFormat;
			this.render();
		}));
		for (const input of [this.hueInput, this.alphaInput]) {
			this._register(addDisposableListener(input, 'pointerdown', () => { this.rangeOriginal = this.selectedColor; }));
			this._register(addDisposableListener(input, 'input', () => {
				const { s, v, a } = this.selectedColor.hsva;
				const { r, g, b } = this.selectedColor.rgba;
				this.change(new Color(input === this.hueInput ? new HSVA(input.valueAsNumber, s, v, a) : new RGBA(r, g, b, input.valueAsNumber / 100)));
			}));
			this._register(addDisposableListener(input, 'change', () => { this.rangeOriginal = undefined; this.commit(this.selectedColor); }));
			this._register(addDisposableListener(input, 'pointercancel', () => {
				if (this.rangeOriginal) { this.change(this.rangeOriginal); this.rangeOriginal = undefined; }
			}));
		}
		for (const input of [this.valueInput, this.alphaNumberInput, ...this.channelInputs]) {
			this._register(addDisposableListener(input, 'change', () => this.handleValueInput(input)));
			this._register(addDisposableListener(input, 'keydown', event => {
				if (event.key === 'Enter') { event.preventDefault(); this.handleValueInput(input); }
			}));
		}
		this._register(addDisposableListener(this.areaDomNode, 'pointerdown', event => {
			if (event.button !== 0 || this.areaDrag.isMonitoring()) { return; }
			event.preventDefault();
			this.areaDomNode.focus();
			const original = this.selectedColor;
			this.areaDrag.startMonitoring(this.areaDomNode, event.pointerId, event.buttons, next => this.handlePointer(next), stop => {
				switch (stop?.type) {
					case 'pointerup':
					case 'mouseup':
						this.handlePointer(stop as MouseEvent);
						this.commit(this.selectedColor);
						break;
					case 'pointermove':
						this.commit(this.selectedColor);
						break;
					default:
						this.change(original);
						break;
				}
			}, event.pointerType);
			this.handlePointer(event);
		}));
		this._register(addDisposableListener(this.areaDomNode, 'keydown', event => {
			const { h: hue, s, v, a } = this.selectedColor.hsva;
			const step = event.shiftKey ? 0.1 : 0.01;
			let saturation = s;
			let brightness = v;
			switch (event.key) {
				case 'ArrowLeft': saturation -= step; break;
				case 'ArrowRight': saturation += step; break;
				case 'ArrowUp': brightness += step; break;
				case 'ArrowDown': brightness -= step; break;
				case 'Home': saturation = 0; break;
				case 'End': saturation = 1; break;
				default: return;
			}
			event.preventDefault();
			this.change(new Color(new HSVA(hue, saturation, brightness, a)));
			this.commit(this.selectedColor);
		}));
		if (this.input) { this._register(this.input.popup.configure(panel)); }
		return panel;
	}

	public get color(): Color { return this.selectedColor; }

	public static getFocused(element: HTMLElement): ColorPicker | undefined {
		const root = element.closest<HTMLElement>('.ash-color-picker, .ash-color-picker-input');
		return root ? focusedPickers.get(root) : undefined;
	}

	public getAccessibleContent(): string {
		const { r, g, b, a } = this.color.rgba;
		const { h: hue, s, v } = this.color.hsva;
		return localize('colorPicker.description', 'Hex: {0}\nRGB: {1}, {2}, {3}\nCSS: {4}\nHSL: {5}, {6}%, {7}%\nHSB: {8}, {9}%, {10}%\nOpacity: {11}%', Color.Format.CSS.formatHexA(this.color, true), r, g, b, `rgb(${r} ${g} ${b} / ${a})`, hue, round(this.color.hsla.s * 100), round(this.color.hsla.l * 100), hue, round(s * 100), round(v * 100), round(a * 100));
	}

	public setColor(color: Color, target = ''): void {
		const targetChanged = target !== this.target;
		const changed = targetChanged || !color.equals(this.committedColor);
		// A model refresh with no color change must preserve incomplete or invalid field edits.
		if (this.input && !changed && color.equals(this.selectedColor)) return;
		// Live document consumers can acknowledge a preview without interrupting its active gesture.
		const echo = this.changing && !targetChanged && Color.Format.CSS.formatHexA(color, true) === Color.Format.CSS.formatHexA(this.selectedColor, true);
		this.target = target;
		this.committedColor = color;
		if (this.input && this.popupVisible) {
			if (targetChanged && !this.committing) { this.cancel(); }
			else if (!changed || this.committing || echo) { return; }
		}
		this.areaDrag.stopMonitoring(false);
		this.rangeOriginal = undefined;
		this.selectedColor = color;
		this.render();
	}

	public focus(): void { if (this.swatch && !this.popupVisible) { this.swatch.focus(); } else { this.areaDomNode.focus(); } }

	public setPalettes(palettes: readonly { readonly label: string; readonly colors: readonly Color[]; }[]): void {
		if (!this.panelDomNode) { this.createPanel(); }
		this.paletteResources.clear();
		this.palettesDomNode.replaceChildren();
		for (const palette of palettes) {
			if (palette.colors.length === 0) { continue; }
			const grid = h(this.domNode.ownerDocument, 'div', { className: 'ash-color-picker-swatches', attributes: { role: 'group', 'aria-label': palette.label } });
			this.palettesDomNode.append(h(this.domNode.ownerDocument, 'div', { className: 'ash-color-picker-palette' }, h(this.domNode.ownerDocument, 'span', {}, palette.label), grid));
			for (const color of palette.colors) {
				const value = Color.Format.CSS.formatHexA(color, true).toUpperCase();
				// The color is the button's accessible name; a managed hover would replace the caller's popup.
				const button = this.paletteResources.add(new Button(grid, { label: value, ariaLabel: value, iconOnly: true, size: 'small', onClick: () => { this.change(color); this.commit(color); } }));
				button.element.append(h(this.domNode.ownerDocument, 'span', { className: 'ash-color-picker-swatch', attributes: { 'aria-hidden': 'true' } }));
				button.element.style.setProperty('--ash-color-picker-value', value);
			}
			this.paletteResources.add(addDisposableListener(grid, 'keydown', event => {
				const buttons = Array.from(grid.querySelectorAll('button'));
				const index = buttons.indexOf(event.target as HTMLButtonElement);
				if (index < 0) { return; }
				let next: number;
				switch (event.key) {
					case 'ArrowLeft': case 'ArrowUp': next = (index + buttons.length - 1) % buttons.length; break;
					case 'ArrowRight': case 'ArrowDown': next = (index + 1) % buttons.length; break;
					case 'Home': next = 0; break;
					case 'End': next = buttons.length - 1; break;
					default: return;
				}
				event.preventDefault(); buttons[next].focus();
			}));
		}
	}

	private handlePointer(event: MouseEvent): void {
		const bounds = this.areaDomNode.getBoundingClientRect();
		const { h: hue, a } = this.selectedColor.hsva;
		this.change(new Color(new HSVA(hue, (event.clientX - bounds.left) / bounds.width, 1 - (event.clientY - bounds.top) / bounds.height, a)));
	}

	private change(color: Color): void {
		this.selectedColor = color;
		this.render();
		this.changing = true;
		try { this.changeEmitter.fire(color); } finally { this.changing = false; }
	}

	private handleValueInput(input: HTMLInputElement): void {
		input.setCustomValidity('');
		const compactInput = [this.compactValueInput, this.compactAlphaInput].find(inputBox => inputBox?.inputElement === input);
		let color: Color | null = null;
		const alpha = this.selectedColor.rgba.a;
		if (input === this.alphaNumberInput || input === this.compactAlphaInput?.inputElement) {
			if (input.value !== '' && input.checkValidity()) {
				// Alpha edits must preserve exact RGB channels instead of round-tripping through rounded HSV.
				const { r, g, b } = this.selectedColor.rgba;
				color = new Color(new RGBA(r, g, b, input.valueAsNumber / 100));
			}
		} else if (input === this.valueInput || input === this.compactValueInput?.inputElement) {
			const value = input.value.trim();
			if ((input === this.compactValueInput?.inputElement || this.format === 'hex') && /^#?(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/iu.test(value)) {
				const hex = value.replace(/^#/u, '');
				color = Color.Format.CSS.parseHex(`#${hex}`);
				if (color && (hex.length === 3 || hex.length === 6)) {
					const { r, g, b } = color.rgba;
					color = new Color(new RGBA(r, g, b, alpha));
				}
			} else if (input !== this.compactValueInput?.inputElement && this.format === 'css') {
				color = this.parseCss(value);
			}
		} else if (this.channelInputs.every(channel => channel.value !== '' && channel.checkValidity())) {
			const [first, second, third] = this.channelInputs.map(channel => channel.valueAsNumber);
			if (this.format === 'rgb') { color = new Color(new RGBA(first, second, third, alpha)); }
			if (this.format === 'hsl') {
				const hsl = new Color(new HSLA(first, second / 100, third / 100, alpha));
				color = new Color(new HSVA(first, hsl.hsva.s, hsl.hsva.v, alpha));
			}
			if (this.format === 'hsb') { color = new Color(new HSVA(first, second / 100, third / 100, alpha)); }
		}
		if (!color) {
			const message = localize('colorPicker.invalid', 'Enter a valid color or a number within the displayed range.');
			input.setCustomValidity(message);
			if (compactInput) {
				compactInput.showValidation(message, 'accessible');
			} else {
				input.setAttribute('aria-invalid', 'true');
				this.messageDomNode.textContent = message;
				this.messageDomNode.hidden = false;
			}
			return;
		}
		const edited = this.editedInputs.delete(input);
		if (compactInput && color.equals(this.committedColor)) {
			// An explicit equal-value edit can override an inherited color; blur must not commit it twice.
			if (edited) this.commit(color);
			this.render(); return;
		}
		this.change(color);
		this.commit(color);
	}

	private parseCss(value: string): Color | null {
		// Canvas resolves absolute CSS colors to sRGB; contextual values have no portable color meaning.
		if (!value || /\b(?:var|env|currentcolor|inherit|initial|unset|revert|light-dark)\b/iu.test(value)) { return null; }
		const canvas = h(this.domNode.ownerDocument, 'canvas', { properties: { width: 1, height: 1 } });
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		context.fillStyle = '#010203';
		context.fillStyle = value;
		const first = context.fillStyle;
		context.fillStyle = '#040506';
		context.fillStyle = value;
		if (context.fillStyle !== first) { return null; }
		// Reading translucent pixels quantizes their premultiplied RGB. Keep resolved sRGB channels exact.
		if (first.startsWith('#') || first.startsWith('rgb(') || first.startsWith('rgba(')) { return Color.Format.CSS.parse(first); }
		context.fillRect(0, 0, 1, 1);
		const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
		return new Color(new RGBA(r, g, b, a / 255));
	}

	private render(): void {
		const color = this.selectedColor;
		this.swatchDomNode?.style.setProperty('--ash-color-picker-value', Color.Format.CSS.formatHexA(color, true));
		if (this.compactValueInput) {
			this.compactValueInput.value = Color.Format.CSS.formatHex(color).slice(1).toUpperCase();
			if (this.compactAlphaInput) this.compactAlphaInput.value = String(round(color.rgba.a * 100));
			for (const inputBox of [this.compactValueInput, this.compactAlphaInput]) {
				if (!inputBox) continue;
				this.editedInputs.delete(inputBox.inputElement);
				inputBox.inputElement.setCustomValidity('');
				inputBox.showValidation('');
			}
		}
		if (!this.panelDomNode) { return; }
		const { h: hue, s, v, a } = color.hsva;
		this.panelDomNode.style.setProperty('--ash-color-picker-hue', Color.Format.CSS.formatHex(new Color(new HSVA(hue, 1, 1, 1))));
		this.panelDomNode.style.setProperty('--ash-color-picker-opaque', Color.Format.CSS.formatHex(color));
		this.panelDomNode.style.setProperty('--ash-color-picker-saturation', `${s * 100}%`);
		this.panelDomNode.style.setProperty('--ash-color-picker-brightness', `${(1 - v) * 100}%`);
		this.areaDomNode.setAttribute('aria-valuenow', String(round(s * 100)));
		this.areaDomNode.setAttribute('aria-valuetext', localize('colorPicker.areaValue', 'Saturation {0}%, brightness {1}%', round(s * 100), round(v * 100)));
		this.hueInput.value = String(hue);
		this.alphaInput.value = this.alphaNumberInput.value = String(round(a * 100));
		const channels = this.format === 'rgb' || this.format === 'hsl' || this.format === 'hsb';
		this.valuesDomNode.classList.toggle('channels', channels);
		this.channelsDomNode.hidden = !channels;
		this.valueInput.hidden = channels;
		this.valueInput.value = this.format === 'css' ? `rgb(${color.rgba.r} ${color.rgba.g} ${color.rgba.b} / ${color.rgba.a})` : Color.Format.CSS.formatHex(color).slice(1).toUpperCase();
		let labels = ['H', 'S', 'B'];
		let values = [hue, s * 100, v * 100];
		let maximums = [360, 100, 100];
		if (this.format === 'rgb') {
			labels = ['R', 'G', 'B'];
			values = [color.rgba.r, color.rgba.g, color.rgba.b];
			maximums = [255, 255, 255];
		} else if (this.format === 'hsl') {
			labels = ['H', 'S', 'L'];
			values = [hue, color.hsla.s * 100, color.hsla.l * 100];
		}
		for (let index = 0; index < 3; index++) {
			const input = this.channelInputs[index];
			input.max = String(maximums[index]);
			input.step = this.format === 'rgb' || index === 0 ? '1' : '0.1';
			input.value = String(round(values[index]));
			input.setAttribute('aria-label', `${this.format.toUpperCase()} ${labels[index]}`);
			this.channelLabels[index].textContent = labels[index];
		}
		for (const input of [this.valueInput, this.alphaNumberInput, ...this.channelInputs]) { input.setCustomValidity(''); input.removeAttribute('aria-invalid'); }
		this.messageDomNode.hidden = true;
	}

	/** Hiding a host dismisses its open inputs without interrupting a synchronous commit. */
	public static cancelPickers(container: HTMLElement): void {
		for (const element of container.querySelectorAll<HTMLElement>('.ash-color-picker-input')) {
			const picker = focusedPickers.get(element);
			if (picker && !picker.committing) { picker.cancel(); }
		}
	}

	/** Mount caller-owned inline content in place of the fields; the swatch still opens color editing. */
	public setValueContent(content: HTMLElement | undefined): void {
		if (!this.inputFieldsDomNode || !this.inputContentDomNode) { return; }
		if (this.inputContentDomNode.firstChild === (content ?? null)) { return; }
		this.inputFieldsDomNode.hidden = !!content;
		this.inputContentDomNode.hidden = !content;
		this.inputContentDomNode.replaceChildren(...(content ? [content] : []));
	}

	public set enabled(enabled: boolean) {
		if (this.swatch) { this.swatch.enabled = enabled; }
		if (this.compactValueInput) { this.compactValueInput.enabled = enabled; }
		if (this.compactAlphaInput) { this.compactAlphaInput.enabled = enabled; }
		if (!enabled) { this.cancel(); }
	}
	public cancel(): void { if (this.popupVisible) { this.input!.popup.hide(); } }
	private openPopup(): void {
		if (this.popupVisible) { this.commit(this.selectedColor); this.cancel(); return; }
		if (!this.panelDomNode) { this.createPanel(); }
		this.setPalettes([...(this.input!.getPalettes?.() ?? []), { label: localize('colorPicker.recentColors', 'Recent colors'), colors: this.recentColors }]);
		this.render();
		this.popupVisible = true;
		this.swatch!.element.setAttribute('aria-expanded', 'true');
		const visible = this.input!.popup.show(this.swatch!.element, this.panelDomNode!, commit => {
			this.areaDrag.stopMonitoring(false);
			this.popupVisible = false;
			this.swatch!.element.setAttribute('aria-expanded', 'false');
			if (commit) { this.commit(this.selectedColor); }
			if (!this.isDisposed) { this.selectedColor = this.committedColor; this.render(); this.closedEmitter.fire(); }
		});
		if (visible) { this.areaDomNode.focus(); }
		else { this.popupVisible = false; this.swatch!.element.setAttribute('aria-expanded', 'false'); }
	}
	private requestClose(): void {
		if (this.input) { this.commit(this.selectedColor); this.cancel(); }
		else { this.closeEmitter.fire(); }
	}
	private commit(color: Color): void {
		this.committedColor = color;
		if (this.input) {
			const index = this.recentColors.findIndex(value => value.equals(color));
			if (index >= 0) { this.recentColors.splice(index, 1); }
			this.recentColors.unshift(color); this.recentColors.length = Math.min(this.recentColors.length, 16);
		}
		this.committing = true;
		try { this.commitEmitter.fire(color); } finally { this.committing = false; }
	}

	protected override disposeCore(): void {
		this.cancel();
		focusedPickers.delete(this.domNode);
		if (this.panelDomNode) { focusedPickers.delete(this.panelDomNode); this.panelDomNode.remove(); }
		this.domNode.remove();
		super.disposeCore();
	}
}

function round(value: number): number { return Math.round(value * 10) / 10; }
