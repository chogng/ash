import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { derived, observableValue, type IObservable } from '../../../../base/common/observable.js';
import { extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { parseGitHubLinkPath } from '../../../../platform/github/common/githubUrls.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import {
	ISymphonyBackendService, type ISymphonyBackend, type ISymphonyProjectCatalog,
	type SymphonyAutomation, type SymphonyBoardStage, type SymphonyControl, type SymphonyConversation, type SymphonyDisplayOptions,
	type SymphonyIssueEditor, type SymphonyIssueTarget, type SymphonyIssueUpdate, type SymphonyIssueSettingChange, type SymphonyMessage, type SymphonyProjectDetails, type SymphonyProjectRecord, type SymphonyPullTarget,
	type SymphonySnapshot, type SymphonySubmitMode, type SymphonyTaskTarget, type SymphonyWorkflow,
} from '../../../../platform/symphony/common/symphonyService.js';
import { defaultDisplay, readDisplay, sameDisplay } from './symphonyDisplay.js';

export const SymphonyNavigationId = 'sessions.navigation.symphony';
export const SymphonyProjectsViewId = SymphonyNavigationId + '.view';
export const SymphonyMonitorResource = URI.from({ scheme: 'ash-symphony', path: '/monitor' });
const projectSelectionKey = 'sessions.symphony.projectId';
const issueSelectionKey = 'sessions.symphony.selected';
const sortOrderKey = 'sessions.symphony.sortOrder';
const pinKeyPrefix = 'sessions.symphony.projectPin.';
const displayKeyPrefix = 'sessions.symphony.display.';

export type SymphonyProjectSortOrder = 'updated' | 'created' | 'name';

export interface SymphonySidebarPreferences {
	readonly sortOrder: SymphonyProjectSortOrder;
	readonly pinned: readonly string[];
}

export interface SymphonyProject {
	readonly id: string;
	readonly projectRecord: SymphonyProjectRecord;
	readonly directory?: string;
	readonly workflows: readonly SymphonyWorkflow[];
}

export function sortedProjects(projects: readonly SymphonyProject[], { pinned, sortOrder }: SymphonySidebarPreferences, query = ''): SymphonyProject[] {
	const time = ({ projectRecord }: SymphonyProject): number => sortOrder === 'updated' ? projectRecord.updatedAtMs ?? 0
		: sortOrder === 'created' ? projectRecord.createdAtMs ?? 0 : 0;
	const pins = new Set(pinned);
	const matches = projects.filter(project => !query || project.projectRecord.name.toLocaleLowerCase().includes(query));
	return matches.sort((left, right) => Number(pins.has(right.id)) - Number(pins.has(left.id))
		|| time(right) - time(left) || left.projectRecord.name.localeCompare(right.projectRecord.name) || left.id.localeCompare(right.id));
}

export interface SymphonyViewState extends SymphonySnapshot {
	readonly projects: readonly SymphonyProject[];
	readonly archivedProjects: readonly SymphonyProjectRecord[];
	readonly project: SymphonyProject | undefined;
	readonly loaded: boolean;
	readonly canCreateProject: boolean;
	readonly selected: string | undefined;
	readonly description: string;
	readonly messages: readonly SymphonyMessage[];
	readonly loading: boolean;
	readonly error: string | undefined;
}
export type PublicationResult = { id: string; identifier: string; } | { id: string; error: string; };
interface PendingPull {
	readonly projectId: string;
	readonly target: SymphonyPullTarget;
}

export interface ISymphonyService {
	readonly state: IObservable<SymphonyViewState>;
	readonly sidebarPreferences: IObservable<SymphonySidebarPreferences>;
	readonly display: IObservable<SymphonyDisplayOptions>;
	setDisplay(display: SymphonyDisplayOptions | undefined): void;
	setDefaultDisplay(): Promise<void>;
	readonly projectCatalog: ISymphonyProjectCatalog | undefined;
	readonly available: boolean;
	watch(): IDisposable;
	refresh(): Promise<void>;
	setProjectSortOrder(order: SymphonyProjectSortOrder): void;
	setProjectPinned(id: string, pinned: boolean): void;
	selectProject(id: string | undefined): void;
	createProject(id: string, details: SymphonyProjectDetails): Promise<SymphonyProjectRecord | undefined>;
	editProject(project: SymphonyProjectRecord, details: SymphonyProjectDetails): Promise<boolean>;
	deleteProject(project: SymphonyProjectRecord): Promise<boolean>;
	archiveProject(project: SymphonyProjectRecord): Promise<boolean>;
	restoreProject(project: SymphonyProjectRecord): Promise<boolean>;
	select(id: string): void;
	readIssue(target: SymphonyIssueTarget, token: CancellationToken): Promise<SymphonyIssueEditor>;
	updateIssue(target: SymphonyIssueTarget, expectedRevision: string, change: SymphonyIssueUpdate): Promise<boolean>;
	publish(projectId: string, repository: string, ids: readonly string[], onResult: (result: PublicationResult) => void): Promise<boolean>;
	submit(target: SymphonyTaskTarget, title: string, prompt: string, mode: SymphonySubmitMode, projectId: string): Promise<boolean>;
	control(id: string, control: SymphonyControl, planTurnId?: string): Promise<void>;
	updateIssueSetting(change: SymphonyIssueSettingChange): Promise<void>;
	enable(workflowId: string, enabled: boolean, settings: { projectId: string; automation?: SymphonyAutomation; }): Promise<boolean>;
	pull(project: SymphonyProjectRecord, target: SymphonyPullTarget): Promise<boolean>;
}
export const ISymphonyService = createServiceIdentifier<ISymphonyService>('symphonyService');

export type SymphonyBoardColumn = SymphonyBoardStage | 'backlog' | 'humanReview';

/** Local issues can wait for dispatch or acceptance. Tracked issues follow the tracker's review state. */
export function issueColumn(item: SymphonyConversation): SymphonyBoardColumn {
	if (item.pendingPlanTurnId) return 'humanReview';
	if (item.stage === 'todo' && item.status === 'paused' && (item.issueState === undefined || item.backlog)) return 'backlog';
	if (item.stage === 'inReview' && (item.issueState === undefined || item.issueState.trim().toLowerCase() === 'human review')) return 'humanReview';
	return item.stage;
}

export function projectIssues(conversations: readonly SymphonyConversation[], project: SymphonyProject | undefined): readonly SymphonyConversation[] {
	if (!project) return [];
	const workflows = new Set(project.workflows.map(workflow => workflow.id));
	// Older jobs carry only the workflow. A shared directory alone cannot
	// establish ownership once the scheduler records the issuing project.
	return conversations.filter(item => item.projectId ? item.projectId === project.projectRecord.id : workflows.has(item.workflowId));
}

export function projectIssueCounts(projects: readonly SymphonyProject[], conversations: readonly SymphonyConversation[]) {
	const counts = new Map<string, { pending: number; running: number; review: number; }>();
	const workflowOwners = new Map<string, string[]>();
	for (const project of projects) {
		const id = project.projectRecord.id;
		counts.set(id, { pending: 0, running: 0, review: 0 });
		for (const workflow of project.workflows) {
			const owners = workflowOwners.get(workflow.id);
			if (owners) owners.push(id);
			else workflowOwners.set(workflow.id, [id]);
		}
	}
	for (const issue of conversations) {
		const column = issueColumn(issue);
		const owners = issue.projectId ? [issue.projectId] : workflowOwners.get(issue.workflowId);
		if (!owners) continue;
		for (const id of owners) {
			const count = counts.get(id);
			if (!count) continue;
			switch (column) {
				case 'backlog': case 'todo': case 'attention': count.pending++; break;
				case 'inProgress': count.running++; break;
				case 'humanReview': count.review++; break;
			}
		}
	}
	return counts;
}

function sourceFolderKey(resource: URI): string {
	const path = resource.toEncodedComponents().path.replace(/\/+$/u, '') || '/';
	return extUriBiasedIgnorePathCase.getComparisonKey(resource.withEncodedPath(path));
}

/** Canonical GitHub identity for HTTPS, SSH and scp-style project remotes. */
export function githubRepository(value: string): string | undefined {
	const path = /^(?:(?:https?|git|ssh):\/\/(?:git@)?github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)\/?$/iu.exec(value.trim())?.[1];
	if (!path) return undefined;
	const target = parseGitHubLinkPath('/' + path.replace(/\.git$/iu, ''));
	return target?.kind === 'repository' && ![target.owner, target.repo].some(part => part === '.' || part === '..')
		? (target.owner + '/' + target.repo).toLowerCase() : undefined;
}

export function githubRepositories(project: SymphonyProjectRecord): string[] {
	return [...new Set(project.repositoryUrls.map(githubRepository).filter((repo): repo is string => !!repo))];
}

export function publishableIssues(project: SymphonyProjectRecord, issues: readonly SymphonyConversation[], repository?: string): readonly SymphonyConversation[] {
	const repositories = githubRepositories(project);
	if (!repositories.length || (repository !== undefined && !repositories.includes(repository))) return [];
	// A folder shared by multiple projects is insufficient authority to publish a legacy issue.
	return issues.filter(item => item.projectId === project.id && item.issueState === undefined);
}

function pathName(path: string): string {
	return path.split(/[\\/]/u).filter(Boolean).at(-1) || path;
}

export function sourceName(workflow: SymphonyWorkflow): string {
	return workflow.repository ?? pathName(workflow.directory);
}

export type SymphonyRepositorySource = SymphonyWorkflow & { readonly projectId: string; readonly repository: string; readonly automation: SymphonyAutomation; };

export function syncIntervals(current: number | undefined): readonly number[] {
	const minutes = new Set([10, 15, 30, 60]);
	if (current !== undefined && current >= 10) minutes.add(current);
	return [...minutes].sort((a, b) => a - b);
}

export function configurableSources(project: SymphonyProject): readonly SymphonyRepositorySource[] {
	return project.workflows.filter((source): source is SymphonyRepositorySource =>
		source.projectId === project.projectRecord.id && !!source.repository && !!source.automation);
}

export function pullSources(project: SymphonyProject) {
	const sources = project.workflows.filter(workflow => workflow.tracker === 'github');
	const linked = new Set(sources.map(source => source.repository?.toLowerCase()));
	const repos = githubRepositories(project.projectRecord).filter(repo => !linked.has(repo));
	return [
		...sources.map(source => ({ label: source.repository ?? source.directory, workflow: source })),
		...Array.from(repos, label => ({ label, workflow: undefined })),
	];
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
		const repos = new Set(githubRepositories(projectRecord));
		return {
			id: 'project:' + projectRecord.id, projectRecord, directory: folders[0]?.fsPath,
			workflows: [
				...workflows.filter(workflow => workflow.projectId === projectRecord.id),
				...[...keys].flatMap(key => directories.get(key) ?? []).filter(workflow => !workflow.projectId
					&& (workflow.tracker !== 'github' || (!!workflow.repository && repos.has(workflow.repository)))),
			],
		};
	});
}

/** Window-local presentation cache. Core owns messages/usage and Symphony owns scheduling. */
export class SymphonyService extends Disposable implements ISymphonyService {
	private readonly view = observableValue<SymphonyViewState>(this, { workflows: [], conversations: [], projects: [], archivedProjects: [], project: undefined, loaded: false, canCreateProject: false, selected: undefined, description: '', messages: [], loading: false, error: undefined });
	public readonly sidebarPreferences = observableValue<SymphonySidebarPreferences>(this, { sortOrder: 'updated', pinned: [] });
	public readonly state = this.view;
	private readonly displayProject = this.view.map(state => state.project?.projectRecord);
	private readonly displayRevision = observableValue(this, 0);
	public readonly display = derived(reader => {
		const project = this.displayProject.read(reader);
		if (!project) return defaultDisplay;
		this.displayRevision.read(reader);
		return readDisplay(this.storage.get(displayKeyPrefix + project.id, StorageScope.PROFILE)) ?? project.defaultDisplay ?? defaultDisplay;
	});
	public readonly available: boolean;
	private watchers = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private refreshing: Promise<void> | undefined;
	private catalog: Promise<readonly SymphonyProjectRecord[]> | undefined;
	private commandError: string | undefined;
	private selectionGeneration = 0;
	private pollingGeneration = 0;
	private readonly pendingPulls = new Set<PendingPull>();
	private readonly pullWatch = this._register(new MutableDisposable<IDisposable>());

	constructor(
		@ISymphonyBackendService private readonly backend: ISymphonyBackend | undefined,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		this.sidebarPreferences.set(this.readSidebarPreferences());
		this._register(storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key === displayKeyPrefix + this.view.get().project?.projectRecord.id) {
				this.displayRevision.set(this.displayRevision.get() + 1);
			}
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
	public setDisplay(display: SymphonyDisplayOptions | undefined): void {
		const project = this.view.get().project?.projectRecord;
		if (!project) return;
		const key = displayKeyPrefix + project.id;
		if (!display || sameDisplay(display, project.defaultDisplay ?? defaultDisplay)) this.storage.remove(key, StorageScope.PROFILE);
		else this.storage.store(key, JSON.stringify(display), StorageScope.PROFILE, StorageTarget.USER);
	}
	public async setDefaultDisplay(): Promise<void> {
		const project = this.view.get().project?.projectRecord;
		const catalog = this.projectCatalog;
		if (!project || !catalog) return;
		const display = this.display.get();
		await catalog.setDefaultDisplay(project, display);
		this.catalog = undefined;
		await this.refreshing;
		if (this.isDisposed) return;
		await this.refresh();
		// A newer local edit or a different project's override must survive this request.
		const key = displayKeyPrefix + project.id;
		const current = readDisplay(this.storage.get(key, StorageScope.PROFILE));
		if (!this.isDisposed && current && sameDisplay(current, display)) this.storage.remove(key, StorageScope.PROFILE);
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
			// An in-flight read can still contain the result of the previous pull.
			const pulls = [...this.pendingPulls];
			const [snapshot, summaries] = await Promise.all([backend.read(), catalog]);
			if (this.isDisposed) { return; }
			this.finishPulls(pulls, snapshot.workflows);
			const previous = this.view.get();
			const projects = projectBoards(snapshot.workflows, summaries?.filter(project => !project.archived) ?? []);
			const archivedProjects = summaries?.filter(project => project.archived) ?? [];
			const canCreateProject = summaries !== undefined;
			// An empty selection is the catalog. Only restore a saved board when first gaining access.
			const projectId = previous.canCreateProject ? previous.project?.projectRecord.id : this.storage.get(projectSelectionKey, StorageScope.WORKSPACE);
			const project = projects.find(project => project.projectRecord.id === projectId);
			if (canCreateProject && !project && projectId && this.storage.get(projectSelectionKey, StorageScope.WORKSPACE) === projectId) {
				this.storage.store(projectSelectionKey, undefined, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			}
			const preferred = previous.loaded ? previous.selected : this.storage.get(issueSelectionKey, StorageScope.WORKSPACE);
			this.updateSelection({ ...previous, ...snapshot, projects, archivedProjects, loaded: true, canCreateProject, error: this.commandError }, project, preferred);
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
		const changed = state.selected !== selected || this.view.get().conversations.find(item => item.id === selected)?.pendingPlanTurnId
			!== issues.find(item => item.id === selected)?.pendingPlanTurnId;
		if (changed) this.selectionGeneration++;
		this.view.set({ ...state, project, selected, ...(changed ? { description: '', messages: [] } : {}) });
	}
	public selectProject(id: string | undefined): void {
		const state = this.view.get();
		const project = state.projects.find(project => project.id === id);
		if (id !== undefined && !project) return;
		this.storage.store(projectSelectionKey, project?.projectRecord.id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.updateSelection(state, project, state.selected ?? this.storage.get(issueSelectionKey, StorageScope.WORKSPACE));
		if (project) this.persistIssueSelection(state.selected);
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
	private async mutate(action: () => Promise<unknown>, failure: 'inline' | 'notification' = 'inline'): Promise<boolean> {
		if (this.view.get().loading || this.isDisposed || !this.available) return false;
		this.commandError = undefined;
		this.view.set({ ...this.view.get(), loading: true, error: undefined });
		try { await action(); await (this.refreshing ?? Promise.resolve()); await this.refresh(); return true; }
		catch (error) {
			if (this.isDisposed) return false;
			if (failure === 'notification') this.notifications.error(toErrorMessage(error));
			else {
				this.commandError = String(error);
				this.view.set({ ...this.view.get(), error: this.commandError });
			}
			return false;
		}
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

	public async deleteProject(project: SymphonyProjectRecord): Promise<boolean> {
		const projects = this.projectCatalog;
		if (!projects) return false;
		return this.mutate(async () => {
			await projects.delete(project);
			this.catalog = undefined;
			this.setProjectPinned('project:' + project.id, false);
			this.storage.remove(displayKeyPrefix + project.id, StorageScope.PROFILE);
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

	// An accepted issue is durable. A failure to save its canonical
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
	public async submit(target: SymphonyTaskTarget, title: string, prompt: string, mode: SymphonySubmitMode, projectId: string): Promise<boolean> {
		let created: SymphonyConversation | undefined;
		const submitted = await this.mutate(async () => {
			created = await this.backend!.submit(target, title, prompt, mode, projectId);
		});
		if (submitted && created) {
			const { workflowId, id } = created;
			const workflow = this.view.get().workflows.find(workflow => workflow.id === workflowId);
			if (workflow) await this.attachProjectFolder(projectId, workflow.directory);
			const project = this.view.get().project;
			if (project?.projectRecord.id === projectId && project.workflows.some(workflow => workflow.id === workflowId)) {
				this.select(id);
			}
		}
		return submitted;
	}
	public async readIssue(target: SymphonyIssueTarget, token: CancellationToken): Promise<SymphonyIssueEditor> {
		if (!this.backend || this.isDisposed) throw new Error(localize('symphony.backendUnavailable', 'This host does not support the built-in Symphony scheduler.'));
		return this.backend.readIssue(target, token);
	}
	public updateIssue(target: SymphonyIssueTarget, expectedRevision: string, change: SymphonyIssueUpdate): Promise<boolean> {
		return this.mutate(() => this.backend!.updateIssue(target, expectedRevision, change));
	}
	public async publish(projectId: string, repository: string, ids: readonly string[], onResult: (result: PublicationResult) => void): Promise<boolean> {
		const backend = this.backend;
		const state = this.view.get();
		const project = state.project?.projectRecord;
		if (!backend || !ids.length) return false;
		const issues = project?.id === projectId ? publishableIssues(project, state.conversations, repository) : [];
		const eligible = new Set(issues.map(item => item.id));
		let failed = false;
		const submitted = await this.mutate(async () => {
			for (const id of new Set(ids)) {
				if (this.isDisposed) return;
				let result: PublicationResult;
				try {
					if (!eligible.has(id)) throw new Error(localize('symphony.publishUnavailable', 'This issue is no longer available for publication in this project.'));
					const issue = await backend.publish(projectId, id, repository);
					result = { id, identifier: issue.identifier };
				} catch (error) {
					failed = true;
					result = { id, error: error instanceof Error ? error.message : String(error) };
				}
				onResult(result);
			}
		});
		return submitted && !failed && !this.isDisposed;
	}
	public async control(id: string, control: SymphonyControl, planTurnId?: string): Promise<void> { await this.mutate(() => this.backend!.control(id, control, planTurnId)); }
	public async updateIssueSetting(change: SymphonyIssueSettingChange): Promise<void> {
		if (!this.backend || this.isDisposed) return;
		// The server commits one field at a time. A blur followed by a toggle must save both.
		await this.backend.updateIssueSetting(change);
		await this.refreshing;
		if (!this.isDisposed) await this.refresh();
	}
	public async enable(workflowId: string, enabled: boolean, settings: { projectId: string; automation?: SymphonyAutomation; }): Promise<boolean> {
		return this.mutate(() => this.backend!.enable(workflowId, enabled, settings));
	}
	private finishPulls(pulls: readonly PendingPull[], workflows: readonly SymphonyWorkflow[]): void {
		if (!pulls.length) return;
		const failed = new Set<SymphonyWorkflow>();
		for (const pull of pulls) {
			const { target, projectId } = pull;
			const source = workflows.find(workflow => workflow.projectId === projectId && ('workflowId' in target
				? workflow.id === target.workflowId : workflow.repository === target.repository));
			if (source?.pullRequested) continue;
			this.pendingPulls.delete(pull);
			if (source?.pullError) failed.add(source);
		}
		if (!this.pendingPulls.size) this.pullWatch.clear();
		for (const source of failed) {
			this.notifications.error(localize('symphony.workflowError', '{0}: {1}', sourceName(source), source.pullError));
		}
	}
	public async pull(project: SymphonyProjectRecord, target: SymphonyPullTarget): Promise<boolean> {
		return this.mutate(async () => {
			// Let the scheduler validate the repository and host directory before
			// saving either in the catalog. Retries coalesce into the same pull.
			await this.backend!.pull(target, project.id);
			// Only the window that requested this pull reports its result, even if the board closes.
			if (!this.isDisposed) {
				this.pendingPulls.add({ projectId: project.id, target });
				this.pullWatch.value ??= this.watch();
			}
			if ('workflowId' in target) return;
			const addRepository = !project.repositoryUrls.some(url => githubRepository(url) === target.repository);
			const addFolder = !project.sourceFolders.length;
			const projects = this.projectCatalog;
			if (projects && (addRepository || addFolder)) {
				await projects.edit(project, {
					...project,
					repositoryUrls: addRepository ? [...project.repositoryUrls, 'https://github.com/' + target.repository] : project.repositoryUrls,
					sourceFolders: addFolder ? [URI.file(target.directory)] : project.sourceFolders,
				});
				this.catalog = undefined;
			}
		}, 'notification');
	}
}
