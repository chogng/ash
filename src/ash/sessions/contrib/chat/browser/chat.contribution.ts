import { librarySectionRegistry } from '../../library/browser/library.js';
import { ISessionsTasksService, SessionsTasksService } from './sessionsTasksService.js';
import { ChatsWidget } from './chatsWidget.js';
import { registerEditorPane } from '../../../../workbench/browser/editor.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { NewChatInSessionsWindowAction, NewSessionFromNavigationAction } from './newSessionAction.js';
import { NewSessionFolderQuickPickAction } from './newSessionFolderQuickPickAction.js';
import { OpenSessionLinkOpenerContribution } from './openSessionLinkOpener.contribution.js';
import { BtwSlashCommandContribution } from '../../../../workbench/contrib/chat/browser/btwSlashCommand.js';
import { SideChatSlashCommandContribution } from '../../../../workbench/contrib/chat/browser/sideChatSlashCommand.js';
import { registerClearSlashCommand } from './clearSlashCommand.contribution.js';
import { EditorPaneMatch } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { SessionSideChatEditor } from './sessionSideChatEditor.js';
import { SessionSideChatEditorInput } from './sessionSideChatEditorInput.js';
import './agentHostDelegation.js';
import './chatRunAnotherVersionActions.js';
import './chatShareActions.js';
import './chatCompareResultsActions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ChatViewFactory, IChatViewFactory } from '../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { ISessionsChatViewStateService, SessionsChatViewStateService } from '../../../../workbench/contrib/sessions/browser/chat/chatViewStateService.js';
import { AGENT_SESSIONS_SCOPED_INPUT_HISTORY_SETTING } from '../../../../workbench/contrib/sessions/browser/chat/sessionsChatHistory.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { localize, localize2 } from '../../../../nls.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { NEW_SESSION_WELCOME_MESSAGES_SETTING, NEW_SESSION_WELCOME_PHRASES_SETTING } from '../../../../workbench/contrib/sessions/common/chatConstants.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { parseSessionIdentity } from '../../../../workbench/services/sessions/common/session.js';

import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IChatTipService } from '../../../../workbench/contrib/chat/browser/chatTipService.js';

import { SessionsChatCopyActionRendering } from './chatCopyActionRendering.js';
import { INativeChatModelPreferencesService, NativeChatModelPreferencesService } from './nativeChatModelPreferencesService.js';
import { ChatWorkspaceListModel, IChatWorkspaceListModel } from '../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';

registerSingleton(ISessionsTasksService, SessionsTasksService, InstantiationType.Delayed);

librarySectionRegistry.register({
	id: 'chats', order: 30, get title() { return ChatsWidget.title; },
	create: (instantiation, host) => instantiation.createInstance(ChatsWidget, host),
});

registerWorkbenchContribution(SessionsChatCopyActionRendering.ID, WorkbenchPhase.BlockStartup, accessor => accessor.get(IInstantiationService).createInstance(SessionsChatCopyActionRendering));
const clearSlashCommandId = 'sessions.chat.clearSlashCommand';
registerWorkbenchContribution(clearSlashCommandId, WorkbenchPhase.BlockStartup, registerClearSlashCommand);

export const sessionsChatContributionIds = [
	SessionsChatCopyActionRendering.ID,
	'chat.queuePickerRendering',
	SideChatSlashCommandContribution.ID,
	BtwSlashCommandContribution.ID,
	clearSlashCommandId,
	'workbench.contrib.chatSideChat',
	'workbench.contrib.chatInputSessionLinks',
] as const;

registerSingleton(IChatViewFactory, ChatViewFactory, InstantiationType.Delayed);
registerSingleton(ISessionsChatViewStateService, SessionsChatViewStateService, InstantiationType.Delayed);
registerSingleton(INativeChatModelPreferencesService, NativeChatModelPreferencesService, InstantiationType.Delayed);
registerSingleton(IChatWorkspaceListModel, ChatWorkspaceListModel, InstantiationType.Delayed);

registerAction2(NewChatInSessionsWindowAction);
registerAction2(NewSessionFromNavigationAction);
registerAction2(NewSessionFolderQuickPickAction);

registerAction2(class ResetDismissedTipsAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.resetDismissedTips',
			title: localize2('chat.tip.resetDismissed', 'Reset Dismissed Tips'),
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(IChatTipService).clearDismissedTips();
	}
});

// The window's host-aware opener must take precedence over the ambient Workbench opener.
registerWorkbenchContribution(OpenSessionLinkOpenerContribution.ID, WorkbenchPhase.BlockRestore,
	accessor => accessor.get(IInstantiationService).createInstance(OpenSessionLinkOpenerContribution));

registerEditorPane({
	id: SessionSideChatEditor.ID,
	name: localize({ bundle: 'ash', key: 'sessions.layout.sideChat' }, 'Side Chat'),
	canOpen: input => input instanceof SessionSideChatEditorInput ? EditorPaneMatch.Default : EditorPaneMatch.None,
	create: options => options.instantiationService!.createInstance(SessionSideChatEditor),
});

registerAction2(class NewChatInSessionAction extends Action2 {
	constructor() {
		super({
			id: 'sessions.chat.newInSession',
			title: localize2('sessions.nestedChat.action', 'New Parallel Task in Current Session'),
			f1: true,
			precondition: AgentWindowModeContext.isEqualTo('code'),
		});
	}

	run(accessor: ServicesAccessor): void {
		if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) !== 'code') return;
		const views = accessor.get(ISessionsService);
		const selection = views.codeHost.selection.get();
		if (selection?.kind !== 'session' || selection.active.session.isArchived.get() !== false) return;
		const { session, threadId } = selection.active;
		const { providerId } = parseSessionIdentity(session.sessionId, LOCAL_AGENT_HOST_PROVIDER_ID);
		const provider = accessor.get(ISessionsProvidersService).getProvider(providerId);
		if (!provider || !provider.forkChat) return;
		views.openNewSession(localize('sessions.nestedChat.title', 'New Parallel Task'), {
			sideBySide: true,
			providerId,
			forkSource: { sessionId: session.sessionId, threadId },
		});
	}
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).updateConfigurations({
	remove: [],
	add: [{
		id: 'sessions',
		title: localize('newSession.welcome.settingsTitle', 'New session welcome'),
		scope: ConfigurationScope.APPLICATION,
		properties: {
			[AGENT_SESSIONS_SCOPED_INPUT_HISTORY_SETTING]: {
				type: 'boolean', default: true,
				description: localize('sessions.chat.scopedInputHistory', 'Recall input history from the current Code session.'),
			},
			[NEW_SESSION_WELCOME_PHRASES_SETTING]: {
				type: 'boolean', default: true,
				description: localize('sessions.chat.experimental.welcomePhrases', 'Show rotating welcome phrases above the new-session input.'),
			},
			[NEW_SESSION_WELCOME_MESSAGES_SETTING]: {
				type: 'object', default: { mode: 'append', phrases: [] }, additionalProperties: false,
				properties: {
					mode: { type: 'string', enum: ['append', 'replace'] },
					phrases: { type: 'array', items: { type: 'string' } },
				},
				description: localize('sessions.chat.experimental.welcomeMessages', 'Customize welcome phrases. Use mode "append" to add phrases or "replace" to use only your phrases. Use ${name} to position the welcome name.'),
			},
			'accessibility.verbosity.newSessionWelcome': {
				type: 'boolean', default: true,
				description: localize('newSession.welcome.verbosity', 'Announce the welcome phrase once when a new session is shown to a screen reader.'),
			},
		},
	}],
});
