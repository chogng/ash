import './inputbox.css';
import { ActionBar, type ActionViewItemProvider } from '../actionbar/actionbar.js';
import { ButtonActionViewItem, type ActionViewItem, type ActionViewItemOptions } from '../actionbar/actionViewItems.js';
import type { Button } from '../button/button.js';
import type { AnchorPosition } from '../contextview/contextview.js';
import { getHoverDelegate } from '../hover/hoverDelegate.js';
import type { IAction } from '../../../common/actions.js';
import { addDisposableListener, h, scheduleAtNextAnimationFrame, stopEvent } from '../../dom.js';
import { SmoothScrollableElement } from '../scrollbar/scrollableElement.js';
import { Scrollable, ScrollbarVisibility } from '../../../common/scrollable.js';
import type { IHistoryNavigationWidget } from '../../history.js';
import { DomEmitter, type DOMEventMap } from '../../event.js';
import {
	type AriaAutoComplete,
	type AriaRole,
	getAriaAttribute,
	setAriaAttribute,
	setRole,
} from '../aria/aria.js';
import { Emitter, type Event } from '../../../common/event.js';
import { HistoryNavigator, type IHistory } from '../../../common/history.js';
import type { Icon } from '../../../common/icon.js';
import { Lxicon } from '../../../common/lxicons.js';
import { IME } from '../../../common/ime.js';
import { combinedDisposable, Disposable, DisposableMap, type IDisposable, MutableDisposable, toDisposable } from '../../../common/lifecycle.js';
import { appendIcon, getWindowIcon } from '../lxicons/lxicon.js';
import { localize, onDidChangeLanguage } from '../../../../nls.js';

/** Host-provided CSS colors, resolved through the containing theme root. */
export interface IInputBoxStyles {
	readonly inputBackground: string | undefined;
	readonly inputForeground: string | undefined;
	readonly inputBorder: string | undefined;
}

export type InputBoxPresentation = 'default' | 'field' | 'form' | 'search' | 'compact' | 'filter' | 'inline' | 'inline-action';

export interface InputBoxOptions<Flexible extends boolean = false> {
	readonly inputBoxStyles?: IInputBoxStyles;
	readonly flexibleHeight?: Flexible;
	readonly flexibleMaxHeight?: number;
	/** Use native scrolling or grow with the content. Inline textareas default to a single visible row. */
	readonly multiline?: Flexible extends true ? { readonly sizing: 'fixed' | 'auto'; readonly variant?: 'default' | 'instructions'; } : never;
	readonly placeholder?: string;
	/** Tooltip for the editable area. Actions retain their own tooltips. */
	readonly tooltip?: string;
	readonly hoverAnchorPosition?: AnchorPosition;
	/** Defaults to search for search and filter fields, and text otherwise. */
	readonly type?: 'text' | 'number' | 'password' | 'search' | 'date' | 'time' | 'datetime-local';
	/** Caller-owned icon actions following a single-line input. */
	readonly actions?: Flexible extends true ? never : readonly IAction[];
	/** Caller-owned icon actions preceding a single-line input. */
	readonly leadingActions?: Flexible extends true ? never : readonly IAction[];
	/** Custom views for actions on either side of a single-line input. */
	readonly actionViewItemProvider?: Flexible extends true ? never : ActionViewItemProvider;
	/** Decorative icon inside a single-line input. */
	readonly leadingIcon?: Flexible extends true ? never : Icon;
	/** Inline actions share a hover background with the field while keeping separate targets. */
	readonly presentation?: Flexible extends true ? Exclude<InputBoxPresentation, 'inline-action'> : InputBoxPresentation;
	readonly readOnly?: boolean;
	readonly enabled?: boolean;
	/** Select the entire value when focus enters; subsequent clicks retain native caret placement. Defaults to false. */
	readonly selectOnFocus?: boolean;
	readonly ariaLabel?: string;
	readonly role?: AriaRole;
	readonly ariaAutoComplete?: AriaAutoComplete;
	readonly ariaControls?: string;
	readonly ariaExpanded?: boolean;
}

export interface InputSelection {
	readonly start: number;
	readonly end: number;
}

type InputElement<Flexible extends boolean> = Flexible extends true ? HTMLTextAreaElement : HTMLInputElement;

/** A text input foundation with events, focus control, and validation state. */
export class InputBox<Flexible extends boolean = false> extends Disposable {
	readonly element: HTMLDivElement;
	readonly inputElement: InputElement<Flexible>;
	private actionBars?: DisposableMap<'leading' | 'trailing', ActionBar>;
	private actionViewItemProvider?: ActionViewItemProvider;
	private readonly actionViewItemOptions: ActionViewItemOptions;
	private trailingActions?: readonly IAction[];
	private trigger?: Button;
	private readonly measureInput: HTMLTextAreaElement | undefined;
	private readonly scrollable: Scrollable | undefined;
	private readonly maxHeight: number;
	private contentHeight = 0;
	private readonly message: HTMLDivElement;
	private readonly _onDidChange = this._register(new Emitter<string>());
	private readonly _onDidHeightChange = this._register(new Emitter<number>());
	private readonly _onDidFocus = this._register(new Emitter<void>());
	private readonly _onDidBlur = this._register(new Emitter<void>());
	private _readOnly: boolean;

	readonly onDidChange: Event<string> = this._onDidChange.event;
	/** Reports changes to the full measured height of multiline content. */
	readonly onDidHeightChange: Event<number> = this._onDidHeightChange.event;
	readonly onDidFocus: Event<void> = this._onDidFocus.event;
	readonly onDidBlur: Event<void> = this._onDidBlur.event;
	readonly onKeyDown: Event<DOMEventMap['keydown']>;

	constructor(container: HTMLElement, options: InputBoxOptions<Flexible> = {}) {
		super();
		const ownerDocument = container.ownerDocument;
		this.element = h(ownerDocument, 'div');
		this.element.className = 'ash-input-box';
		if (options.inputBoxStyles) {
			const colors = {
				'--ash-input-style-input-background': options.inputBoxStyles.inputBackground,
				'--ash-input-style-input-foreground': options.inputBoxStyles.inputForeground,
				'--ash-input-style-input-border': options.inputBoxStyles.inputBorder,
			};
			for (const [property, value] of Object.entries(colors)) {
				if (value !== undefined) this.element.style.setProperty(property, value);
			}
		}
		const presentation = options.presentation ?? 'default';
		const search = presentation === 'search' || presentation === 'filter';
		const inline = presentation === 'inline' || presentation === 'inline-action';
		this.element.classList.toggle('ash-input-box-field', presentation !== 'default' && !inline);
		this.element.classList.toggle('ash-input-box-inline', inline);
		this.element.classList.toggle('ash-input-box-inline-action', presentation === 'inline-action');
		this.element.classList.toggle('ash-input-box-form', presentation === 'form');
		this.element.classList.toggle('ash-input-box-search', presentation === 'search');
		this.element.classList.toggle('ash-input-box-compact', presentation === 'compact' || presentation === 'filter');
		this.element.classList.toggle('ash-input-box-filter', presentation === 'filter');
		this._register(toDisposable(() => this.element.remove()));

		this.maxHeight = Math.max(24, options.flexibleMaxHeight ?? 134);
		// The element type follows the same generic option used to choose its DOM tag; default consumers remain inputs.
		this.inputElement = (options.flexibleHeight ? h(ownerDocument, 'textarea') : h(ownerDocument, 'input')) as InputElement<Flexible>;
		if ('step' in this.inputElement) { this.inputElement.type = options.type ?? (search ? 'search' : 'text'); }
		this.inputElement.placeholder = options.placeholder ?? (search ? options.ariaLabel ?? '' : '');
		this.inputElement.disabled = options.enabled === false;
		this.element.classList.toggle('is-disabled', this.inputElement.disabled);
		this.inputElement.autocomplete = 'off';
		this.inputElement.autocapitalize = 'off';
		this.inputElement.spellcheck = false;
		if (options.ariaLabel) {
			setAriaAttribute(this.inputElement, 'label', options.ariaLabel);
		}
		setRole(this.inputElement, options.role);
		if (options.ariaAutoComplete) {
			setAriaAttribute(
				this.inputElement,
				'autocomplete',
				options.ariaAutoComplete,
			);
		}
		if (options.ariaControls) {
			setAriaAttribute(
				this.inputElement,
				'controls',
				options.ariaControls,
			);
		}
		if (options.ariaExpanded !== undefined) {
			setAriaAttribute(
				this.inputElement,
				'expanded',
				options.ariaExpanded,
			);
		}

		const id = inputBoxSequence++;
		const hoverGroupId = options.tooltip ? `ash-input-${id}` : undefined;
		this.actionViewItemOptions = {
			iconOnly: true, buttonPresentation: presentation === 'inline-action' ? 'quiet' : 'secondary',
			hoverGroupId, hoverAnchorPosition: options.hoverAnchorPosition,
		};
		if (options.tooltip) {
			this._register(getHoverDelegate().setupHover({
				target: this.inputElement, content: options.tooltip, groupId: hoverGroupId, anchorPosition: options.hoverAnchorPosition,
			}));
		}

		this._readOnly = options.readOnly ?? false;
		this.message = h(ownerDocument, 'div');
		this.message.id = `ash-input-message-${id}`;
		this.message.className = 'ash-input-box-message';
		setRole(this.message, 'alert');
		this.message.hidden = true;
		if (options.flexibleHeight && (options.multiline || inline)) {
			this.element.classList.add('ash-input-box-multiline');
			this.element.classList.toggle('ash-input-box-auto', options.multiline?.sizing === 'auto');
			this.element.classList.toggle('ash-input-box-instructions', options.multiline?.variant === 'instructions');
			this.inputElement.setAttribute('rows', inline ? '1' : '3');
			this.element.append(this.inputElement, this.message);
		} else if (options.flexibleHeight) {
			this.element.classList.add('ash-input-box-flexible');
			const measure = h(ownerDocument, 'textarea');
			measure.className = 'ash-input-box-measure';
			measure.tabIndex = -1;
			measure.setAttribute('aria-hidden', 'true');
			this.measureInput = measure;
			const targetWindow = ownerDocument.defaultView!;
			const scrollable = this.scrollable = this._register(new Scrollable({
				forceIntegerValues: false, smoothScrollDuration: 0,
				scheduleAtNextAnimationFrame: callback => scheduleAtNextAnimationFrame(targetWindow, callback),
			}));
			const scrollbar = this._register(new SmoothScrollableElement(this.inputElement, {
				vertical: ScrollbarVisibility.Auto, horizontal: ScrollbarVisibility.Hidden,
				verticalScrollbarSize: 8, className: 'ash-input-box-scrollable',
			}, scrollable));
			this.element.append(scrollbar.getDomNode(), measure, this.message);
			this._register(scrollable.onScroll(event => { this.inputElement.scrollTop = event.scrollTop; }));
			// Browser selection and caret reveal remain authoritative and are mirrored by the managed scrollbar.
			this._register(addDisposableListener(this.inputElement, 'scroll', () => scrollable.setScrollPositionNow({ scrollTop: this.inputElement.scrollTop })));
			if (targetWindow.ResizeObserver) {
				const scheduled = this._register(new MutableDisposable());
				// Height changes must leave the observer delivery cycle; disposal cancels pending layout.
				const observer = new targetWindow.ResizeObserver(() => {
					if (!scheduled.value) {
						scheduled.value = scheduleAtNextAnimationFrame(targetWindow, () => { scheduled.clear(); this.layout(); });
					}
				});
				observer.observe(this.element);
				this._register(toDisposable(() => observer.disconnect()));
			}
		} else {
			this.actionViewItemProvider = options.actionViewItemProvider;
			if (options.leadingActions?.length) this.createActionBar('leading', options.leadingActions);
			this.element.append(this.inputElement);
			if (options.actions?.length) this.setActions(options.actions);
			this.element.append(this.message);
			const leadingIcon = options.leadingIcon ?? (presentation === 'search' ? getWindowIcon(ownerDocument, Lxicon.search, Lxicon.searchLarge) : undefined);
			if (leadingIcon) {
				this.element.classList.add('ash-input-box-with-leading-icon');
				appendIcon(leadingIcon, this.element).classList.add('ash-input-box-leading-icon');
			}
		}
		container.append(this.element);
		this.onKeyDown = this._register(new DomEmitter(this.inputElement, 'keydown')).event;
		this.syncReadOnly();
		this._register(IME.onDidChange(() => this.syncReadOnly()));
		this._register(addDisposableListener(
			this.inputElement,
			'input',
			() => { this.layout(); this._onDidChange.fire(this.value); },
		));
		this._register(addDisposableListener(
			this.inputElement,
			'focus',
			() => {
				this.element.classList.add('is-focused');
				if (options.selectOnFocus) { this.select(); }
				this._onDidFocus.fire();
			},
		));
		this._register(addDisposableListener(
			this.inputElement,
			'blur',
			() => {
				this.element.classList.remove('is-focused');
				this._onDidBlur.fire();
			},
		));
		this.layout();
	}

	layout(): void {
		if (!this.measureInput || !this.scrollable || this.isDisposed) { return; }
		this.measureInput.value = this.value || ' ';
		const contentHeight = Math.max(24, this.measureInput.scrollHeight);
		const heightChanged = contentHeight !== this.contentHeight;
		if (heightChanged) {
			this.contentHeight = contentHeight;
			this.inputElement.style.height = `${Math.min(this.maxHeight, contentHeight)}px`;
		}
		this.scrollable.setScrollDimensions({ width: this.inputElement.clientWidth, scrollWidth: this.inputElement.clientWidth, height: this.inputElement.clientHeight, scrollHeight: this.inputElement.scrollHeight }, false);
		if (heightChanged) this._onDidHeightChange.fire(contentHeight);
	}

	get value(): string {
		return this.inputElement.value;
	}

	set value(value: string) {
		if (this.inputElement.value === value) return;
		this.inputElement.value = value;
		this.layout();
		this._onDidChange.fire(value);
	}

	get placeholder(): string {
		return this.inputElement.placeholder;
	}

	set placeholder(value: string) {
		this.inputElement.placeholder = value;
	}

	get step(): string {
		return 'step' in this.inputElement ? this.inputElement.step : '';
	}

	set step(value: string) {
		if ('step' in this.inputElement) { this.inputElement.step = value; }
	}

	get readOnly(): boolean {
		return this._readOnly;
	}

	set readOnly(value: boolean) {
		this._readOnly = value;
		this.syncReadOnly();
	}

	private createActionBar(side: 'leading' | 'trailing', actions: readonly IAction[]): void {
		const bars = this.actionBars ??= this._register(new DisposableMap<'leading' | 'trailing', ActionBar>());
		this.element.classList.add('ash-input-box-with-actions');
		const bar = bars.set(side, new ActionBar(this.element, {
			actions,
			actionViewItemProvider: this.actionViewItemProvider,
			ariaLabel: actions.map(action => action.label).join(', '),
			actionViewItemOptions: this.actionViewItemOptions,
		}));
		bar.domNode.classList.add('ash-input-box-' + side);
		bar.domNode.inert = !this.enabled;
		if (this.inputElement.tabIndex < 0) bar.setFocusable(false);
	}

	/** Replace the trailing actions without disturbing the field or its leading controls. */
	setActions(actions: InputBoxOptions<Flexible>['actions'], actionViewItemProvider = this.actionViewItemProvider): void {
		if (this.isDisposed) return;
		this.trailingActions = actions;
		this.updateTrailingActions(actionViewItemProvider);
	}

	private updateTrailingActions(actionViewItemProvider = this.actionViewItemProvider): void {
		if (this.isDisposed) return;
		const actions = this.trigger ? [...this.trailingActions ?? [], {
			id: 'inputBox.closeSearch',
			label: localize('inputBox.closeSearch', 'Close search'),
			tooltip: '',
			icon: getWindowIcon(this.element.ownerDocument, Lxicon.close, Lxicon.closeLarge),
			enabled: true,
			run: () => this.closeSearch(),
		}] : this.trailingActions;
		if (!actions?.length) {
			this.actionBars?.deleteAndDispose('trailing');
			if (!this.actionBars?.size) this.element.classList.remove('ash-input-box-with-actions');
			return;
		}
		const bar = this.actionBars?.get('trailing');
		if (bar && this.actionViewItemProvider === actionViewItemProvider) {
			bar.setAriaLabel(actions.map(action => action.label).join(', '));
			bar.setActions(actions);
		} else {
			this.actionViewItemProvider = actionViewItemProvider;
			this.createActionBar('trailing', actions);
		}
	}

	/** Present a search field in a toolbar slot. The action calls focus() to open the field. */
	asActionViewItem(this: InputBox, action: IAction, options: ActionViewItemOptions = {}): ActionViewItem {
		const input = this;
		return new class extends ButtonActionViewItem {
			override render(container: HTMLElement): void {
				super.render(container);
				container.classList.add('ash-input-box-action');
				container.append(input.element);
				this._register(input.bindTrigger(this.button));
			}

			override setTabbable(tabbable: boolean): void {
				super.setTabbable(tabbable);
				input.setTabbable(tabbable);
			}

			override focus(): void {
				if (this.button.hidden) input.focus();
				else super.focus();
			}
		}(action, { ...options, iconOnly: true });
	}

	private bindTrigger(trigger: Button): IDisposable {
		this.trigger = trigger;
		this.updateTrailingActions();
		this.setExpanded(!!this.value);
		return combinedDisposable(
			onDidChangeLanguage(() => this.updateTrailingActions()),
			addDisposableListener(this.element, 'focusout', event => {
				if (!this.value && !this.element.contains(event.relatedTarget as Node | null)) this.setExpanded(false);
			}),
			addDisposableListener(this.element, 'keydown', event => {
				if (event.key !== 'Escape' || event.isComposing) return;
				stopEvent(event);
				this.closeSearch();
			}),
			toDisposable(() => {
				// A toolbar rebuild can attach the next trigger before disposing its predecessor.
				if (this.trigger !== trigger) return;
				this.trigger = undefined;
				this.element.hidden = this.element.inert = false;
				this.updateTrailingActions();
			}),
		);
	}

	private closeSearch(): void {
		this.setExpanded(false);
		this.trigger?.focus();
		this.value = '';
	}

	/** Show the field or its action trigger without moving focus. */
	setExpanded(expanded: boolean): void {
		if (!this.trigger) return;
		this.element.hidden = !expanded;
		this.element.inert = !expanded;
		this.trigger.hidden = expanded;
		setAriaAttribute(this.trigger.element, 'expanded', expanded);
	}

	get enabled(): boolean {
		return !this.inputElement.disabled;
	}

	set enabled(value: boolean) {
		this.inputElement.disabled = !value;
		this.element.classList.toggle('is-disabled', !value);
		if (this.actionBars) {
			for (const [, bar] of this.actionBars) {
				bar.domNode.inert = !value;
				if (!value) bar.hideDropdown();
			}
		}
	}

	get ariaActiveDescendant(): string | undefined {
		return getAriaAttribute(this.inputElement, 'activedescendant');
	}

	set ariaActiveDescendant(value: string | undefined) {
		if (value) {
			setAriaAttribute(this.inputElement, 'activedescendant', value);
		} else {
			setAriaAttribute(this.inputElement, 'activedescendant', undefined);
		}
	}

	/** Include or exclude the input and its actions from keyboard tab navigation together. */
	setTabbable(tabbable: boolean): void {
		this.inputElement.tabIndex = tabbable ? 0 : -1;
		if (this.actionBars) {
			for (const [, bar] of this.actionBars) bar.setFocusable(tabbable);
		}
	}

	focus(options?: FocusOptions): void {
		this.setExpanded(true);
		this.inputElement.focus(options);
	}

	blur(): void {
		this.inputElement.blur();
	}

	hasFocus(): boolean {
		return this.inputElement.ownerDocument.activeElement === this.inputElement;
	}

	select(selection?: InputSelection): void {
		if (selection) {
			this.inputElement.setSelectionRange(selection.start, selection.end);
		} else {
			this.inputElement.select();
		}
	}

	/** Accessible-only feedback keeps fixed-height compound fields from expanding their host rows. */
	showValidation(message: string, presentation: 'inline' | 'accessible' = 'inline'): void {
		this.message.textContent = message;
		this.message.hidden = !message || presentation === 'accessible';
		this.element.classList.toggle('has-validation', Boolean(message));
		const descriptions = (getAriaAttribute(this.inputElement, 'describedby') ?? '').split(/\s+/).filter(id => id && id !== this.message.id);
		if (message) descriptions.push(this.message.id);
		setAriaAttribute(this.inputElement, 'invalid', message ? true : undefined);
		setAriaAttribute(this.inputElement, 'describedby', descriptions.join(' ') || undefined);
	}

	private syncReadOnly(): void {
		this.inputElement.readOnly = this._readOnly || !IME.enabled;
	}
}

export interface IHistoryInputOptions<Flexible extends boolean = false> extends InputBoxOptions<Flexible> {
	readonly history?: IHistory<string>;
	readonly showHistoryHint?: () => boolean;
}

export class HistoryInputBox<Flexible extends boolean = false> extends InputBox<Flexible> implements IHistoryNavigationWidget {
	private readonly navigator: HistoryNavigator<string>;
	private draft = '';
	private navigating = false;
	private applyingHistory = false;

	constructor(container: HTMLElement, private readonly historyOptions: IHistoryInputOptions<Flexible> = {}) {
		super(container, historyOptions);
		this.navigator = this._register(new HistoryNavigator(historyOptions.history, 100));
		this._register(this.onDidChange(() => {
			if (!this.applyingHistory) {
				this.resetNavigation();
			}
		}));
		this._register(this.onDidFocus(() => this.updateHistoryHint()));
		this._register(this.onDidBlur(() => this.inputElement.removeAttribute('aria-keyshortcuts')));
		if (historyOptions.history?.onDidChange) {
			this._register(historyOptions.history.onDidChange(() => this.updateHistoryHint()));
		}
	}

	public addToHistory(always = false): void {
		if (!this.value || (!always && this.navigator.getHistory().at(-1) === this.value)) {
			return;
		}
		this.navigator.add(this.value);
		this.resetNavigation();
		this.updateHistoryHint();
	}

	public prependHistory(values: readonly string[]): void {
		const current = this.navigator.getHistory();
		this.navigator.clear();
		for (const value of [...values, ...current]) {
			this.navigator.add(value);
		}
		this.resetNavigation();
		this.updateHistoryHint();
	}

	public getHistory(): string[] { return this.navigator.getHistory(); }
	public isAtFirstInHistory(): boolean { return this.navigator.isFirst(); }
	public isAtLastInHistory(): boolean { return this.navigator.isLast(); }
	public isNowhereInHistory(): boolean { return this.navigator.isNowhere(); }

	public showPreviousValue(): void {
		if (!this.navigating) {
			this.draft = this.value;
			this.navigator.reset();
		}
		const previous = this.navigator.previous();
		if (previous === null) {
			return;
		}
		this.navigating = true;
		this.applyHistory(previous);
	}

	public showNextValue(): void {
		if (!this.navigating) {
			return;
		}
		const next = this.navigator.next();
		if (next === null) {
			this.applyHistory(this.draft);
			this.resetNavigation();
			return;
		}
		this.applyHistory(next);
	}

	public clearHistory(): void {
		this.navigator.clear();
		this.resetNavigation();
		this.updateHistoryHint();
	}

	public resetNavigation(): void {
		this.navigating = false;
		this.navigator.reset();
	}

	private applyHistory(value: string): void {
		this.applyingHistory = true;
		try {
			this.value = value;
		} finally {
			this.applyingHistory = false;
		}
	}

	public updateHistoryHint(): void {
		if (this.hasFocus() && this.navigator.getHistory().length > 0 && this.historyOptions.showHistoryHint?.()) {
			this.inputElement.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
		} else {
			this.inputElement.removeAttribute('aria-keyshortcuts');
		}
	}
}

let inputBoxSequence = 1;
