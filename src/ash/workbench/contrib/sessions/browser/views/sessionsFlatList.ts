import { addDisposableListener } from '../../../../../base/browser/dom.js';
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

interface FlatRow<T> {
	readonly container: HTMLElement;
	readonly approval: MutableDisposable<DisposableStore>;
	approvalKey?: string;
	readonly id: string;
	readonly element: HTMLElement;
	readonly store: DisposableStore;
	value: T;
}

interface FlatListOptions<T> {
	readonly ariaLabel: string;
	readonly details?: {
		readonly instantiation: IInstantiationService;
		readonly showSessionHover?: boolean;
		target(item: T): { session: ISession; threadId: string; turnId?: string; needsInput: boolean } | undefined;
	};
	getId(item: T): string;
	createRow(document: Document, store: DisposableStore, current: () => T): HTMLElement;
	updateRow(element: HTMLElement, item: T): void;
	onOpen(item: T, sideBySide: boolean): void;
}

/** A single-level list embedded in a scrolling parent. A run can have its own identity even when it shares a session. */
export class SessionsFlatList<T = ISession> extends Disposable {
	private readonly list: List<FlatRow<T>>;
	readonly element: HTMLElement;

	constructor(container: HTMLElement, private readonly options: FlatListOptions<T>) {
		super();
		const list = this.list = this._register(new List<FlatRow<T>>(container, {
			ariaLabel: options.ariaLabel,
			scrolling: 'external',
			domFocusable: true,
			keyboardNavigation: true,
			loopNavigation: false,
			multipleSelectionSupport: false,
			getId: row => row.id,
			accessibilityProvider: { getAriaLabel: row => row.element.ariaLabel ?? row.element.textContent ?? '' },
			reuseRows: true,
			renderItem: row => row.container,
		}));
		this.element = list.element;
		this._register(list.onDidAccept(({ item, browserEvent }) => options.onOpen(item.value, !!browserEvent?.altKey)));
		this._register(list.onDidChangeActive(({ browserEvent, index }) => {
			if (browserEvent?.type === 'keydown') list.row(index)?.scrollIntoView?.({ block: 'nearest' });
		}));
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
		const previous = new Map(this.list.items.map(row => [row.id, row]));
		const rows = items.map(value => {
			const id = this.options.getId(value);
			let row = previous.get(id);
			if (row) {
				previous.delete(id);
			} else {
				const store = new DisposableStore();
				const element = this.options.createRow(this.element.ownerDocument, store, () => row!.value);
				const container = this.options.details ? this.element.ownerDocument.createElement('div') : element;
				if (container !== element) container.append(element);
				row = { id, value, element, container, store, approval: store.add(new MutableDisposable<DisposableStore>()) };
				const details = this.options.details;
				if (details?.showSessionHover) {
					const summaries = details.instantiation.get(ISessionSummaryHoverService);
					store.add(details.instantiation.get(IHoverService).setupHover({
						target: element, delay: 300, groupId: 'sessions-list-preview', anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
						content: token => {
							const target = details.target(row!.value);
							const chat = target?.session.getChat(target.threadId);
							return chat && summaries.createHoverElement(chat.resource, token, element.ownerDocument) || element.ariaLabel || undefined;
						},
					}));
				}
			}
			row.value = value;
			this.options.updateRow(row.element, value);
			this.updateApproval(row);
			return row;
		});
		this.list.splice(0, this.list.items.length, rows);
		this.list.clearRetainedRows();
		for (const row of previous.values()) row.store.dispose();
	}

	private updateApproval(row: FlatRow<T>): void {
		const details = this.options.details;
		if (!details) return;
		const target = details.target(row.value);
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
				this.focusSession(row.value);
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

	override dispose(): void {
		for (const row of this.list.items) row.store.dispose();
		super.dispose();
	}

	isFirstFocused(): boolean { return this.list.activeIndex === 0; }
	getFocusedSession(): T | undefined { return this.list.activeItem?.value; }
	focus(): void { this.list.domFocus(); }
	accept(event: KeyboardEvent): void { this.list.acceptActive(event); }

	focusSession(item: T, revealInParent = false): void {
		const index = this.list.indexOfId(this.options.getId(item));
		if (index < 0) return;
		this.list.setActiveIndex(index);
		this.focus();
		if (revealInParent) this.list.row(index)?.scrollIntoView?.({ block: 'nearest' });
	}
}
