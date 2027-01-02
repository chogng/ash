import './tablist.css';
import { localize } from '../../../../nls.js';
import type { IContextMenuProvider } from '../../contextmenu.js';
import { addDisposableListener, getActiveElement, h, isElement } from '../../dom.js';
import { observeResize } from '../../observer.js';
import { AnimationFrameScheduler } from '../../scheduler.js';
import type { Icon } from '../../../common/icon.js';
import type { IAction } from '../../../common/actions.js';
import { arraysEqual } from '../../../common/arrays.js';
import { getWindowIcon } from '../lxicons/lxicon.js';
import { Lxicon } from '../../../common/lxicons.js';
import type { URI } from '../../../common/uri.js';
import { Disposable, type DisposableStore, toDisposable, type IDisposable } from '../../../common/lifecycle.js';
import { ActionBar, type ActionBarDragAndDrop, type ActionBarDropPosition, type ActionBarOrientation } from '../actionbar/actionbar.js';
import type { DropdownIndicatorOptions } from '../dropdown/dropdown.js';
import { getTabOverflow, OverflowAction, OverflowActionViewItem } from '../actionbar/overflow.js';
import { AnchorAlignment } from '../contextview/contextview.js';
import { setDragging } from '../dnd/dnd.js';
import type { PointerDragAndDrop, PointerDragEvent } from '../dnd/pointerDnd.js';
import { MenuActionViewItem } from '../menu/menu.js';
import { ScrollableElement } from '../scrollbar/scrollableElement.js';
import { TabAction, TabActionViewItem } from './tabActionViewItem.js';

export { TAB_CLOSE_ACTION_ID } from './tabActionViewItem.js';

/** Accessible actions rendered after one Tab's label content. */
export interface TabListActions {
	readonly ariaLabel: string;
	readonly items: readonly IAction[];
}

/** One selectable content identity rendered by a TabList. */
export interface TabListItem<T> {
	readonly id: string;
	readonly value: T;
	readonly label: string;
	readonly description?: string;
	readonly ariaLabel?: string;
	readonly ariaDescription?: string;
	readonly tooltip?: string;
	/** Host-provided caption for the default close button. */
	readonly closeActionTooltip?: string;
	readonly closeActionKeybinding?: IAction['keybinding'];
	readonly icon?: Icon;
	/** Creates a custom label once per item identity; the caller updates it and the view owns its lifetime. */
	readonly renderLabel?: (container: HTMLElement) => IDisposable;
	readonly state?: string;
	/** Presents transient preview content without changing tab selection semantics. */
	readonly preview?: boolean;
	readonly tabId: string;
	readonly panelId?: string;
	readonly actions?: TabListActions;
	/** Replaces the close button. A compact indicator opens the action's menu. Delete still invokes onClose. */
	readonly primaryAction?: IAction & DropdownIndicatorOptions;
}

/** Visual treatments; tab sizing and action layout are independent of presentation. */
export type TabListPresentation = 'flush' | 'inset' | 'navigation' | 'underline';
/** Fit preserves labels; shrink shares available space; fixed shares bounded equal widths. */
export type TabListSizing = { readonly mode: 'fit' | 'shrink'; } | { readonly mode: 'fixed'; readonly minWidth: number; readonly maxWidth: number; };
export type TabListDropPosition = ActionBarDropPosition;

/** Drag callbacks for a tab list; the caller owns payload and mutation semantics. */
export interface TabListDragAndDrop<T> {
	readonly canDrop: (event: DragEvent | PointerDragEvent, target: T | undefined, position: TabListDropPosition) => boolean;
	/** Only a native source receives a transfer to populate. */
	readonly onDragStart: (value: T, event?: DragEvent) => void;
	readonly onDragEnter?: (target: T | undefined, position: TabListDropPosition, event: DragEvent) => void;
	/** The tab under the pointer, or undefined over strip whitespace. */
	readonly onDragOver?: (target: T | undefined, position: TabListDropPosition, event: DragEvent | PointerDragEvent, duration: number) => void;
	readonly onDragLeave?: () => void;
	readonly onDrop: (target: T | undefined, position: TabListDropPosition, event: DragEvent | PointerDragEvent) => void;
	readonly onDragEnd: () => void;
}

interface TabOverflowOptions<T> {
	readonly provider: IContextMenuProvider;
	/** Hosts that can grow while the visible tabs still fit at their natural widths. */
	readonly resizeTargets?: readonly HTMLElement[];
	readonly getIcon?: (value: T) => Icon | URI | undefined;
}

/** Construction inputs for a manually activated TabList. */
export interface TabListOptions<T> {
	readonly ariaLabel: string;
	readonly presentation?: TabListPresentation;
	/** Mount a control once per tab. Return a callback to refresh it from the retained action. */
	readonly renderTab?: (container: HTMLElement, button: HTMLButtonElement, action: IAction, store: DisposableStore) => () => void;
	/** Keep the focused or selected tab in view when the strip changes size. */
	readonly revealOnResize?: boolean;
	/** Show excess horizontal tabs in a menu while retaining the active tab in the row. */
	readonly overflowMenu?: TabOverflowOptions<T>;
	readonly orientation?: ActionBarOrientation;
	readonly onActivate: (value: T) => void;
	/** Returns true when a modifier selection consumed the activation. */
	readonly onSelect?: (value: T, event: MouseEvent | KeyboardEvent) => boolean;
	readonly onClose?: (value: T) => void;
	readonly closeActionIcon?: Icon;
	/** Enables dragging. The default source uses the browser's native transfer. */
	readonly draggable?: boolean;
	/** Use live gestures for local tabs while continuing to accept native drops. */
	readonly pointerDragAndDrop?: PointerDragAndDrop;
	readonly getDragCount?: () => number;
	readonly dragAndDrop?: TabListDragAndDrop<T>;
}

/**
 * Domain-neutral tab semantics built on the shared roving-focus engine.
 *
 * Arrow keys move focus without changing selection. Callers own content
 * activation and panel lifetimes, then provide the resulting selected ID.
 */
export class TabList<T> extends Disposable {
	readonly element: HTMLDivElement;
	readonly scrollable?: ScrollableElement;
	private readonly actionBar: ActionBar;
	private readonly overflowAction?: OverflowAction;
	private hiddenTabs: readonly TabActionViewItem<T>[] = [];
	private readonly actions = new Map<string, TabAction<T>>();
	private readonly views = new Map<string, TabActionViewItem<T>>();
	private readonly activate: (value: T) => void;
	private readonly select: ((value: T, event: MouseEvent | KeyboardEvent) => boolean) | undefined;
	private presentation: TabListPresentation;
	private readonly layoutScheduler: AnimationFrameScheduler;
	private selectedView: TabActionViewItem<T> | undefined;

	constructor(container: HTMLElement, options: TabListOptions<T>) {
		super();
		this._register(toDisposable(() => {
			this.actions.clear();
			this.views.clear();
			this.selectedView = undefined;
			this.hiddenTabs = [];
		}));
		this.activate = options.onActivate;
		this.select = options.onSelect;
		const onClose = options.onClose;
		const closeActionIcon = options.closeActionIcon;
		const presentation = options.presentation ?? 'flush';
		this.presentation = presentation;
		const orientation = options.orientation ?? 'horizontal';
		const dragAndDrop = options.dragAndDrop;
		const actionBarDragAndDrop: ActionBarDragAndDrop | undefined = dragAndDrop
			? {
				isDropTarget: action => action instanceof TabAction,
				canDrop: (event, action, position) => dragAndDrop.canDrop(event, action instanceof TabAction ? action.tab.value : undefined, position),
				onDragStart: (action, event) => {
					if (action instanceof TabAction) dragAndDrop.onDragStart(action.tab.value, event);
				},
				onDragEnter: (action, position, event) => {
					dragAndDrop.onDragEnter?.(action instanceof TabAction ? action.tab.value : undefined, position, event);
				},
				onDragOver: (action, position, event, duration) => {
					dragAndDrop.onDragOver?.(action instanceof TabAction ? action.tab.value : undefined, position, event, duration);
				},
				onDragLeave: () => dragAndDrop.onDragLeave?.(),
				onDrop: (action, position, event) => {
					dragAndDrop.onDrop(action instanceof TabAction ? action.tab.value : undefined, position, event);
				},
				onDragEnd: () => dragAndDrop.onDragEnd(),
			}
			: undefined;
		const overflowMenu = orientation === 'horizontal' ? options.overflowMenu : undefined;
		if (overflowMenu) {
			this.element = h(container.ownerDocument, 'div', { className: 'ash-tab-list-menu' });
			container.append(this.element);
			this._register(toDisposable(() => this.element.remove()));
		} else {
			this.scrollable = this._register(new ScrollableElement(container, { direction: orientation, tabIndex: -1 }));
			this.element = this.scrollable.element;
			this.scrollable.contentElement.classList.add('ash-tab-list-scroll-content');
		}
		this.element.classList.add('ash-tab-list', `ash-tab-list-${presentation}`);
		this.actionBar = this._register(new ActionBar(this.scrollable?.contentElement ?? this.element, {
			ariaLabel: options.ariaLabel,
			ariaRole: 'tablist',
			orientation,
			dragAndDrop: actionBarDragAndDrop,
			actionViewItemProvider: (action) => {
				if (overflowMenu && action instanceof OverflowAction) return this.createOverflowViewItem(action, overflowMenu);
				if (!(action instanceof TabAction)) {
					throw new TypeError(`Unsupported TabList action: ${action.id}`);
				}
				const view = new TabActionViewItem<T>(action, onClose, closeActionIcon, options.draggable === true && !options.pointerDragAndDrop, options.renderTab);
				this.views.set(action.id, view);
				return view;
			},
		}));
		this.actionBar.domNode.classList.add('ash-tab-list-bar');
		if (options.pointerDragAndDrop && dragAndDrop) {
			this.registerPointerDrag(options.pointerDragAndDrop, dragAndDrop, options);
		} else if (options.draggable) {
			this._register(addDisposableListener(this.actionBar.domNode, 'dragstart', event => {
				const action = isElement(event.target) ? this.actionBar.getAction(event.target) : undefined;
				if (!(action instanceof TabAction) || event.defaultPrevented) return;
				const tab = this.views.get(action.id);
				if (tab) event.dataTransfer?.setDragImage(tab.domNode, 0, 0);
			}));
		}
		if (this.select) this.actionBar.domNode.setAttribute('aria-multiselectable', 'true');
		const ownerWindow = container.ownerDocument.defaultView!;
		if (overflowMenu) {
			const overflow = this._register(new OverflowAction('ash.tabList.overflow', localize('tabList.moreTabs', 'More Tabs'), getWindowIcon(container.ownerDocument, Lxicon.chevronDown, Lxicon.chevronDownLarge)));
			this.overflowAction = overflow;
			this.layoutScheduler = this._register(new AnimationFrameScheduler(ownerWindow, () => this.layoutOverflow(overflow)));
			this._register(observeResize([container, ...overflowMenu.resizeTargets ?? []], () => this.layoutScheduler.schedule()));
			this._register(this.actionBar.onDidApplyPendingActions(() => this.layoutScheduler.schedule()));
			return;
		}

		const scrollable = this.scrollable!;
		this.layoutScheduler = this._register(new AnimationFrameScheduler(ownerWindow, () => {
			// Refreshes must keep a manually focused tab visible even when it is not selected.
			const focusedTab = getActiveElement(this.element.ownerDocument)?.closest<HTMLElement>('.ash-tab');
			const revealTab = focusedTab && this.actionBar.domNode.contains(focusedTab) ? focusedTab : this.selectedTabElement;
			if (revealTab?.isConnected) {
				scrollable.reveal(revealTab);
			} else {
				scrollable.layout();
			}
		}));
		if (options.revealOnResize) {
			this._register(observeResize(scrollable.scrollableElement, () => this.layoutScheduler.schedule()));
		}
		// Keyboard focus may move without changing the selected tab. Reveal the
		// focused item through the shared scrollbar so both states stay accessible.
		let pointerActivation = false;
		this._register(addDisposableListener(this.actionBar.domNode, 'pointerdown', () => { pointerActivation = true; }, true));
		this._register(addDisposableListener(this.actionBar.domNode.ownerDocument, 'pointerup', () => { pointerActivation = false; }));
		this._register(addDisposableListener(this.actionBar.domNode.ownerDocument, 'pointercancel', () => { pointerActivation = false; }));
		this._register(addDisposableListener(this.actionBar.domNode, 'focusin', event => {
			const target = event.target as HTMLElement;
			// Moving the pressed tab before pointerup prevents its click from completing.
			if (pointerActivation || target.getAttribute('role') !== 'tab') return;
			const tab = target.closest<HTMLElement>('.ash-tab');
			if (tab) {
				this.layoutScheduler.cancel();
				scrollable.reveal(tab);
			}
		}));
	}

	private registerPointerDrag(controller: PointerDragAndDrop, dnd: TabListDragAndDrop<T>, options: TabListOptions<T>): void {
		const bar = this.actionBar;
		if (options.draggable) {
			this.element.classList.add('ash-tab-list-pointer-dnd');
			this._register(controller.registerSource(bar.domNode, down => {
				const action = isElement(down.target) ? bar.getAction(down.target) : undefined;
				const view = action instanceof TabAction ? this.views.get(action.id) : undefined;
				if (!view || !isElement(down.target) || !(view.tab.contains(down.target) || view.domNode === down.target)) return undefined;
				return {
					handle: view.tab,
					onDragStart: () => {
						const { label, value } = view.tabAction.tab;
						dnd.onDragStart(value);
						setDragging(view.domNode, true);
						return { tab: label, count: options.getDragCount?.() };
					},
					onDragEnd: () => {
						setDragging(view.domNode, false);
						dnd.onDragEnd();
					},
				};
			}));
		}
		this._register(controller.registerTarget(this.element, {
			onDragOver: event => {
				const location = bar.getDropLocation(event);
				if (!location) return false;
				const { action, position } = location;
				const value = action instanceof TabAction ? action.tab.value : undefined;
				if (!dnd.canDrop(event, value, position)) return false;
				bar.showDropLocation(action, position);
				dnd.onDragOver?.(value, position, event, 0);
				return true;
			},
			onDragLeave: () => { bar.clearDropTarget(); dnd.onDragLeave?.(); },
			onDrop: event => {
				const location = bar.getDropLocation(event);
				if (location) dnd.onDrop(location.action instanceof TabAction ? location.action.tab.value : undefined, location.position, event);
			},
		}));
	}

	/** Resolve the current tab even when its label or inline actions handled the event. */
	getTabFromTarget(target: EventTarget | null): { value: T; element: HTMLElement; button: HTMLButtonElement; } | undefined {
		if (!isElement(target)) return undefined;
		const action = this.actionBar.getAction(target);
		const view = action instanceof TabAction ? this.views.get(action.id) : undefined;
		return view && { value: view.tabAction.tab.value, element: view.domNode, button: view.tab };
	}

	get selectedTabElement(): HTMLElement | undefined {
		return this.selectedView?.domNode;
	}

	focusSelected(): void {
		this.selectedView?.tab.focus({ preventScroll: true });
	}

	setAriaLabel(label: string): void {
		this.actionBar.setAriaLabel(label);
	}

	setPresentation(presentation: TabListPresentation): void {
		if (this.presentation === presentation) return;
		this.element.classList.remove(`ash-tab-list-${this.presentation}`);
		this.presentation = presentation;
		this.element.classList.add(`ash-tab-list-${presentation}`);
	}

	setSizing(sizing: TabListSizing): void {
		if (!this.scrollable) this.layoutScheduler.schedule();
		for (const mode of ['fit', 'shrink', 'fixed']) {
			this.element.classList.toggle(`ash-tab-list-sizing-${mode}`, sizing.mode === mode);
		}
		if (sizing.mode === 'fixed') {
			this.element.style.setProperty('--ash-tab-list-fixed-min-width', `${sizing.minWidth}px`);
			this.element.style.setProperty('--ash-tab-list-fixed-max-width', `${sizing.maxWidth}px`);
		} else {
			this.element.style.removeProperty('--ash-tab-list-fixed-min-width');
			this.element.style.removeProperty('--ash-tab-list-fixed-max-width');
		}
	}

	/** State indicators have a reserved slot and do not change tab order or size. */
	updateTabState(id: string, value: T, state: string | undefined, ariaLabel: string): void {
		const action = this.actions.get(id);
		if (!action || (action.tab.value === value && action.tab.state === state && action.tab.ariaLabel === ariaLabel)) return;
		this.updateTabPresentation(id, { value, state, ariaLabel });
	}

	/** Refresh fixed-size indicators and action slots without changing order, selection or focus. */
	protected updateTabPresentation(id: string, changes: Partial<Pick<TabListItem<T>, 'value' | 'state' | 'ariaLabel' | 'ariaDescription' | 'icon' | 'actions'>>): void {
		const action = this.actions.get(id);
		if (!action) return;
		action.tab = { ...action.tab, ...changes };
		this.views.get(id)!.update();
	}

	setTabs(
		tabs: readonly TabListItem<T>[],
		selectedId: string | undefined,
		selectedIds?: ReadonlySet<string>,
		afterRender?: () => void,
	): void {
		const ids = new Set<string>();
		const tabIds = new Set<string>();
		for (const tab of tabs) {
			if (ids.has(tab.id)) {
				throw new TypeError(`Duplicate TabList item ID: ${tab.id}`);
			}
			if (tabIds.has(tab.tabId)) {
				throw new TypeError(`Duplicate TabList DOM ID: ${tab.tabId}`);
			}
			ids.add(tab.id);
			tabIds.add(tab.tabId);
		}
		if (selectedId !== undefined && !ids.has(selectedId)) {
			throw new RangeError(`Selected TabList item is not available: ${selectedId}`);
		}
		// ActionBar can defer a structural update through pointer release or menu
		// dismissal. Update the view map and tab stop with that same snapshot.
		const apply = () => {
			this.applyTabs(tabs, selectedId, selectedIds, ids);
			afterRender?.();
		};
		// Hovering during a drag still previews the selected tab immediately.
		if (ids.size === this.views.size && tabs.every(tab => this.views.has(tab.id))) apply();
		else this.actionBar.runWhenIdle(apply);
	}

	private applyTabs(tabs: readonly TabListItem<T>[], selectedId: string | undefined, selectedIds: ReadonlySet<string> | undefined, ids: ReadonlySet<string>): void {
		const document = this.element.ownerDocument;
		const hadFocus = this.actionBar.domNode.contains(getActiveElement(document));
		const actions: IAction[] = tabs.map(tab => {
			let action = this.actions.get(tab.id);
			const checked = tab.id === selectedId;
			const selected = selectedIds?.has(tab.id) ?? checked;
			if (action) {
				action.tab = tab;
				action.checked = checked;
				action.selected = selected;
				this.views.get(tab.id)!.update();
			} else {
				action = new TabAction(tab, checked, selected, this.activate, this.select);
				this.actions.set(tab.id, action);
			}
			return action;
		});
		// TabAction identities are retained and always enabled; reconcile the DOM only when order or membership changes.
		if (this.overflowAction && actions.length && this.actionBar.getAction(this.actionBar.length() - 1) === this.overflowAction) {
			actions.push(this.overflowAction);
		}
		this.actionBar.updateActions(actions);
		for (const id of this.actions.keys()) {
			if (!ids.has(id)) {
				this.actions.delete(id);
				this.views.delete(id);
			}
		}
		const activeElement = getActiveElement(document);
		if (!this.actionBar.domNode.contains(activeElement)) {
			if (selectedId !== undefined) {
				this.actionBar.setTabStop(selectedId);
			}
			// Removing a focused tab leaves focus on the body. Respect any explicit focus transfer by the host.
			if (hadFocus && activeElement === document.body) {
				this.actionBar.focus();
			}
		}
		this.selectedView = selectedId === undefined ? undefined : this.views.get(selectedId);
		this.layoutScheduler.schedule();
	}

	private createOverflowViewItem(overflow: OverflowAction, options: TabOverflowOptions<T>): OverflowActionViewItem {
		return new OverflowActionViewItem(overflow, {
			showContextMenu: delegate => options.provider.showContextMenu({
				...delegate,
				ariaLabel: overflow.label,
				anchorAlignment: AnchorAlignment.Right,
				// The system menu cannot render independent buttons beside each tab.
				getMenuClassName: () => 'ash-menu-show-inline-actions',
				gap: 6,
				getActionViewItem: (action, itemOptions) => {
					const view = this.views.get(action.id);
					if (!view) return undefined;
					const { tab } = view.tabAction;
					const primary = view.primaryAction;
					return new MenuActionViewItem(action, {
						...itemOptions,
						enableMnemonics: false,
						getIcon: () => options.getIcon?.(tab.value) ?? tab.icon,
						inlineActions: primary ? [primary] : undefined,
					});
				},
			}),
		}, () => this.getOverflowActions());
	}

	private getOverflowActions(): IAction[] {
		return this.hiddenTabs.map(({ tabAction: action }) => ({
			id: action.id,
			label: action.label,
			labelDescription: action.tab.description,
			tooltip: action.tooltip,
			enabled: true,
			run: () => action.run(),
		}));
	}

	private layoutOverflow(overflow: OverflowAction): void {
		if (this.actionBar.hasPendingActions) return;
		const bar = this.actionBar.domNode;
		const tabs = this.actionBar.viewItems.filter((view): view is TabActionViewItem<T> => view instanceof TabActionViewItem);
		if (!tabs.length) {
			this.hiddenTabs = [];
			return;
		}
		const focused = getActiveElement(bar.ownerDocument);
		const active = tabs.find(view => view.tabAction.checked) ?? tabs[0]!;
		// Restore the full row before measuring. A content-sized host can grow
		// when tabs return from the menu, even if its visible tabs haven't changed.
		for (const view of tabs) {
			if (view.domNode.hidden) view.domNode.hidden = false;
		}
		const width = this.element.getBoundingClientRect().width;
		if (!width) {
			for (const view of this.hiddenTabs) view.domNode.hidden = true;
			this.actionBar.hideDropdown();
			return;
		}
		const style = bar.ownerDocument.defaultView!.getComputedStyle(bar);
		const { hidden } = getTabOverflow(tabs, {
			active,
			sizeOf: view => view.domNode.getBoundingClientRect().width,
			available: width - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0),
			gap: parseFloat(style.columnGap) || 0,
			overflowSize: active.domNode.getBoundingClientRect().height,
			shrinkActive: true,
		});
		if (!arraysEqual(hidden, this.hiddenTabs)) {
			this.actionBar.hideDropdown();
			this.hiddenTabs = hidden;
		}
		const returnFocus = hidden.some(view => view.domNode.contains(focused));
		for (const view of hidden) view.domNode.hidden = true;
		const last = this.actionBar.length() - 1;
		const hasOverflow = this.actionBar.getAction(last) === overflow;
		if (hidden.length && !hasOverflow) {
			this.actionBar.push(overflow);
		} else if (!hidden.length && hasOverflow) {
			// pull() restores focus directly to the preferred tab when the trigger disappears.
			if (this.actionBar.isFocused(last)) this.actionBar.setTabStop(active.action.id);
			this.actionBar.pull(last);
		}
		if (returnFocus || !bar.contains(focused)) this.actionBar.setTabStop(active.action.id);
		if (returnFocus) this.actionBar.focus();
	}
}
