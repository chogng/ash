import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';
import { ISessionProviderScopeService } from '../../../browser/agentHost/sessionProviderScopeService.js';
import { BotAgentRole, chatAgentForRole } from '../../../services/bot/common/agentBot.js';
import { ISessionsService } from '../../../services/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../services/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import { pickBotAgent } from './roleBot.js';
import { BotRegistry, type BotSessionTarget } from './botRegistry.js';

const issueDescription = localize('sessions.bots.issueDescription', 'Choose a repository and enter a GitHub issue. This agent requires the GitHub skill and a connection to the official GitHub MCP server.');

class TaskBotActions {
	constructor(
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsService private readonly sessionViews: ISessionsService,
		@ISessionProviderScopeService private readonly scopes: ISessionProviderScopeService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@ICommandService private readonly commands: ICommandService,
	) { }

	async pickWorkspaceAgent(target: BotSessionTarget, token: CancellationToken): Promise<ChatAgent | undefined> {
		const scope = this.scopes.getProviderScope(target.providerId);
		const catalog = await scope.services.host.session.readRoleCatalog();
		if (token.isCancellationRequested) return undefined;
		scope.assertCurrent();
		const items = catalog.agents.flatMap(agent => agent.source.type === 'directory' && agent.launch === 'any' ? [{
			label: agent.name, detail: agent.description, description: agent.resource?.path,
			agent: { name: agent.name, description: agent.description, sourceId: agent.source.id },
		}] : []);
		if (!items.length) {
			this.notifications.info(localize('sessions.bots.noWorkspaceAgents', 'No launchable agents are defined in this workspace.'));
			return undefined;
		}
		const agent = await pickBotAgent(this.quickInput, items, localize('sessions.bots.chooseWorkspaceAgent', 'Choose an agent from this workspace'), token);
		scope.assertCurrent();
		return agent;
	}

	async openWorkspaceTask(isCurrent: () => boolean, token: CancellationToken): Promise<void> {
		const target = await this.sessions.resolveNewSessionTarget();
		if (!isCurrent()) return;
		const agent = await this.pickWorkspaceAgent(target, token);
		if (agent && isCurrent()) await this.openTask(agent, isCurrent, target);
	}

	async openTask(agent: ChatAgent, isCurrent: () => boolean, target?: Awaited<ReturnType<ISessionsManagementService['resolveNewSessionTarget']>>): Promise<void> {
		const workspace = target ?? await this.sessions.resolveNewSessionTarget();
		if (!isCurrent()) return;
		const draft = this.sessionViews.openNewSession(undefined, workspace);
		this.sessions.setUntitledSessionAgent(draft.untitledSessionId, agent);
		await this.commands.executeCommand('sessions.open.code');
	}
}

BotRegistry.register({
	id: 'issue', title: localize('sessions.bots.issue', 'Issue'), icon: Lxicon.issues, avatar: '🐙',
	description: issueDescription, agent: chatAgentForRole(BotAgentRole.Issue, issueDescription)
});
BotRegistry.register({
	id: 'workspace', title: localize('sessions.bots.workspace', 'Workspace Bots'), icon: Lxicon.folder, collection: true,
	pickAgent: (services, target, token) => services.get(IInstantiationService).createInstance(TaskBotActions).pickWorkspaceAgent(target, token),
	description: localize('sessions.bots.workspaceDescription', 'Choose a workspace agent when sending the first message.')
});

registerBotItemAction({
	id: 'sessions.bots.startIssue', label: localize('sessions.bots.startIssue', 'Start Issue Task'), group: '1_bot', order: 1,
	appliesTo: bot => bot.id === 'issue',
	run: (services, { isCurrent }) => services.get(IInstantiationService).createInstance(TaskBotActions).openTask(chatAgentForRole(BotAgentRole.Issue, issueDescription), isCurrent),
});
registerBotItemAction({
	id: 'sessions.bots.chooseRole', label: localize('sessions.bots.chooseRole', 'Choose Agent'), group: '1_bot', order: 1,
	appliesTo: bot => bot.id === 'workspace',
	run: (services, { isCurrent, token }) => services.get(IInstantiationService).createInstance(TaskBotActions).openWorkspaceTask(isCurrent, token),
});
