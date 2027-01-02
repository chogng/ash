import type { IAction } from '../../../common/actions.js';
import { type CancellationToken, CancellationTokenSource } from '../../../common/cancellation.js';
import { onUnexpectedError } from '../../../common/errors.js';
import { Emitter } from '../../../common/event.js';
import type { Icon } from '../../../common/icon.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../common/lifecycle.js';
import { Lxicon } from '../../../common/lxicons.js';
import type { IContextMenuDelegate, IContextMenuProvider } from '../../contextmenu.js';
import { addDisposableListener, getWindow, stopEvent, h } from '../../dom.js';
import { setAriaAttribute } from '../aria/aria.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition, ContextView, ContextViewFocusRestore, ContextViewHideReason, contextViewMenuCloseAnimation, type IContextViewProvider } from '../contextview/contextview.js';
import { resolveOverlayContainer } from '../contextview/overlay.js';
import { appendIcon, getWindowIcon } from '../lxicons/lxicon.js';
import './dropdown.css';

export type DropdownContent = HTMLElement | (() => HTMLElement);

export type DropdownContentWidth = 'intrinsic' | 'at-least-trigger';

export interface IActionProvider {
	getActions(): readonly IAction[];
}

export interface DropdownIndicatorOptions {
	/** Request a compact chevron in the standalone IDE. Agent Window sizes it by role. */
	readonly compactIndicator?: boolean;
}

interface DropdownIndicatorPresentation extends DropdownIndicatorOptions {
	/** The indicator accompanies an icon or occupies a small action inside another control. */
	readonly embedded?: boolean;
	readonly indicator?: Icon;
}

export function getDropdownIndicatorIcon(document: Document, { compactIndicator, indicator, embedded }: DropdownIndicatorPresentation): Icon {
	return indicator ?? getWindowIcon(document,
		compactIndicator ? Lxicon.chevronDownCompact : Lxicon.chevronDown,
		embedded ? Lxicon.chevronDownMicro : Lxicon.chevronDownCompact);
}

/** Custom triggers can render the same indicator without taking on popup behavior. */
export function appendDropdownIndicator(container: HTMLElement, options: DropdownIndicatorPresentation): HTMLSpanElement {
	const drawing = getDropdownIndicatorIcon(container.ownerDocument, options);
	const icon = appendIcon(drawing, container);
	if (drawing === Lxicon.chevronDownMicro) icon.classList.add('ash-dropdown-indicator-micro');
	else if (options.compactIndicator || drawing === Lxicon.chevronDownCompact) icon.classList.add('ash-dropdown-indicator-compact');
	return icon;
}

export interface DropdownOptions extends DropdownIndicatorOptions {
	readonly label: string;
	readonly content: DropdownContent;
	readonly ariaLabel?: string;
	readonly anchorAlignment?: AnchorAlignment;
	readonly anchorPosition?: AnchorPosition;
	readonly anchorAxisAlignment?: AnchorAxisAlignment;
	readonly gap?: number;
	readonly indicator?: Icon;
	readonly contentWidth?: DropdownContentWidth;
	readonly contextViewProvider?: IContextViewProvider;
}

export interface DropdownVisibilityChangeEvent {
	readonly visible: boolean;
	readonly reason?: ContextViewHideReason;
}

let dropdownId = 0;

/** A button that owns the visibility lifecycle of an anchored popup. */
export class Dropdown extends Disposable {
	readonly element: HTMLDivElement;
	readonly button: HTMLButtonElement;
	private readonly label: HTMLSpanElement;
	private readonly content: DropdownContent;
	private readonly fallbackContextView = this._register(new MutableDisposable<ContextView>());
	private readonly _onDidChangeVisibility = this._register(
		new Emitter<DropdownVisibilityChangeEvent>(),
	);
	readonly onDidChangeVisibility = this._onDidChangeVisibility.event;
	private readonly options: DropdownOptions;
	private _visible = false;

	constructor(container: HTMLElement, options: DropdownOptions) {
		super();
		this.options = options;
		this.content = options.content;
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		this.element = element;
		this._register(toDisposable(() => element.remove()));
		element.className = 'ash-dropdown';
		container.append(element);

		const button = h(ownerDocument, 'button');
		this.button = button;
		button.className = 'ash-dropdown-button';
		button.type = 'button';
		setAriaAttribute(button, 'haspopup', true);
		setAriaAttribute(button, 'expanded', false);
		if (options.ariaLabel) {
			setAriaAttribute(button, 'label', options.ariaLabel);
		}

		const label = h(ownerDocument, 'span');
		this.label = label;
		label.className = 'ash-dropdown-label';
		label.textContent = options.label;
		const indicator = h(ownerDocument, 'span');
		indicator.className = 'ash-dropdown-indicator';
		appendDropdownIndicator(indicator, options);
		setAriaAttribute(indicator, 'hidden', true);
		button.append(label, indicator);
		element.append(button);

		this._register(toDisposable(() => this.hide()));
		this._register(addDisposableListener(button, 'click', () => this.toggle()));
		this._register(addDisposableListener(button, 'keydown', (event) => {
			if (
				event.key !== 'ArrowDown' &&
				event.key !== 'ArrowUp' &&
				event.key !== 'Enter' &&
				event.key !== ' '
			) {
				return;
			}
			stopEvent(event);
			this.show();
		}));
	}

	get visible(): boolean {
		return this._visible;
	}

	get enabled(): boolean {
		return !this.button.disabled;
	}

	set enabled(value: boolean) {
		this.button.disabled = !value;
		if (!value) this.hide();
	}

	setLabel(label: string): void {
		this.label.textContent = label;
	}

	show(): void {
		if (this._visible || !this.enabled) return;
		const content = typeof this.content === 'function'
			? this.content()
			: this.content;
		content.classList.add('ash-dropdown-content');
		if (this.options.contentWidth === 'at-least-trigger') {
			const triggerWidth = Math.ceil(this.button.getBoundingClientRect().width);
			content.style.setProperty('--dropdown-trigger-width', `${triggerWidth}px`);
		}
		if (!content.id) {
			dropdownId += 1;
			content.id = `ash-dropdown-content-${dropdownId}`;
		}
		setAriaAttribute(this.button, 'controls', content.id);
		let contextView = this.options.contextViewProvider ?? this.fallbackContextView.value;
		if (!contextView) {
			// Unopened triggers need no popup host. Resolve its window/modal scope at first use.
			const popupContainer = resolveOverlayContainer(this.element);
			this.fallbackContextView.value = contextView = new ContextView(popupContainer);
		}
		const shown = contextView.show({
			anchor: this.button,
			dropdownTrigger: this.button,
			content,
			isMenu: true,
			anchorAlignment: this.options.anchorAlignment,
			anchorPosition: this.options.anchorPosition,
			anchorAxisAlignment: this.options.anchorAxisAlignment,
			gap: this.options.gap,
			focusRestore: ContextViewFocusRestore.Previous,
			onHide: (reason) => this.didHide(reason),
		});
		if (!shown) return;
		this._visible = true;
		this.element.classList.add('ash-dropdown-open');
		setAriaAttribute(this.button, 'expanded', true);
		this._onDidChangeVisibility.fire({ visible: true });
	}

	hide(): void {
		if (!this._visible) return;
		(this.options.contextViewProvider ?? this.fallbackContextView.value)?.hide();
	}

	toggle(): void {
		if (this._visible) this.hide();
		else this.show();
	}

	focus(): void {
		this.button.focus();
	}

	private didHide(reason: ContextViewHideReason): void {
		if (!this._visible) return;
		this._visible = false;
		this.element.classList.remove('ash-dropdown-open');
		setAriaAttribute(this.button, 'expanded', false);
		this._onDidChangeVisibility.fire({ visible: false, reason });
	}
}

export type DropdownMenuActions =
	| readonly IAction[]
	| ((token: CancellationToken) => readonly IAction[] | Promise<readonly IAction[]>);

/** Dropdowns and menu hovers share the same keyboard and accessibility contract. */
export function setupMenuButton(button: HTMLElement, show: () => void, activation: 'button' | 'command' = 'button') {
	setAriaAttribute(button, 'haspopup', 'menu');
	setAriaAttribute(button, 'expanded', false);
	return addDisposableListener(button, 'keydown', event => {
		if (event.defaultPrevented || event.isComposing) return;
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			// Command buttons and vertical toolbars keep their own arrow navigation.
			if (activation === 'command' || button.closest('[role="toolbar"]')?.getAttribute('aria-orientation') === 'vertical') return;
		} else if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
			return;
		}
		stopEvent(event);
		show();
	});
}

/** Shared menu lifecycle for standalone buttons and toolbar dropdowns. */
export class DropdownMenu extends Disposable {
	private readonly request = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly visibility = this._register(new Emitter<boolean>());
	readonly onDidChangeVisibility = this.visibility.event;
	private visible = false;
	private defaultAction: IAction | undefined;

	constructor(
		private readonly button: HTMLElement,
		private readonly actions: DropdownMenuActions,
		private readonly provider: IContextMenuProvider,
		private readonly getOptions?: () => Pick<IContextMenuDelegate, 'actionRunner' | 'getActionsContext' | 'menuWidth' | 'gap' | 'anchorAlignment' | 'anchorAxisAlignment' | 'closeAnimation' | 'skipTelemetry'>,
		private readonly activation: 'button' | 'command' | { readonly runDefault: (action: IAction) => void; } = 'button',
	) {
		super();
		this._register(setupMenuButton(button, () => this.show(true), activation === 'command' ? 'command' : 'button'));
		if (activation !== 'command') this._register(addDisposableListener(button, 'click', event => this.toggle(event.detail === 0)));
	}

	toggle(autoSelectItem = false): void {
		if (!this.request.value) return this.show(autoSelectItem);
		const action = this.defaultAction;
		if (typeof this.activation === 'object' && action?.enabled && !this.triggerUnavailable) {
			this.defaultAction = undefined;
			this.activation.runDefault(action);
		}
		this.hide();
	}

	private get triggerUnavailable(): boolean {
		// A busy trigger can still receive focus and arrow keys.
		return this.button.matches(':disabled, [aria-busy="true"]');
	}

	show(autoSelectItem = false): void {
		if (this.isDisposed || this.triggerUnavailable || this.request.value) return;
		const options = this.getOptions?.();
		const request = this.request.value = new CancellationTokenSource();
		const close = () => {
			if (this.request.value !== request) return;
			this.defaultAction = undefined;
			this.request.clear();
			this.setVisible(false);
		};
		const present = (actions: readonly IAction[]) => {
			if (this.request.value !== request) return;
			if (!actions.length || this.triggerUnavailable || this.button.hidden) return close();
			if (typeof this.activation === 'object') this.defaultAction = actions[0];
			this.setVisible(true);
			if (this.request.value !== request) return;
			if (request.token.isCancellationRequested) return close();
			this.provider.showContextMenu({
				...options,
				// A host without CSS animations must release the menu synchronously.
				closeAnimation: options?.closeAnimation ?? (getWindow(this.button).CSSAnimation ? contextViewMenuCloseAnimation : undefined),
				getAnchor: () => this.button,
				dropdownTrigger: this.button,
				getActions: () => actions,
				autoSelectItem: autoSelectItem || !!this.defaultAction,
				cancellationToken: request.token,
				onHide: close,
			});
		};
		try {
			const actions = typeof this.actions === 'function' ? this.actions(request.token) : this.actions;
			if ('then' in actions) {
				void actions.then(present).catch(error => {
					close();
					if (!request.token.isCancellationRequested) onUnexpectedError(error);
				});
			} else {
				present(actions);
			}
		} catch (error) {
			close();
			throw error;
		}
	}

	hide(): void {
		const request = this.request.value;
		if (!request) return;
		this.defaultAction = undefined;
		request.cancel();
		// A visible menu owns its close notification. Pending actions have no host yet.
		if (this.request.value === request && (!this.visible || this.triggerUnavailable || this.isDisposed)) {
			this.request.clear();
			this.setVisible(false);
		}
	}

	protected override disposeCore(): void {
		this.hide();
		super.disposeCore();
	}

	private setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.button.setAttribute('aria-expanded', String(visible));
		this.button.classList.toggle('active', visible);
		this.visibility.fire(visible);
	}
}
