import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { SymphonyProjectDetails, SymphonyProjectRecord } from '../../../../platform/symphony/common/symphonyService.js';
import { ISymphonyBackendService, type ISymphonyBackend, type ISymphonyProjectCatalog } from '../../../../platform/symphony/common/symphonyService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { SymphonyControl, SymphonyConversation, SymphonyMessage, SymphonySnapshot, SymphonySubmitMode, SymphonyTaskTarget, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';

export const SymphonyNavigationId = 'sessions.navigation.symphony';
export const SymphonyProjectsViewId = SymphonyNavigationId + '.view';
export const SymphonyMonitorResource = URI.from({ scheme: 'ash-symphony', path: '/monitor' });
const projectSelectionKey = 'sessions.symphony.projectId';
const issueSelectionKey = 'sessions.symphony.selected';
const sortOrderKey = 'sessions.symphony.sortOrder';
const pinKeyPrefix = 'sessions.symphony.projectPin.';

export type SymphonyProjectSortOrder = 'updated' | 'created' | 'name';

interface SymphonySidebarPreferences {
	readonly sortOrder: SymphonyProjectSortOrder;
	readonly pinned: readonly string[];
}

export interface SymphonyProject {
	readonly id: string;
	readonly projectRecord: SymphonyProjectRecord;
	readonly directory?: string;
	readonly workflows: readonly SymphonyWorkflow[];
}

export interface SymphonyViewState extends SymphonySnapshot {
	readonly projects: readonly SymphonyProject[];
	readonly archivedProjects: readonly SymphonyProjectRecord[];
	readonly project: SymphonyProject | undefined;
	readonly loaded: boolean;
	readonly canCreateProject: boolean;
	readonly showWelcome: boolean;
	readonly selected: string | undefined;
	readonly description: string;
	readonly messages: readonly SymphonyMessage[];
	readonly loading: boolean;
	readonly error: string | undefined;
}
export interface ISymphonyService {
	readonly state: IObservable<SymphonyViewState>;
	readonly sidebarPreferences: IObservable<SymphonySidebarPreferences>;
	readonly projectCatalog: ISymphonyProjectCatalog | undefined;
	readonly available: boolean;
	watch(): IDisposable;
	refresh(): Promise<void>;
	setProjectSortOrder(order: SymphonyProjectSortOrder): void;
	setProjectPinned(id: string, pinned: boolean): void;
	selectProject(id: string): void;
	createProject(id: string, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord | undefined>;
	editProject(project: SymphonyProjectRecord, details: SymphonyProjectDetails): Promise<boolean>;
	archiveProject(project: SymphonyProjectRecord): Promise<boolean>;
	restoreProject(project: SymphonyProjectRecord): Promise<boolean>;
	select(id: string): void;
	configure(path: string, projectId: string): Promise<boolean>;
	submit(target: SymphonyTaskTarget, title: string, prompt: string, mode: SymphonySubmitMode, projectId: string): Promise<boolean>;
	control(id: string, control: SymphonyControl): Promise<void>;
	enable(workflowId: string, enabled: boolean): Promise<void>;
	pull(workflowId: string): Promise<void>;
}
export const ISymphonyService = createServiceIdentifier<ISymphonyService>('symphonyService');

export function projectIssues(conversations: readonly SymphonyConversation[], project: SymphonyProject | undefined): readonly SymphonyConversation[] {
	if (!project) return [];
	const workflows = new Set(project.workflows.map(workflow => workflow.id));
	return conversations.filter(item => workflows.has(item.workflowId));
}

function sourceFolderKey(resource: URI): string {
	const path = resource.toEncodedComponents().path.replace(/\/+$/u, '') || '/';
	return extUriBiasedIgnorePathCase.getComparisonKey(resource.withEncodedPath(path));
}

function projectBoards(workflows: readonly SymphonyWorkflow[], catalog: readonly SymphonyProjectRecord[]): readonly SymphonyProject[] {
	const directories = new Map<string, SymphonyWorkflow[]>();
	for (const workflow of workflows) {
		const key = sourceFolderKey(URI.file(workflow.directory));
		let group = directories.get(key);
		if (!group) directories.set(key, group = []);
		group.push(workflow);
	}

	return catalog.map(projectRecord => {
		const folders = projectRecord.sourceFolders;
		const keys = new Set(folders.map(sourceFolderKey));
		return {
			id: 'project:' + projectRecord.id, projectRecord, directory: folders[0]?.fsPath,
			workflows: [...keys].flatMap(key => directories.get(key) ?? []),
		};
	});
}

/** Window-local presentation cache. Core owns messages/usage and Symphony owns scheduling. */
export class SymphonyService extends Disposable implements ISymphonyService {
	private readonly view = observableValue<SymphonyViewState>(this, { workflows: [], conversations: [], projects: [], archivedProjects: [], project: undefined, loaded: false, canCreateProject: false, showWelcome: false, selected: undefined, description: '', messages: [], loading: false, error: undefined });
	public readonly sidebarPreferences = observableValue<SymphonySidebarPreferences>(this, { sortOrder: 'updated', pinned: [] });
	public readonly state = this.view;
	public readonly available: boolean;
	private watchers = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private refreshing: Promise<void> | undefined;
	private catalog: Promise<readonly SymphonyProjectRecord[]> | undefined;
	private commandError: string | undefined;
	private selectionGeneration = 0;
	private pollingGeneration = 0;

	constructor(
		@ISymphonyBackendService private readonly backend: ISymphonyBackend | undefined,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		this.sidebarPreferences.set(this.readSidebarPreferences());
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && (event.key === sortOrderKey || event.key.startsWith(pinKeyPrefix))) {
				this.sidebarPreferences.set(this.readSidebarPreferences());
			}
		}));
		this.available = !!backend;
		if (backend) this._register(backend.onDidChange(() => {
			this.catalog = undefined;
			if (this.watchers) void this.refresh();
		}));
		this._register(toDisposable(() => clearTimeout(this.timer)));
	}

	public watch(): IDisposable {
		if (++this.watchers === 1) { void this.poll(++this.pollingGeneration); }
		return toDisposable(() => { if (--this.watchers === 0) { this.pollingGeneration++; clearTimeout(this.timer); this.timer = undefined; } });
	}
	private async poll(generation: number): Promise<void> {
		await this.refresh();
		if (!this.isDisposed && this.watchers && this.available && generation === this.pollingGeneration) { this.timer = setTimeout(() => { void this.poll(generation); }, 1000); }
	}
	public refresh(): Promise<void> {
		if (this.refreshing) { return this.refreshing; }
		this.refreshing = this.read().finally(() => { this.refreshing = undefined; });
		return this.refreshing;
	}
	private readSidebarPreferences(): SymphonySidebarPreferences {
		const order = this.storage.get(sortOrderKey, StorageScope.PROFILE);
		return {
			sortOrder: order === 'created' || order === 'name' ? order : 'updated',
			pinned: this.storage.keys(StorageScope.PROFILE, StorageTarget.USER)
				.filter(key => key.startsWith(pinKeyPrefix)).map(key => key.slice(pinKeyPrefix.length)),
		};
	}
	public setProjectSortOrder(sortOrder: SymphonyProjectSortOrder): void {
		this.storage.store(sortOrderKey, sortOrder, StorageScope.PROFILE, StorageTarget.USER);
	}
	public setProjectPinned(id: string, pinned: boolean): void {
		const key = pinKeyPrefix + id;
		if (pinned) this.storage.store(key, true, StorageScope.PROFILE, StorageTarget.USER);
		else this.storage.remove(key, StorageScope.PROFILE);
	}
	private async read(): Promise<void> {
		const backend = this.backend;
		if (!backend) { this.view.set({ ...this.view.get(), error: localize('symphony.unavailable', 'Connect Ash to an App Server with Symphony support to schedule tasks.') }); return; }
		let generation = this.selectionGeneration;
		try {
			// The scheduler polls every second. Refresh the separate project catalog on notifications.
			const projectCatalog = backend.projects;
			const catalog = projectCatalog ? this.catalog ??= projectCatalog.list() : undefined;
			const [snapshot, summaries] = await Promise.all([backend.read(), catalog]);
			if (this.isDisposed) { return; }
			const previous = this.view.get();
			const projects = projectBoards(snapshot.workflows, summaries?.filter(project => !project.archived) ?? []);
			const archivedProjects = summaries?.filter(project => project.archived) ?? [];
			const canCreateProject = summaries !== undefined;
			const showWelcome = canCreateProject && !projects.length;
			const projectId = previous.project?.projectRecord.id ?? this.storage.get(projectSelectionKey, StorageScope.WORKSPACE);
			const project = projects.find(project => project.projectRecord.id === projectId) ?? projects[0];
			if (canCreateProject && this.storage.get(projectSelectionKey, StorageScope.WORKSPACE) !== project?.projectRecord.id) {
				this.storage.store(projectSelectionKey, project?.projectRecord.id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
			const preferred = previous.loaded ? previous.selected : this.storage.get(issueSelectionKey, StorageScope.WORKSPACE);
			this.updateSelection({ ...previous, ...snapshot, projects, archivedProjects, loaded: true, canCreateProject, showWelcome, error: this.commandError }, project, preferred);
			const { selected } = this.view.get();
			generation = this.selectionGeneration;
			const feed = selected ? await backend.messages(selected) : undefined;
			if (this.isDisposed || generation !== this.selectionGeneration) { return; }
			const conversations = feed ? snapshot.conversations.map(item => item.id === selected ? feed.conversation : item) : snapshot.conversations;
			this.view.set({ ...this.view.get(), conversations, description: feed?.description ?? '', messages: feed?.messages ?? [], error: this.commandError });
		} catch (error) { this.catalog = undefined; if (!this.isDisposed && generation === this.selectionGeneration) { this.view.set({ ...this.view.get(), error: String(error) }); } }
	}
	private updateSelection(state: SymphonyViewState, project: SymphonyProject | undefined, preferred: string | undefined): void {
		const issues = projectIssues(state.conversations, project);
		const selected = issues.find(item => item.id === preferred)?.id ?? issues[0]?.id;
		const changed = state.selected !== selected;
		if (changed) this.selectionGeneration++;
		this.view.set({ ...state, project, selected, ...(changed ? { description: '', messages: [] } : {}) });
	}
	public selectProject(id: string): void {
		const state = this.view.get();
		const project = state.projects.find(project => project.id === id);
		if (!project) return;
		this.storage.store(projectSelectionKey, project.projectRecord.id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.updateSelection(state, project, state.selected);
		this.persistIssueSelection(state.selected);
	}
	public select(id: string): void {
		const state = this.view.get();
		if (state.selected === id) return;
		this.updateSelection(state, state.project, id);
		this.persistIssueSelection(state.selected);
	}
	private persistIssueSelection(previous: string | undefined): void {
		const { selected } = this.view.get();
		if (selected === previous) return;
		this.storage.store(issueSelectionKey, selected, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		void (this.refreshing ?? Promise.resolve()).then(() => {
			if (!this.isDisposed) return this.refresh();
		});
	}
	private async mutate(action: () => Promise<unknown>): Promise<boolean> {
		if (this.view.get().loading || this.isDisposed || !this.available) return false;
		this.commandError = undefined;
		this.view.set({ ...this.view.get(), loading: true, error: undefined });
		try { await action(); await (this.refreshing ?? Promise.resolve()); await this.refresh(); return true; }
		catch (error) { if (!this.isDisposed) { this.commandError = String(error); this.view.set({ ...this.view.get(), error: this.commandError }); } return false; }
		finally { if (!this.isDisposed) { this.view.set({ ...this.view.get(), loading: false }); } }
	}
	public get projectCatalog(): ISymphonyProjectCatalog | undefined { return this.backend?.projects; }

	public async createProject(id: string, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord | undefined> {
		const projects = this.projectCatalog;
		if (!projects) return;
		let created: SymphonyProjectRecord | undefined;
		await this.mutate(async () => {
			created = await projects.create(id, details);
			this.catalog = undefined;
		});
		if (created) this.selectProject('project:' + created.id);
		return created;
	}

	public async editProject(project: SymphonyProjectRecord, details: SymphonyProjectDetails): Promise<boolean> {
		const projects = this.projectCatalog;
		if (!projects) return false;
		return this.mutate(async () => {
			await projects.edit(project, details);
			this.catalog = undefined;
		});
	}

	public async archiveProject(project: SymphonyProjectRecord): Promise<boolean> {
		const projects = this.projectCatalog;
		if (!projects) return false;
		return this.mutate(async () => {
			await projects.archive(project);
			this.catalog = undefined;
		});
	}

	public async restoreProject(project: SymphonyProjectRecord): Promise<boolean> {
		const projects = this.projectCatalog;
		if (!projects) return false;
		return this.mutate(async () => {
			await projects.restore(project);
			this.catalog = undefined;
		});
	}

	// An accepted workflow or issue is durable. A failure to save its canonical
	// folder to the Symphony project must not prompt a second submission to the scheduler.
	private async attachProjectFolder(projectId: string, directory: string): Promise<void> {
		const projects = this.projectCatalog;
		if (!projects) return;
		await this.mutate(async () => {
			const project = await projects.read(projectId);
			const resource = URI.file(directory);
			const key = sourceFolderKey(resource);
			if (project.sourceFolders.some(folder => sourceFolderKey(folder) === key)) return;
			await projects.addSourceFolder(project, resource);
			this.catalog = undefined;
		});
	}
	public async configure(path: string, projectId: string): Promise<boolean> {
		const existing = new Set(this.view.get().workflows.map(workflow => workflow.id));
		let imported: SymphonyWorkflow | undefined;
		const configured = await this.mutate(async () => {
			const snapshot = await this.backend!.configure(path);
			const added = snapshot.workflows.filter(workflow => !existing.has(workflow.id));
			imported = snapshot.workflows.find(workflow => !workflow.builtin && workflow.path === path) ?? (added.length === 1 ? added[0] : undefined);
		});
		if (configured && imported) await this.attachProjectFolder(projectId, imported.directory);
		return configured;
	}
	public async submit(target: SymphonyTaskTarget, title: string, prompt: string, mode: SymphonySubmitMode, projectId: string): Promise<boolean> {
		let created: SymphonyConversation | undefined;
		const submitted = await this.mutate(async () => {
			created = await this.backend!.submit(target, title, prompt, mode);
		});
		if (submitted && created) {
			const { workflowId, id } = created;
			const workflow = this.view.get().workflows.find(workflow => workflow.id === workflowId);
			if (workflow && 'directory' in target) await this.attachProjectFolder(projectId, workflow.directory);
			const project = this.view.get().project;
			if (project?.projectRecord.id === projectId && project.workflows.some(workflow => workflow.id === workflowId)) {
				this.select(id);
			}
		}
		return submitted;
	}
	public async control(id: string, control: SymphonyControl): Promise<void> { await this.mutate(() => this.backend!.control(id, control)); }
	public async enable(workflowId: string, enabled: boolean): Promise<void> { await this.mutate(() => this.backend!.enable(workflowId, enabled)); }
	public async pull(workflowId: string): Promise<void> { await this.mutate(() => this.backend!.pull(workflowId)); }
}
