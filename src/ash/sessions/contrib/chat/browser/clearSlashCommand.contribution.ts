import { getWindow, getWindowId } from '../../../../base/browser/dom.js';
import { canceled } from '../../../../base/common/errors.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { IChatSlashCommandService } from '../../../../workbench/contrib/chat/common/participants/chatSlashCommands.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { readSessionChatResource } from '../../../../workbench/contrib/sessions/browser/sessionsChatWindowProvider.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SessionSideChatEditorInput } from './sessionSideChatEditorInput.js';

/** Resolve the invoking input before any await. Focus may already have moved to another window. */
export function registerClearSlashCommand(accessor: ServicesAccessor): IDisposable {
	const services = accessor.get(IInstantiationService);
	return accessor.get(IChatSlashCommandService).registerSlashCommand({
		command: 'clear', detail: localize('sessions.clearChat', 'Archive this chat and start a new chat'),
		parameters: [], ui: { requiresTaskInput: true },
	}, (_, resource, options) => services.invokeFunction(async accessor => {
		const widgets = accessor.get(IChatWidgetService);
		const widget = widgets.getWidgetByInputUri(resource);
		if (!widget?.visible || options?.signal?.aborted || widget.model?.commandInterpretation === 'literal') throw canceled();
		const { sessionId, threadId } = widget;
		if (!sessionId || !threadId) return;
		const management = accessor.get(ISessionsManagementService);
		const session = management.getSession(sessionId);
		if (!session) throw canceled();
		const group = accessor.getOptional(IEditorPartsService)?.groups.find(group =>
			group.activeInput instanceof SessionSideChatEditorInput && group.domNode.contains(widget.domNode));
		const input = group?.activeInput;
		if (group && input instanceof SessionSideChatEditorInput) {
			const target = await management.resolveNewSessionTarget(session);
			const isCurrent = () => !options?.signal?.aborted && group.activeInput === input && widget.visible
				&& widget.sessionId === sessionId && widget.threadId === threadId && management.getSession(sessionId) === session;
			if (!isCurrent()) throw canceled();
			const draft = management.createNewSession(undefined, target.workspace, target.providerId, false, undefined, target).composer!;
			const replacement = new SessionSideChatEditorInput(draft.untitledSessionId, draft.title, { draft });
			try {
				await group.replaceEditor(input, replacement, async () => {
					if (!isCurrent()) throw canceled();
					await management.archiveChat(sessionId, threadId);
				});
			} catch (error) {
				management.discardUntitledSession(draft.untitledSessionId, { onlyIfParked: true });
				throw error;
			}
			return;
		}
		const windows = accessor.get(IChatWindowService);
		const document = widget.domNode.ownerDocument;
		const windowId = getWindowId(getWindow(widget.domNode));
		const popup = windowId === undefined ? undefined : windows.getWindow(windowId);
		if (!popup) {
			const view = accessor.get(ISessionsService);
			const layout = accessor.get(ILayoutService);
			const hadFocus = widget.domNode.contains(document.activeElement);
			const draft = await view.clearChat(sessionId, threadId, options?.signal);
			const selection = view.codeHost.selection.get();
			if (draft && hadFocus && selection?.kind === 'untitled' && selection.session.untitledSessionId === draft.untitledSessionId
				&& (document.activeElement === document.body || widget.domNode.contains(document.activeElement))) layout.focus();
			return;
		}

		const current = popup.chat.get();
		const source = current && readSessionChatResource(current);
		if (!current || !source || !('threadId' in source) || source.sessionId !== sessionId || source.threadId !== threadId) throw canceled();
		// The last archived tab closes its window. Establish a replacement there first.
		const replacement = await windows.openNewChat(popup, options?.signal);
		const draft = replacement && readSessionChatResource(replacement);
		const isCurrent = () => windows.getWindow(popup.windowId) === popup && popup.chat.get()?.toString() === replacement?.toString();
		if (!draft || !('draftId' in draft) || !isCurrent()) throw canceled();
		try {
			if (management.getSession(sessionId) !== session) throw canceled();
			await management.archiveChat(sessionId, threadId);
		} catch (error) {
			if (!isCurrent()) throw error;
			// The user may already have started composing while the archive was in flight.
			const next = widgets.getAllWidgets().find(candidate => candidate.untitledSessionId === draft.draftId
				&& candidate.domNode.ownerDocument === document);
			if (next && !next.input.canDiscardDraft) throw error;
			const restored = await windows.open(current, { window: popup });
			if (restored === popup && popup.chat.get()?.toString() === current.toString() && next?.input.canDiscardDraft) {
				management.discardUntitledSession(draft.draftId, { onlyIfParked: true });
			}
			throw error;
		}
	}));
}
