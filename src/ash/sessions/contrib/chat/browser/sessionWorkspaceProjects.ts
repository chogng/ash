import { localize } from '../../../../nls.js';
import type { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { createUuid } from '../../../../base/common/uuid.js';
import { projectFolders, type IProjectService, type Project } from '../../../../platform/projects/common/projectService.js';
import { projectNameLabel, validateProjectName } from '../../projects/browser/projectName.js';
import { sessionWorkspaceUri, type ISession } from '../../../../workbench/services/sessions/common/session.js';

export async function readLocalProjects(projects: IProjectService): Promise<readonly Project[]> {
	const summaries = await projects.list();
	return Promise.all(summaries.map(project => projects.read(project.id)));
}

export function workspaceFolderKey(resource: URI): string {
	const path = resource.toEncodedComponents().path.replace(/\/+$/u, '') || '/';
	return extUriBiasedIgnorePathCase.getComparisonKey(resource.withEncodedPath(path));
}

export function unassignedCodeFolder(session: ISession, organized: ReadonlySet<string>): URI | undefined {
	if (session.kind !== 'code' || session.status !== 'active' || session.backendSessionId
		|| !session.workspace || organized.has(session.sessionId)) return undefined;
	const resource = sessionWorkspaceUri(session.workspace);
	return resource.scheme === 'file' && !resource.authority ? resource : undefined;
}

export async function projectForFolder(service: IProjectService, projects: readonly Project[], resource: URI, intent: 'open' | 'migration' = 'open'): Promise<Project> {
	const matching = projects.find(project => !project.archived
		&& projectFolders(project).some(folder => extUriBiasedIgnorePathCase.isEqual(folder, resource)));
	if (matching) return matching;
	// A folder opened in two windows at once uses the same Project creation command.
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(extUriBiasedIgnorePathCase.getComparisonKey(resource)));
	const id = `folder-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;
	const name = basename(resource) || resource.fsPath;
	const materials = [{ kind: 'folder', resource, name }] as const;
	const created = await service.create(projects.some(project => project.id === id) ? createUuid() : id, name, '', materials, 'code');
	if (intent === 'migration') return created;
	// Creation receipts outlive their projects. An explicit open can start a fresh project for the same folder.
	const current = (await service.list()).find(project => !project.archived
		&& (project.id === created.id || projectFolders(project).some(folder => extUriBiasedIgnorePathCase.isEqual(folder, resource))));
	return current ? service.read(current.id) : service.create(createUuid(), name, '', materials, 'code');
}

export const newProjectLabel = () => localize('sessions.list.newProject', 'New project');
export const projectFromFolderLabel = () => localize('sessions.list.projectFromFolder', 'Create project from folder…');

/** A folder choice reuses an existing project. Neither choice grants directory access. */
export async function promptForLocalProject(
	choice: 'new' | 'folder', projects: IProjectService, input: IQuickInputService, files: IFileDialogService | undefined,
	isCurrent: () => boolean,
): Promise<{ project: Project; folder?: URI; } | undefined> {
	if (choice === 'folder') {
		const [folder] = await files?.showOpenDialog({
			title: projectFromFolderLabel(), canSelectFolders: true, canSelectFiles: false,
			canSelectMany: false, availableFileSystems: ['file'],
		}) ?? [];
		if (!folder || folder.scheme !== 'file' || folder.authority || !isCurrent()) return;
		const available = await readLocalProjects(projects);
		if (isCurrent()) return { project: await projectForFolder(projects, available, folder), folder };
		return;
	}
	const name = await input.input({
		title: newProjectLabel(), placeHolder: projectNameLabel(),
		validateInput: async value => validateProjectName(value.trim()),
	});
	if (name?.trim() && isCurrent()) return { project: await projects.create(createUuid(), name.trim(), '', []) };
}
