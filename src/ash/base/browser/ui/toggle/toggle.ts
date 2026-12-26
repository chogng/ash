import './toggle.css';
import { Emitter, type Event } from '../../../common/event.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { addDisposableListener, h, text as createText } from '../../dom.js';
import { setAriaAttribute } from '../aria/aria.js';
import { appendIcon } from '../lxicons/lxicon.js';
import { Lxicon } from '../../../common/lxicons.js';

export interface IToggleStyles {
	readonly inputActiveOptionBorder: string | undefined;
	readonly inputActiveOptionForeground: string | undefined;
	readonly inputActiveOptionBackground: string | undefined;
}

export interface ICheckboxStyles {
	readonly checkboxBackground: string | undefined;
	readonly checkboxBorder: string | undefined;
	readonly checkboxForeground: string | undefined;
}

export interface ToggleOptions extends Partial<IToggleStyles & ICheckboxStyles> {
	readonly checked?: boolean;
	readonly enabled?: boolean;
	readonly busy?: boolean;
	readonly ariaLabel?: string;
	readonly content?: Node;
	readonly label?: string;
	readonly contentPlacement?: 'after-control' | 'before-control';
	readonly onChange?: (checked: boolean) => void;
}

/** A reusable two-state boolean control shared by checkbox and switch presentations. */
export class Toggle extends Disposable {
	readonly element: HTMLLabelElement;
	readonly input: HTMLInputElement;
	protected readonly contentElement: HTMLSpanElement | undefined;
	private readonly _onDidChange = this._register(new Emitter<boolean>());
	private enabledState: boolean;
	private busyState: boolean;
	readonly onDidChange: Event<boolean> = this._onDidChange.event;

	constructor(container: HTMLElement, options: ToggleOptions) {
		super();
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'label');
		this.element = element;
		this._register(toDisposable(() => element.remove()));
		element.className = 'ash-toggle';
		{
			const colors = {
				'--ash-toggle-active-border': options.inputActiveOptionBorder,
				'--ash-toggle-active-foreground': options.inputActiveOptionForeground,
				'--ash-toggle-active-background': options.inputActiveOptionBackground,
				'--ash-checkbox-background': options.checkboxBackground,
				'--ash-checkbox-border': options.checkboxBorder,
				'--ash-checkbox-foreground': options.checkboxForeground,
			};
			for (const [property, value] of Object.entries(colors)) {
				if (value !== undefined) element.style.setProperty(property, value);
			}
		}

		const input = h(ownerDocument, 'input');
		this.input = input;
		input.type = 'checkbox';
		input.checked = options.checked ?? false;
		this.enabledState = options.enabled ?? true;
		this.busyState = options.busy ?? false;
		if (options.ariaLabel) input.setAttribute('aria-label', options.ariaLabel);
		element.append(input);
		const content = options.content ?? (options.label ? createText(ownerDocument, options.label) : undefined);
		if (content) {
			if (options.contentPlacement === 'before-control') {
				const contentElement = h(ownerDocument, 'span');
				this.contentElement = contentElement;
				contentElement.className = 'ash-toggle-content';
				contentElement.append(content);
				element.append(contentElement);
			} else {
				this.contentElement = undefined;
				element.append(content);
			}
		} else {
			this.contentElement = undefined;
		}
		if (options.contentPlacement === 'before-control') element.classList.add('ash-toggle-content-before-control');
		container.append(element);

		this._register(addDisposableListener(input, 'change', () => {
			this.syncState();
			this._onDidChange.fire(input.checked);
			options.onChange?.(input.checked);
		}));
		this.syncState();
	}

	get checked(): boolean { return this.input.checked; }

	set checked(value: boolean) {
		if (value === this.input.checked) return;
		this.input.checked = value;
		this.syncState();
	}

	get enabled(): boolean { return this.enabledState; }

	set enabled(value: boolean) {
		if (value === this.enabledState) return;
		this.enabledState = value;
		this.syncState();
	}

	get busy(): boolean { return this.busyState; }

	set busy(value: boolean) {
		if (value === this.busyState) return;
		this.busyState = value;
		this.syncState();
	}

	focus(): void { this.input.focus(); }

	blur(): void { this.input.blur(); }

	setAriaLabel(label: string): void {
		this.input.setAttribute('aria-label', label);
	}

	protected syncState(): void {
		this.input.disabled = !this.enabledState || this.busyState;
		this.element.classList.toggle('checked', this.input.checked);
		this.element.classList.toggle('disabled', !this.enabledState);
		this.element.classList.toggle('busy', this.busyState);
		setAriaAttribute(this.input, 'busy', this.busyState || undefined);
	}
}

/** A themed checkbox that retains the native input's focus, form and checked state. */
export class Checkbox extends Toggle {
	constructor(container: HTMLElement, options: ToggleOptions) {
		super(container, options);
		this.element.classList.add('ash-checkbox');
		const checkmark = appendIcon(Lxicon.check, this.element);
		checkmark.classList.add('ash-checkbox-checkmark');
		// CSS reads :checked from the input, including native form resets.
		this.input.after(checkmark);
	}
}

function createSwitchTrack(ownerDocument: Document): HTMLSpanElement {
	return h(ownerDocument, 'span', { className: 'ash-switch-track', attributes: { 'aria-hidden': 'true' } });
}

/** A compact on/off switch presentation backed by the shared Toggle state model. */
export class Switch extends Toggle {
	readonly track: HTMLSpanElement;

	/** A non-interactive indicator for hosts that already own focus and checked semantics. */
	static createIndicator(ownerDocument: Document, checked: boolean): HTMLSpanElement {
		const indicator = h(ownerDocument, 'span', { className: 'ash-toggle ash-switch', attributes: { 'aria-hidden': 'true' } });
		indicator.classList.toggle('checked', checked);
		indicator.append(createSwitchTrack(ownerDocument));
		return indicator;
	}

	constructor(container: HTMLElement, options: ToggleOptions) {
		super(container, options);
		this.element.classList.add('ash-switch');
		this.input.setAttribute('role', 'switch');
		this.track = createSwitchTrack(this.element.ownerDocument);
		if (options.contentPlacement === 'before-control' && this.contentElement) this.element.append(this.track);
		else this.input.after(this.track);
	}

	protected override syncState(): void {
		super.syncState();
		this.input.setAttribute('aria-checked', String(this.input.checked));
	}
}
