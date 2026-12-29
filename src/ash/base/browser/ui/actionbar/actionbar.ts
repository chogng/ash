import './actionbar.css';
import { addDisposableListener, h, isElement, isHTMLElement, isNode, getActiveElement, stopEvent } from '../../dom.js';
import { DataTransfers, DragAndDropObserver } from '../../dnd.js';
import { ActionRunner, Separator, type IAction, type IActionRunner, type IRunEvent } from '../../../common/actions.js';
import { KeyCode, keyCodeFromKeyboardEvent } from '../../../common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../common/lifecycle.js';
import { rot } from '../../../common/numbers.js';
import { type ActionViewItem, type ActionViewItemOptions, createActionViewItem } from './actionViewItems.js';
import { DndCssClasses } from '../dnd/dnd.js';
import { Emitter } from '../../../common/event.js';
import { disposableWindowTimeout } from '../../scheduler.js';
import { generateUuid } from '../../../common/uuid.js';

export type ActionBarOrientation = 'horizontal' | 'vertical';
export type ActionBarDropPosition = 'before' | 'after';

export type ActionViewItemProvider = (
	action: IAction,
	options: ActionViewItemOptions,
) => ActionViewItem | undefined;

/** Optional drag lifecycle for action collections that define their own drop semantics. */
export interface ActionBarDragAndDrop {
	/** Whether an action participates in the drop order. Excluded actions cannot anchor an insertion from surrounding whitespace. */
	readonly isDropTarget?: (action: IAction) => boolean;
	readonly canDrop: (event: DragEvent, target: IAction | undefined, position: ActionBarDropPosition) => boolean;
	readonly onDragStart: (action: IAction, event: DragEvent) => void;
	readonly onDragEnter?: (target: IAction | undefined, position: ActionBarDropPosition, event: DragEvent) => void;
	/** The item under the pointer, or undefined over collection whitespace. */
	readonly onDragOver?: (target: IAction | undefined, position: ActionBarDropPosition, event: DragEvent, duration: number) => void;
	readonly onDragLeave?: () => void;
	/** The host resolves no-op, selection, and grouped-drop semantics. */
	readonly onDrop: (target: IAction | undefined, position: ActionBarDropPosition, event: DragEvent) => void;
	readonly onDragEnd: () => void;
}

export interface ActionTrigger {
	readonly keys?: readonly KeyCode[];
	readonly keyDown: boolean;
}

export interface ActionBarOptions {
	readonly context?: unknown;
	/** Keyboard activation for focusable action slots. Native controls handle their own activation. */
	readonly triggerKeys?: ActionTrigger;
	readonly actionRunner?: IActionRunner;
	readonly actions?: readonly IAction[];
	readonly ariaLabel?: string;
	readonly ariaRole?: 'toolbar' | 'tablist' | 'menu';
	readonly orientation?: ActionBarOrientation;
	/** Leave boundary arrows unhandled so the host can navigate between adjacent bars. */
	readonly preventLoopNavigation?: boolean;
	/** Keep each enabled action in the page Tab order while retaining arrow navigation. */
	readonly tabNavigation?: 'roving' | 'each-action';
	readonly actionViewItemProvider?: ActionViewItemProvider;
	readonly actionViewItemOptions?: ActionViewItemOptions;
	/** Enables drag lifecycle callbacks without changing ordinary toolbar behavior. */
	readonly dragAndDrop?: ActionBarDragAndDrop;
	readonly highlightToggledItems?: boolean;
}

interface ActionBarEntry {
	action: IAction;
	readonly container: HTMLElement;
	item: ActionViewItem;
	tabbable?: boolean;
	store: DisposableStore;
}

/**
 * Owns action arrangement and composite-widget keyboard navigation.
 *
 * The optional ARIA role describes the rendered collection. Item providers
 * remain responsible for role-specific item state such as `aria-selected`.
 */
export class ActionBar extends Disposable implements IActionRunner {
	readonly domNode: HTMLDivElement;
	private _actionRunner!: IActionRunner;
	private readonly runnerListeners = this._register(new MutableDisposable<DisposableStore>());
	private readonly didBlur = this._register(new Emitter<void>());
	private readonly didCancel = this._register(new Emitter<void>());
	private readonly willRun = this._register(new Emitter<IRunEvent>());
	private readonly didRun = this._register(new Emitter<IRunEvent>());
	readonly onDidBlur = this.didBlur.event;
	readonly onDidCancel = this.didCancel.event;
	readonly onWillRun = this.willRun.event;
	readonly onDidRun = this.didRun.event;
	private focusable = true;
	private readonly dropdownVisibilityEmitter = this._register(new Emitter<boolean>());
	readonly onDidChangeDropdownVisibility = this.dropdownVisibilityEmitter.event;
	protected readonly entries: ActionBarEntry[] = [];
	private readonly visibleDropdowns = new Set<ActionViewItem>();
	private readonly pointerActivation = this._register(new MutableDisposable<DisposableStore>());
	private readonly appliedPendingActions = this._register(new Emitter<void>());
	readonly onDidApplyPendingActions = this.appliedPendingActions.event;
	private pendingActions: (() => void) | undefined;
	private readonly actionViewItemProvider: ActionViewItemProvider | undefined;
	private actionViewItemOptions: ActionViewItemOptions;
	private readonly tabEachAction: boolean;
	private readonly preventLoopNavigation: boolean;
	private readonly triggerKeys: Required<ActionTrigger>;
	private pendingTrigger: { readonly item: ActionViewItem; readonly key: KeyCode; } | undefined;
	private readonly ariaRole: string;
	private orientation: ActionBarOrientation;
	private readonly dragAndDrop: ActionBarDragAndDrop | undefined;
	private tabStop: ActionBarEntry | undefined;
	private clearedFocusIndex: number | undefined;
	private dragging = false;
	private draggingEntry: ActionBarEntry | undefined;
	private dropTarget: HTMLElement | undefined;
	private dropPosition: ActionBarDropPosition | undefined;

	constructor(container: HTMLElement, options: ActionBarOptions = {}) {
		super();
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'div');
		this.domNode = element;
		this._register(toDisposable(() => element.remove()));
		element.className = 'ash-action-bar';
		container.append(element);
		this.orientation = options.orientation ?? 'horizontal';
		this.tabEachAction = options.tabNavigation === 'each-action';
		this.preventLoopNavigation = options.preventLoopNavigation === true;
		this.triggerKeys = {
			keyDown: options.triggerKeys?.keyDown ?? false,
			keys: options.triggerKeys?.keys ?? [KeyCode.Enter, KeyCode.Space],
		};
		this.ariaRole = options.ariaRole ?? 'toolbar';
		element.classList.add(this.orientation);
		element.classList.toggle('highlight-toggled', options.highlightToggledItems === true);
		element.setAttribute('aria-orientation', this.orientation);
		if (options.ariaLabel) {
			element.setAttribute('aria-label', options.ariaLabel);
		}
		this.actionViewItemProvider = options.actionViewItemProvider;
		this.actionRunner = options.actionRunner ?? this._register(new ActionRunner());
		this.actionViewItemOptions = {
			...options.actionViewItemOptions,
			actionContext: options.context === undefined ? options.actionViewItemOptions?.actionContext : options.context,
			hoverGroupId: options.actionViewItemOptions?.hoverGroupId ?? generateUuid(),
		};
		this.dragAndDrop = options.dragAndDrop;
		element.classList.toggle('ash-action-bar-dnd', this.dragAndDrop !== undefined);
		this._register(addDisposableListener(element, 'keydown', (event) => {
			this.handleNavigation(event);
		}));
		if (this.triggerKeys.keys.length) {
			this._register(addDisposableListener(element, 'keyup', event => this.handleTrigger(event)));
		}
		this._register(addDisposableListener(element, 'focusout', event => {
			this.pendingTrigger = undefined;
			if (isNode(event.relatedTarget) && this.containsFocus(event.relatedTarget)) return;
			// A retained collection can restore focus after replacing a control in this task.
			queueMicrotask(() => {
				if (this.isDisposed) return;
				const active = getActiveElement(element.ownerDocument);
				if (!active || !this.containsFocus(active)) this.didBlur.fire();
			});
		}));
		this._register(addDisposableListener(element, 'focusin', () => {
			const activeElement = getActiveElement(this.domNode.ownerDocument);
			const entry = this.entries.find(
				({ container }) => container.contains(activeElement),
			);
			if (entry && this.isFocusable(entry)) this._setTabStop(entry);
		}));
		// Capture before popup dismissal listeners can queue replacement of a clicked trigger.
		this._register(addDisposableListener(ownerDocument, 'pointerdown', event => this.beginPointerActivation(event), true));
		if (this.dragAndDrop) {
			this._register(new DragAndDropObserver(element, {
				onDragStart: (event) => this.onDragStart(event),
				onDragOver: (event, duration) => {
					if (!this.entryFromEvent(event)) this.onDragOver(event, duration);
				},
				onDragLeave: () => this.onDragLeave(),
				onDrop: (event) => {
					if (!this.entryFromEvent(event)) this.onDrop(event);
				},
				onDragEnd: () => this.endDrag(),
			}));
		}
		this._register(toDisposable(() => this.clearActions()));
		this.setActions(options.actions ?? []);
	}

	setOrientation(orientation: ActionBarOrientation): void {
		if (this.orientation === orientation) return;
		this.domNode.classList.replace(this.orientation, orientation);
		this.orientation = orientation;
		this.domNode.setAttribute('aria-orientation', orientation);
	}

	get viewItems(): readonly ActionViewItem[] {
		return this.entries.map(entry => entry.item);
	}

	getContainer(): HTMLElement { return this.domNode; }

	private refreshRole(): void {
		const role = this.isEmpty() ? 'presentation' : this.ariaRole;
		if (this.domNode.getAttribute('role') !== role) this.domNode.setAttribute('role', role);
	}

	setAriaLabel(label: string): void {
		if (label) this.domNode.setAttribute('aria-label', label);
		else this.domNode.removeAttribute('aria-label');
	}

	push(actions: IAction | readonly IAction[], options: { readonly index?: number; } = {}): void {
		const index = options.index ?? this.entries.length;
		this.setActions([
			...this.entries.slice(0, index).map(entry => entry.action),
			...Array.isArray(actions) ? actions : [actions as IAction],
			...this.entries.slice(index).map(entry => entry.action),
		]);
	}

	pull(index: number): void {
		if (!this.entries[index]) return;
		const hadFocus = this.isFocused(index);
		this.removeEntry(index);
		this.refreshRole();
		const tabStop = this.refreshTabStop();
		if (hadFocus && getActiveElement(this.domNode.ownerDocument) === this.domNode.ownerDocument.body) {
			if (this.isEmpty()) this.rememberClearedFocus(index);
			else tabStop?.item.focus();
		}
	}

	/** Batch updates reconcile focus and role once after all removals. */
	protected removeEntry(index: number): void {
		const entry = this.entries[index];
		if (!entry) return;
		if (this.draggingEntry === entry) this.endDrag();
		if (this.dropTarget === entry.container) this.clearDropTarget();
		this.entries.splice(index, 1);
		if (this.pendingTrigger?.item === entry.item) this.pendingTrigger = undefined;
		if (entry === this.tabStop) this.tabStop = undefined;
		entry.store.dispose();
		entry.container.remove();
	}

	clear(): void { this.setActions([]); }

	private rememberClearedFocus(index: number): void {
		// clear() followed by push() is a synchronous rebuild. A later update must not steal focus.
		this.clearedFocusIndex = index;
		queueMicrotask(() => { this.clearedFocusIndex = undefined; });
	}

	setActions(actions: readonly IAction[], options?: { readonly retainOpenDropdowns?: boolean; }): void {
		if (this.deferActions(() => this.setActions(actions, options), options?.retainOpenDropdowns ? actions : undefined)) return;
		if (this.draggingEntry && !actions.includes(this.draggingEntry.action)) this.endDrag();
		const activeElement = getActiveElement(this.domNode.ownerDocument);
		const focusedEntry = this.entries.find(({ container }) => container.contains(activeElement));
		const focusedActionId = focusedEntry?.action.id;
		if (focusedEntry && actions.length === 0) this.rememberClearedFocus(this.entries.indexOf(focusedEntry));
		const focusedControl = focusedEntry ? [...focusedEntry.container.querySelectorAll('button, [tabindex]')].indexOf(activeElement!) : -1;
		// Retained action identities keep their view and DOM through selection and reordering.
		const retained = new Map<IAction, ActionBarEntry[]>();
		for (const entry of this.entries) {
			const slots = retained.get(entry.action) ?? [];
			slots.push(entry);
			retained.set(entry.action, slots);
		}
		const next = actions.map(action => {
			const slots = retained.get(action);
			const entry = slots?.shift();
			if (entry) {
				if (slots!.length === 0) retained.delete(action);
				return entry;
			}
			const container = h(this.domNode.ownerDocument, 'div');
			container.className = 'ash-action-view-item';
			container.classList.toggle('icon', action.icon !== undefined);
			container.dataset.actionId = action.id;
			container.setAttribute('role', 'presentation');
			return this.createEntry(action, container);
		});
		for (const slots of retained.values()) {
			for (const entry of slots) this.removeEntry(this.entries.indexOf(entry));
		}
		this.entries.splice(0, this.entries.length, ...next);
		for (let index = 0; index < next.length; index += 1) {
			const container = next[index]!.container;
			if (this.domNode.children[index] !== container) {
				this.domNode.insertBefore(container, this.domNode.children[index] ?? null);
			}
		}
		this.refreshRole();
		const tabStop = this.refreshTabStop();
		if (!next.length || (this.clearedFocusIndex === undefined && !focusedEntry)) return;
		const clearedFocusIndex = this.clearedFocusIndex;
		this.clearedFocusIndex = undefined;
		const document = this.domNode.ownerDocument;
		if (getActiveElement(document) !== document.body) return;
		if (clearedFocusIndex !== undefined) {
			this.focus(clearedFocusIndex);
		} else if (focusedActionId !== undefined) {
			const entry = focusedEntry && next.includes(focusedEntry) && this.isFocusable(focusedEntry) ? focusedEntry
				: next.find(entry => entry.action.id === focusedActionId && this.isFocusable(entry)) ?? tabStop;
			if (entry) {
				this._setTabStop(entry);
				// Moving a retained container can blur a nested control; restore that control, not the item's default target.
				if (isHTMLElement(activeElement) && entry.container.contains(activeElement)) {
					activeElement.focus();
				} else {
					this.focusEntry(entry, entry.action.id === focusedActionId ? focusedControl : -1);
				}
			}
		}
	}

	/** Cancel pending menu requests as well as visible menus owned by this bar. */
	hideDropdown(): void {
		for (const { item } of this.entries) item.hideDropdown?.();
	}

	/** Updates retained action slots when menu structure and ordering are stable. */
	updateActions(actions: readonly IAction[]): void {
		if (this.deferActions(() => this.updateActions(actions))) return;
		if (!this.hasMatchingStructure(actions)) {
			this.setActions(actions);
			return;
		}
		const document = this.domNode.ownerDocument;
		const hadFocus = this.domNode.contains(getActiveElement(document));
		let replaced = false;
		for (let index = 0; index < actions.length; index += 1) {
			if (this.entries[index]!.action !== actions[index]) {
				this.replaceEntry(this.entries[index]!, actions[index]!);
				replaced = true;
			}
		}
		if (!replaced) {
			return;
		}
		// An updated action can become disabled without changing the collection's structure.
		const tabStop = this.refreshTabStop();
		if (hadFocus && getActiveElement(document) === document.body) {
			tabStop?.item.focus();
		}
	}

	/** Selects the preferred focus target and, in roving mode, the page Tab stop. */
	setTabStop(actionId: string): void {
		const entry = this.entries.find(
			({ action, item }) => action.id === actionId && item.isEnabled(),
		);
		if (!entry) {
			throw new RangeError(`Focusable ActionBar item not found: ${actionId}`);
		}
		// A newly selected overflow tab may remain hidden until its next layout.
		if (this.isFocusable(entry)) this._setTabStop(entry);
		else this.refreshTabStop();
	}

	/** Returns the rendered width of an action slot, excluding the bar's gap. */
	getWidth(index: number): number {
		return this.entries[index]?.container.getBoundingClientRect().width ?? 0;
	}

	get actionRunner(): IActionRunner {
		return this._actionRunner;
	}

	set actionRunner(runner: IActionRunner) {
		this._actionRunner = runner;
		const listeners = this.runnerListeners.value = new DisposableStore();
		listeners.add(runner.onWillRun(event => this.willRun.fire(event)));
		listeners.add(runner.onDidRun(event => this.didRun.fire(event)));
		for (const entry of this.entries) entry.item.actionRunner = runner;
	}

	get context(): unknown { return this.actionViewItemOptions.actionContext; }

	set context(context: unknown) {
		this.actionViewItemOptions = { ...this.actionViewItemOptions, actionContext: context };
		for (const entry of this.entries) entry.item.setActionContext(context);
	}

	hasAction(action: IAction): boolean { return this.entries.some(entry => entry.action.id === action.id); }

	isEmpty(): boolean { return this.entries.length === 0; }

	getHeight(index: number): number { return this.entries[index]?.container.getBoundingClientRect().height ?? 0; }

	getAction(indexOrElement: number | Element): IAction | undefined {
		return typeof indexOrElement === 'number' ? this.entries[indexOrElement]?.action
			: this.entries.find(entry => entry.container.contains(indexOrElement))?.action;
	}

	getItemElement(index: number): HTMLElement | undefined {
		return this.entries[index]?.container;
	}

	length(): number {
		return this.entries.length;
	}

	setFocusable(focusable: boolean): void {
		this.focusable = focusable;
		this.refreshTabStop();
	}

	focus(index?: number): void;
	focus(selectFirst?: boolean): void;
	focus(target?: number | boolean): void {
		if (target === false) {
			this.domNode.tabIndex = -1;
			this.domNode.focus();
			return;
		}
		const preferred = typeof target === 'number' ? this.entries[target] : target === true ? undefined : this.tabStop;
		if (preferred && this.isFocusable(preferred)) this.updateFocus(preferred);
		else this.focusNext(true);
	}

	focusLast(): void {
		this.focusPrevious(true);
	}

	protected handleNavigation(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		if (event.key === 'Escape') {
			// A toolbar without a cancellation owner leaves Escape to its containing surface.
			const active = getActiveElement(this.domNode.ownerDocument);
			if (!this.didCancel.hasListeners() || !active || !this.containsFocus(active)) return;
			this.cancel();
			stopEvent(event);
			return;
		}
		const direction = this.navigationDirection(event.key);
		if (!direction) {
			this.handleTrigger(event);
			return;
		}
		const handled = direction === 'first' || direction === 'next'
			? this.focusNext(direction === 'first')
			: this.focusPrevious(direction === 'last');
		if (handled) stopEvent(event);
	}

	protected focusNext(fromStart = false): boolean {
		return this.moveFocus(1, fromStart);
	}

	protected focusPrevious(fromEnd = false): boolean {
		return this.moveFocus(-1, fromEnd);
	}

	private moveFocus(step: 1 | -1, fromEdge: boolean): boolean {
		const active = getActiveElement(this.domNode.ownerDocument);
		const current = this.entries.findIndex(entry => entry.container.contains(active));
		const count = this.entries.length;
		let index = fromEdge || current < 0 ? (step === 1 ? -1 : count) : current;
		for (let visited = 0; visited < count; visited++) {
			index += step;
			if (index < 0 || index >= count) {
				if (this.preventLoopNavigation) return false;
				index = rot(index, count);
			}
			if (!fromEdge && index === current) return false;
			const entry = this.entries[index]!;
			if (this.isFocusable(entry)) {
				this.updateFocus(entry, step === -1, this.entries[current]);
				return true;
			}
		}
		return false;
	}

	private updateFocus(entry: ActionBarEntry, fromRight = false, previous = this.tabStop): void {
		if (previous && previous !== entry && previous.container.contains(getActiveElement(this.domNode.ownerDocument))) {
			previous.item.blur();
		}
		this._setTabStop(entry);
		entry.item.focus(fromRight);
	}

	private handleTrigger(event: KeyboardEvent): void {
		const down = event.type === 'keydown';
		const pending = this.pendingTrigger;
		if (!down) this.pendingTrigger = undefined;
		if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		// A button, input or nested action bar owns its own key handling and native click.
		const key = keyCodeFromKeyboardEvent(event.key, event.keyCode, event.code, event.location);
		if (!this.triggerKeys.keys.includes(key)) return;
		const entry = this.entries.find(entry => entry.container === event.target);
		if (!entry || !this.isFocusable(entry) || event.target !== getActiveElement(this.domNode.ownerDocument)) return;
		stopEvent(event);
		if (down && !this.triggerKeys.keyDown) {
			this.pendingTrigger = { item: entry.item, key };
		} else if (down || (pending?.key === key && pending.item === entry.item)) {
			void this.run(entry.item.action, this.context ?? event);
		}
	}

	private _setTabStop(entry: ActionBarEntry): void {
		const previous = this.tabStop;
		if (entry === previous) return;
		this.tabStop = entry;
		if (!this.tabEachAction) {
			if (previous) this.updateTabbable(previous);
			this.updateTabbable(entry);
		}
	}

	protected isFocusable({ action, item, container }: Pick<ActionBarEntry, 'action' | 'item' | 'container'>): boolean {
		return action.id !== Separator.ID && !container.hidden && !container.inert && item.isEnabled();
	}

	private updateTabbable(entry: ActionBarEntry): void {
		const tabbable = this.focusable && (this.tabEachAction ? this.isFocusable(entry) : entry === this.tabStop);
		if (entry.tabbable !== tabbable) {
			entry.item.setTabbable(tabbable);
			entry.tabbable = tabbable;
		}
	}

	private refreshTabStop(changedItem?: ActionViewItem): ActionBarEntry | undefined {
		if (!this.tabStop || !this.isFocusable(this.tabStop)) {
			this.tabStop = this.entries.find(entry => this.isFocusable(entry));
		}
		for (const entry of this.entries) {
			// The reachable half of a split action may change without moving the bar's Tab stop.
			if (entry.item === changedItem) entry.tabbable = undefined;
			this.updateTabbable(entry);
		}
		return this.tabStop;
	}

	private clearActions(): void {
		this.endDrag();
		this.pendingActions = undefined;
		while (this.entries.length) this.removeEntry(this.entries.length - 1);
		this.visibleDropdowns.clear();
	}

	/** The mounted items still belong to an active pointer gesture or dropdown. */
	get hasPendingActions(): boolean { return !!this.pendingActions; }

	/** Keep the entire toolbar snapshot together until the active gesture or menu has finished. */
	runWhenIdle(update: () => void): void {
		if (!this.deferActions(update)) update();
	}

	private deferActions(apply: () => void, actions?: readonly IAction[]): boolean {
		if (this.isDisposed) return true;
		// A caller can update siblings of an open dropdown whose action identity is retained.
		const canRetainDropdowns = actions && [...this.visibleDropdowns].every(item => {
			const entry = this.entries.find(candidate => candidate.item === item);
			return entry && actions.filter(action => action === entry.action).length === 1
				&& this.entries.filter(candidate => candidate.action === entry.action).length === 1;
		});
		if (this.pointerActivation.value || (this.visibleDropdowns.size > 0 && !canRetainDropdowns)) {
			// Entry disposal cancels its popup, including a native OS menu. Keep the
			// displayed action snapshot alive until dismissal and retain only the latest update.
			this.pendingActions = apply;
			return true;
		}
		this.pendingActions = undefined;
		return false;
	}

	private dropdownVisibilityChanged(item: ActionViewItem, visible: boolean): void {
		const wasVisible = this.visibleDropdowns.size > 0;
		if (visible) {
			this.visibleDropdowns.add(item);
		} else {
			this.visibleDropdowns.delete(item);
			this.schedulePendingActions();
		}
		const isVisible = this.visibleDropdowns.size > 0;
		if (wasVisible !== isVisible) this.dropdownVisibilityEmitter.fire(isVisible);
	}

	private schedulePendingActions(): void {
		if (!this.pendingActions) return;
		// Let the menu provider finish its hide callback and focus restoration first.
		queueMicrotask(() => {
			if (this.isDisposed || this.visibleDropdowns.size > 0 || this.pointerActivation.value) return;
			const pending = this.pendingActions;
			if (!pending) return;
			this.pendingActions = undefined;
			pending();
			this.appliedPendingActions.fire();
		});
	}

	private beginPointerActivation(event: PointerEvent): void {
		if (event.button !== 0 || !event.isPrimary || !isElement(event.target) || !this.domNode.contains(event.target)) return;
		const control = event.target.closest('button, input, select, textarea, [role="button"], [tabindex]');
		if (!control || !this.domNode.contains(control) || control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true') return;
		const listeners = new DisposableStore();
		this.pointerActivation.value = listeners;
		const finish = (): void => {
			if (this.pointerActivation.value !== listeners) return;
			this.pointerActivation.clear();
			this.schedulePendingActions();
		};
		const document = this.domNode.ownerDocument;
		// Outside-pointer dismissal runs before the next button's click. Preserve
		// that button through activation so switching menus does not lose the click.
		listeners.add(addDisposableListener(document, 'click', finish));
		listeners.add(addDisposableListener(document, 'pointercancel', cancellation => {
			if (cancellation.pointerId === event.pointerId) finish();
		}, true));
		listeners.add(addDisposableListener(document, 'pointerup', release => {
			if (release.pointerId !== event.pointerId) return;
			if (!isElement(release.target) || !control.contains(release.target) || !document.defaultView) {
				finish();
				return;
			}
			// Actions may consume click propagation. The task boundary still lets
			// their native click finish before releasing the activation in that case.
			listeners.add(disposableWindowTimeout(document.defaultView, finish, 0));
		}, true));
		if (document.defaultView) listeners.add(addDisposableListener(document.defaultView, 'blur', finish));
	}

	protected createActionViewItem(action: IAction, options: ActionViewItemOptions): ActionViewItem {
		return createActionViewItem(action, options);
	}

	protected containsFocus(target: Node): boolean { return this.domNode.contains(target); }

	protected cancel(): void { this.didCancel.fire(); }

	isFocused(index?: number): boolean {
		const active = getActiveElement(this.domNode.ownerDocument);
		return index === undefined ? this.domNode.contains(active) : this.entries[index]?.container.contains(active) === true;
	}

	async run(action: IAction, context?: unknown): Promise<void> {
		await this.actionRunner.run(action, context);
	}

	private createEntry(action: IAction, container: HTMLElement): ActionBarEntry {
		const store = new DisposableStore();
		container.draggable = false;
		container.classList.remove(DndCssClasses.Draggable);
		const item = store.add(
			this.actionViewItemProvider?.(action, this.actionViewItemOptions) ??
			this.createActionViewItem(action, this.actionViewItemOptions),
		);
		const visibility = item.onDidChangeDropdownVisibility;
		if (visibility) {
			store.add(visibility(visible => this.dropdownVisibilityChanged(item, visible)));
			store.add(toDisposable(() => this.dropdownVisibilityChanged(item, false)));
		}
		item.actionRunner = this.actionRunner;
		item.setActionContext(this.context);
		item.setHoverGroupId(this.actionViewItemOptions.hoverGroupId);
		item.render(container);
		const entry = { action, container, item, store };
		if (item.onDidChangeEnabled) store.add(item.onDidChangeEnabled(() => this.refreshTabStop(item)));
		if (action.onDidChange) {
			store.add(action.onDidChange(event => {
				if (event && event.enabled === undefined) { return; }
				this.refreshTabStop(item.onDidChangeEnabled ? item : undefined);
			}));
		}
		if (item.draggable) {
			container.draggable = true;
			container.classList.add(DndCssClasses.Draggable);
			store.add(addDisposableListener(container, 'dragstart', (event: DragEvent) => {
				event.dataTransfer?.setData(DataTransfers.TEXT, action.label);
			}));
		}
		if (this.dragAndDrop) {
			store.add(new DragAndDropObserver(container, {
				onDragEnter: (event) => this.onEntryDragEnter(entry, event),
				onDragOver: (event, duration) => this.onEntryDragOver(entry, event, duration),
				// The bar clears feedback when the drag leaves the whole collection.
				// An old item's dragleave can arrive after the next item's dragenter.
				onDrop: (event) => this.onEntryDrop(entry, event),
			}));
		}
		return entry;
	}

	private onDragStart(event: DragEvent): void {
		const entry = this.entryFromEvent(event);
		if (!entry?.item.draggable) return;
		this.dragging = true;
		this.draggingEntry = entry;
		entry.container.classList.add(DndCssClasses.Dragging);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
		this.dragAndDrop?.onDragStart(entry.action, event);
	}

	private onDragOver(event: DragEvent, duration = 0): void {
		const { entry, position } = this.dropTargetFromEvent(event);
		if (!this.dragAndDrop?.canDrop(event, entry?.action, position)) {
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
			this.clearDropTarget();
			return;
		}
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		// Keep the insertion position visible even when dropping would retain the order.
		// Suppressing that feedback leaves a dead zone beside the dragged item.
		this.updateDropTarget(entry?.container, position);
		// Whitespace has an insertion neighbor, but no item is being hovered.
		this.dragAndDrop.onDragOver?.(undefined, position, event, duration);
	}

	private onDrop(event: DragEvent): void {
		const { entry, position } = this.dropTargetFromEvent(event);
		if (!this.dragAndDrop?.canDrop(event, entry?.action, position)) {
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
			this.endDrag();
			return;
		}
		this.clearDropTarget();
		this.dragAndDrop.onDrop(entry?.action, position, event);
		this.endDrag();
	}

	private onEntryDragEnter(entry: ActionBarEntry, event: DragEvent): void {
		const position = this.dropPositionForEntry(entry, event);
		if (!position || !this.dragAndDrop?.canDrop(event, entry.action, position)) {
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
			this.clearDropTarget();
			return;
		}
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		this.updateDropTarget(entry.container, position);
		this.dragAndDrop.onDragEnter?.(entry.action, position, event);
	}

	private onEntryDragOver(entry: ActionBarEntry, event: DragEvent, duration: number): void {
		const position = this.dropPositionForEntry(entry, event);
		if (!position || !this.dragAndDrop?.canDrop(event, entry.action, position)) {
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
			this.clearDropTarget();
			return;
		}
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		this.updateDropTarget(entry.container, position);
		this.dragAndDrop.onDragOver?.(entry.action, position, event, duration);
	}

	private onEntryDrop(entry: ActionBarEntry, event: DragEvent): void {
		const position = this.dropPositionForEntry(entry, event);
		if (!position || !this.dragAndDrop?.canDrop(event, entry.action, position)) {
			if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
			this.endDrag();
			return;
		}
		this.clearDropTarget();
		this.dragAndDrop.onDrop(entry.action, position, event);
		this.endDrag();
	}

	private endDrag(): void {
		const wasDragging = this.dragging;
		this.dragging = false;
		this.draggingEntry?.container.classList.remove(DndCssClasses.Dragging);
		this.draggingEntry = undefined;
		this.clearDropTarget();
		if (wasDragging) this.dragAndDrop?.onDragEnd();
	}

	/** Use the same item boundaries and whitespace anchors for pointer and native insertions. */
	getDropLocation(event: Pick<MouseEvent, 'target' | 'clientX' | 'clientY'>): { action?: IAction; position: ActionBarDropPosition; } | undefined {
		const hit = this.entryFromEvent(event);
		if (hit) {
			const position = this.dropPositionForEntry(hit, event);
			return position && { action: hit.action, position };
		}
		const { entry, position } = this.dropTargetFromEvent(event);
		return { action: entry?.action, position };
	}

	showDropLocation(action: IAction | undefined, position: ActionBarDropPosition): void {
		this.updateDropTarget(this.entries.find(entry => entry.action === action)?.container, position);
	}

	private entryFromEvent(event: Pick<MouseEvent, 'target'>): ActionBarEntry | undefined {
		const target = event.target as Element | null;
		let container = target?.closest<HTMLElement>('.ash-action-view-item');
		while (container && this.domNode.contains(container)) {
			const entry = this.entries.find((candidate) => candidate.container === container);
			if (entry) return entry;
			container = container.parentElement?.closest<HTMLElement>('.ash-action-view-item') ?? null;
		}
		return undefined;
	}

	private dropTargetFromEvent(event: Pick<MouseEvent, 'clientX' | 'clientY'>): { entry: ActionBarEntry | undefined; position: ActionBarDropPosition; } {
		const coordinate = this.orientation === 'horizontal' ? event.clientX : event.clientY;
		let lastLaidOutEntry: ActionBarEntry | undefined;
		const isDropTarget = this.dragAndDrop?.isDropTarget;
		for (const entry of this.entries) {
			if (isDropTarget?.(entry.action) === false) continue;
			const rect = entry.container.getBoundingClientRect();
			const start = this.orientation === 'horizontal' ? rect.left : rect.top;
			const extent = this.orientation === 'horizontal' ? rect.width : rect.height;
			if (extent <= 0) continue;
			lastLaidOutEntry = entry;
			if (coordinate < start + extent / 2) return { entry, position: 'before' };
		}
		return { entry: lastLaidOutEntry, position: 'after' };
	}

	private dropPositionForEntry(entry: ActionBarEntry, event: Pick<MouseEvent, 'clientX' | 'clientY'>): ActionBarDropPosition | undefined {
		if (this.dragAndDrop?.isDropTarget?.(entry.action) === false) return undefined;
		const rect = entry.container.getBoundingClientRect();
		const offset = this.orientation === 'horizontal' ? event.clientX - rect.left : event.clientY - rect.top;
		const extent = this.orientation === 'horizontal' ? rect.width : rect.height;
		return offset <= extent / 2 ? 'before' : 'after';
	}

	private updateDropTarget(target: HTMLElement | undefined, position: ActionBarDropPosition): void {
		if (this.dropTarget === target && this.dropPosition === position) return;
		this.clearDropTarget();
		if (!target) return;
		this.dropTarget = target;
		this.dropPosition = position;
		target.classList.add(position === 'before' ? DndCssClasses.DropBefore : DndCssClasses.DropAfter);
	}

	clearDropTarget(): void {
		if (!this.dropTarget || !this.dropPosition) return;
		this.dropTarget.classList.remove(this.dropPosition === 'before' ? DndCssClasses.DropBefore : DndCssClasses.DropAfter);
		this.dropTarget = undefined;
		this.dropPosition = undefined;
	}

	private onDragLeave(): void {
		this.clearDropTarget();
		this.dragAndDrop?.onDragLeave?.();
	}

	private hasMatchingStructure(actions: readonly IAction[]): boolean {
		return actions.length === this.entries.length && actions.every(
			(action, index) => action.id === this.entries[index]?.action.id,
		);
	}

	private replaceEntry(entry: ActionBarEntry, action: IAction): void {
		if (this.pendingTrigger?.item === entry.item) this.pendingTrigger = undefined;
		if (this.draggingEntry === entry) this.endDrag();
		if (this.dropTarget === entry.container) this.clearDropTarget();
		const activeElement = getActiveElement(entry.container.ownerDocument);
		const hadFocus = entry.container.contains(activeElement);
		const focusedControl = [...entry.container.querySelectorAll('button, [tabindex]')].indexOf(activeElement!);
		entry.store.dispose();
		entry.container.replaceChildren();
		entry.container.classList.toggle('icon', action.icon !== undefined);
		entry.action = action;
		const replacement = this.createEntry(action, entry.container);
		entry.item = replacement.item;
		entry.store = replacement.store;
		entry.tabbable = undefined;
		if (hadFocus && this.isFocusable(entry)) this.focusEntry(entry, focusedControl);
	}

	private focusEntry(entry: ActionBarEntry, controlIndex: number): void {
		// Split actions contain two controls; returning to their dropdown must not
		// silently move keyboard focus to the primary action after a refresh.
		const control = entry.container.querySelectorAll<HTMLElement>('button, [tabindex]')[controlIndex];
		if (control && !control.matches(':disabled') && control.getAttribute('aria-disabled') !== 'true') control.focus();
		else entry.item.focus();
	}

	private navigationDirection(
		key: string,
	): 'first' | 'last' | 'next' | 'previous' | undefined {
		if (key === 'Home') return 'first';
		if (key === 'End') return 'last';
		if (this.orientation === 'horizontal') {
			if (key === 'ArrowRight') return 'next';
			if (key === 'ArrowLeft') return 'previous';
			return undefined;
		}
		if (key === 'ArrowDown') return 'next';
		if (key === 'ArrowUp') return 'previous';
		return undefined;
	}
}

/** Remove leading, trailing and repeated separators without changing the source actions. */
export function prepareActions(actions: readonly IAction[]): IAction[] {
	const result: IAction[] = [];
	for (const action of actions) {
		if (action.id === Separator.ID && (!result.length || result.at(-1)?.id === Separator.ID)) continue;
		result.push(action);
	}
	if (result.at(-1)?.id === Separator.ID) result.pop();
	return result;
}
