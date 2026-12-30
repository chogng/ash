import { addDisposableListener, isHTMLElement, stopEvent } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { IChatWindow } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import type { PointerDragEvent } from '../../../../base/browser/ui/dnd/pointerDnd.js';
import { getDraggedSessionChat, sessionPointerDrag } from '../../../../workbench/contrib/sessions/browser/dnd.js';
import { resolveSessionThreadSelection } from '../../../../workbench/contrib/sessions/browser/sessionActionsService.js';
import { readSessionChatResource } from '../../../../workbench/contrib/sessions/browser/sessionsChatWindowProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { openChatInWindow } from './openChatInWindow.js';

/** The composer keeps reference drops. The rest of the window accepts a chat as a new tab. */
export class ChatWindowSessionDropTarget extends Disposable {
	constructor(
		window: IChatWindow,
		container: HTMLElement,
		@IInstantiationService services: IInstantiationService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		const resolve = (event: DragEvent | PointerDragEvent) => {
			if (isHTMLElement(event.target) && event.target.closest('.ash-chat-input-part')) return;
			const target = getDraggedSessionChat(event);
			if (!target) return;
			const active = window.chat.get();
			const current = active && readSessionChatResource(active);
			if (current && 'sessionId' in current && current.sessionId === target.sessionId && current.threadId === target.threadId) return;
			return resolveSessionThreadSelection(sessions, target);
		};
		const clear = () => container.classList.remove('chat-window-drop-target');
		const open = (selection: NonNullable<ReturnType<typeof resolve>>) => {
			void services.invokeFunction(openChatInWindow, selection, { window }).catch(error => notifications.error(String(error)));
		};
		this._register(toDisposable(clear));
		this._register(sessionPointerDrag.registerTarget(container, {
			onDragOver: event => {
				const accepted = !!resolve(event);
				container.classList.toggle('chat-window-drop-target', accepted);
				return accepted;
			},
			onDragLeave: clear,
			onDrop: event => {
				const selection = resolve(event);
				if (selection) open(selection);
			},
		}));
		this._register(addDisposableListener(container, 'dragover', event => {
			if (!resolve(event)) return clear();
			stopEvent(event);
			event.dataTransfer!.dropEffect = 'copy';
			container.classList.add('chat-window-drop-target');
		}, true));
		this._register(addDisposableListener(container, 'dragleave', event => {
			if (!isHTMLElement(event.relatedTarget) || !container.contains(event.relatedTarget)) clear();
		}));
		this._register(addDisposableListener(container, 'drop', event => {
			clear();
			const selection = resolve(event);
			if (!selection) return;
			stopEvent(event);
			open(selection);
		}, true));
	}
}
