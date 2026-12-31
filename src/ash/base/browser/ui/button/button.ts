import './button.css';
import { addDisposableListener, h, stopEvent } from '../../dom.js';
import type { IContextMenuProvider } from '../../contextmenu.js';
import { Separator, type IAction, type IActionRunner } from '../../../common/actions.js';
import { DomEmitter, type DOMEventMap } from '../../event.js';
import { FastDomNode } from '../../fastDomNode.js';
import { observeElementSize, observeResize } from '../../observer.js';
import type { Icon } from '../../../common/icon.js';
import type { Event } from '../../../common/event.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { setAriaAttribute } from '../aria/aria.js';
import type { AnchorPosition } from '../contextview/contextview.js';
import { getHoverDelegate, type IManagedHover } from '../hover/hoverDelegate.js';
import { IconLabel } from '../iconlabel/iconlabel.js';
import { DropdownMenu, getDropdownIndicatorIcon, type IActionProvider } from '../dropdown/dropdown.js';
import { localize } from '../../../../nls.js';

/** Controls whether a button centers its complete content group or its text label. */
export type ButtonContentAlignment = 'groupCentered' | 'labelCentered';

/** Domain-neutral visual treatment selected by button consumers. */
export type ButtonPresentation = 'quiet' | 'primary' | 'secondary' | 'danger';

/** Standard button sizing shared across product surfaces. */
export type ButtonSize = 'standard' | 'small';

/** CSS colors supplied by the host; the base widget does not depend on the theme registry. */
export interface IButtonStyles {
	readonly buttonForeground?: string;
	readonly buttonBackground?: string;
	readonly buttonHoverBackground?: string;
	readonly buttonSecondaryForeground?: string;
	readonly buttonSecondaryBackground?: string;
	readonly buttonSecondaryHoverBackground?: string;
	readonly buttonSecondaryBorder?: string;
	readonly buttonBorder?: string;
}

export interface IButtonOptions extends Partial<IButtonStyles> {
	label: string;
	supportShortLabel?: boolean;
	icon?: Icon;
	ariaLabel?: string;
	iconOnly?: boolean;
	contentAlignment?: ButtonContentAlignment;
	presentation?: ButtonPresentation;
	size?: ButtonSize;
	type?: 'button' | 'submit' | 'reset';
	title?: string;
	hoverGroupId?: string;
	hoverAnchorPosition?: AnchorPosition;
	enabled?: boolean;
	/** Prevent repeat activation during a pending operation without moving focus. */
	busy?: boolean;
	checked?: boolean;
	onClick?: (event: DOMEventMap['click']) => void;
}

export interface IButtonWithDropdownOptions extends IButtonOptions {
	readonly contextMenuProvider: IContextMenuProvider;
	readonly actions: readonly IAction[] | IActionProvider;
	readonly actionRunner?: IActionRunner;
	readonly skipTelemetry?: boolean;
	readonly actionContext?: unknown;
	readonly addPrimaryActionToDropdown?: boolean;
}

export function setButtonPressed(button: HTMLButtonElement, pressed: boolean | undefined): void {
	button.classList.toggle('checked', pressed === true);
	setAriaAttribute(button, 'pressed', pressed);
}

/** A semantic button with an explicit enabled state. */
export class Button extends Disposable {
	/** Stable native button for host placement and DOM associations, removed on disposal. */
	readonly element: HTMLButtonElement;
	private readonly root: FastDomNode<HTMLButtonElement>;
	private readonly content = this._register(new MutableDisposable<IconLabel>());
	private readonly shortLabelContent: MutableDisposable<IDisposable & { readonly element: HTMLElement; }> | undefined;
	private readonly hover = this._register(new MutableDisposable<IManagedHover>());
	private hoverCommandId: string | undefined;
	private hoverKeybinding: IAction['keybinding'];
	private readonly hoverGroupId: string | undefined;
	private readonly hoverAnchorPosition: AnchorPosition | undefined;
	private readonly usesLabelAsAriaLabel: boolean;
	private currentIcon: Icon | undefined;
	private currentPresentation: ButtonPresentation;
	private busyBlocker?: MutableDisposable<IDisposable>;
	readonly onDidClick: Event<DOMEventMap['click']>;

	constructor(container: HTMLElement, options: IButtonOptions) {
		super();
		const ownerDocument = container.ownerDocument;
		this.hoverGroupId = options.hoverGroupId;
		this.hoverAnchorPosition = options.hoverAnchorPosition;
		this.usesLabelAsAriaLabel = options.iconOnly === true && options.ariaLabel === undefined;
		if (options.supportShortLabel) this.shortLabelContent = this._register(new MutableDisposable());
		this.currentIcon = options.icon;
		this.currentPresentation = options.presentation ?? 'quiet';
		const domNode = h(ownerDocument, 'button', {
			properties: {
				type: options.type ?? 'button',
				disabled: options.enabled === false,
			},
		});
		this._register(toDisposable(() => domNode.remove()));
		const root = new FastDomNode(domNode);
		root.setClassName([
			'ash-button',
			`ash-button-${this.currentPresentation}`,
			`ash-button-${options.size ?? 'standard'}`,
			options.iconOnly === true && 'icon-only',
			options.contentAlignment === 'labelCentered' && 'label-centered',
		].filter(value => value !== false).join(' '));
		this.root = root;
		this.element = root.domNode;
		if (options.busy) this.busy = true;
		const properties = {
			'--ash-button-style-foreground': options.buttonForeground,
			'--ash-button-style-background': options.buttonBackground,
			'--ash-button-style-hover-background': options.buttonHoverBackground,
			'--ash-button-style-secondary-foreground': options.buttonSecondaryForeground,
			'--ash-button-style-secondary-background': options.buttonSecondaryBackground,
			'--ash-button-style-secondary-hover-background': options.buttonSecondaryHoverBackground,
			'--ash-button-style-secondary-border': options.buttonSecondaryBorder,
		};
		for (const [property, value] of Object.entries(properties)) {
			if (value !== undefined) domNode.style.setProperty(property, value);
		}
		if (options.buttonBorder !== undefined) domNode.style.borderColor = options.buttonBorder;
		if (options.ariaLabel || options.iconOnly) {
			setAriaAttribute(this.element, 'label', options.ariaLabel ?? options.label);
		}
		// Swatches and host-supplied content need a semantic button, but no empty label subtree.
		if (options.label || options.icon) this.getContent(options.label);
		container.append(this.element);
		this.setTitle(options.title);
		if (options.checked !== undefined) {
			this.checked = options.checked;
		}
		this.onDidClick = this._register(new DomEmitter(this.element, 'click')).event;
		if (options.onClick) {
			this._register(this.onDidClick(options.onClick));
		}
	}

	private getContent(label = ''): IconLabel {
		if (!this.content.value) {
			const content = this.content.value = new IconLabel(this.element, { label, icon: this.currentIcon });
			content.element.classList.add('ash-button-content');
			content.labelElement.classList.add('ash-button-label');
			// Hosts can append their own swatches or indicators before the first label is assigned.
			this.element.prepend(content.element);
		}
		return this.content.value;
	}

	set enabled(value: boolean) { this.element.disabled = !value; }
	get enabled(): boolean { return !this.element.disabled; }

	get busy(): boolean { return !!this.busyBlocker?.value; }
	set busy(value: boolean) {
		if (this.isDisposed || this.busy === value) return;
		this.element.classList.toggle('busy', value);
		setAriaAttribute(this.element, 'busy', value || undefined);
		setAriaAttribute(this.element, 'disabled', value || undefined);
		if (value) {
			// Capture clicks before action listeners and the native submit/reset default.
			const blocker = this.busyBlocker ??= this._register(new MutableDisposable<IDisposable>());
			blocker.value = addDisposableListener(this.element, 'click', event => stopEvent(event, { immediate: true }), true);
		} else {
			this.busyBlocker?.clear();
		}
	}

	focus(): void { this.element.focus(); }

	blur(): void { this.element.blur(); }

	hasFocus(): boolean { return this.element.ownerDocument.activeElement === this.element; }

	set label(value: string) {
		this.setLabel(value);
	}
	get label(): string { return this.content.value?.labelElement.textContent ?? ''; }

	setLabel(label: string, description?: string): void {
		if (!label && !description && !this.currentIcon) this.clearContent();
		else this.getContent().setLabel(label, description, { icon: this.currentIcon });
		if (this.usesLabelAsAriaLabel) setAriaAttribute(this.element, 'label', description ? `${label} ${description}` : label);
	}

	/** Supplies a visual fallback when the full label cannot fit. */
	set labelShort(value: string) {
		const shortLabelContent = this.shortLabelContent;
		if (!shortLabelContent) return;
		if (!value) {
			shortLabelContent.clear();
			return;
		}
		if (!shortLabelContent.value) {
			const { labelElement } = this.getContent();
			const labels = labelElement.parentElement!;
			const shortLabel = h(this.element.ownerDocument, 'span', {
				className: 'ash-button-label-short',
				attributes: { 'aria-hidden': 'true' },
			});
			labelElement.after(shortLabel);
			labels.classList.add('ash-button-adaptive-label');
			const observer = observeResize([labels, labelElement], () => {
				labels.classList.toggle('short-label', labelElement.getBoundingClientRect().width > labels.getBoundingClientRect().width);
			});
			shortLabelContent.value = Object.assign(toDisposable(() => {
				observer.dispose();
				shortLabel.remove();
				labels.classList.remove('ash-button-adaptive-label', 'short-label');
			}), { element: shortLabel });
		}
		if (shortLabelContent.value.element.textContent !== value) shortLabelContent.value.element.textContent = value;
	}

	private clearContent(): void {
		this.shortLabelContent?.clear();
		this.content.clear();
	}

	set icon(value: Icon | undefined) {
		this.currentIcon = value;
		if (!value && !this.label) this.clearContent();
		else this.getContent().setIcon(value);
	}
	get icon(): Icon | undefined { return this.currentIcon; }

	set presentation(value: ButtonPresentation) {
		if (this.currentPresentation === value) return;
		this.root.toggleClassName(`ash-button-${this.currentPresentation}`, false);
		this.root.toggleClassName(`ash-button-${value}`, true);
		this.currentPresentation = value;
	}

	toggleClassName(className: string, shouldHaveIt?: boolean): void {
		this.root.toggleClassName(className, shouldHaveIt);
	}

	set hidden(value: boolean) {
		if (this.element.hidden !== value) this.element.hidden = value;
		this.root.toggleClassName('hidden', value);
	}

	get hidden(): boolean { return this.element.classList.contains('hidden'); }

	set checked(value: boolean | undefined) {
		setButtonPressed(this.element, value);
	}

	get checked(): boolean { return this.element.classList.contains('checked'); }

	setTitle(title: string | undefined, commandId?: string, keybinding?: IAction['keybinding']): void {
		if (title && this.hover.value && this.hoverCommandId === commandId && this.hoverKeybinding === keybinding) {
			this.hover.value.update(title);
			return;
		}
		this.hover.clear();
		this.hoverCommandId = commandId;
		this.hoverKeybinding = keybinding;
		this.element.removeAttribute('title');
		if (!title) return;
		this.hover.value = getHoverDelegate().setupHover({
			target: this.element,
			content: title,
			commandId,
			keybinding,
			groupId: this.hoverGroupId,
			anchorPosition: this.hoverAnchorPosition,
		});
	}
}

/** A primary button and a related action menu with one shared presentation and lifetime. */
export class ButtonWithDropdown extends Disposable {
	readonly element: HTMLElement;
	readonly primaryButton: Button;
	readonly dropdownButton: Button;
	readonly onDidClick: Event<DOMEventMap['click']>;
	private readonly menu: DropdownMenu;

	constructor(container: HTMLElement, private readonly options: IButtonWithDropdownOptions) {
		super();
		this.element = h(container.ownerDocument, 'div', { className: 'ash-button-dropdown' });
		container.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
		this.primaryButton = this._register(new Button(this.element, options));
		this.onDidClick = this.primaryButton.onDidClick;
		const menuLabel = localize('button.moreActions', 'More Actions...');
		this.dropdownButton = this._register(new Button(this.element, {
			...options,
			label: menuLabel,
			ariaLabel: menuLabel,
			title: menuLabel,
			icon: getDropdownIndicatorIcon(container.ownerDocument, { embedded: true }),
			iconOnly: true,
			contentAlignment: 'groupCentered',
			checked: undefined,
			type: 'button',
			onClick: undefined,
		}));
		this.menu = this._register(new DropdownMenu(this.dropdownButton.element, () => this.getMenuActions(),
			options.contextMenuProvider, () => ({
				actionRunner: options.actionRunner, getActionsContext: () => options.actionContext, skipTelemetry: options.skipTelemetry,
			})));
		this._register(this.menu.onDidChangeVisibility(visible => this.element.classList.toggle('active', visible)));
		// Follow the rendered border box, including larger fonts and host-specific button sizing.
		this._register(observeElementSize(this.primaryButton.element, size => {
			if (size.height > 0) {
				this.dropdownButton.element.style.width = `${size.height}px`;
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && this.dropdownButton.enabled && !this.dropdownButton.busy) {
				stopEvent(event);
				this.menu.show(true);
			} else if (event.key === 'ArrowRight' && event.target === this.primaryButton.element && this.dropdownButton.enabled) {
				stopEvent(event);
				this.dropdownButton.focus();
			} else if (event.key === 'ArrowLeft' && event.target === this.dropdownButton.element && this.primaryButton.enabled) {
				stopEvent(event);
				this.primaryButton.focus();
			}
		}));
	}

	focus(): void { this.primaryButton.focus(); }

	get enabled(): boolean { return this.primaryButton.enabled; }
	get busy(): boolean { return this.primaryButton.busy; }
	set busy(value: boolean) {
		this.primaryButton.busy = value;
		this.dropdownButton.busy = value;
		if (value) this.menu.hide();
	}
	get label(): string { return this.primaryButton.label; }
	set label(value: string) { this.primaryButton.label = value; }
	set enabled(value: boolean) {
		this.primaryButton.enabled = value;
		this.dropdownButton.enabled = value;
		if (!value) {
			this.menu.hide();
		}
	}

	private getMenuActions(): readonly IAction[] {
		const actions = 'getActions' in this.options.actions ? this.options.actions.getActions() : this.options.actions;
		if (actions.length === 0) {
			return [];
		}
		const primary: IAction = {
			id: 'button.primary', label: this.primaryButton.label, tooltip: '', enabled: this.primaryButton.enabled && !this.primaryButton.busy,
			run: () => this.primaryButton.element.click(),
		};
		return this.options.addPrimaryActionToDropdown === false ? actions : [primary, new Separator(), ...actions];
	}
}

export const enum ButtonBarAlignment {
	Horizontal,
	Vertical,
}

export interface IButtonBarOptions {
	readonly alignment?: ButtonBarAlignment;
}

type ButtonBarItem = Button | ButtonWithDropdown;

/** A group of native buttons. A split button handles navigation between its own halves first. */
export class ButtonBar extends Disposable {
	protected readonly buttonStore = this._register(new DisposableStore());
	private readonly items: ButtonBarItem[] = [];
	get buttons(): readonly ButtonBarItem[] { return this.items; }

	constructor(readonly element: HTMLElement, options: IButtonBarOptions = {}) {
		super();
		const vertical = options.alignment === ButtonBarAlignment.Vertical;
		element.classList.add('ash-button-bar');
		element.classList.toggle('ash-button-bar-vertical', vertical);
		this._register(toDisposable(() => {
			element.classList.remove('ash-button-bar', 'ash-button-bar-vertical');
			this.items.length = 0;
		}));
		this._register(addDisposableListener(element, 'keydown', event => {
			if (this.items.length < 2 || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const step = event.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? 1
				: event.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? -1 : 0;
			if (!step) return;
			const index = this.items.findIndex(item => item.element.contains(event.target as Node));
			if (index >= 0 && this.focus(index + step, step)) stopEvent(event);
		}));
	}

	addButton(options: IButtonOptions): Button {
		const button = this.buttonStore.add(new Button(this.element, options));
		this.items.push(button);
		return button;
	}

	addButtonWithDescription(options: IButtonOptions & { description: string; }): Button {
		const button = this.addButton(options);
		button.setLabel(options.label, options.description);
		return button;
	}

	addButtonWithDropdown(options: IButtonWithDropdownOptions): ButtonWithDropdown {
		const button = this.buttonStore.add(new ButtonWithDropdown(this.element, options));
		this.items.push(button);
		return button;
	}

	focus(index = 0, step: 1 | -1 = 1): boolean {
		const count = this.items.length;
		for (let i = 0; i < count; i++) {
			const item = this.items[(index + i * step + count) % count];
			const button = item instanceof Button ? item : item.primaryButton.enabled ? item.primaryButton : item.dropdownButton;
			if (!button.enabled || button.element.closest('[hidden], [inert]')) continue;
			button.focus();
			return button.hasFocus();
		}
		return false;
	}

	clear(): void {
		this.buttonStore.clear();
		this.items.length = 0;
	}
}
