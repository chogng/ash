import { Lxicon } from '../../../../base/common/lxicons.js';
import { ISessionEditorWorkingSetService, projectWorkingSetKey } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableFromEvent, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { AgentWindowModeContext, getAgentWindowMode } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IProjectService, type Project, type ProjectAppearance, type ProjectMaterial, type ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISymphonyBackendService } from '../../../../platform/symphony/common/symphonyService.js';
import { duplicateProject } from './duplicateProject.js';
import { projectThreadsId, selectedProjectSummary, type CatalogProjectAppearance, type IProjectsViewService, type ProjectOrderEntry, type ProjectSortOrder, type ProjectsState } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import type { IPageWorkingSet } from '../../../../workbench/services/sessions/common/agentWindowService.js';

const sortOrderStorageKey = 'sessions.projects.sortOrder';
// Keep saved catalog project appearances in their original profile namespace.
const catalogAppearancePrefix = 'sessions.chat.projectAppearance:';

export class ProjectsViewService extends Disposable implements IProjectsViewService {
	declare readonly _serviceBrand: undefined;
	private readonly browsing = observableValue<ProjectsState>(this, { scope: 'chat', projects: [], selectedId: undefined, selected: undefined, sortOrder: 'updated', hasLoaded: false, loading: false, busy: false, message: undefined });
	public readonly state: IObservable<ProjectsState> = this.browsing;
	// A retained editor can read the selection while the same state change is reaching the dock.
	public readonly pageWorkingSet = observableFromEvent<IPageWorkingSet>(this, this.state.onDidChange, () => {
		const state = this.state.get();
		const project = selectedProjectSummary(state);
		if (project) {
			return { id: projectWorkingSetKey(state.scope, project.id), detailsContainerId: state.scope === 'code' ? projectThreadsId : undefined };
		}
		return { id: state.conversationProjectId && projectWorkingSetKey('catalog', state.conversationProjectId) };
	});
	private scopeVersion = 0;
	private loadSequence = 0;
	private reloadRequested = false;

	constructor(
		@IProjectService private readonly projects: IProjectService,
		@IStorageService private readonly storage: IStorageService,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super();
		const context = services.getOptional(IContextKeyService);
		this.patch({ scope: getAgentWindowMode(context), sortOrder: this.readSortOrder() });
		if (context) this._register(context.onDidChangeContext(event => {
			if (!event.keys.has(AgentWindowModeContext.key)) return;
			const scope = getAgentWindowMode(context);
			if (scope === this.state.get().scope) return;
			// Retained editors must never show the previous mode's projects while loading.
			this.scopeVersion++;
			this.reloadRequested = false;
			this.patch({ scope, projects: [], selectedId: undefined, conversationProjectId: undefined, selected: undefined, hasLoaded: false, busy: false, message: undefined });
			void this.reload();
		}));
		this._register(storage.onDidChangeValue(event => {
			if (event.scope !== StorageScope.PROFILE) { return; }
			if (event.key === sortOrderStorageKey) { this.patch({ sortOrder: this.readSortOrder() }); }
			else if (event.key.startsWith('sessions.projects.pinned.') || event.key.startsWith(catalogAppearancePrefix)) { this.patch({}); }
		}));
		this._register(projects.onDidChange(() => {
			if (this.state.get().busy) { this.reloadRequested = true; }
			else { void this.reload(); }
		}));
		const scheduler = services.getOptional(ISymphonyBackendService);
		const catalog = scheduler?.projects;
		if (scheduler && catalog) {
			let generation = 0;
			const refresh = async () => {
				const request = ++generation;
				const scope = await catalog.list().catch(() => undefined);
				if (this.isDisposed || request !== generation) return;
				const current = this.state.get().scheduledProjectIds;
				if (current?.size === scope?.length && (!scope || scope.every(project => current?.has(project.id)))) return;
				this.patch({ scheduledProjectIds: scope && new Set(scope.map(project => project.id)) });
			};
			this._register(scheduler.onDidChange(() => void refresh()));
			void refresh();
		}
	}

	private patch(change: Partial<ProjectsState>): void { this.browsing.set({ ...this.state.get(), ...change }); }
	private readSortOrder(): ProjectSortOrder {
		const stored = this.storage.get(sortOrderStorageKey, StorageScope.PROFILE);
		return stored === 'created' || stored === 'name' ? stored : 'updated';
	}
	public setSortOrder(sortOrder: ProjectSortOrder): void {
		this.storage.store(sortOrderStorageKey, sortOrder, StorageScope.PROFILE, StorageTarget.USER);
	}
	public getProjectAppearance(project: ProjectSummary): ProjectAppearance {
		if (project.icon || !this.state.get().scheduledProjectIds?.has(project.id)) return project;
		return { icon: Lxicon.kanban.id, color: project.color };
	}

	public getCatalogProjectAppearance(key: string): CatalogProjectAppearance {
		const storageKey = (field: keyof ProjectAppearance) => `${catalogAppearancePrefix}${field}:${key}`;
		const read = (field: keyof ProjectAppearance): string | undefined => {
			const value = this.storage.get(storageKey(field), StorageScope.PROFILE);
			return value && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,127}$/u.test(value) ? value : undefined;
		};
		const saved = { icon: read('icon'), color: read('color') };
		return {
			...saved,
			save: draft => {
				for (const field of ['icon', 'color'] as const) {
					if (draft[field] !== saved[field]) this.storage.store(storageKey(field), draft[field], StorageScope.PROFILE, StorageTarget.MACHINE);
				}
			},
		};
	}

	public isPinned(id: string): boolean { return this.storage.getBoolean(`sessions.projects.pinned.${id}`, StorageScope.PROFILE, false); }
	public togglePinned(id: string): void {
		this.storage.store(`sessions.projects.pinned.${id}`, !this.isPinned(id), StorageScope.PROFILE, StorageTarget.USER);
	}
	public showProjects(): void {
		this.loadSequence++;
		this.patch({ selectedId: undefined, conversationProjectId: undefined, selected: undefined, loading: false, message: undefined });
		void this.reload();
	}

	public async openProject(id: string): Promise<void> {
		this.patch({ selectedId: id, conversationProjectId: undefined, selected: undefined, message: undefined });
		await this.reload();
	}

	public openConversationProject(id: string): void {
		if (this.state.get().scope !== 'chat') return;
		this.loadSequence++;
		this.patch({ conversationProjectId: id, selectedId: undefined, selected: undefined, loading: false, message: undefined });
	}

	public async reload(): Promise<void> {
		const sequence = ++this.loadSequence;
		const { selectedId, scope } = this.state.get();
		this.patch({ loading: true, message: undefined });
		try {
			const projects = await this.projects.list(scope);
			if (this.isDisposed || sequence !== this.loadSequence) { return; }
			const selected = selectedId && projects.some(project => project.id === selectedId && !project.archived) ? await this.projects.read(selectedId, scope) : undefined;
			if (this.isDisposed || sequence !== this.loadSequence) { return; }
			this.patch({ projects, selected, selectedId: selected ? selectedId : undefined, hasLoaded: true, loading: false });
			// The complete list includes archived projects and reflects removals from any window or sidebar.
			this.services.getOptional(ISessionEditorWorkingSetService)?.pruneProjectWorkingSets(scope, projects);
		} catch (error) {
			if (!this.isDisposed && sequence === this.loadSequence) {
				this.patch({ loading: false, message: error instanceof Error ? error.message : localize('projects.loadFailed', 'Could not load projects. Try again.') });
			}
		}
	}

	public create(id: string, name: string, description: string, materials: readonly ProjectMaterial[], appearance?: ProjectAppearance, open = true, repositoryUrls?: readonly string[]): Promise<boolean> {
		return this.mutate(() => this.projects.create(id, name, description, materials, this.state.get().scope, appearance, repositoryUrls), () => open);
	}
	public duplicate(id: string): Promise<boolean> {
		const state = this.state.get();
		const fromList = !state.selectedId && !state.conversationProjectId;
		if (fromList ? !state.projects.some(project => project.id === id && !project.archived) : state.selected?.id !== id) {
			return Promise.resolve(false);
		}
		return this.mutate(() => duplicateProject(this.services, id, state.projects, state.scope), current => current.selectedId === state.selectedId && !current.conversationProjectId);
	}
	public update(project: Project, name: string, description: string, materials: readonly ProjectMaterial[]): Promise<boolean> {
		return this.mutate(() => this.projects.update(project, name, description, materials));
	}
	public async readProject(id: string): Promise<Project | undefined> {
		try { return await this.projects.read(id, this.state.get().scope); }
		catch (error) {
			if (!this.isDisposed) { this.patch({ message: error instanceof Error ? error.message : localize('projects.loadFailed', 'Could not load projects. Try again.') }); }
			return undefined;
		}
	}
	public archive(project: ProjectSummary): Promise<boolean> { return this.mutate(() => this.projects.archive(project)); }
	public restore(project: ProjectSummary): Promise<boolean> { return this.mutate(() => this.projects.restore(project)); }
	public async remove(project: ProjectSummary): Promise<boolean> {
		const removed = await this.mutate(() => this.projects.remove(project), undefined, project.id);
		if (removed) this.storage.remove(`sessions.projects.pinned.${project.id}`, StorageScope.PROFILE);
		return removed;
	}

	private async mutate(operation: () => Promise<Project | void>, shouldOpen?: (state: ProjectsState) => boolean, removedId?: string): Promise<boolean> {
		if (this.state.get().busy) { return false; }
		const version = this.scopeVersion;
		this.loadSequence++;
		this.patch({ busy: true, message: undefined });
		try {
			const project = await operation();
			if (this.isDisposed || version !== this.scopeVersion) { return false; }
			const state = this.state.get();
			if (project) {
				this.patch({
					projects: [...state.projects.filter(item => item.id !== project.id), project],
					...(shouldOpen?.(state) || state.selectedId === project.id ? {
						conversationProjectId: undefined,
						selectedId: project.archived ? undefined : project.id,
						selected: project.archived ? undefined : project,
					} : {}),
					loading: false,
				});
			} else {
				this.patch({
					projects: state.projects.filter(item => item.id !== removedId),
					...(state.selectedId === removedId ? { selectedId: undefined, selected: undefined } : {}),
					loading: false,
				});
			}
			return true;
		} catch (error) {
			if (!this.isDisposed && version === this.scopeVersion) {
				this.reloadRequested = false;
				await this.reload();
				if (this.isDisposed || version !== this.scopeVersion) return false;
				this.patch({ message: error instanceof Error ? error.message : localize('projects.saveFailed', 'Could not save the project. Try again.') });
			}
			return false;
		} finally {
			if (!this.isDisposed && version === this.scopeVersion) {
				this.patch({ busy: false });
				// Notifications received during a write may include changes from another window.
				if (this.reloadRequested) { this.reloadRequested = false; await this.reload(); }
			}
		}
	}

	public getProjects(): readonly ProjectSummary[] {
		const state = this.state.get();
		return state.projects.filter(project => !project.archived)
			.sort((left, right) => this.compareProjectOrder(left, right));
	}

	public compareProjectOrder(left: ProjectOrderEntry, right: ProjectOrderEntry): number {
		const pinned = Number(this.isPinned(right.id)) - Number(this.isPinned(left.id));
		const { sortOrder } = this.state.get();
		const time = sortOrder === 'updated' ? (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0)
			: sortOrder === 'created' ? (right.createdAtMs ?? 0) - (left.createdAtMs ?? 0) : 0;
		return pinned || time || left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
	}

	public getAccessibleContent(): string {
		const state = this.state.get();
		return state.selected
			? [state.selected.name, state.selected.description, ...state.selected.materials.map(material => material.name), state.message].filter(Boolean).join('\n')
			: [localize('projects.title', 'Projects'), state.message].filter(Boolean).join('\n');
	}
}
