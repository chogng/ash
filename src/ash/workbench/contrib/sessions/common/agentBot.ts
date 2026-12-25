import { localize } from '../../../../nls.js';
import type { AgentRoleSelection } from '../../../../platform/agentHost/common/agent.js';
import type { ChatAgent } from '../../../services/chat/common/chatService.js';
import type { TeamMember } from '../../../services/teams/common/team.js';
import type { ResolvedChatContext } from '../../../services/chat/common/chatContextService.js';

export interface ProjectMemberBot {
	readonly kind: 'member';
	readonly projectId: string;
	readonly projectName: string;
	readonly member: TeamMember;
	readonly requiredSkills?: readonly string[];
}

export interface RoleBot {
	readonly kind: 'role';
	readonly role: Extract<AgentRoleSelection, { type: 'exact'; }>;
	readonly description: string;
	readonly requiredSkills?: readonly string[];
}

export type AgentBot = ProjectMemberBot | RoleBot;

export const BotAgentRole = {
	Advisor: { type: 'exact', name: 'advisor', source: { type: 'builtIn' } },
	Issue: { type: 'exact', name: 'issue', source: { type: 'builtIn' } },
	Reviewer: { type: 'exact', name: 'code-review', source: { type: 'builtIn' } },
} as const satisfies Record<string, AgentRoleSelection>;

export function agentRoleKey(role: AgentRoleSelection): string {
	if (role.type === 'default') return JSON.stringify([role.type]);
	return JSON.stringify([role.source.type, role.source.type === 'directory' ? role.source.id : undefined, role.name]);
}

export function agentBotRole(bot: AgentBot): AgentRoleSelection {
	return bot.kind === 'member' ? bot.member.role : bot.role;
}

export function chatAgentForRole(role: RoleBot['role'], description: string): ChatAgent {
	return {
		name: role.name, description,
		...(role.source.type === 'builtIn' ? { builtIn: true as const }
			: role.source.type === 'user' ? { userDefined: true as const } : { sourceId: role.source.id }),
	};
}

interface IBotRoleMetadata {
	readonly handle: string;
	readonly title?: string;
}

const defaultBot: IBotRoleMetadata = { handle: 'Ash' };
const builtInBots: ReadonlyMap<string, IBotRoleMetadata> = new Map([
	[BotAgentRole.Advisor.name, {
		handle: 'Advisor',
		get title() { return localize('sessions.projectBots.advisor', 'Advisor'); },
	}],
	[BotAgentRole.Issue.name, {
		handle: 'Issue',
		get title() { return localize('sessions.projectBots.issue', 'Issue'); },
	}],
	[BotAgentRole.Reviewer.name, {
		handle: 'Reviewer',
		get title() { return localize('sessions.bots.reviewer', 'Reviewer'); },
	}],
]);

export function getBotRoleMetadata(role: AgentRoleSelection): IBotRoleMetadata {
	if (role.type === 'default') return defaultBot;
	return (role.source.type === 'builtIn' ? builtInBots.get(role.name) : undefined)
		?? { handle: role.name };
}

export function agentBotHandle(bot: AgentBot): string {
	return getBotRoleMetadata(agentBotRole(bot)).handle.trim().replace(/\s+/gu, '-').replace(/[@:]/gu, encodeURIComponent);
}

export function userBotConversationKey(name: string): string {
	return `sessions.bots.lastConversation.${name}`;
}

export function qualifiedAgentBotHandle(bot: AgentBot): string {
	const handle = agentBotHandle(bot);
	return bot.kind === 'member'
		? `${handle}:${encodeURIComponent(bot.projectId)}:${encodeURIComponent(bot.member.agentId)}`
		: `${handle}:role:${encodeURIComponent(agentRoleKey(bot.role))}`;
}

const reservedHandles = new Set([defaultBot, ...builtInBots.values()].map(bot => bot.handle.toLowerCase()));

export function isReservedAgentBotHandle(name: string): boolean {
	return reservedHandles.has(name.toLowerCase());
}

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
		? { member_id: bot.member.agentId }
		: { agent: bot.role };
	return {
		name: localize('sessions.projectBots.delegateTo', 'Delegate to {0}', agentBotHandle(bot)),
		content: JSON.stringify({ type: 'agentMention', handle: agentBotHandle(bot), target }),
	};
}
