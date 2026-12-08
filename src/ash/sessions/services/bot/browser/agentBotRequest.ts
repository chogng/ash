import { localize } from '../../../../nls.js';
import type { ResolvedChatContext } from '../../../../workbench/services/chat/common/chatContextService.js';
import { agentBotHandle, agentBotRole, qualifiedAgentBotHandle, type AgentBot } from '../../../../workbench/contrib/sessions/common/agentBot.js';

export function resolveAgentBotMention(
	text: string, hasContext: boolean, listBots: () => Promise<readonly AgentBot[]>,
): Promise<AgentBot | undefined> | undefined {
	const mention = /^\s*@([^\s@]+)(?:\s+([\s\S]*))?$/u.exec(text);
	if (!mention) return undefined;
	const handle = mention[1]!;
	const message = mention[2] ?? '';
	return listBots().then(bots => {
		const matches = bots.filter(bot => {
			const candidate = agentBotHandle(bot);
			return handle.toLowerCase() === candidate.toLowerCase() || handle === qualifiedAgentBotHandle(bot)
				|| bot.kind === 'member' && handle === `${candidate}:${encodeURIComponent(bot.projectId)}`;
		});
		if (matches.length > 1) {
			throw new Error(localize('sessions.projectBots.ambiguous', 'Several Agents use this name. Choose the intended Agent from the suggestions after typing @.'));
		}
		const bot = matches[0];
		if (!bot) return undefined;
		if (!message.trim() && !hasContext) {
			throw new Error(localize('sessions.projectBots.messageRequired', 'Enter a message after the Bot name.'));
		}
		return bot;
	});
}

export function agentDelegationContext(bot: AgentBot): ResolvedChatContext {
	const target = bot.kind === 'member'
		? { project_id: bot.projectId, member_id: bot.member.agentId }
		: { agent: bot.role };
	return {
		name: localize('sessions.projectBots.delegateTo', 'Delegate to {0}', agentBotHandle(bot)),
		content: JSON.stringify({ type: 'agentMention', handle: agentBotHandle(bot), target }),
	};
}
