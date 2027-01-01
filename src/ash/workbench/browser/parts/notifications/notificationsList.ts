import { addDisposableListener, getActiveElement, h, isEditableElement } from '../../../../base/browser/dom.js';
import type { IActionRunner } from '../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import type { NotificationItem } from '../../../common/notifications.js';
import { NotificationTemplateRenderer } from './notificationsViewer.js';
import { CopyNotificationMessageAction } from './notificationsActions.js';

/** Owns retained notification rows and their controls, never the shared history. */
export class NotificationsList extends Disposable {
	public readonly domNode: HTMLDivElement;
	private readonly renderers = this._register(new DisposableMap<number, NotificationTemplateRenderer>());
	private readonly itemChanges = this._register(new DisposableMap<number>());
	private readonly removeEmitter = this._register(new Emitter<{ id: number; fromPrimaryAction?: boolean; }>());
	public readonly onDidRequestRemove = this.removeEmitter.event;
	private readonly items: NotificationItem[] = [];
	private readonly itemsById = new Map<number, NotificationItem>();
	private readonly visible = new Set<number>();
	private readonly copyAction: CopyNotificationMessageAction;
	private copyMenu: CancellationTokenSource | undefined;

	constructor(
		container: HTMLElement,
		private readonly presentation: 'toast' | 'center',
		private readonly actionRunner: IActionRunner,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
	) {
		super();
		this.copyAction = instantiationService.createInstance(CopyNotificationMessageAction, CopyNotificationMessageAction.ID, CopyNotificationMessageAction.LABEL);
		this.domNode = h(container.ownerDocument, 'div');
		this.domNode.className = presentation === 'toast' ? 'ash-notification-host' : 'ash-notifications-list';
		this.domNode.setAttribute('role', presentation === 'toast' ? 'region' : 'list');
		if (presentation === 'toast') {
			this.domNode.setAttribute('aria-label', localize('notifications.toasts', 'Notifications'));
		}
		container.append(this.domNode);
		// Selecting toast text can leave focus outside the row. macOS can deliver Cmd+C
		// without a Chromium copy event, so write the visible selection through the host.
		this._register(addDisposableListener(container.ownerDocument, 'keydown', event => this.copySelection(event)));
		this._register(addDisposableListener(this.domNode, 'contextmenu', event => this.showCopyMenu(event)));
		this._register(addDisposableListener(this.domNode, 'keydown', event => {
			if (!event.defaultPrevented && !event.isComposing && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
				this.showCopyMenu(event);
				return;
			}
			if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
			const target = event.target as HTMLElement;
			const row = target.closest<HTMLElement>('[data-notification-id]');
			if (!row || row.parentElement !== this.domNode) return;
			if ((!event.ctrlKey && !event.metaKey && event.key === 'Delete') || (isMacintosh && event.metaKey && !event.ctrlKey && event.key === 'Backspace')) {
				event.preventDefault();
				event.stopPropagation();
				this.removeEmitter.fire({ id: Number(row.dataset.notificationId) });
				return;
			}
			if (target !== row) return;
			if ((isMacintosh ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && event.key === 'Enter') {
				const primary = row.querySelector<HTMLButtonElement>('.ash-notification-action');
				if (primary && !primary.disabled) { event.preventDefault(); primary.click(); }
				return;
			}
			if (event.ctrlKey || event.metaKey) return;
			const item = this.itemsById.get(Number(row.dataset.notificationId));
			if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				if (event.key === 'ArrowRight') item?.expand();
				else if (event.key === 'ArrowLeft') item?.collapse();
				else item?.toggle();
				return;
			}
			const rows = [...this.domNode.children] as HTMLElement[];
			const index = rows.indexOf(row);
			const reversedVertical = this.domNode.dataset.stacked === 'true' && this.domNode.dataset.stackDirection === 'up';
			const next = event.key === 'ArrowDown' ? (reversedVertical ? Math.max(index - 1, 0) : Math.min(index + 1, rows.length - 1))
				: event.key === 'ArrowUp' ? (reversedVertical ? Math.min(index + 1, rows.length - 1) : Math.max(index - 1, 0))
					: event.key === 'Home' ? (reversedVertical ? rows.length - 1 : 0)
						: event.key === 'End' ? (reversedVertical ? 0 : rows.length - 1) : undefined;
			if (next !== undefined) {
				event.preventDefault();
				rows[next]?.focus();
			}
		}));
		this._register(toDisposable(() => {
			this.cancelCopyMenu();
			for (const id of this.visible) this.itemsById.get(id)?.updateVisibility(false);
			this.visible.clear();
			this.itemsById.clear();
			this.domNode.remove();
		}));
	}

	public focusFirst(): void {
		this.domNode.querySelector<HTMLElement>('[data-notification-id]')?.focus();
	}

	public updateNotificationsList(start: number, deleteCount: number, items: readonly NotificationItem[] = []): void {
		// A replaced or hidden presentation must not leave an actionable stale menu.
		this.cancelCopyMenu();
		this.items.splice(start, deleteCount, ...items);
		for (const [id] of this.renderers) {
			if (!this.items.some(item => item.id === id)) {
				this.renderers.deleteAndDispose(id);
				this.itemChanges.deleteAndDispose(id);
				if (this.visible.delete(id)) this.itemsById.get(id)?.updateVisibility(false);
				this.itemsById.delete(id);
			}
		}
		for (const [index, item] of this.items.entries()) {
			let renderer = this.renderers.get(item.id);
			if (!renderer) {
				renderer = this.renderers.set(item.id, this.instantiationService.createInstance(
					NotificationTemplateRenderer,
					this.domNode,
					item,
					this.presentation,
					this.actionRunner,
					(id: number, fromPrimaryAction?: boolean) => this.removeEmitter.fire({ id, fromPrimaryAction }),
				));
				this.itemChanges.set(item.id, item.onDidChange(current => {
					this.itemsById.set(item.id, current);
				}));
			}
			const position = this.domNode.children[index];
			if (position !== renderer.domNode) {
				this.domNode.insertBefore(renderer.domNode, position ?? null);
			}
			this.itemsById.set(item.id, item);
			const visible = renderer.domNode.isConnected && renderer.domNode.checkVisibility?.({ checkVisibilityCSS: true }) === true;
			if (visible !== this.visible.has(item.id)) {
				if (visible) this.visible.add(item.id);
				else this.visible.delete(item.id);
				item.updateVisibility(visible);
			}
		}
	}

	private copySelection(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'c') return;
		if (!(isMacintosh ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
		const document = this.domNode.ownerDocument;
		const active = getActiveElement(document);
		if (active && isEditableElement(active)) return;
		const selection = document.getSelection();
		if (!selection?.rangeCount || selection.isCollapsed) return;
		const node = selection.getRangeAt(0).commonAncestorContainer;
		if (!this.domNode.contains(node)) return;
		const message = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest('.ash-notification-message');
		if (!message || !message.checkVisibility({ checkVisibilityCSS: true })) return;
		const text = selection.toString();
		if (!text) return;
		event.preventDefault();
		void this.actionRunner.run(this.copyAction, text);
	}

	private showCopyMenu(event: MouseEvent | KeyboardEvent): void {
		if (this.isDisposed) return;
		const document = this.domNode.ownerDocument;
		const Element = document.defaultView?.Element;
		if (!Element || !(event.target instanceof Element)) return;
		const row = event.target.closest<HTMLElement>('[data-notification-id]');
		if (!row || row.parentElement !== this.domNode) return;
		const item = this.itemsById.get(Number(row.dataset.notificationId));
		if (!item) return;
		event.preventDefault();
		event.stopPropagation();
		this.cancelCopyMenu();
		row.focus();
		const source = this.copyMenu = new CancellationTokenSource();
		try {
			this.contextMenuService.showContextMenu({
				getAnchor: () => event.type === 'contextmenu' ? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY, targetWindow: document.defaultView ?? undefined } : row,
				getActions: () => [this.copyAction],
				getActionsContext: () => item,
				cancellationToken: source.token,
				autoSelectItem: event.type === 'keydown',
				onHide: () => {
					if (this.copyMenu === source) this.copyMenu = undefined;
					// Selection releases the menu without canceling the started clipboard write.
					source.dispose();
				},
			});
		} catch (error) {
			if (this.copyMenu === source) this.cancelCopyMenu();
			throw error;
		}
	}

	private cancelCopyMenu(): void {
		const source = this.copyMenu;
		this.copyMenu = undefined;
		source?.dispose(true);
	}
}
