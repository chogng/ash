import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { SessionsViewSelection } from '../../../../services/sessions/browser/visibleSessions.js';
import { AgentSessionsControl } from '../../../chat/browser/agentSessions/agentSessionsControl.js';
import type { IAgentSession } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import type { IChatViewSessionsListControl } from '../../../chat/browser/widgetHosts/viewPane/chatViewSessionsList.js';
import { getSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { ISessionsListModelService } from '../sessionsListModelService.js';
import { createSessionItemActions, createSessionWorkspaceActions } from '../views/sessionsListActions.js';

/** Resolves actions for the row whose menu was opened, independently of the active tab. */
export class ChatViewSessionsListProvider {
	constructor(
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsListModelService private readonly listModel: ISessionsListModelService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService,
	) { }

	create(container: HTMLElement, openInNewWindow: (selection: SessionsViewSelection) => Promise<void>): IChatViewSessionsListControl {
		return this.instantiation.createInstance(AgentSessionsControl, container, {
			getActions: (item: IAgentSession) => {
				const selection = this.resolve(item.target);
				if (!selection) return [];
				const workspaceActions = selection.kind === 'session'
					? createSessionWorkspaceActions(selection.active.session.sessionId, selection.active.threadId, this.sessions, this.commands)
					: [];
				return [...workspaceActions, ...createSessionItemActions(selection, this.commands, this.listModel, this.notifications, {
					openInNewWindow: () => openInNewWindow(selection),
				})];
			},
		});
	}

	private resolve(target: IAgentSession['target']): SessionsViewSelection | undefined {
		if ('untitledSessionId' in target) {
			const session = this.sessions.untitledSessions.find(draft => draft.untitledSessionId === target.untitledSessionId);
			return session && { kind: 'untitled', session };
		}
		const session = getSessionById(this.sessions, target.sessionId);
		if (!session) return undefined;
		const threadId = target.threadId ?? session.mainChat.get()?.threadId ?? session.chats.get()[0]?.threadId;
		return threadId ? { kind: 'session', active: { session, threadId } } : undefined;
	}
}
