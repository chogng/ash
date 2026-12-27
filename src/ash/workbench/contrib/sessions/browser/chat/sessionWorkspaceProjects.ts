import { encodeHex, VSBuffer } from '../../../../../base/common/buffer.js';
import { localize } from '../../../../../nls.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import type { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { projectFolders, type IProjectService, type Project } from '../../../../../platform/projects/common/projectService.js';
import { getSessionWindowMode, sessionWorkspaceUri, type ISession } from '../../../../services/sessions/common/session.js';

export async function readLocalProjects(projects: IProjectService): Promise<readonly Project[]> {
	const summaries = await projects.list('code');
	return Promise.all(summaries.map(project => projects.read(project.id, 'code')));
}

export async function readCodeFolderAssignments(service: IProjectService, grouped: readonly string[]) {
	// A legacy Code session may already belong to a Chat project. Never move it during folder repair.
	const [projects, chat] = await Promise.all([readLocalProjects(service), service.list('chat')]);
	const memberships = await Promise.all(chat.map(async project =>
		project.sessionIds ?? (project.sessionCount ? (await service.read(project.id, 'chat')).sessionIds : [])));
	const organized = new Set([...grouped, ...projects.flatMap(project => project.sessionIds), ...memberships.flat()]);
	return { projects, organized };
}

export function workspaceFolderKey(resource: URI): string {
	const path = resource.toEncodedComponents().path.replace(/\/+$/u, '') || '/';
	return extUriBiasedIgnorePathCase.getComparisonKey(resource.withEncodedPath(path));
}

export function unassignedCodeFolder(session: ISession, organized: ReadonlySet<string>): URI | undefined {
	const workspace = session.workspace.get();
	if (getSessionWindowMode(session) !== 'code' || session.isArchived.get() !== false || session.backendSessionId
		|| !workspace || organized.has(session.sessionId)) return undefined;
	const resource = sessionWorkspaceUri(workspace);
	return resource.scheme === 'file' && !resource.authority ? resource : undefined;
}

export async function projectForFolder(service: IProjectService, projects: readonly Project[], resource: URI, intent: 'open' | 'migration' = 'open'): Promise<Project> {
	const matching = projects.find(project => !project.archived
		&& projectFolders(project).some(folder => extUriBiasedIgnorePathCase.isEqual(folder, resource)));
	if (matching) return matching;
	// A folder opened in two windows at once uses the same Project creation command.
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(extUriBiasedIgnorePathCase.getComparisonKey(resource)));
	const id = `folder-${encodeHex(VSBuffer.wrap(new Uint8Array(digest)))}`;
	const name = basename(resource) || resource.fsPath;
	const materials = [{ kind: 'folder', resource, name }] as const;
	const created = await service.create(projects.some(project => project.id === id) ? generateUuid() : id, name, '', materials, 'code');
	if (intent === 'migration') return created;
	// Creation receipts outlive their projects. An explicit open can start a fresh project for the same folder.
	const current = (await service.list('code')).find(project => !project.archived
		&& (project.id === created.id || projectFolders(project).some(folder => extUriBiasedIgnorePathCase.isEqual(folder, resource))));
	return current ? service.read(current.id, 'code') : service.create(generateUuid(), name, '', materials, 'code');
}

export const newProjectLabel = () => localize('sessions.list.newProject', 'New project');
