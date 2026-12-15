import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import type { ChatAgent } from '../../../../workbench/services/chat/common/chatService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import type { IBotEntry } from './bot.js';
import { IBotsViewState } from './botsViewState.js';
import { pickFolderRole } from './roleConversation.js';

async function openRoleDraft(services: ServicesAccessor, bot: IBotEntry, select: () => Promise<ChatAgent | undefined> | ChatAgent | undefined): Promise<void> {
	const views = services.get(ISessionsService);
	const sessions = services.get(ISessionsManagementService);
	const commands = services.get(ICommandService);
	const agent = await select();
	if (!agent) return;
	const draft = views.openNewSession(undefined, bot.target);
	sessions.setUntitledSessionAgent(draft.untitledSessionId, agent);
	await commands.executeCommand('sessions.open.code', 'conversation');
}

registerBotItemAction({
	id: 'sessions.bots.startIssue', label: localize2('sessions.bots.startIssue', 'Start Issue Task'), icon: Lxicon.issues, group: 'navigation', order: 2,
	appliesTo: bot => bot.id === 'issue',
	run: (services, { bot }) => openRoleDraft(services, bot, () => bot.agent),
});
registerBotItemAction({
	id: 'sessions.bots.chooseRole', label: localize2('sessions.bots.chooseRole', 'Choose Agent'), icon: Lxicon.account, group: 'navigation', order: 2,
	appliesTo: bot => bot.id === 'workspace',
	run: (services, { bot, token, isCurrent }) => openRoleDraft(services, bot, async () => {
		const agent = await pickFolderRole(bot, services.get(IBotsViewState).entries.get(), services.get(IQuickInputService), token);
		return isCurrent() ? agent : undefined;
	}),
});
