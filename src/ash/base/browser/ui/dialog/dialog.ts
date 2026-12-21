import './dialog.css';
import { addDisposableListener, getActiveElement, getWindow, h, isHTMLElement } from '../../dom.js';
import { StandardKeyboardEvent } from '../../keyboardEvent.js';
import { onUnexpectedError } from '../../../common/errors.js';
import { Disposable, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { suspendWindowDrag } from '../../window.js';
import { focusFirst, getTabbableElements, isTabbable, restoreFocus, trapTabFocus } from '../../focus.js';
import { observeResize } from '../../observer.js';
import { setAriaAttribute } from '../aria/aria.js';
import { Button, type ButtonPresentation, type IButtonStyles } from '../button/button.js';
import { ActionBar } from '../actionbar/actionbar.js';
import { LabelActionViewItem } from '../actionbar/actionViewItems.js';
import { InputBox, type IInputBoxStyles } from '../inputbox/inputbox.js';
import { Checkbox, type ICheckboxStyles } from '../toggle/toggle.js';
import { appendIcon } from '../lxicons/lxicon.js';
import { Lxicon } from '../../../common/lxicons.js';
import type { ThemeIcon } from '../../../common/themables.js';
import { localize } from '../../../../nls.js';
import { isMacintosh } from '../../../common/platform.js';

let nextDialogId = 1;

export interface IDialogInputOptions {
	readonly placeholder?: string;
	readonly type?: 'text' | 'password';
	readonly value?: string;
}

export enum DialogContentsAlignment {
	Horizontal = 0,
	Vertical,
}

/** Host-provided CSS colors, resolved through the containing theme root. */
export interface IDialogStyles {
	readonly dialogForeground: string | undefined;
	readonly dialogBackground: string | undefined;
	readonly dialogBorder: string | undefined;
	readonly dialogShadow: string | undefined;
	readonly errorIconForeground: string | undefined;
	readonly warningIconForeground: string | undefined;
	readonly infoIconForeground: string | undefined;
	readonly textLinkForeground: string | undefined;
}

interface IDialogCloseConfirmation {
	readonly shouldConfirm: () => boolean;
	readonly message: string;
	readonly detail?: string;
	readonly confirmButton: string;
	readonly cancelButton: string;
	readonly confirmPresentation?: ButtonPresentation;
}

/** The base widget owns dismissal and standard controls; hosts render custom content. */
export interface IDialogOptions {
	readonly modal?: boolean;
	readonly layout?: 'form';
	/** Mount this form as the body. The first action submits it natively without closing the dialog. */
	readonly form?: HTMLFormElement;
	/** Approves user-initiated dismissal. Programmatic disposal always closes the dialog. */
	readonly canClose?: () => boolean | Promise<boolean>;
	/** Checked after canClose allows dismissal. The dialog owns the confirmation lifetime. */
	readonly confirmClose?: IDialogCloseConfirmation;
	readonly cancelId?: number;
	readonly detail?: string;
	readonly detailElement?: HTMLElement;
	readonly detailPresentation?: 'resource';
	readonly alignment?: DialogContentsAlignment;
	readonly checkboxLabel?: string;
	readonly checkboxChecked?: boolean;
	readonly type?: 'none' | 'info' | 'error' | 'question' | 'warning' | 'pending';
	readonly extraClasses?: string[];
	readonly inputs?: IDialogInputOptions[];
	readonly keyEventProcessor?: (event: StandardKeyboardEvent) => void;
	readonly renderBody?: (container: HTMLElement) => void;
	readonly renderFooter?: (container: HTMLElement) => void;
	readonly icon?: ThemeIcon;
	readonly buttonOptions?: readonly (undefined | {
		readonly sublabel?: string;
		readonly presentation?: ButtonPresentation;
		readonly styleButton?: (button: Button) => void;
		/** Handles activation in place. The action decides when to dismiss the dialog. */
		readonly run?: () => void;
	})[];
	readonly disableCloseAction?: boolean;
	readonly disableCloseButton?: boolean;
	readonly closeOnBackdropClick?: boolean;
	readonly disableDefaultAction?: boolean;
	readonly focusCancelButton?: boolean;
	readonly onVisibilityChange?: (window: Window, visible: boolean) => void;
	readonly buttonStyles: IButtonStyles;
	readonly checkboxStyles: ICheckboxStyles;
	readonly inputBoxStyles: IInputBoxStyles;
	readonly dialogStyles: IDialogStyles;
}

export interface IDialogResult {
	readonly button: number;
	readonly checkboxChecked?: boolean;
	readonly values?: string[];
}

/** A service-independent dialog with native presentation and index-based results. */
export class Dialog extends Disposable {
	private readonly element: HTMLDialogElement;
	private readonly headingDomNode: HTMLHeadingElement;
	private readonly bodyDomNode: HTMLElement;
	private readonly customBodyRoots: readonly HTMLElement[];
	private readonly inputs: InputBox[] = [];
	private readonly buttons: Button[] = [];
	private readonly formActions?: HTMLFieldSetElement;
	private readonly checkbox: Checkbox | undefined;
	private resolve: ((result: IDialogResult) => void) | undefined;
	private shown = false;
	private visible = false;
	private dragSuspension?: IDisposable;
	private closePending = false;
	private closeConfirmation: Dialog | undefined;
	private focusToReturn: HTMLElement | undefined;

	constructor(private readonly container: HTMLElement, message: string, buttons: string[] | undefined, private readonly options: IDialogOptions) {
		super();
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'dialog');
		this.element = element;
		element.className = 'ash-dialog';
		element.classList.add(...(options.extraClasses ?? []));
		element.classList.toggle('ash-dialog-form', options.layout === 'form' || !!options.form);
		element.classList.toggle('ash-dialog-with-form', !!options.form);
		element.classList.toggle('ash-dialog-vertical', options.alignment === DialogContentsAlignment.Vertical);
		if (options.type) element.dataset.dialogSeverity = options.type;
		const colors = {
			'--ash-dialog-style-dialog-foreground': options.dialogStyles.dialogForeground,
			'--ash-dialog-style-dialog-background': options.dialogStyles.dialogBackground,
			'--ash-dialog-style-dialog-border': options.dialogStyles.dialogBorder,
			'--ash-dialog-style-dialog-shadow': options.dialogStyles.dialogShadow,
		};
		for (const [property, value] of Object.entries(colors)) {
			if (value !== undefined) element.style.setProperty(property, value);
		}
		element.tabIndex = -1;
		if (options.modal !== false) element.setAttribute('aria-modal', 'true');
		else element.classList.add('ash-dialog-nonmodal');
		const header = h(ownerDocument, 'header', { className: 'ash-dialog-header' });
		if (options.icon || options.type && options.type !== 'none') {
			const icon = h(ownerDocument, 'span', { className: 'ash-dialog-icon', attributes: { 'aria-hidden': 'true' } });
			appendIcon(options.icon ?? (options.type === 'error' ? Lxicon.dialogError : options.type === 'warning' ? Lxicon.dialogWarning : Lxicon.dialogInfo), icon);
			const color = options.type === 'error' ? options.dialogStyles.errorIconForeground : options.type === 'warning' ? options.dialogStyles.warningIconForeground : options.dialogStyles.infoIconForeground;
			if (color) icon.style.color = color;
			header.append(icon);
		}
		this.headingDomNode = h(ownerDocument, 'h2', { className: 'ash-dialog-title' });
		this.headingDomNode.id = 'ash-dialog-title-' + nextDialogId++;
		this.updateMessage(message);
		setAriaAttribute(element, 'labelledby', this.headingDomNode.id);
		header.append(this.headingDomNode);
		if (!options.disableCloseAction && !options.disableCloseButton) {
			const label = localize('dialogClose', 'Close Dialog');
			const close = this._register(new ActionBar(header, {
				ariaLabel: label,
				actions: [{
					id: 'dialog.close', label, tooltip: label, icon: Lxicon.dialogClose, enabled: true,
					run: () => this.requestClose(),
				}],
				actionViewItemProvider: (action, actionOptions) => new LabelActionViewItem(action, {
					...actionOptions, label: '', ariaLabel: action.label,
				}),
			}));
			close.domNode.classList.add('ash-dialog-close');
		}
		const body = h(ownerDocument, 'div', { className: 'ash-dialog-body' });
		this.bodyDomNode = body;
		if (options.form) {
			options.form.id ||= this.headingDomNode.id + '-form';
			body.append(options.form);
		}
		options.renderBody?.(body);
		// Preserve custom forms' entry controls without letting details or checkboxes take the default action's focus.
		this.customBodyRoots = Array.from(body.children).filter(isHTMLElement);
		if (options.detailElement || options.detail) {
			const detail = h(ownerDocument, 'div', { className: 'ash-dialog-detail' });
			detail.classList.toggle('ash-dialog-resource', options.detailPresentation === 'resource');
			detail.id = this.headingDomNode.id + '-detail';
			if (options.detailElement) detail.append(options.detailElement);
			else detail.textContent = options.detail!;
			body.append(detail);
			setAriaAttribute(element, 'describedby', detail.id);
			// Scrollability changes with viewport size, not with the message's character count.
			const updateFocusability = (): void => {
				if (detail.scrollHeight > detail.clientHeight) detail.tabIndex = 0;
				else detail.removeAttribute('tabindex');
			};
			this._register(observeResize(detail, updateFocusability));
		}
		if (options.inputs?.length) {
			const inputContainer = h(ownerDocument, 'div', { className: 'ash-dialog-inputs' });
			body.append(inputContainer);
			for (const [index, inputOptions] of options.inputs.entries()) {
				const input = this._register(new InputBox(inputContainer, {
					inputBoxStyles: options.inputBoxStyles,
					type: inputOptions.type,
					placeholder: inputOptions.placeholder,
					presentation: 'field',
					ariaLabel: inputOptions.placeholder ?? localize('dialog.inputNumber', '{0}, field {1}', message, index + 1),
				}));
				input.value = inputOptions.value ?? '';
				this.inputs.push(input);
			}
		}
		if (options.checkboxLabel) {
			this.checkbox = this._register(new Checkbox(body, {
				...options.checkboxStyles,
				label: options.checkboxLabel,
				checked: options.checkboxChecked,
			}));
		}
		const footer = options.renderFooter || options.form ? h(ownerDocument, 'footer', { className: 'ash-dialog-footer' }) : undefined;
		if (footer) {
			body.append(footer);
			options.renderFooter?.(footer);
		}
		const labels = buttons?.length ? buttons : options.disableDefaultAction ? [] : [localize('dialog.ok', 'OK')];
		if (labels.length) {
			if (options.form) this.formActions = h(ownerDocument, 'fieldset', { className: 'ash-dialog-actions' });
			const actions = this.formActions ?? h(ownerDocument, 'footer', { className: 'ash-dialog-actions' });
			// Keep tab order in sync with the visible form actions without changing their result indices.
			const entries = [...labels.entries()];
			if (options.form) entries.reverse();
			for (const [index, label] of entries) {
				const buttonOptions = options.buttonOptions?.[index];
				const submitForm = index === 0 ? options.form : undefined;
				const item = buttonOptions?.sublabel ? h(ownerDocument, 'div', { className: 'ash-dialog-action-with-detail' }) : actions;
				if (item !== actions) actions.append(item);
				const button = this._register(new Button(item, {
					...options.buttonStyles,
					label,
					presentation: buttonOptions?.presentation ?? (index === 0 ? 'primary' : 'secondary'),
					type: submitForm ? 'submit' : 'button',
					onClick: submitForm ? undefined : () => this.activateButton(index),
				}));
				if (submitForm) button.element.setAttribute('form', submitForm.id);
				this.buttons[index] = button;
				if (buttonOptions?.sublabel) {
					const detail = h(ownerDocument, 'span', { className: 'ash-dialog-button-detail' });
					detail.id = `${this.headingDomNode.id}-button-${index}-detail`;
					detail.textContent = buttonOptions.sublabel;
					item.append(detail);
					setAriaAttribute(button.element, 'describedby', detail.id);
				}
				buttonOptions?.styleButton?.(button);
			}
			if (options.form && footer) footer.append(actions);
			else body.append(actions);
		}
		for (const link of body.querySelectorAll<HTMLAnchorElement>('a')) {
			link.tabIndex = 0;
			if (options.dialogStyles.textLinkForeground) {
				link.style.color = options.dialogStyles.textLinkForeground;
				link.style.textDecoration = 'underline';
			}
		}
		element.append(header, body);
		container.append(element);
		if (this.canCloseOnBackdropClick) {
			if (options.modal === false) {
				const isOutside = (event: MouseEvent): boolean => {
					if (!this.visible || event.defaultPrevented || ownerDocument.querySelector(':modal')) return false;
					// A menu may live in its own top-layer element, including its click shield.
					return !event.composedPath().some(target => target === element ||
						isHTMLElement(target) && target.matches('dialog[open], :popover-open'));
				};
				let lastFocusedControl: HTMLElement | undefined;
				this._register(addDisposableListener(element, 'focusin', event => {
					if (isHTMLElement(event.target)) lastFocusedControl = event.target;
				}));
				let pressedOutside = false;
				this._register(addDisposableListener(ownerDocument, 'pointerdown', event => {
					pressedOutside = event.isPrimary && event.button === 0 && isOutside(event);
					// Keep the editing control focused while a dismissal is being decided.
					if (pressedOutside) event.preventDefault();
				}, true));
				this._register(addDisposableListener(ownerDocument, 'click', event => {
					// Keyboard and assistive activation can click a background control without pointerdown.
					const nonPointerActivation = event.detail === 0 && event.isTrusted;
					const pointerActivation = pressedOutside && event.detail > 0;
					if ((!pointerActivation && !nonPointerActivation) || !isOutside(event)) return;
					pressedOutside = false;
					event.preventDefault();
					event.stopPropagation();
					if (nonPointerActivation && !this.closePending) {
						// The confirmation restores its opener's focus. Return to the form before opening it.
						if (!restoreFocus(lastFocusedControl) && !focusFirst(element)) element.focus();
					}
					void this.requestClose();
				}, true));
			} else if (typeof element.closedBy === 'string') {
				element.setAttribute('closedby', 'any');
			} else {
				// The dialog also receives clicks on its own padding. Check where the pointer started and ended.
				const isBackdrop = (event: MouseEvent) => {
					if (event.target !== element) return false;
					const { left, top, right, bottom } = element.getBoundingClientRect();
					return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
				};
				let pressedBackdrop = false;
				this._register(addDisposableListener(element, 'pointerdown', event => {
					pressedBackdrop = event.isPrimary && event.button === 0 && isBackdrop(event);
				}));
				this._register(addDisposableListener(element, 'click', event => {
					if (!pressedBackdrop || event.detail === 0 || !isBackdrop(event)) return;
					event.stopPropagation();
					void this.requestClose();
				}));
			}
		}
		this._register(addDisposableListener(element, 'keydown', event => {
			options.keyEventProcessor?.(new StandardKeyboardEvent(event));
			if (event.defaultPrevented || event.isComposing) return;
			if (event.key === 'Escape') {
				// Native search fields consume Escape before the dialog's cancel event.
				event.preventDefault();
				event.stopPropagation();
				void this.requestClose();
				return;
			}
			if (isMacintosh && event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'd') {
				event.preventDefault();
				event.stopPropagation();
				const secondary = this.buttons[1];
				if (options.cancelId !== 1 && secondary && isTabbable(secondary.element)) this.activateButton(1);
				return;
			}
			if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
				const focused = getActiveElement(ownerDocument);
				if (!this.buttons.some(button => button.element.contains(focused))) return;
				// CSS and RTL can change the visual order without changing result indices.
				const available = this.buttons.filter(button => isTabbable(button.element))
					.map(button => ({ button, left: button.element.getBoundingClientRect().left }))
					.sort((left, right) => left.left - right.left);
				const index = available.findIndex(({ button }) => button.element.contains(focused));
				if (index >= 0) {
					const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
					event.preventDefault();
					available[next].button.focus();
				}
				return;
			}
			if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || options.disableDefaultAction || options.form) return;
			const target = event.target;
			if (isHTMLElement(target) && (target.closest('button, textarea, select, [contenteditable], [role=combobox]'))) return;
			const primary = this.buttons[0];
			if (primary?.enabled) {
				event.preventDefault();
				this.activateButton(0);
			}
		}));
		this._register(addDisposableListener(element, 'cancel', event => {
			event.preventDefault();
			void this.requestClose();
		}));
		this._register(addDisposableListener(element, 'close', () => this.finish(options.cancelId ?? 0)));
		if (options.modal !== false) this._register(trapTabFocus(element));
		this._register(toDisposable(() => {
			this.finish(options.cancelId ?? 0);
			element.remove();
		}));
	}

	public get domNode(): HTMLElement { return this.element; }

	private get canCloseOnBackdropClick(): boolean {
		return !!this.options.closeOnBackdropClick && !this.options.disableCloseAction;
	}

	/** The dialog owns its buttons. Indices refer to the original labels, independent of visual order. */
	public getButton(index: number): Button {
		const button = this.buttons[index];
		if (!button) throw new RangeError('Unknown dialog button');
		return button;
	}

	/** Disable the action group during a save, preserving each action's validation state. */
	public get formBusy(): boolean { return this.formActions?.disabled ?? false; }

	public set formBusy(busy: boolean) {
		if (!this.formActions || !this.options.form || this.formBusy === busy) return;
		this.formActions.disabled = busy;
		if (busy) this.options.form.setAttribute('aria-busy', 'true');
		else this.options.form.removeAttribute('aria-busy');
	}

	public updateMessage(message: string): void {
		this.headingDomNode.textContent = message;
		this.headingDomNode.title = message;
	}

	private activateButton(index: number): void {
		const run = this.options.buttonOptions?.[index]?.run;
		if (index === this.options.cancelId && (this.options.canClose || this.options.confirmClose)) {
			void this.requestClose();
		} else if (run) {
			run();
		} else {
			this.finish(index);
		}
	}

	public async requestClose(): Promise<void> {
		if (!this.resolve || this.options.disableCloseAction || this.formBusy || this.closePending) return;
		this.closePending = true;
		try {
			const allowed = this.options.canClose?.() ?? true;
			if (!(typeof allowed === 'boolean' ? allowed : await allowed) || !this.resolve || this.formBusy) return;
			const confirmation = this.options.confirmClose;
			if (confirmation?.shouldConfirm() && !await this.confirmDismissal(confirmation)) return;
			this.finish(this.options.cancelId ?? 0);
		} catch (error) {
			onUnexpectedError(error);
		} finally {
			this.closePending = false;
		}
	}

	private async confirmDismissal(confirmation: IDialogCloseConfirmation): Promise<boolean> {
		const dialog = new Dialog(this.container, confirmation.message, [confirmation.confirmButton, confirmation.cancelButton], {
			buttonStyles: this.options.buttonStyles,
			checkboxStyles: this.options.checkboxStyles,
			inputBoxStyles: this.options.inputBoxStyles,
			dialogStyles: this.options.dialogStyles,
			layout: this.options.form ? 'form' : this.options.layout,
			extraClasses: ['ash-dialog-close-confirmation'],
			detail: confirmation.detail,
			buttonOptions: [{ presentation: confirmation.confirmPresentation }, { presentation: 'secondary' }],
			cancelId: 1,
			focusCancelButton: true,
			disableCloseButton: true,
			disableDefaultAction: true,
		});
		this.closeConfirmation = dialog;
		this.element.classList.add('ash-dialog-confirming-close');
		try {
			return (await dialog.show()).button === 0;
		} finally {
			this.element.classList.remove('ash-dialog-confirming-close');
			this.closeConfirmation = undefined;
			dialog.dispose();
		}
	}

	public show(): Promise<IDialogResult> {
		this.assertNotDisposed();
		if (this.shown) throw new Error('Dialog instances can only be shown once');
		this.shown = true;
		const activeElement = getActiveElement(this.element.ownerDocument);
		if (isHTMLElement(activeElement)) this.focusToReturn = activeElement;
		const result = new Promise<IDialogResult>(resolve => { this.resolve = resolve; });
		try {
			if (this.options.modal === false) {
				this.element.show();
				// Use the top layer without making the rest of the window inert.
				this.element.popover = 'manual';
				this.element.showPopover();
			} else {
				this.element.showModal();
			}
			this.visible = true;
			if (this.canCloseOnBackdropClick) {
				this.dragSuspension = suspendWindowDrag(this.element.ownerDocument);
			}
			this.options.onVisibilityChange?.(getWindow(this.element), true);
			const input = this.inputs[0];
			if (input) {
				input.focus();
				input.select();
			} else {
				const custom = this.customBodyRoots
					.map(root => isTabbable(root) ? root : getTabbableElements(root)[0])
					.find(target => target !== undefined);
				const cancel = this.options.focusCancelButton ? this.buttons[this.options.cancelId ?? -1] : undefined;
				const action = cancel && isTabbable(cancel.element) ? cancel : this.buttons.find(button => isTabbable(button.element));
				if (custom) custom.focus();
				else if (action) action.focus();
				else if (!focusFirst(this.bodyDomNode)) this.element.focus();
			}
		} catch (error) {
			this.finish(this.options.cancelId ?? 0);
			throw error;
		}
		return result;
	}

	private finish(button: number): void {
		const resolve = this.resolve;
		if (!resolve) return;
		this.resolve = undefined;
		this.closeConfirmation?.dispose();
		const result: IDialogResult = {
			button,
			...(this.checkbox ? { checkboxChecked: this.checkbox.checked } : {}),
			...(this.inputs.length ? { values: this.inputs.map(input => input.value) } : {}),
		};
		if (this.options.modal === false && this.element.matches(':popover-open')) this.element.hidePopover();
		if (this.element.open) this.element.close();
		try {
			if (this.visible) {
				this.visible = false;
				this.dragSuspension?.dispose();
				this.options.onVisibilityChange?.(getWindow(this.element), false);
			}
		} finally {
			restoreFocus(this.focusToReturn);
			resolve(result);
		}
	}
}
