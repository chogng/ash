import './media/chatWindow.css';
import { autorun, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IEditorPartsService } from '../../../../workbench/browser/parts/editor/editorParts.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { CodeConversationPageContext, SessionBrowserTabsAvailableContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionEditorWorkingSetService } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { EditorParts } from '../../../browser/parts/editorParts.js';
import type { URI } from '../../../../base/common/uri.js';
import { ISessionsConversationService } from '../../../../workbench/services/sessions/common/sessionsConversation.js';
import { IInstantiationService, refineServiceDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { EmptyEditorGroupAddTab } from '../../../../workbench/browser/parts/sessions/emptyEditorGroupAddTab.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { IChatWindow, IChatWindowContent, IChatWindowProvider } from '../../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import type { AgentSessionView, SessionsGridContent } from '../../../../workbench/contrib/sessions/browser/parts/sessionsGridContent.js';
import { ISessionDraftsService } from '../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { getSessionChatWindowChoices, readSessionChatResource, resolveSessionChat, SessionsChatWindowProvider as RetainedChatWindowProvider } from '../../../../workbench/contrib/sessions/browser/sessionsChatWindowProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionHostService, SessionChatWindowHost } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { ChatWindowHasChatContext, ChatWindowHasUnsentComposerContext } from '../common/chatWindows.js';
import { ChatWindowSessionDropTarget } from './chatWindowSessionDropTarget.js';

const ISessionsGridContent = refineServiceDecorator<ISessionsConversationService, SessionsGridContent>(ISessionsConversationService);

/** The grid retains live views. Picker, drop and restore can also address a thread the grid has never shown. */
export class SessionsChatWindowProvider extends RetainedChatWindowProvider<AgentSessionView> {
	readonly editorOptions: IChatWindowProvider['editorOptions'] = {
		chat: { groupViewOptions: { menuIds: { tabsBarAddTab: Menus.ChatWindowAddChat } } },
		terminals: { groupViewOptions: { menuIds: { tabsBarAddTab: Menus.ChatWindowAddTerminal } } },
		main: {
			groupViewOptions: { menuIds: { tabsBarAddTab: Menus.ChatWindowAddTab } },
			createEmptyState: (context, instantiation) => instantiation.createInstance(EmptyEditorGroupAddTab, context, Menus.ChatWindowAddTab),
		},
	};

	constructor(
		@ISessionsGridContent private readonly grid: SessionsGridContent,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionHostService private readonly hosts: ISessionHostService,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super(management, grid.chatWindowViews, view => view.currentSelection, view => grid.getChatWindowContent(view), undefined,
			// Compact Chat drafts require the input scope of their original page.
			() => getSessionChatWindowChoices(management, true, services.get(ISessionDraftsService).drafts.get()
				.map(item => item.draft).filter(draft => draft.mode !== 'chat')));
	}

	override resolveContent(resource: URI): IChatWindowContent | undefined {
		if (this.grid.isDisposed) return;
		const retained = super.resolveContent(resource);
		if (retained) return retained;
		const target = readSessionChatResource(resource);
		const selection = target && resolveSessionChat(this.management, target);
		if (selection) return this.grid.getChatWindowContent(this.grid.getChatWindowView(selection));
	}

	getEditorsToMove(resource: URI) {
		const target = readSessionChatResource(resource);
		if (!target || 'draftId' in target || target.sideThread || !this.services.get(IContextKeyService).getValue(CodeConversationPageContext.key)) return [];
		const state = this.services.getOptional(ISessionEditorWorkingSetService)?.restoreState.get();
		if (!state?.owner || state.restoring || state.applying || state.owner.sessionResource.path !== '/' + target.sessionId
			|| (state.owner.chatResource && state.owner.chatResource.path !== '/' + target.threadId)) return [];
		const editors = this.services.get(IEditorPartsService);
		if (!(editors instanceof EditorParts) || editors.mainPart.hasProductPage) return [];
		return editors.documentGroups.flatMap(group => group.inputs.filter(input => editors.mainPart.isDocument(input)).map(input => ({ group, input })));
	}

	bindWindow(window: IChatWindow, container: HTMLElement, context: IContextKeyService) {
		container.classList.add('ash-sessions-window');
		const resources = new DisposableStore();
		SessionBrowserTabsAvailableContext.bindTo(context).set(!!this.services.getOptional(IBrowserViewWorkbenchService));
		const hasChat = ChatWindowHasChatContext.bindTo(context);
		const unsent = ChatWindowHasUnsentComposerContext.bindTo(context);
		const host = new SessionChatWindowHost(window.windowId, id => this.management.getDraftSession(id));
		const catalog = observableSignalFromEvent(this, this.management.onDidChange);
		resources.add(autorun(reader => {
			const chat = window.chat.read(reader);
			const target = chat && readSessionChatResource(chat);
			if (target) catalog.read(reader);
			const selection = target && resolveSessionChat(this.management, target);
			host.show(selection);
			context.bufferChangeEvents(() => {
				hasChat.set(!!selection);
				unsent.set(selection?.kind === 'untitled');
			});
		}));
		resources.add(this.services.createInstance(ChatWindowSessionDropTarget, window, container, host));
		resources.add(this.hosts.registerHost(host, container));
		return resources;
	}
}
