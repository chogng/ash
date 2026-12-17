import { basename, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { isHighSurrogate } from '../../../../base/common/strings.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IMemoriesService, type MemorySummary } from '../../../../platform/memories/common/memoriesService.js';
import { IProjectService, type Project, type ProjectMaterial, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import type { Team, TeamMember } from '../../../../workbench/services/teams/common/team.js';
import { ITeamsManagementService } from '../../../../workbench/services/teams/common/teamsManagement.js';
import { IProjectMaterialFileService } from './projectMaterialFileService.js';
import { projectMaterialFile } from './projectMaterialFiles.js';
import { maxProjectNameLength } from './projectName.js';

function copyName(name: string, projects: readonly ProjectSummary[]): string {
	const names = new Set(projects.map(project => project.name));
	const suffix = localize('projects.copySuffix', 'copy');
	for (let i = 1; ; i++) {
		const ending = i === 1 ? ` ${suffix}` : ` ${suffix} ${i}`;
		const limit = maxProjectNameLength - ending.length;
		const prefix = name.slice(0, isHighSurrogate(name.charCodeAt(limit - 1)) ? limit - 1 : limit);
		const candidate = prefix.trimEnd() + ending;
		if (!names.has(candidate)) return candidate;
	}
}

function copyMaterials(source: Project): ProjectMaterial[] {
	const materials = source.materials.map(item => item.kind === 'text' ? { ...item, id: generateUuid() } : item);
	// Legacy Code roots become folder references without granting filesystem access.
	for (const resource of source.roots ?? []) {
		if (!materials.some(item => item.kind === 'folder' && extUriBiasedIgnorePathCase.isEqual(item.resource, resource))) {
			materials.push({ kind: 'folder', resource, name: basename(resource) || resource.fsPath });
		}
	}
	return materials;
}

type Cleanup = () => Promise<void>;

async function copyMemories(memories: IMemoriesService, sourceId: string, projectId: string, undo: Cleanup[]): Promise<void> {
	// A write advances the catalog revision and invalidates any remaining page cursors.
	const entries: { type: 'chatProject' | 'project'; entry: MemorySummary; }[] = [];
	for (const type of ['chatProject', 'project'] as const) {
		let cursor: string | undefined;
		do {
			const page = await memories.list({ type, projectId: sourceId }, undefined, cursor);
			for (const entry of page.memories) entries.push({ type, entry });
			cursor = page.cursor;
		} while (cursor);
	}
	for (const { type, entry } of entries) {
		const { title, body } = await memories.read(entry);
		const saved = await memories.add({ type, projectId }, title, body, generateUuid());
		undo.push(() => memories.delete(saved, generateUuid()));
	}
}

// Keep the new team's own Ash identity so removing a coordinator can still fall back to it.
async function copyRoster(teams: ITeamsManagementService, source: Team, first: TeamMember, teamId: string): Promise<void> {
	let team = await teams.read(teamId);
	if (first.role.type !== 'default' || first.name !== 'Ash') {
		team = await teams.updateMember(team, { ...first, agentId: team.coordinatorId });
	}
	if (source.description) team = await teams.updateDetails(team, team.name, source.description);
	for (const member of source.members) {
		if (member === first) continue;
		const previous = team;
		team = await teams.addMember(team, member.name, member.responsibility, member.role);
		if (member.agentId === source.coordinatorId) {
			const added = team.members.find(item => !previous.members.some(existing => existing.agentId === item.agentId))!;
			team = await teams.setCoordinator(team, added.agentId);
		}
	}
	if (source.status === 'archived') await teams.archive(team);
}

/** Copy project-owned data and link existing conversations without changing their other memberships. */
export async function duplicateProject(services: ServicesAccessor, sourceId: string, catalog: readonly ProjectSummary[]): Promise<Project> {
	const projects = services.get(IProjectService);
	const memories = services.getOptional(IMemoriesService);
	const source = await projects.read(sourceId);
	if (source.archived) throw new Error(localize('projects.conflict', 'This project changed in another window. Refresh and try again.'));

	const id = generateUuid();
	const materials = copyMaterials(source);
	const name = copyName(source.name, catalog);
	const undo: Cleanup[] = [];
	const materialFiles = materials.some(item => item.kind === 'file') ? services.getOptional(IProjectMaterialFileService) : undefined;
	using originals = materialFiles?.copies(`local:${source.id}`);
	using copies = materialFiles?.copies(`local:${id}`);
	let copy = await projects.create(id, name, source.description, materials, 'chat', { icon: source.icon, color: source.color });
	try {
		if (source.primaryFolder && !extUriBiasedIgnorePathCase.isEqual(copy.primaryFolder, source.primaryFolder)) {
			copy = await projects.update(copy, name, source.description, materials, source.primaryFolder);
		}
		for (const sessionId of source.sessionIds) copy = await projects.addSession(copy, sessionId);
		for (const conversationId of source.externalConversationIds ?? []) {
			await projects.moveExternalConversation(conversationId, undefined, id);
			copy = await projects.read(id);
		}
		if (originals && copies) {
			const files = services.get(IFileService);
			for (const item of materials) {
				if (item.kind !== 'file') continue;
				const file = projectMaterialFile(item);
				await originals.read(file, async resource => {
					const { bytes } = await files.readFileBytes(resource);
					await copies.ensure(file, async () => new Blob([new Uint8Array(bytes).buffer]));
					undo.push(() => copies.remove(file, async () => { }));
				});
			}
		}
		if (memories) await copyMemories(memories, sourceId, id, undo);
		if (source.defaultTeamId) {
			const teams = services.get(ITeamsManagementService);
			const roster = await teams.read(source.defaultTeamId);
			const first = roster.members.find(member => member.role.type === 'default' && member.name === 'Ash')
				?? roster.members.find(member => member.agentId === roster.coordinatorId);
			const unavailable = localize('projects.copyTeamFailed', 'Could not copy the project team.');
			if (!first || !projects.ensureDefaultTeam) throw new Error(unavailable);
			copy = await projects.ensureDefaultTeam(id, first.responsibility);
			const teamId = copy.defaultTeamId;
			if (!teamId || teamId === source.defaultTeamId) throw new Error(unavailable);
			undo.push(async () => {
				const team = await teams.read(teamId);
				if (team.status === 'active') await teams.archive(team);
			});
			await copyRoster(teams, roster, first, teamId);
		}
		return copy;
	} catch (error) {
		// Memory records are only accessible while their project is active.
		const cleanup = await Promise.allSettled(undo.map(remove => remove()));
		const removed = cleanup.every(result => result.status === 'fulfilled')
			&& await projects.remove(copy).then(() => true, () => false);
		if (!removed) {
			throw new Error(localize('projects.copyIncomplete', 'Could not finish copying the project. Check the incomplete copy “{0}”.', name), { cause: error });
		}
		throw error;
	}
}
