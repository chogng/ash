import type { IObservable } from '../../../../../base/common/observable.js';
import type { Project, ProjectAppearance, ProjectMaterial, ProjectScope, ProjectSummary } from '../../../../../platform/projects/common/projectService.js';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import { localize } from '../../../../../nls.js';
import type { IPageWorkingSet } from '../../../../services/sessions/common/agentWindowService.js';

export const projectThreadsId = 'workbench.sessions.auxiliaryBar.projectThreads';
export const projectContextId = 'workbench.sessions.auxiliaryBar.projectContext';

export type ProjectSortOrder = 'updated' | 'created' | 'name';

export type ProjectOrderEntry = Pick<ProjectSummary, 'id' | 'name' | 'updatedAtMs' | 'createdAtMs'>;

export interface CatalogProjectAppearance extends ProjectAppearance {
	save(draft: ProjectAppearance): void;
}

export interface ProjectsState {
	readonly scope: ProjectScope;
	readonly projects: readonly ProjectSummary[];
	readonly scheduledProjectIds?: ReadonlySet<string>;
	readonly selectedId: string | undefined;
	readonly conversationProjectId?: string;
	readonly selected: Project | undefined;
	readonly sortOrder: ProjectSortOrder;
	readonly hasLoaded: boolean;
	readonly loading: boolean;
	readonly busy: boolean;
	readonly message: string | undefined;
}

/** Keep the editor and its dock on the same catalog item while its full record loads. */
export function selectedProjectSummary(state: ProjectsState): ProjectSummary | undefined {
	return state.selected ?? (state.loading && state.selectedId !== undefined
		? state.projects.find(project => project.id === state.selectedId && !project.archived)
		: undefined);
}

/** Projects navigation and view state for the current Agent Window mode. */
export interface IProjectsViewService {
	readonly _serviceBrand: undefined;
	readonly state: IObservable<ProjectsState>;
	readonly pageWorkingSet: IObservable<IPageWorkingSet>;
	setSortOrder(sortOrder: ProjectSortOrder): void;
	openProject(id: string): Promise<void>;
	openConversationProject(id: string): void;
	showProjects(): void;
	reload(): Promise<void>;
	create(id: string, name: string, description: string, materials: readonly ProjectMaterial[], appearance?: ProjectAppearance, open?: boolean, repositoryUrls?: readonly string[]): Promise<boolean>;
	duplicate(id: string): Promise<boolean>;
	update(project: Project, name: string, description: string, materials: readonly ProjectMaterial[]): Promise<boolean>;
	readProject(id: string): Promise<Project | undefined>;
	archive(project: ProjectSummary): Promise<boolean>;
	restore(project: ProjectSummary): Promise<boolean>;
	remove(project: ProjectSummary): Promise<boolean>;
	getProjectAppearance(project: ProjectSummary): ProjectAppearance;
	getCatalogProjectAppearance(key: string): CatalogProjectAppearance;
	isPinned(id: string): boolean;
	togglePinned(id: string): void;
	getProjects(): readonly ProjectSummary[];
	compareProjectOrder(left: ProjectOrderEntry, right: ProjectOrderEntry): number;
	getAccessibleContent(): string;
}

export const IProjectsViewService = createServiceIdentifier<IProjectsViewService>('projectsService');

export const maxProjectNameLength = 200;

export function projectNameLabel(): string {
	return localize('projects.appearanceProject', 'Project name');
}

export function validateProjectName(name: string): string | undefined {
	return name && name.length <= maxProjectNameLength
		? undefined
		: localize('projects.invalidName', 'Enter a name with 1 to {0} characters.', maxProjectNameLength);
}
