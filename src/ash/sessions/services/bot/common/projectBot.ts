import { localize } from '../../../../nls.js';
import type { AgentRoleSelection } from '../../../../platform/agentHost/common/agent.js';
import type { StartTurnOptions, Thread } from '../../../../workbench/services/chat/common/chatService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import type { TeamMember } from '../../teams/common/team.js';

interface ProjectBotScope {
	readonly projectId: string;
	readonly projectName: string;
}

export interface ProjectMemberBot extends ProjectBotScope {
	readonly kind: 'member';
	readonly member: TeamMember;
}

export type ProjectBot = ProjectMemberBot | (ProjectBotScope & {
	readonly kind: 'action';
	readonly id: string;
	readonly handle: string;
});

/** A contribution receives an addressed request in the source Thread. */
export interface IProjectBotRequestHandler {
	/** An action exposed by its contribution in every eligible project. */
	readonly handle?: string;
	validate?(request: Pick<StartTurnOptions, 'contexts' | 'skills'>): void;
	submit(source: IActiveSessionThread, thread: Thread, request: {
		readonly text: string;
		readonly commandId: string;
		requireCurrent(): void;
	}): Promise<void>;
}

export const ProjectBotRole = {
	Advisor: 'advisor',
	Issue: 'issue',
} as const;
export const codeReviewProjectBotHandle = 'CodeReview';

interface IProjectBotMetadata {
	/** The mention stays stable across locale changes and Team display names. */
	readonly handle: string;
	readonly title?: string;
	readonly handler?: string;
}

const defaultBot: IProjectBotMetadata = { handle: 'Ash' };
const builtInBots: ReadonlyMap<string, IProjectBotMetadata> = new Map([
	[ProjectBotRole.Advisor, {
		handle: 'Advisor',
		get title() { return localize('sessions.projectBots.advisor', 'Advisor'); },
		handler: ProjectBotRole.Advisor,
	}],
	[ProjectBotRole.Issue, {
		handle: 'Issue',
		get title() { return localize('sessions.projectBots.issue', 'Issue'); },
	}],
]);

export function getProjectBotMetadata(role: AgentRoleSelection): IProjectBotMetadata {
	if (role.type === 'default') return defaultBot;
	return (role.source.type === 'builtIn' ? builtInBots.get(role.name) : undefined)
		?? { handle: role.name };
}

export function projectBotHandle(bot: ProjectBot): string {
	return bot.kind === 'action' ? bot.handle : getProjectBotMetadata(bot.member.role).handle;
}

const reservedHandles = new Set([codeReviewProjectBotHandle.toLowerCase(), ...[defaultBot, ...builtInBots.values()].map(bot => bot.handle.toLowerCase())]);

export function isReservedProjectBotHandle(name: string): boolean {
	return reservedHandles.has(name.toLowerCase());
}
