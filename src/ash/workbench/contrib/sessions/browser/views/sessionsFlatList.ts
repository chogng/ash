import { addDisposableListener, getWindow } from '../../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../../base/browser/scheduler.js';
import { List } from '../../../../../base/browser/ui/list/listWidget.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import type { ISession } from '../../../../services/sessions/common/session.js';

import { getErrorMessage } from '../../../../../base/common/errors.js';
import { autorun } from '../../../../../base/common/observable.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IHoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { AnchorAxisAlignment } from '../../../../../base/browser/ui/contextview/contextview.js';
import { ISessionSummaryHoverService } from '../../../chat/browser/agentSessions/sessionSummaryHoverService.js';
import { AgentSessionApprovalModel } from '../../../chat/browser/agentSessions/agentSessionApprovalModel.js';
import { ToolConfirmationSubPart } from '../../../chat/browser/widget/chatContentParts/toolInvocationParts/chatToolConfirmationSubPart.js';
import { ChatTerminalToolConfirmationSubPart } from '../../../chat/browser/widget/chatContentParts/toolInvocationParts/chatTerminalToolConfirmationSubPart.js';
import type { AgentResponse } from '../../../../services/chat/common/chatService.js';
import '../media/sessionsFlatList.css';

// Both presentations start at --ash-spacing-size400 and grow with their content.
const defaultRowHeight = 40;

interface FlatItem<T> {
	readonly id: string;
	value: T;
	height?: number;
}

interface FlatRow<T> {
	readonly item: FlatItem<T>;
	readonly element: HTMLElement;
	readonly container: HTMLElement;
	readonly store: DisposableStore;
	readonly approval: MutableDisposable<DisposableStore>;
	approvalKey?: string;
}

interface FlatListOptions<T> {
	readonly ariaLabel: string;
	/** Reveal keyboard navigation in the page when the list expands to its full content height. */
	readonly revealKeyboardFocusInParent?: boolean;
	readonly details?: {
		readonly instantiation: IInstantiationService;
		readonly showSessionHover?: boolean;
		target(item: T): { session: ISession; threadId: string; turnId?: string; needsInput: boolean; } | undefined;
	};
	getId(item: T): string;
	createRow(document: Document, store: DisposableStore, current: () => T): HTMLElement;
	updateRow(element: HTMLElement, item: T): void;
	onOpen(item: T, sideBySide: boolean): void;
}

/** A run can have its own identity even when it shares a session. */
export class SessionsFlatList<T = ISession> extends Disposable {
	private readonly list: List<FlatItem<T>>;
	readonly domNode: HTMLElement;
	readonly element: HTMLElement;

	constructor(container: HTMLElement, private readonly options: FlatListOptions<T>) {
		super();
		const rows = new Map<HTMLDivElement, FlatRow<T>>();
		const virtual = !!container.ownerDocument.defaultView?.ResizeObserver;
		const remeasure = virtual ? this._register(new AnimationFrameScheduler(getWindow(container), () => this.list.updateElementHeights())) : undefined;
		const list = this.list = this._register(new List<FlatItem<T>>(container, {
			ariaLabel: options.ariaLabel,
			scrolling: 'managed',
			sizing: 'fit-content',
			getHeight: virtual ? item => item.height ?? defaultRowHeight : undefined,
			domFocusable: true,
			keyboardNavigation: true,
			loopNavigation: false,
			multipleSelectionSupport: false,
			getId: item => item.id,
			reuseRows: true,
			renderItem: (item, _index, node) => {
				const row = this.createRow(item);
				rows.set(node, row);
				this.updateRow(node, row);
				if (remeasure) {
					// The list positions the outer row. Measure the natural content, including live approvals.
					row.store.add(observeElementSize(row.container, ({ height }) => {
						if (height <= 0 || height === (item.height ?? defaultRowHeight)) return;
						item.height = height;
						remeasure.schedule();
					}));
				}
				return row.container;
			},
			updateItem: (_item, _index, node) => this.updateRow(node, rows.get(node)!),
			onDidRemoveRow: node => {
				rows.get(node)?.store.dispose();
				rows.delete(node);
			},
		}));
		this.domNode = list.domNode;
		this.element = list.element;
		// Keep attached controls across catalog updates, but release offscreen approval subscriptions.
		this._register(list.onDidRenderRows(() => list.clearRetainedRows()));
		if (options.revealKeyboardFocusInParent) {
			this._register(list.onDidChangeActive(({ browserEvent, index }) => {
				if (browserEvent?.type === 'keydown') this.revealInParent(index);
			}));
		}
		this._register(list.onDidAccept(({ item, browserEvent }) => options.onOpen(item.value, !!browserEvent?.altKey)));
		this._register(addDisposableListener(list.element, 'keydown', (event: KeyboardEvent) => {
			if (event.target !== list.element || event.isComposing || event.defaultPrevented) return;
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				event.stopPropagation();
				list.acceptActive(event);
			}
		}));
	}

	setSessions(items: readonly T[]): void {
		const previous = new Map(this.list.items.map(item => [item.id, item]));
		const active = this.list.activeItem;
		const index = this.list.activeIndex;
		const entries = items.map(value => {
			const id = this.options.getId(value);
			const item = previous.get(id);
			if (!item) return { id, value };
			item.value = value;
			return item;
		});
		this.list.splice(0, this.list.items.length, entries);
		if (!active || !entries.length || this.element.ownerDocument.activeElement !== this.element) return;
		if (active !== this.list.activeItem || index !== this.list.activeIndex) {
			// Keep focus on the nearest surviving neighbor when the active row disappears.
			if (active !== this.list.activeItem) this.list.setActiveIndex(Math.min(index, entries.length - 1), undefined, { reveal: false });
			this.list.reveal(this.list.activeIndex);
		}
	}

	private createRow(item: FlatItem<T>): FlatRow<T> {
		const store = new DisposableStore();
		const document = this.element.ownerDocument;
		const element = this.options.createRow(document, store, () => item.value);
		const details = this.options.details;
		const container = details ? document.createElement('div') : element;
		if (container !== element) {
			container.className = 'ash-flat-session-content';
			container.append(element);
		}
		if (details?.showSessionHover) {
			const summaries = details.instantiation.get(ISessionSummaryHoverService);
			store.add(details.instantiation.get(IHoverService).setupHover({
				target: element, anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
				content: token => {
					const target = details.target(item.value);
					const chat = target?.session.getChat(target.threadId);
					return chat && summaries.createHoverElement(chat.resource, token, document) || element.ariaLabel || undefined;
				},
			}));
		}
		return { item, element, container, store, approval: store.add(new MutableDisposable<DisposableStore>()) };
	}

	private updateRow(node: HTMLElement, row: FlatRow<T>): void {
		this.options.updateRow(row.element, row.item.value);
		node.ariaLabel = row.element.ariaLabel ?? row.element.textContent;
		this.updateApproval(row);
	}

	private updateApproval(row: FlatRow<T>): void {
		const details = this.options.details;
		if (!details) return;
		const target = details.target(row.item.value);
		const key = target?.needsInput ? JSON.stringify([target.session.sessionId, target.threadId, target.turnId]) : undefined;
		if (row.approvalKey === key) return;
		row.approvalKey = key;
		row.approval.clear();
		if (!target || !key) return;

		const { instantiation } = details;
		const store = row.approval.value = new DisposableStore();
		const model = store.add(instantiation.createInstance(AgentSessionApprovalModel, target.session.sessionId, target.threadId, target.turnId));
		const control = store.add(new MutableDisposable<DisposableStore>());
		store.add(autorun(reader => {
			const offer = model.offer.read(reader);
			control.clear();
			if (offer?.interaction.request.type !== 'approval') return;
			const request = offer.interaction.request.request;
			const allowedDecisions = (request.allowedDecisions ?? ['approveOnce', 'decline']).filter(choice => choice === 'approveOnce' || choice === 'decline');
			if (!allowedDecisions.length) return;
			const lifetime = control.value = new DisposableStore();
			const document = row.element.ownerDocument;
			const resolve = async (response: AgentResponse) => {
				if (panel.inert) return;
				this.focusSession(row.item.value);
				panel.inert = true;
				try { await model.respond(offer, response); }
				catch (error) { instantiation.get(INotificationService).error(getErrorMessage(error)); }
				finally { panel.inert = false; }
			};
			const confirmation = lifetime.add(request.command || request.sandboxDenial
				? instantiation.createInstance(ChatTerminalToolConfirmationSubPart, document, resolve, undefined)
				: new ToolConfirmationSubPart(document, resolve));
			const panel = confirmation.domNode;
			panel.classList.add('ash-flat-session-approval');
			confirmation.render({ ...request, allowedDecisions });
			for (const type of ['mousedown', 'click', 'keydown'] as const) {
				lifetime.add(addDisposableListener(panel, type, event => event.stopPropagation()));
			}
			row.container.append(panel);
		}));
	}

	isFirstFocused(): boolean { return this.list.activeIndex === 0; }
	getFocusedSession(): T | undefined { return this.list.activeItem?.value; }
	focus(): void {
		this.element.focus({ preventScroll: true });
		this.list.reveal(this.list.activeIndex);
	}
	accept(event: KeyboardEvent): void { this.list.acceptActive(event); }

	focusSession(item: T, revealInParent = false): void {
		const index = this.list.indexOfId(this.options.getId(item));
		if (index < 0) return;
		this.list.setActiveIndex(index, undefined, { reveal: false });
		this.focus();
		if (revealInParent) this.revealInParent(index);
	}

	private revealInParent(index: number): void {
		this.list.row(index)?.scrollIntoView?.({ block: 'nearest' });
	}
}
