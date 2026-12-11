import { localize } from '../../../../nls.js';
import type { AgentRoleDefinition } from '../../../../platform/agentHost/common/agent.js';
import { getBotRoleMetadata } from '../../../../workbench/contrib/sessions/common/agentBot.js';
import type { Team, TeamRole } from '../../../../workbench/services/teams/common/team.js';
import type { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';

export interface ProjectBotCandidate {
	readonly name: string;
	readonly role: TeamRole;
	readonly description: string;
	readonly canBeDefault: boolean;
	readonly handle: string;
}

function handle(role: TeamRole): string {
	return getBotRoleMetadata(role).handle.toLowerCase();
}

export function projectBotCandidates(definitions: readonly AgentRoleDefinition[], team?: Team): ProjectBotCandidate[] {
	const existing = new Set(team?.members.map(member => handle(member.role)));
	existing.add(handle({ type: 'default' }));
	const candidates: ProjectBotCandidate[] = [];
	for (const definition of definitions) {
		const role: TeamRole = { type: 'exact', name: definition.name, source: definition.source };
		const name = definition.source.type === 'builtIn' ? getBotRoleMetadata(role).title : definition.launch === 'any' ? definition.name : undefined;
		if (!name || existing.has(handle(role))) continue;
		candidates.push({ name, role, description: definition.description, canBeDefault: definition.launch === 'any', handle: handle(role) });
	}
	return candidates;
}

export function defaultBotResponsibility(): string {
	return localize('sessions.projectBots.ashResponsibility', 'Handle new project tasks.');
}

export interface ProjectBotRoster {
	readonly name: string;
	readonly defaultTeamId?: string;
	readonly readOnlyReason?: string;
}

export interface ProjectBotCatalog {
	read(id: string): Promise<ProjectBotRoster>;
	ensureDefaultTeam?(id: string, coordinatorResponsibility: string): Promise<ProjectBotRoster>;
	removeBot?(id: string, memberId: string, expectedTeamRevision: number, coordinatorResponsibility: string): Promise<void>;
}

/** Ash is implicit until the first additional Bot joins. Each edit uses the revision returned by the previous one. */
export async function addProjectBots(
	projects: ProjectBotCatalog, teams: ITeamsManagementService, projectId: string,
	members: readonly ProjectBotCandidate[], coordinator?: ProjectBotCandidate, closed?: () => boolean,
): Promise<void> {
	if (!projects.ensureDefaultTeam || (!members.length && !coordinator)) return;
	const project = await projects.read(projectId);
	if (closed?.()) return;
	if (project.readOnlyReason) throw new Error(project.readOnlyReason);
	const current = project.defaultTeamId ? project : await projects.ensureDefaultTeam(projectId, defaultBotResponsibility());
	if (closed?.() || !current.defaultTeamId) return;
	let team = await teams.read(current.defaultTeamId);
	for (const bot of coordinator ? [coordinator, ...members] : members) {
		if (closed?.()) return;
		if (!team.members.some(member => handle(member.role) === bot.handle)) {
			team = await teams.addMember(team, bot.name, bot.description, bot.role);
		}
	}
	if (coordinator?.canBeDefault && !closed?.()) {
		const member = team.members.find(member => handle(member.role) === coordinator.handle);
		if (member && member.agentId !== team.coordinatorId) await teams.setCoordinator(team, member.agentId);
	}
}
