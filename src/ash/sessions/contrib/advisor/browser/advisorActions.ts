import { localize, localize2 } from '../../../../nls.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { CONFIGURE_ADVISOR_COMMAND_ID } from '../../../../workbench/contrib/advisor/browser/advisor.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { registerBotItemAction } from '../../bot/browser/botActions.js';
import { activeCodeThread } from '../../bot/browser/botsViewState.js';

async function requireAdvisor(scopes: ISessionProviderScopeService, sessionId: string): Promise<void> {
	const scope = scopes.getScope(sessionId);
	const config = await scope.services.chat.readAdvisorDefault();
	scope.assertCurrent();
	if (!config?.enabled) {
		throw new Error(localize('sessions.bots.advisorDisabled', 'Choose an Advisor model with Configure Advisor before asking a question.'));
	}
}

registerBotItemAction({
	id: 'sessions.bots.configureAdvisor', label: localize2('sessions.bots.configureAdvisor', 'Configure Advisor'), icon: Lxicon.gear, group: '4_manage', order: 2,
	appliesTo: bot => bot.id === 'advisor',
	run: async services => { await services.get(ICommandService).executeCommand(CONFIGURE_ADVISOR_COMMAND_ID); },
});
registerBotItemAction({
	id: 'sessions.bots.askAdvisor', label: localize2('sessions.bots.askAdvisor', 'Ask Advisor'), icon: Lxicon.commentDiscussion, group: 'navigation', order: 2,
	appliesTo: bot => bot.id === 'advisor', enabled: services => !!activeCodeThread(services.get(ISessionsManagementService)),
	run: async (services, { isCurrent, token }) => {
		const scopes = services.get(ISessionProviderScopeService);
		const views = services.get(ISessionsService);
		const commands = services.get(ICommandService);
		const quickInput = services.get(IQuickInputService);
		const chat = services.get(IChatService);
		const active = activeCodeThread(services.get(ISessionsManagementService));
		if (!active) return;
		const sessionId = active.session.sessionId;
		const threadId = active.threadId;
		await requireAdvisor(scopes, sessionId);
		if (!isCurrent()) return;
		const question = await quickInput.input({
			title: localize('sessions.bots.askAdvisor', 'Ask Advisor'),
			placeHolder: localize('sessions.bots.advisorQuestion', 'Enter a question about the current Code session'),
			validateInput: async value => value.trim() ? undefined : localize('sessions.bots.advisorQuestionRequired', 'Enter a question.'),
		}, token);
		if (!question?.trim() || !isCurrent()) return;
		const { thread } = await chat.readThread(sessionId, threadId, { type: 'latest', turnLimit: 1 });
		if (!isCurrent()) return;
		await chat.consultAdvisor({ sessionId, threadId, expectedSequence: thread.sequence, question });
		if (isCurrent()) {
			await views.openSession(sessionId, threadId);
			await commands.executeCommand('sessions.open.code', 'conversation');
		}
	},
});
