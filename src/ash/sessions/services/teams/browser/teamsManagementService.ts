import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import type { Team, TeamCommand, TeamMember, TeamMessage, TeamRole, TeamRun } from '../../../../workbench/services/teams/common/team.js';
import type { ITeamsProvider } from '../common/teamsProvider.js';
import type { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';

const softwareTeamId = 'team:builtin:software-development';

/** Localized names become editable profile data when the roster is created. */
function softwareDevelopmentTeam(): Extract<TeamCommand, { type: 'create'; }> {
	const member = (id: string, name: string, responsibility: string): TeamMember =>
		({ agentId: `agent:software-development:${id}`, name, responsibility, role: { type: 'default' } });
	const lead = member('01-project-manager', localize('sessions.teams.software.projectManager', 'Project manager'),
		localize('sessions.teams.software.coordinate', 'Assign work by specialty, resolve blockers and report verified results.'));
	return {
		type: 'create',
		name: localize('sessions.teams.software.name', 'Software development team'),
		description: localize('sessions.teams.software.description', 'Builds features and fixes bugs with design, testing and independent code review.'),
		coordinatorId: lead.agentId,
		members: [
			lead,
			member('02-product-manager', localize('sessions.teams.software.productManager', 'Product manager'),
				localize('sessions.teams.software.requirements', 'Clarify user needs, scope and acceptance criteria.')),
			member('03-architect', localize('sessions.teams.software.architect', 'Software architect'),
				localize('sessions.teams.software.design', 'Design interfaces and identify dependencies and risks.')),
			member('04-engineer', localize('sessions.teams.software.engineer', 'Software engineer'),
				localize('sessions.teams.software.implement', 'Implement changes and run focused checks.')),
			member('05-tester', localize('sessions.teams.software.tester', 'Test engineer'),
				localize('sessions.teams.software.test', 'Test acceptance criteria and edge cases, and document regressions.')),
			member('06-reviewer', localize('sessions.teams.software.reviewer', 'Code reviewer'),
				localize('sessions.teams.software.review', 'Review changes independently without editing files. Report defects and their impact.')),
		],
	};
}

/** Owns Team catalog state and user commands in the Agents window. */
export class TeamsManagementService implements ITeamsManagementService {
	declare readonly _serviceBrand: undefined;
	private readonly currentTeams = observableValue<readonly Team[]>('teams', []);
	private refreshVersion = 0;
	readonly teams: IObservable<readonly Team[]> = this.currentTeams;

	constructor(private readonly provider: ITeamsProvider) { }

	async refresh(): Promise<void> {
		const version = ++this.refreshVersion;
		let teams = await this.provider.list();
		if (version !== this.refreshVersion) { return; }
		if (!teams.some(team => team.teamId === softwareTeamId)) {
			// Create the entire roster at revision zero. Another window may win the
			// race, including one using a different language. Never reset an existing team.
			try {
				const created = await this.provider.apply(`team-command:${generateUuid()}`, softwareTeamId, 0, softwareDevelopmentTeam());
				teams = [...teams, created];
			} catch (error) {
				teams = await this.provider.list();
				if (!teams.some(team => team.teamId === softwareTeamId)) {
					if (version === this.refreshVersion) { this.currentTeams.set(teams); }
					throw error;
				}
			}
		}
		if (version === this.refreshVersion) { this.currentTeams.set(teams); }
	}

	read(teamId: string): Promise<Team> { return this.provider.read(teamId); }

	async create(name: string, description: string, coordinatorName: string, responsibility: string, role: TeamRole = { type: 'default' }): Promise<Team> {
		const coordinator: TeamMember = { agentId: `agent:${generateUuid()}`, name: coordinatorName, responsibility, role };
		const team = await this.provider.apply(`team-command:${generateUuid()}`, `team:${generateUuid()}`, 0, {
			type: 'create', name, description, coordinatorId: coordinator.agentId, members: [coordinator],
		});
		await this.refresh();
		return team;
	}

	async addMember(team: Team, name: string, responsibility: string, role: TeamRole = { type: 'default' }): Promise<Team> {
		const member: TeamMember = { agentId: `agent:${generateUuid()}`, name, responsibility, role };
		return this.apply(team, { type: 'addMember', member });
	}

	async updateMember(team: Team, member: TeamMember): Promise<Team> { return this.apply(team, { type: 'updateMember', member }); }
	async updateDetails(team: Team, name: string, description: string): Promise<Team> { return this.apply(team, { type: 'updateDetails', name, description }); }
	async removeMember(team: Team, agentId: string): Promise<Team> { return this.apply(team, { type: 'removeMember', agentId }); }
	async setCoordinator(team: Team, agentId: string): Promise<Team> { return this.apply(team, { type: 'setCoordinator', agentId }); }
	async archive(team: Team): Promise<Team> { return this.apply(team, { type: 'archive' }); }
	async restore(team: Team): Promise<Team> { return this.apply(team, { type: 'restore' }); }

	async startRun(team: Team, objective: string): Promise<TeamRun> {
		return this.provider.startRun(`team-command:${generateUuid()}`, `team-run:${generateUuid()}`, team.teamId, team.revision, objective);
	}

	listRuns(teamId: string): Promise<readonly TeamRun[]> { return this.provider.listRuns(teamId); }
	listMessages(teamId: string, readerId: string): Promise<readonly TeamMessage[]> { return this.provider.listMessages(teamId, readerId); }
	postMessage(teamId: string, runId: string | null, senderId: string, receiverId: string | null, text: string): Promise<TeamMessage> {
		return this.provider.postMessage(`team-message:${generateUuid()}`, teamId, runId, senderId, receiverId, text);
	}

	private async apply(team: Team, command: Parameters<ITeamsProvider['apply']>[3]): Promise<Team> {
		const changed = await this.provider.apply(`team-command:${generateUuid()}`, team.teamId, team.revision, command);
		await this.refresh();
		return changed;
	}
}
