import { getNotificationsPosition, NotificationsPosition, type NotificationsModel, type NotificationItem } from '../../../common/notifications.js';
import { addDisposableListener, getActiveElement, isEditableElement } from '../../../../base/browser/dom.js';
import type { IActionRunner } from '../../../../base/common/actions.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, NotificationPriority, NotificationsFilter, Severity } from '../../../../platform/notification/common/notification.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';

import { NotificationsList } from './notificationsList.js';
import { PendingNotificationToasts } from './pendingNotificationToasts.js';

const DEFAULT_MAX_VISIBLE = 3;
const STACKED_MAX_VISIBLE = 5;
const STACKED_VISIBLE_DECK_LAYERS = 4;
const STACKED_PEEK_PX = 10;
const STACKED_GAP_PX = 8;

function setCssProperty(element: HTMLElement, name: string, value: string): void {
	if (element.style.getPropertyValue(name) !== value) {
		element.style.setProperty(name, value);
	}
}

function isFocusVisibleTarget(target: EventTarget | null, host: HTMLElement): boolean {
	const ElementCtor = host.ownerDocument.defaultView?.Element;
	if (!ElementCtor || !(target instanceof ElementCtor)) return false;
	try {
		return target.matches(':focus-visible');
	} catch {
		return true;
	}
}

/** Transient presentation of notification history. Explicit removal clears the shared record. */
export class NotificationsToasts extends Disposable {
	private readonly element: HTMLDivElement;
	private readonly visible = new Set<number>();
	private readonly list: NotificationsList;
	private readonly pending: PendingNotificationToasts<number>;
	private readonly toastLifetimes = this._register(new DisposableMap<number, DisposableStore>());
	private readonly stackResources = this._register(new DisposableStore());
	private readonly stackDocumentHover = this._register(new MutableDisposable());
	private readonly stackLayoutFrame = this._register(new MutableDisposable());
	private readonly observedStackNodes = new Set<HTMLElement>();
	private stackResizeObserver: ResizeObserver | undefined;
	private stacked = false;
	private position = NotificationsPosition.BOTTOM_RIGHT;
	private topOffset = 0;
	private stackHovered = false;
	private stackFocused = false;
	private stackContextMenuOpen = false;
	private stackHeld = false;
	private hidden = false;
	private previousFocus: WeakRef<HTMLElement> | undefined;
	private readonly visibilityChanges = this._register(new Emitter<boolean>());
	readonly onDidChangeVisibility = this.visibilityChanges.event;
	private wasVisible = false;
	get isVisible(): boolean { return !this.hidden && this.visible.size > 0; }
	private get maxVisible(): number { return this.stacked ? STACKED_MAX_VISIBLE : DEFAULT_MAX_VISIBLE; }

	constructor(private readonly container: HTMLElement, private readonly model: NotificationsModel, actionRunner: IActionRunner, @IInstantiationService instantiationService: IInstantiationService, @INotificationService private readonly notificationService: INotificationService, @IHostService private readonly hostService: IHostService, @IConfigurationService private readonly configurationService: IConfigurationService) {
		super();
		const document = container.ownerDocument;
		this.list = this._register(instantiationService.createInstance(NotificationsList, container, 'toast', actionRunner));
		this.element = this.list.domNode;
		this.pending = this._register(new PendingNotificationToasts<number>(
			id => !this.hidden && model.getNotifications().some(current => current.id === id && !this.isFiltered(current) && !this.coversActiveInput(current)),
			callback => {
				const window = this.element.ownerDocument.defaultView!;
				const frame = window.requestAnimationFrame(callback);
				return toDisposable(() => window.cancelAnimationFrame(frame));
			},
		));
		this._register(model.onDidAdd(item => {
			if (this.hidden || item.priority === NotificationPriority.SILENT) return;
			this.pending.add(item.id, (id, resources) => {
				try {
					this.visible.add(id);
					while (this.visible.size > this.maxVisible) this.visible.delete(this.visible.values().next().value!);
					this.render();
				} finally { resources.dispose(); }
			});
		}));
		this._register(model.onDidRemove(item => { this.pending.remove(item.id); this.visible.delete(item.id); this.render(); }));
		this._register(notificationService.onDidChangeFilter(() => {
			for (const item of model.getNotifications()) {
				if (this.isFiltered(item)) { this.pending.remove(item.id); this.visible.delete(item.id); }
			}
			this.render();
		}));
		this._register(addDisposableListener(this.element, 'focusin', event => {
			const HTMLElement = document.defaultView?.HTMLElement;
			const target = event.relatedTarget;
			if (HTMLElement && target instanceof HTMLElement && target !== document.body && !this.element.contains(target)) {
				this.previousFocus = new WeakRef(target);
			}
		}));
		this._register(addDisposableListener(this.element, 'keydown', event => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing || this.hidden || this.isDisposed) return;
			const target = event.target;
			const HTMLElement = document.defaultView?.HTMLElement;
			if (!HTMLElement || !(target instanceof HTMLElement) || target !== document.activeElement || !this.element.isConnected || !this.element.contains(target) || !target.closest('.ash-notification')) return;
			event.preventDefault();
			event.stopPropagation();
			const previousFocus = this.previousFocus?.deref();
			// Passive dismissal clears this presentation, leaving the model and future arrivals intact.
			this.visible.clear();
			this.pending.clear();
			this.render();
			// DOM removal can transfer ownership of focus or dispose this window's presentation.
			if (!this.hidden && !this.isDisposed && this.element.isConnected && document.activeElement === document.body && previousFocus?.isConnected && !previousFocus.closest("[hidden], [inert], [aria-hidden='true']") && !previousFocus.matches(':disabled') && previousFocus.checkVisibility?.({ checkVisibilityCSS: true })) {
				previousFocus.focus();
			}
		}));
		this._register(this.list.onDidRequestRemove(({ id, fromPrimaryAction }) => {
			if (!fromPrimaryAction && model.get(id)?.hasActiveProgress) return;
			const button = this.element.querySelector<HTMLButtonElement>(`[data-notification-close="${id}"]`);
			const buttons = [...this.element.querySelectorAll<HTMLButtonElement>('[data-notification-close]')];
			const focusedIndex = document.activeElement === button ? buttons.indexOf(button!) : -1;
			const rows = [...this.element.children] as HTMLElement[];
			const focusedRowIndex = rows.findIndex(row => row.contains(document.activeElement));
			const previousFocus = this.previousFocus?.deref();
			model.remove(id);
			// Removal listeners can open the center, move focus, or dispose this owner.
			if (focusedIndex >= 0 && !this.hidden && !this.isDisposed && this.element.isConnected && document.activeElement === document.body) {
				const remaining = this.element.querySelectorAll<HTMLButtonElement>('[data-notification-close]');
				const nextFocus = remaining[Math.min(focusedIndex, remaining.length - 1)] ?? previousFocus;
				if (nextFocus?.isConnected) nextFocus.focus();
			} else if (focusedRowIndex >= 0 && !this.hidden && !this.isDisposed && this.element.isConnected && document.activeElement === document.body) {
				const nextFocus = this.element.children[Math.min(focusedRowIndex, this.element.children.length - 1)] as HTMLElement | undefined;
				(nextFocus ?? previousFocus)?.focus();
			}
		}));
		for (const item of model.getNotifications().filter(item => item.priority !== NotificationPriority.SILENT && !this.isFiltered(item) && !this.coversActiveInput(item)).slice(-this.maxVisible)) this.visible.add(item.id);
		this.render();
	}

	setStacked(stacked: boolean): void {
		if (this.isDisposed || this.stacked === stacked) return;
		this.stacked = stacked;
		this.stackResources.clear();
		this.stackDocumentHover.clear();
		this.stackLayoutFrame.clear();
		this.observedStackNodes.clear();
		this.stackResizeObserver = undefined;
		this.stackHovered = false;
		this.stackFocused = false;
		this.stackContextMenuOpen = false;
		this.stackHeld = false;
		if (stacked) {
			const doc = this.element.ownerDocument;
			const win = doc.defaultView;
			this.stackResources.add(addDisposableListener(this.element, 'mouseenter', () => {
				this.stackHovered = true;
				this.syncStackState();
			}));
			this.stackResources.add(addDisposableListener(this.element, 'mouseleave', () => {
				this.handleStackPointerLeave();
			}));
			this.stackResources.add(addDisposableListener(this.element, 'focusin', event => {
				this.stackFocused = isFocusVisibleTarget(event.target, this.element);
				this.syncStackState();
			}));
			this.stackResources.add(addDisposableListener(this.element, 'focusout', event => {
				const target = event.relatedTarget;
				const NodeCtor = win?.Node;
				if (!NodeCtor || !(target instanceof NodeCtor) || !this.element.contains(target)) {
					this.stackFocused = false;
					this.syncStackState();
				}
			}));
			const ResizeObserverCtor = win?.ResizeObserver;
			if (ResizeObserverCtor) {
				const observer = this.stackResizeObserver = new ResizeObserverCtor(() => this.scheduleStackLayout());
				observer.observe(this.container);
				this.stackResources.add(toDisposable(() => {
					observer.disconnect();
					this.observedStackNodes.clear();
					if (this.stackResizeObserver === observer) this.stackResizeObserver = undefined;
				}));
			}
			if (win) {
				this.stackResources.add(addDisposableListener(win, 'resize', () => this.scheduleStackLayout()));
			}
			if (!this.hidden) {
				for (const item of this.model.getNotifications().filter(item => item.priority !== NotificationPriority.SILENT && !this.isFiltered(item) && !this.coversActiveInput(item)).slice(-this.maxVisible)) {
					this.visible.add(item.id);
				}
			}
		} else {
			while (this.visible.size > this.maxVisible) this.visible.delete(this.visible.values().next().value!);
		}
		this.render();
	}

	setContextMenuOpen(open: boolean): void {
		if (this.isDisposed || !this.stacked) return;
		if (open) {
			if (!this.stackHovered && !this.stackFocused && !this.hasOpenMenu()) return;
			this.stackContextMenuOpen = true;
			this.syncStackState();
		} else if (this.stackContextMenuOpen || this.element.hasAttribute('data-stack-expanded')) {
			this.stackContextMenuOpen = false;
			this.syncStackState();
		}
	}

	setHidden(hidden: boolean): void {
		if (hidden && !this.hidden) { this.visible.clear(); this.pending.clear(); }
		this.hidden = hidden;
		this.render();
	}

	setPosition(position: NotificationsPosition, top: number): void {
		this.position = position;
		this.topOffset = top + 8;
		this.container.classList.add('ash-notifications-placement');
		this.container.dataset.notificationPosition = position;
		this.container.style.setProperty('--ash-notifications-top', `${this.topOffset}px`);
		if (this.stacked) this.updateStackLayout();
	}

	private render(): void {
		if (this.isDisposed) return;
		if (!this.isVisible) { this.previousFocus = undefined; }
		const items = this.hidden ? [] : this.model.getNotifications().filter(item => this.visible.has(item.id)).reverse();
		this.list.updateNotificationsList(0, this.element.children.length, items);
		for (const [id] of this.toastLifetimes) {
			if (!this.visible.has(id) || this.hidden) this.toastLifetimes.deleteAndDispose(id);
		}
		for (const item of items) {
			if (this.visible.has(item.id) && this.model.get(item.id) && !this.toastLifetimes.has(item.id)) this.trackTimeout(item.id);
		}
		this.updateStackLayout();
		if (this.wasVisible !== this.isVisible) {
			this.wasVisible = this.isVisible;
			this.visibilityChanges.fire(this.wasVisible);
		}
	}

	private hasOpenMenu(): boolean {
		return this.element.querySelector('[aria-haspopup="menu"][aria-expanded="true"]') !== null;
	}

	private isStackPaused(): boolean {
		return this.stacked && (this.stackHovered || this.stackFocused || this.stackContextMenuOpen || this.hasOpenMenu());
	}

	private syncStackState(): void {
		if (this.isDisposed || !this.stacked) return;
		this.syncDocumentHoverListener();
		this.updateStackLayout();
	}

	private handleStackPointerLeave(): void {
		this.stackHovered = false;
		if (!this.stackFocused && !this.stackContextMenuOpen && !this.hasOpenMenu()) {
			const doc = this.element.ownerDocument;
			const HTMLElementCtor = doc.defaultView?.HTMLElement;
			const active = doc.activeElement;
			if (HTMLElementCtor && active instanceof HTMLElementCtor && this.element.contains(active) && !isFocusVisibleTarget(active, this.element)) {
				active.blur();
			}
		}
		this.syncStackState();
	}

	private syncDocumentHoverListener(): void {
		if (!this.stacked || !this.stackHovered || this.visible.size === 0) {
			this.stackDocumentHover.clear();
			return;
		}
		if (this.stackDocumentHover.value) return;
		const doc = this.element.ownerDocument;
		this.stackDocumentHover.value = addDisposableListener(doc, 'mouseover', event => {
			const target = event.target;
			const NodeCtor = doc.defaultView?.Node;
			if (!this.stackHovered || !NodeCtor || !(target instanceof NodeCtor)) return;
			if (!this.element.contains(target) && !this.stackContextMenuOpen && !this.hasOpenMenu()) {
				this.handleStackPointerLeave();
			}
		}, true);
	}

	private scheduleStackLayout(): void {
		if (this.isDisposed || !this.stacked || this.stackLayoutFrame.value) return;
		const win = this.element.ownerDocument.defaultView;
		if (!win) {
			this.updateStackLayout();
			return;
		}
		const frame = win.requestAnimationFrame(() => {
			this.stackLayoutFrame.clear();
			if (!this.isDisposed && this.stacked) this.updateStackLayout();
		});
		this.stackLayoutFrame.value = toDisposable(() => win.cancelAnimationFrame(frame));
	}

	private updateStackLayout(): void {
		const rows = [...this.element.children] as HTMLElement[];
		if (!this.stacked) {
			delete this.element.dataset.stacked;
			delete this.element.dataset.stackDirection;
			this.element.removeAttribute('data-stack-multi');
			this.element.removeAttribute('data-stack-expanded');
			this.element.removeAttribute('data-stack-overflow');
			this.element.style.removeProperty('--ash-toast-front-height');
			this.element.style.removeProperty('--ash-toast-stack-height');
			for (const row of rows) this.clearRowStackAttributes(row);
			return;
		}

		const count = rows.length;
		if (count === 0) {
			this.stackHovered = false;
			this.stackFocused = false;
			this.stackContextMenuOpen = false;
			this.stackHeld = false;
		}
		this.syncDocumentHoverListener();
		const activeInteraction = this.stackHovered || this.stackFocused || this.stackContextMenuOpen || this.hasOpenMenu();
		if (count > 1 && activeInteraction) {
			this.stackHeld = true;
		} else if (count <= 1 && !activeInteraction) {
			this.stackHeld = false;
		}
		const multi = count > 1 || (count === 1 && this.stackHeld);
		const expanded = count > 1 && activeInteraction;

		this.element.dataset.stacked = 'true';
		this.element.dataset.stackDirection = this.position === NotificationsPosition.TOP_RIGHT ? 'down' : 'up';
		this.element.toggleAttribute('data-stack-multi', multi);
		this.element.toggleAttribute('data-stack-expanded', expanded);

		this.syncObservedStackNodes(multi ? rows : []);
		if (!multi) {
			this.element.removeAttribute('data-stack-overflow');
			this.element.style.removeProperty('--ash-toast-front-height');
			this.element.style.removeProperty('--ash-toast-stack-height');
			for (const row of rows) this.clearRowStackAttributes(row);
			return;
		}

		// Batch-measure natural heights at the uniform stacked width before writing geometry vars.
		const previousHeights = rows.map(row => row.style.height);
		for (const row of rows) row.style.height = 'auto';
		const heights = rows.map(row => row.offsetHeight);
		for (const [index, row] of rows.entries()) row.style.height = previousHeights[index]!;

		const frontHeight = heights[0] ?? 0;
		const peekLayers = Math.min(Math.max(count - 1, 0), STACKED_VISIBLE_DECK_LAYERS - 1);
		const collapsedHeight = frontHeight + peekLayers * STACKED_PEEK_PX;
		let cumulative = 0;
		const offsets: number[] = [];
		for (let index = 0; index < count; index++) {
			offsets.push(cumulative);
			cumulative += heights[index]! + STACKED_GAP_PX;
		}
		const expandedHeight = count > 0 ? cumulative - STACKED_GAP_PX : 0;
		const parentHeight = this.container.parentElement?.clientHeight ?? 0;
		const availableHeight = parentHeight > 0
			? parentHeight - (this.position === NotificationsPosition.TOP_RIGHT ? this.topOffset + 8 : 24)
			: 0;
		const overflow = expanded && availableHeight > 0 && expandedHeight > availableHeight;

		this.element.toggleAttribute('data-stack-overflow', overflow);
		setCssProperty(this.element, '--ash-toast-front-height', `${frontHeight}px`);
		setCssProperty(this.element, '--ash-toast-stack-height', `${expanded ? expandedHeight : collapsedHeight}px`);

		for (const [index, row] of rows.entries()) {
			const behind = !expanded && index > 0;
			const hidden = !expanded && index >= STACKED_VISIBLE_DECK_LAYERS;
			row.dataset.toastIndex = String(index);
			row.toggleAttribute('data-toast-behind', behind);
			row.toggleAttribute('data-toast-hidden', hidden);
			setCssProperty(row, '--ash-toast-index', String(index));
			setCssProperty(row, '--ash-toast-offset-y', `${offsets[index]}px`);
		}
	}

	private clearRowStackAttributes(row: HTMLElement): void {
		delete row.dataset.toastIndex;
		row.removeAttribute('data-toast-behind');
		row.removeAttribute('data-toast-hidden');
		row.style.removeProperty('--ash-toast-index');
		row.style.removeProperty('--ash-toast-offset-y');
	}

	private syncObservedStackNodes(rows: readonly HTMLElement[]): void {
		if (!this.stackResizeObserver) return;
		const current = new Set(rows);
		for (const node of [...this.observedStackNodes]) {
			if (!current.has(node)) {
				this.stackResizeObserver.unobserve(node);
				this.observedStackNodes.delete(node);
			}
		}
		for (const node of rows) {
			if (!this.observedStackNodes.has(node)) {
				this.stackResizeObserver.observe(node);
				this.observedStackNodes.add(node);
			}
		}
	}

	private isFiltered(item: NotificationItem): boolean {
		return item.priority !== NotificationPriority.URGENT && item.severity !== Severity.Error && (this.notificationService.getFilter() === NotificationsFilter.ERROR
			|| (!!item.sourceId && this.notificationService.getFilter({ id: item.sourceId, label: item.source! }) === NotificationsFilter.ERROR));
	}

	private coversActiveInput(item: NotificationItem): boolean {
		if (item.priority !== NotificationPriority.OPTIONAL) return false;
		const active = getActiveElement(this.element.ownerDocument);
		if (!active || !isEditableElement(active)) return false;
		const root = this.container.parentElement?.getBoundingClientRect();
		if (!root?.width || !root.height) return false;
		const input = active.getBoundingClientRect();
		const right = input.left - root.left > root.width / 2;
		const bottom = input.top - root.top > root.height / 2;
		switch (getNotificationsPosition(this.configurationService)) {
			case NotificationsPosition.BOTTOM_LEFT: return !right && bottom;
			case NotificationsPosition.TOP_RIGHT: return right && !bottom;
			default: return right && bottom;
		}
	}

	private trackTimeout(id: number): void {
		const node = this.element.querySelector<HTMLElement>(`[data-notification-id="${id}"]`);
		if (!node) return;
		const lifetime = this.toastLifetimes.set(id, new DisposableStore());
		const pending = lifetime.add(new MutableDisposable());
		let hovered = false;
		lifetime.add(addDisposableListener(node, 'mouseenter', () => { hovered = true; }));
		lifetime.add(addDisposableListener(node, 'mouseleave', () => { hovered = false; }));
		const schedule = (): void => {
			if (lifetime.isDisposed) return;
			const item = this.model.get(id);
			if (!item) return;
			const delay = item.severity === Severity.Error ? 15000 : item.severity === Severity.Warning ? 12000 : 10000;
			const timer = setTimeout(() => {
				const current = this.model.get(id);
				if (!current || lifetime.isDisposed) return;
				if (!this.hostService.hasFocus) {
					// Give the returning user a full reading interval, with one owned focus wait.
					const onFocus: Event<void> = listener => this.hostService.onDidChangeFocus(focused => { if (focused) listener(); });
					pending.value = Event.once(onFocus)(schedule);
				} else if (current.sticky || current.hasActiveProgress || (current.severity === Severity.Error && !!current.actions?.primary?.length) || hovered || this.isStackPaused() || node.contains(node.ownerDocument.activeElement) || node.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) {
					schedule();
				} else {
					this.visible.delete(id);
					this.render();
				}
			}, delay);
			pending.value = toDisposable(() => clearTimeout(timer));
		};
		schedule();
	}
}
