import { openAutomationToolResult } from '../../automations/browser/openAutomationToolResult.js';
import type { IConversationHost } from '../../../browser/windowContributions.js';
import { SessionConversationLinks } from '../../../../workbench/contrib/sessions/browser/agentHost/sessionConversationLinks.js';
import { getSessionWindowMode, isInlineFollowUp, sessionIdentity, type ISessionComposerState } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { SHOW_SESSIONS_PICKER_COMMAND_ID } from '../../../../workbench/contrib/sessions/browser/sessionsActions.js';
import { NEW_SESSION_ACTION_ID } from '../../../../workbench/contrib/sessions/common/chatConstants.js';
import { canceled } from '../../../../base/common/errors.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import { AgentWindowModeContext, getAgentWindowMode } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IChatWindowService } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { SHOW_CHAT_WORKSPACE_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { ISessionEditorWorkingSetService } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';

export function registerConversationNavigation(services: InstantiationService, lifetime: DisposableStore, primaryProviderId: string, host: IConversationHost): void {
	const view = host.sessionsView;
	const layout = host.layoutService;
	const sessions = services.get(ISessionsManagementService);
	const commandService = services.get(ICommandService);
	const notificationService = services.get(INotificationService);
	const providerScopes = services.get(ISessionProviderScopeService);
	const sessionsPart = host.sessionsPart;
	const content = sessionsPart.content;
	view.setDraftRetention(id => content.isDraftMounted(id) || services.get(IChatWindowService).hasWindowsToRestore
		|| services.get(ISessionEditorWorkingSetService).hasDraftEditors(id));
	const contextKeys = services.get(IContextKeyService);
	const isCompactChat = () => CommandsRegistry.hasCommand(SHOW_CHAT_WORKSPACE_COMMAND)
		&& contextKeys.getValue(AgentWindowModeContext.key) === 'chat';
	const isAgentSessionVisible = () => layout.isPartVisible('sessions') && !content.hasDesktopChatSource.get();
	const conversationLinks = services.createInstance(SessionConversationLinks, primaryProviderId);
	const focusConversation = (sessionId: string, threadId: string): void => {
		const selected = view.codeHost.content.get();
		if (selected.kind === 'chat' && selected.session.sessionId === sessionId && selected.chat.threadId === threadId) sessionsPart.focus();
	};
	services.registerInstance(IChatSessionNavigationService, {
		openToolResult: async (sourceSessionId, target, signal, options) => {
			const scope = providerScopes.getScope(sourceSessionId);
			const revision = view.navigationRevision;
			const connection = scope.services.host.appServer;
			const generation = connection.connectionGeneration;
			let retired = false;
			const listener = connection.onConnectionState(() => { retired = true; });
			const assertCurrent = (): void => {
				scope.assertCurrent();
				if (signal.aborted || retired || generation !== connection.connectionGeneration || revision !== view.navigationRevision) throw canceled();
			};
			try {
				assertCurrent();
				if (target.type === 'sessionTarget') {
					await scope.services.chat.readThread(target.sessionId, target.threadId);
					assertCurrent();
					const compactChat = isCompactChat();
					await view.openThread(scope.identity(target.sessionId), scope.identity(target.threadId), compactChat ? { reveal: 'code' } : options);
					if (!compactChat && !signal.aborted && !isAgentSessionVisible()) await host.showConversation();
				} else {
					await openAutomationToolResult(services, scope.providerId, target.automationId, assertCurrent);
				}
			} finally { listener.dispose(); }
		},
		createNewConversation: async options => {
			if (!options || isCompactChat()) {
				if (options?.providerId || options?.agent) return false;
				await commandService.executeCommand('sessions.newSession');
				return true;
			}
			// Select the Agent presentation before creating its mode-scoped draft.
			if (options?.focus) await commandService.executeCommand('sessions.open.code');
			const created = await commandService.executeCommand<ISessionComposerState | undefined>(NEW_SESSION_ACTION_ID, options.providerId);
			if (!created) return false;
			if (options?.agent) sessions.setUntitledSessionAgent(created.untitledSessionId, options.agent);
			if (options?.focus) sessionsPart.focus();
			return true;
		},
		showConversationHistory: () => commandService.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID),
		get revision() { return view.navigationRevision; },
		captureConnection: sessionId => conversationLinks.captureConnection(sessionId),
		prepareConversationLink: (sessionId, threadId) => conversationLinks.prepare(sessionId, threadId),
		prepareConversation: (sessionId, threadId) => conversationLinks.prepareConversation(sessionId, threadId),
		openConversationLink: async (address, options) => {
			const compactChat = isCompactChat();
			const { sessionId, threadId } = await conversationLinks.open(address, view, { ...options, reveal: compactChat ? 'code' : undefined });
			if (compactChat) return;
			const selected = view.codeHost.content.get();
			if (selected.kind !== 'chat' || selected.session.sessionId !== sessionId || selected.chat.threadId !== threadId) return;
			if (!isAgentSessionVisible()) await host.showConversation();
			focusConversation(sessionId, threadId);
		},
		getActiveConversation: () => {
			if (!isAgentSessionVisible()) return undefined;
			const selected = view.codeHost.content.get();
			return selected.kind === 'chat' ? { sessionId: selected.session.sessionId, threadId: selected.chat.threadId } : undefined;
		},
		getConversations: () => sessions.sessions.filter(session => getSessionWindowMode(session) === getAgentWindowMode(contextKeys) && session.isArchived.get() === false).flatMap(session => session.chats.get().filter(chat => chat.isArchived.get() === false && !isInlineFollowUp(chat.origin.get())).map(chat => ({ providerId: session.providerId ?? primaryProviderId, memoryNamespace: session.memoryNamespace, sessionId: session.backendSessionId ?? session.sessionId, threadId: session.backendSessionId ? providerScopes.getScope(session.sessionId).backendIdentity(chat.threadId) : chat.threadId, title: chat.title.get() ?? session.title.get() }))),
		getConversationsForReference: options => sessions.sessions.filter(session => getSessionWindowMode(session) === getAgentWindowMode(contextKeys) && (options?.includeArchived || session.isArchived.get() === false)).flatMap(session =>
			session.chats.get().filter(chat => (options?.includeArchived || chat.isArchived.get() === false) && !isInlineFollowUp(chat.origin.get())).map(chat => ({
				providerId: session.providerId ?? primaryProviderId,
				providerLabel: session.providerLabel.get(),
				sessionId: session.sessionId,
				threadId: chat.threadId,
				title: chat.title.get() ?? session.title.get(),
				updatedAt: chat.updatedAt.get()?.getTime(),
			}))),
		appendToActiveDraft: (text, media, context) => {
			const append = () => {
				content.appendToDraft(text, media);
				if (context) content.addContext(context);
				sessionsPart.focus();
			};
			// Opening the Chat entry replaces a side-by-side editor. A mounted composer already owns the draft.
			if (layout.isPartVisible('sessions') && (isAgentSessionVisible() || isCompactChat())) {
				append();
				return;
			}
			const draft = sessions.activeUntitledSession?.untitledSessionId;
			const active = sessions.active;
			void host.showConversation().then(() => {
				if (draft ? sessions.activeUntitledSession?.untitledSessionId !== draft :
					active && (sessions.activeUntitledSession || active.session.sessionId !== sessions.active?.session.sessionId || active.threadId !== sessions.active.threadId)) return;
				append();
			}).catch(error => notificationService.error(String(error)));
		},
		captureActiveDraft: () => isAgentSessionVisible() ? content.captureActiveDraft() : Promise.resolve(undefined),
		openConversation: async (sessionId, threadId, providerId) => {
			if (providerId !== undefined) {
				sessionId = sessionIdentity(providerId, sessionId, primaryProviderId);
				threadId = sessionIdentity(providerId, threadId, primaryProviderId);
			}
			if (isCompactChat() && !isAgentSessionVisible()) {
				const session = await sessions.readCatalog(sessionId);
				if (session && getSessionWindowMode(session) === 'chat' && session.backendSessionId === undefined) await host.openAshChat(sessionId, threadId);
				else await view.openThread(sessionId, threadId, { reveal: 'code' });
				return;
			}
			// Visible Code and Chat panes keep their current composition and draft owner.
			if (!isAgentSessionVisible()) await host.showConversation();
			await view.openThread(sessionId, threadId);
			focusConversation(sessionId, threadId);
		},
		openSideConversation: async (sessionId, threadId) => {
			if (isCompactChat()) {
				const source = view.chatSelection.get();
				const revision = view.navigationRevision;
				await sessions.prepareThread(sessionId, threadId);
				if (!isCompactChat() || revision !== view.navigationRevision || view.chatSelection.get() !== source) throw canceled();
			}
			if (!isAgentSessionVisible()) await host.showConversation('code');
			await view.openThread(sessionId, threadId, { sideBySide: true });
			focusConversation(sessionId, threadId);
		},
		startVoiceConversation: () => content.startVoiceConversation(),
	});
}
