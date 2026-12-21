import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { registerBotItemAction } from './botActions.js';
import type { IBotEntry } from './bot.js';

async function openRoleDraft(services: ServicesAccessor, bot: IBotEntry): Promise<void> {
	const views = services.get(ISessionsService);
	const sessions = services.get(ISessionsManagementService);
	const commands = services.get(ICommandService);
	const draft = views.openNewSession(undefined, bot.target);
	sessions.setUntitledSessionAgent(draft.untitledSessionId, bot.agent);
	await commands.executeCommand('sessions.open.code', 'conversation');
}

registerBotItemAction({
	id: 'sessions.bots.startIssue', label: localize2('sessions.bots.startIssue', 'Start Issue Task'), icon: Lxicon.issues, group: 'navigation', order: 2,
	appliesTo: bot => bot.id === 'issue',
	run: (services, { bot }) => openRoleDraft(services, bot),
});
