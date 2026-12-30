import './media/chatInputQueue.css';
import { addDisposableListener, getActiveElement, h, stopEvent } from '../../../../../../base/browser/dom.js';
import { status } from '../../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../../base/browser/ui/button/button.js';
import { AnchorPosition } from '../../../../../../base/browser/ui/contextview/contextview.js';
import { appendIcon } from '../../../../../../base/browser/ui/lxicons/lxicon.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { isCancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../../base/common/lxicons.js';
import { localize } from '../../../../../../nls.js';
import { ActionListItemKind, type IActionListItem } from '../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetService } from '../../../../../../platform/actionWidget/browser/actionWidget.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IsSessionsWindowContext } from '../../../../../common/contextkeys.js';
import { IChatService, isTaskSlashCommand, type QueuedMessage, type QueueMessageTarget } from '../../../../../services/chat/common/chatService.js';
import { IChatSideChatService } from '../../../common/chatSideChatService.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { LocalChatSessionUri } from '../../../common/model/chatUri.js';
import { isCodeWorkflowSlashCommand } from '../../../common/slashCommands.js';
import type { IChatWidget } from '../../chat.js';
import { ChatPendingDragController } from '../chatPendingDragAndDrop.js';
import { deepSearchTitle, type ChatInputState } from './chatInput.js';

interface QueueRow {
	readonly element: HTMLElement;
	readonly lifetime: DisposableStore;
	readonly message: QueuedMessage;
	readonly steerTurnId: string | undefined;
	readonly disabled: boolean;
	readonly more: Button;
}

/** The durable queue belongs to the conversation, independently of the editable draft. */
export class ChatInputQueue extends Disposable {
	private readonly rows = new Map<string, QueueRow>();
	private menuRow: QueueRow | undefined;
	private readonly drag: ChatPendingDragController;
	private targets: readonly QueueMessageTarget[] = [];

	constructor(
		private readonly element: HTMLElement,
		private readonly getWidget: () => IChatWidget | undefined,
		@IInstantiationService instantiation: IInstantiationService,
		@IChatService private readonly chat: IChatService,
		@IChatSideChatService private readonly sideChats: IChatSideChatService,
		@IActionWidgetService private readonly menus: IActionWidgetService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.element.setAttribute('role', 'list');
		this.element.setAttribute('aria-label', localize('chat.queue.list', 'Queued messages'));
		this.drag = this._register(instantiation.createInstance(ChatPendingDragController,
			this.element, () => this.targets, () => this.getWidget()?.visible === true,
		));
		this._register(toDisposable(() => {
			this.closeMenu();
			for (const row of this.rows.values()) row.lifetime.dispose();
			this.element.replaceChildren();
		}));
	}

	render(state: ChatInputState): void {
		const messages = (state.pendingRequests ?? []).filter(message =>
			(message.status === 'pending' || message.status === 'paused' || message.status === 'rejected')
			&& message.sessionId === state.conversation?.sessionId && message.threadId === state.conversation.threadId);
		this.targets = messages.map(({ sessionId, threadId, commandId, revision: expectedRevision }) => ({ sessionId, threadId, commandId, expectedRevision }));
		const focused = getActiveElement(this.element.ownerDocument);
		const restore = this.element.contains(focused);
		const ids = new Set(messages.map(message => message.commandId));
		for (const [id, row] of this.rows) {
			if (!ids.has(id)) {
				this.remove(row);
				this.rows.delete(id);
			}
		}
		const disabled = !!state.aiDisabled;
		for (const [index, message] of messages.entries()) {
			const steerTurnId = !disabled && message.status === 'pending' && !message.steerTurnId && !message.deepSearch && message.execution === 'agent'
				&& !isTaskSlashCommand(message.text) && !isCodeWorkflowSlashCommand(message.text) ? state.steerTurnId : undefined;
			let row = this.rows.get(message.commandId);
			if (!row || row.message.sessionId !== message.sessionId || row.message.threadId !== message.threadId ||
				row.message.revision !== message.revision || row.message.status !== message.status || row.steerTurnId !== steerTurnId || row.disabled !== disabled) {
				if (row) this.remove(row);
				row = this.createRow(message, this.targets[index]!, steerTurnId, disabled);
				this.rows.set(message.commandId, row);
			}
			const current = this.element.children.item(index);
			if (current !== row.element) this.element.insertBefore(row.element, current);
		}
		this.element.hidden = !messages.length;
		if (restore && !focused?.isConnected) this.getWidget()?.focusInput();
	}

	closeMenu(): void {
		if (this.menuRow) this.menus.hide();
	}

	private remove(row: QueueRow): void {
		if (this.menuRow === row) this.closeMenu();
		row.lifetime.dispose();
		row.element.remove();
	}

	private createRow(message: QueuedMessage, target: QueueMessageTarget, steerTurnId: string | undefined, disabled: boolean): QueueRow {
		const lifetime = new DisposableStore();
		const document = this.element.ownerDocument;
		const element = h(document, 'div', { className: 'ash-chat-input-queue-row' });
		element.setAttribute('role', 'listitem');
		const failed = message.status === 'rejected';
		const paused = message.status === 'paused';
		const label = failed ? localize('chat.queue.rejected', 'Failed') : paused ? localize('chat.queue.paused', 'Paused') : localize('chat.queue.pending', 'Queued');
		const text = message.text.trim() || localize('chat.queue.contextOnly', 'Message with attached context');
		const detail = message.error || [
			message.deepSearch && deepSearchTitle.value,
			message.contextCount && localize('chat.queue.contextCount', '{0} attached inputs', message.contextCount),
		].filter(Boolean).join(' · ');
		element.setAttribute('aria-label', [label, text, detail].filter(Boolean).join(' · '));
		appendIcon(failed ? Lxicon.error : paused ? Lxicon.pause : Lxicon.listOrdered, element);
		this.drag.attachDragHandle(element, element, () => target, lifetime);
		const preview = h(document, 'span', { className: 'ash-chat-input-queue-preview' });
		preview.textContent = failed || paused ? `${label} · ${text}` : text;
		preview.title = [text, detail].filter(Boolean).join('\n');
		element.append(preview);
		if (failed) element.classList.add('failed');
		if (detail) {
			const description = h(document, 'span', { className: 'ash-chat-input-queue-detail' });
			description.textContent = detail;
			description.title = detail;
			element.append(description);
		}
		const { sessionId, threadId } = target;
		const run = async (action: (widget: IChatWidget) => Promise<void>) => {
			const widget = this.getWidget();
			if (lifetime.isDisposed || !widget?.visible || widget.sessionId !== sessionId || widget.threadId !== threadId || element.ariaBusy === 'true') return;
			this.closeMenu();
			element.ariaBusy = 'true';
			try { await action(widget); }
			catch (error) { if (!isCancellationError(error)) this.notifications.error(toErrorMessage(error)); }
			finally { element.ariaBusy = 'false'; }
		};
		if (steerTurnId) {
			lifetime.add(new Button(element, {
				label: localize('chat.queue.steer', 'Steer'), icon: Lxicon.enter, presentation: 'quiet', size: 'small',
				title: localize('chat.queue.steerHint', 'Guide the current task with this message without stopping it.'),
				onClick: () => void run(() => this.chat.steerPendingRequest(target, steerTurnId)),
			}));
		}
		const remove = localize('chat.queue.rowRemove', 'Remove queued message');
		lifetime.add(new Button(element, {
			label: remove, title: remove, icon: Lxicon.trash, iconOnly: true, presentation: 'quiet', size: 'small',
			onClick: () => void run(async () => {
				await this.chat.removePendingRequest(target);
				status(localize('chat.queue.removed', 'Queued message removed.'));
			}),
		}));
		const moreLabel = localize('chat.queue.moreActions', 'More queued message actions');
		const more = lifetime.add(new Button(element, {
			label: moreLabel, title: moreLabel, icon: this.contextKeys.getValue(IsSessionsWindowContext.key) ? Lxicon.ellipsisLarge : Lxicon.ellipsis, iconOnly: true, presentation: 'quiet', size: 'small',
			onClick: () => this.menuRow === row ? this.closeMenu() : open(),
		}));
		more.element.setAttribute('aria-haspopup', 'menu');
		more.element.setAttribute('aria-expanded', 'false');
		const row = { element, lifetime, message, more, steerTurnId, disabled };
		const open = () => this.openMenu(row, target, run);
		lifetime.add(addDisposableListener(element, 'contextmenu', event => { stopEvent(event); open(); }));
		lifetime.add(addDisposableListener(more.element, 'keydown', event => {
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { stopEvent(event); open(); }
		}));
		return row;
	}

	private openMenu(row: QueueRow, target: QueueMessageTarget, run: (action: () => Promise<void>) => Promise<void>): void {
		const { more, message, disabled } = row;
		const { sessionId, threadId } = target;
		const widget = this.getWidget();
		if (!widget?.visible || this.menuRow === row) return;
		const items: IActionListItem<() => Promise<void>>[] = [];
		items.push({
			kind: ActionListItemKind.Action, label: localize('chat.queue.editMessage', 'Edit message'),
			group: { title: '', icon: this.contextKeys.getValue(IsSessionsWindowContext.key) ? Lxicon.simpleEdit : Lxicon.edit },
			item: async () => widget.startEditing(message), disabled,
		});
		const resource = LocalChatSessionUri.forSession(sessionId, threadId);
		const sourceTurn = widget.model?.thread?.turns.at(-1);
		if (sourceTurn && message.text.trim() && this.sideChats.canAskInSideChat(resource)) {
			items.push({
				kind: ActionListItemKind.Action, label: localize('chat.queue.openSideChat', 'Open in side chat'), group: { title: '', icon: Lxicon.chat },
				item: () => this.sideChats.openSideChatWithSelection(resource, sourceTurn.turnId, { text: message.text }),
			});
		}
		const model = widget.model;
		const reply = widget.input.replyOnly;
		if (!reply || model?.queueRepliesByDefault !== undefined) {
			const queue = reply ? model?.queueRepliesByDefault : this.configuration.getValue<string>(ChatConfiguration.RequestQueueingDefaultAction) === 'queue';
			items.push({
				kind: ActionListItemKind.Action, label: queue ? localize('chat.queue.turnOff', 'Turn off queueing') : localize('chat.queue.turnOn', 'Turn on queueing'),
				group: { title: '', icon: Lxicon.listOrdered },
				item: async () => {
					if (reply && model) model.queueRepliesByDefault = !queue;
					else await this.configuration.updateValue(ChatConfiguration.RequestQueueingDefaultAction, queue ? 'steer' : 'queue');
				},
			});
		}
		if (!reply) {
			items.push({ kind: ActionListItemKind.Separator, label: '' }, {
				kind: ActionListItemKind.Action, label: localize('chat.queue.rowSendNow', 'Send queued message immediately'), group: { title: '', icon: Lxicon.arrowUp },
				item: () => this.chat.sendPendingRequestImmediately(target), disabled,
			});
		}
		this.closeMenu();
		this.menuRow = row;
		more.focus();
		this.menus.show('chat.inputQueue', false, items, {
			onSelect: action => run(action),
			onHide: () => { this.menuRow = undefined; },
		}, more.element, { dropdownTrigger: more.element, presentation: 'menu', anchorPosition: AnchorPosition.Below });
	}
}
