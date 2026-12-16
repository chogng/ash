import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { languagePackCatalog as chineseCatalog } from '../../../../../../../.build/desktop/localization/localizationCatalog.zh-CN.js';
import { ISessionFolderTrustRetryService, SessionFolderTrustRetryService } from '../../../../services/workspace/browser/sessionFolderTrustRetryService.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import type { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { resetNlsResolver, setNlsMessages } from '../../../../../nls.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileKind, FileNotFoundError, IFileService, type IFileChangeEvent } from '../../../../../platform/files/common/files.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { ILocalGitService, type GitWorktreeWatchEvent } from '../../../../../platform/git/common/localGitService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, type IActionListItem, type IActionListDelegate } from '../../../../../platform/actionWidget/browser/actionList.js';
import type { IAction } from '../../../../../base/common/actions.js';
import { IQuickInputService, type IInputOptions } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkspacesService, type IRecent } from '../../../../../platform/workspaces/common/workspaces.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IProjectService, type Project } from '../../../../../platform/projects/common/projectService.js';
import { AgentWindowModeContext } from '../../../../common/contextkeys.js';
import type { IChatWidgetModel } from '../../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { ISessionFolderAuthorizationService } from '../../../../services/workspace/common/sessionFolderAuthorizationService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsRecentWorkspacesService, SessionsRecentWorkspacesService } from '../../../../../workbench/contrib/sessions/browser/sessionsRecentWorkspacesService.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISession, IUntitledChatSession } from '../../../../../workbench/services/sessions/common/session.js';
import type { SessionExecutionTarget, SessionWorkspaceSelection } from '../../../../../workbench/services/sessions/common/workspaceSelection.js';
import type { ISessionWorktreeQueryOptions } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { getSessionsChatAccessibilityHelp } from '../../browser/sessionsChatAccessibilityHelp.js';
import { SessionWorkspacePicker } from '../../browser/sessionWorkspacePicker.js';

function fixture(target: SessionExecutionTarget = { type: 'local', root: URI.file('/project').fsPath }, catalog: readonly ISession[] = [], additionalRecents: readonly IRecent[] = [], worktrees?: readonly { readonly label: string; readonly target: SessionExecutionTarget; readonly repository: SessionExecutionTarget; }[], windowFolder?: { readonly name: string; readonly uri: URI; }, gates?: { readonly worktrees: Promise<void>; readonly sourceWorktrees?: Promise<void>; readonly container: Promise<boolean>; readonly history: Promise<void>; }, authorize: ISessionFolderAuthorizationService['authorize'] = async () => true, isTrusted: ISessionFolderAuthorizationService['isTrusted'] = async () => true, project?: Project, watcher?: Emitter<GitWorktreeWatchEvent>, initialWorkspace: SessionWorkspaceSelection = target) {
	const lifetime = new DisposableStore();
	const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://ash.test' });
	lifetime.add(toDisposable(() => dom.window.close()));
	lifetime.add(setARIAContainer(dom.window.document.body));
	const services = lifetime.add(new InstantiationService());
	const folderTrustRetry = new SessionFolderTrustRetryService();
	services.registerInstance(ISessionFolderTrustRetryService, folderTrustRetry);
	const contextKeys = lifetime.add(new ContextKeyService());
	AgentWindowModeContext.bindTo(contextKeys).set(project ? 'code' : 'chat');
	services.registerInstance(IContextKeyService, contextKeys);
	const configuration = lifetime.add(new TestConfigurationService());
	services.registerInstance(IConfigurationService, configuration);
	const projects = project ? [project] : [];
	const projectsChanged = lifetime.add(new Emitter<void>());
	let projectListRequests = 0;
	let projectListGate: Promise<void> | undefined;
	const projectDetailReads: string[] = [];
	services.registerInstance(IProjectService, {
		onDidChange: projectsChanged.event,
		async list() {
			projectListRequests++;
			await projectListGate;
			return projects;
		},
		async read(id: string) {
			projectDetailReads.push(id);
			return projects.find(project => project.id === id)!;
		},
		async create(id: string, name: string, description: string, materials: Project['materials']) {
			const project: Project = { id, name, description, materials, revision: 1, archived: false, sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0 };
			projects.push(project);
			projectsChanged.fire();
			return project;
		},
	} as unknown as IProjectService);
	services.registerInstance(ISessionFolderAuthorizationService, { isTrusted, authorize });
	services.registerInstance(IStorageService, lifetime.add(new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'test' })));
	services.registerInstance(ISessionsRecentWorkspacesService, services.createInstance(SessionsRecentWorkspacesService));
	const changed = lifetime.add(new Emitter<void>());
	const updated = lifetime.add(new Emitter<void>());
	const loaded = lifetime.add(new Emitter<void>());
	const dialog = new DeferredPromise<readonly URI[] | undefined>();
	const branch = new DeferredPromise<string | undefined>();
	const checkout = new DeferredPromise<void>();
	const cloneStarted = new DeferredPromise<{ operation: string; url: string; target: string; }>();
	const cancelled: string[] = [];
	services.registerInstance(ILocalGitService, {
		async clone(operation: string, url: string, target: string) {
			await cloneStarted.complete({ operation, url, target });
			await checkout.p;
		},
		async cancel(operation: string) { cancelled.push(operation); },
	} as ILocalGitService);
	let inputOptions: IInputOptions | undefined;
	let drafts: readonly IUntitledChatSession[] = ['first', 'second'].map(id => ({
		untitledSessionId: id, title: id, providerId: LOCAL_AGENT_HOST_PROVIDER_ID, model: undefined, agent: undefined, workspace: initialWorkspace,
	}));
	let items: readonly IActionListItem<IAction>[] = [];
	let delegate: IActionListDelegate<IAction> | undefined;
	let disposed = false;
	services.registerInstance(IActionWidgetService, {
		show: (_user: string, _preview: boolean, choices: typeof items, callbacks: IActionListDelegate<IAction>) => {
			items = choices;
			delegate = callbacks;
		},
		updateItems: (choices: typeof items) => { items = choices; loaded.fire(); },
		hide: () => { disposed = true; delegate = undefined; },
	} as unknown as IActionWidgetService);
	const model = { untitledSessionId: 'first' as string | undefined, inputState: { phase: 'ready' }, onDidChange: updated.event };
	const errors: unknown[] = [];
	services.registerInstance(INotificationService, { error: (error: unknown) => { errors.push(error); } } as unknown as INotificationService);
	services.registerInstance(ISessionsManagementService, {
		get untitledSessions() { return drafts; }, sessions: catalog, onDidChange: changed.event,
		setUntitledSessionWorkspace(id: string, workspace: SessionWorkspaceSelection, options?: Parameters<ISessionsManagementService['setUntitledSessionWorkspace']>[2]) {
			drafts = drafts.map(draft => draft.untitledSessionId === id ? { ...draft, workspace, ...options, devContainer: options?.devContainer === true } : draft);
			changed.fire();
		},
	} as unknown as ISessionsManagementService);
	const worktreeCatalogScopes: (boolean | undefined)[] = [];
	const containerRequests: { workspace: URI; token: CancellationToken; }[] = [];
	const fileChanges = lifetime.add(new Emitter<IFileChangeEvent>());
	const containerAvailabilityChanges = lifetime.add(new Emitter<void>());
	let containerConfig: string | undefined;
	services.registerInstance(IFileService, {
		onDidChangeFiles: fileChanges.event,
		async stat(resource: URI) {
			await Promise.resolve();
			if (resource.toString() !== containerConfig) throw new FileNotFoundError(resource);
			return { kind: FileKind.File };
		},
	} as unknown as IFileService);
	const connectionStatus = observableValue<'connecting' | 'connected' | 'disconnected'>('connectionStatus', 'connected');
	let probeContainer = () => gates?.container ?? Promise.resolve(false);
	const provider = {
		connectionStatus,
		waitForDevContainerAvailability: undefined as ((workspace: URI, available: boolean, token: CancellationToken) => Promise<boolean | undefined>) | undefined,
		onDidChangeDevContainerAvailability: containerAvailabilityChanges.event,
		isDevContainerWorkspaceAvailable: async (workspace: URI, token: CancellationToken) => {
			containerRequests.push({ workspace, token });
			return probeContainer();
		},
		watchWorktrees: (_source: SessionExecutionTarget, listener: (event: GitWorktreeWatchEvent) => void) => watcher?.event(listener),
		getWorktrees: async (source: SessionExecutionTarget, _token: unknown, options?: ISessionWorktreeQueryOptions) => {
			worktreeCatalogScopes.push(options?.includeOtherRepositories);
			if (gates?.sourceWorktrees) {
				await gates.sourceWorktrees;
				options?.onSourceWorktrees?.([{ label: 'main', target: source, repository: source }]);
			}
			await gates?.worktrees;
			return worktrees ? [...worktrees] : [{ label: 'main', target }, { label: 'review', target: { ...target, root: '/checkouts/review' } }];
		},
	};
	services.registerInstance(ISessionsProvidersService, {
		getProvider: () => provider, onDidChangeProviders: Event.None,
	} as unknown as ISessionsProvidersService);
	services.registerInstance(IWorkspaceContextService, {
		getWorkspace: () => ({ id: 'project', folders: windowFolder ? [windowFolder] : [] }), onDidChangeWorkspaceFolders: Event.None,
	} as unknown as IWorkspaceContextService);
	let history: readonly IRecent[] = [{ folderUri: URI.file('/recent'), label: 'Recent project' }, ...additionalRecents];
	const recentChanged = lifetime.add(new Emitter<void>());
	services.registerInstance(IWorkspacesService, {
		onDidChangeRecentlyOpened: recentChanged.event,
		getRecentlyOpened: async () => { await gates?.history; return { workspaces: history }; },
		addRecentlyOpened: async (entries: readonly IRecent[]) => { history = [...entries, ...history]; recentChanged.fire(); },
	} as unknown as IWorkspacesService);
	services.registerInstance(IFileDialogService, { showOpenDialog: () => dialog.p } as unknown as IFileDialogService);
	services.registerInstance(IQuickInputService, {
		input: (options: IInputOptions) => { inputOptions = options; return branch.p; },
	} as unknown as IQuickInputService);
	services.registerInstance(ICommandService, {
		onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
		async executeCommand<T>(id: string, options?: unknown) {
			assert.equal(id, 'sessions.createProject');
			assert.partialDeepStrictEqual(options, { behavior: 'select', mode: 'code' });
			return { projectId: 'new-id', workspace: { type: 'local', root: '/new' } } as T;
		},
	});
	const control = lifetime.add(services.createInstance(SessionWorkspacePicker, dom.window.document.body, model as unknown as IChatWidgetModel));
	const button = dom.window.document.querySelector('button')!;
	return {
		folderTrustRetry, configuration,
		button, control, model, changed, updated, loaded: loaded.event, dialog, branch, errors, checkout, cloneStarted, cancelled, projects, projectsChanged,
		projectDetailReads, worktreeCatalogScopes, containerRequests, connectionStatus, fileChanges, containerAvailabilityChanges,
		get history() { return history; },
		get worktreeRequests() { return worktreeCatalogScopes.length; },
		get projectListRequests() { return projectListRequests; },
		setProjectListGate(gate: Promise<void>) { projectListGate = gate; },
		setContainerProbe(probe: () => Promise<boolean>) { probeContainer = probe; },
		setContainerWatch(watch: typeof provider.waitForDevContainerAvailability) {
			provider.waitForDevContainerAvailability = watch;
			containerAvailabilityChanges.fire();
		},
		setContainerConfig(resource: URI | undefined) { containerConfig = resource?.toString(); },
		get items() { return items; },
		get labels() { return items.map(item => item.label); }, get drafts() { return drafts; }, get inputOptions() { return inputOptions; }, get disposed() { return disposed; },
		async open() {
			button.click();
			await new Promise<void>(resolve => setImmediate(resolve));
		},
		choose(label: string) {
			const entry = items.flatMap(item => item.submenu ?? [item]).find(item => item.label === label);
			if (entry?.standaloneToggle) {
				return entry.standaloneToggle.onChange(!entry.standaloneToggle.checked);
			}
			const action = entry?.item;
			assert.ok(action && delegate, `Missing choice: ${label}`);
			return delegate.onSelect(action);
		},
		[Symbol.dispose]() { lifetime.dispose(); },
	};
}

test('Code setup shows recent projects in open order and selects a project for the draft', async () => {
	const saved = URI.file('/saved-project');
	const grants: string[] = [];
	using f = fixture(undefined, [], [saved, URI.file('/older'), URI.file('/oldest')].map(folderUri => ({ folderUri })),
		undefined, undefined, undefined, async roots => { grants.push(...roots); return true; }, undefined, {
		id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0,
		materials: [{ kind: 'folder', name: 'source', resource: saved }],
	});
	const document = f.button.ownerDocument;
	const setup = document.body.appendChild(document.createElement('div'));
	using presentation = f.control.renderRecentProjects(setup);
	await new Promise<void>(resolve => setImmediate(resolve));
	const buttons = () => Array.from(setup.querySelectorAll('button'));
	assert.deepEqual(buttons().map(button => button.textContent), ['Recent project', 'saved-project', 'older']);
	const updated = new Promise<void>(resolve => Event.once(f.changed.event)(resolve));
	buttons()[1]!.focus();
	buttons()[1]!.click();
	await updated;
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(grants, [saved.fsPath]);
	assert.equal(f.drafts[0]!.projectId, 'saved');
	assert.equal(f.drafts[1]!.projectId, undefined);
	assert.deepEqual(buttons().map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
	assert.equal(document.activeElement, buttons()[0]);
});

test('New project uses the Agent Window command and keeps the Code draft', async () => {
	const project: Project = { id: 'saved', name: 'Saved', description: '', archived: false, revision: 1, sessionIds: [], sessionCount: 0, materials: [] };
	using f = fixture(undefined, [], [], undefined, undefined, undefined, undefined, undefined, project);
	await f.open();
	await f.choose('New project');
	assert.equal(f.drafts[0]!.projectId, 'new-id');
	assert.deepEqual(f.drafts[0]!.workspace, { type: 'local', root: '/new' });
	assert.equal(f.drafts[1]!.projectId, undefined);
});

test('Choose project authorizes its folder and binds only the current Code draft', async () => {
	const resource = URI.file('/saved-project');
	const grants: string[] = [];
	using f = fixture(undefined, [], [{ folderUri: resource }], undefined, { name: 'Window folder', uri: URI.file('/window') }, undefined, async roots => {
		grants.push(...roots);
		return true;
	}, undefined, {
		id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0,
		materials: [{ kind: 'folder', name: 'source', resource }],
	});
	assert.match(f.button.textContent ?? '', /Choose project/);
	await f.open();
	assert.deepEqual(f.items.slice(0, 5).map(item => item.kind === ActionListItemKind.Separator ? null : item.label), [
		'Saved Project', null, 'Clone Repository…', 'New project', 'Create project from folder…',
	]);
	await f.choose('Saved Project');
	assert.deepEqual(grants, [resource.fsPath]);
	assert.equal(f.drafts[0]!.projectId, 'saved');
	assert.deepEqual(f.drafts[0]!.workspace, { type: 'local', root: resource.fsPath });
	assert.equal(f.drafts[1]!.projectId, undefined);

	await f.open();
	const folder = f.choose('Create project from folder…');
	await f.dialog.complete([URI.file('/recent')]);
	await folder;
	const folderProject = f.projects.find(project => project.id === f.drafts[0]!.projectId);
	assert.equal(folderProject?.materials.find(material => material.kind === 'folder')?.resource.fsPath, URI.file('/recent').fsPath);
	await f.open();
	assert.equal(f.labels.filter(label => label === 'recent').length, 1);
	assert.equal(f.items.find(item => item.label === 'recent')?.checked, true);
	await f.choose('Create project from folder…');
	assert.equal(f.drafts[0]!.projectId, folderProject?.id);
	assert.equal(f.projects.length, 2);
});

test('Code project choices are available on open and refresh while the menu is visible', async () => {
	const project: Project = {
		id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], sessionCount: 0,
		folders: [URI.file('/saved-project')],
		materials: [{ kind: 'folder', name: 'source', resource: URI.file('/saved-project') }],
	};
	using f = fixture(undefined, [], [], undefined, undefined, undefined, undefined, undefined, project);
	f.projects.push({ ...project, id: 'unchanged', name: 'Unchanged Project', folders: undefined, materials: [] });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.projectListRequests, 1);
	assert.deepEqual(f.projectDetailReads, ['unchanged']);
	for (let open = 0; open < 2; open++) {
		f.button.click();
		assert.equal(f.button.getAttribute('aria-expanded'), 'true');
		assert.equal(f.labels[0], 'Saved Project');
		assert.equal(f.projectListRequests, 1);
		f.button.click();
	}

	const refresh = new DeferredPromise<void>();
	f.setProjectListGate(refresh.p);
	f.projects[0] = { ...project, revision: 2, name: 'Renamed Project' };
	f.projectsChanged.fire();
	f.button.click();
	assert.equal(f.labels[0], 'Saved Project');
	assert.equal(f.projectListRequests, 2);
	await refresh.complete();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.labels[0], 'Renamed Project');
	assert.ok(f.labels.includes('Unchanged Project'));
	assert.equal(f.projectListRequests, 2);
	assert.deepEqual(f.projectDetailReads, ['unchanged']);
	assert.equal(f.button.getAttribute('aria-expanded'), 'true');
});

test('The Code trigger uses the menu snapshot for selected project names', async () => {
	const project: Project = {
		id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], sessionCount: 0,
		materials: [{ kind: 'folder', name: 'source', resource: URI.file('/saved-project') }],
	};
	using f = fixture(undefined, [], [], undefined, undefined, undefined, undefined, undefined, project);
	await f.open();
	await f.choose(project.name);
	assert.deepEqual(f.projectDetailReads, ['saved', 'saved']); // Initial menu projection and selection validation.
	assert.equal(f.button.textContent, project.name);

	await f.open();
	f.projects[0] = { ...project, revision: 2, name: 'Renamed Project' };
	f.projectsChanged.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(f.projectDetailReads, ['saved', 'saved', 'saved']);
	assert.equal(f.button.textContent, 'Renamed Project');
	assert.equal(f.items.find(item => item.label === 'Renamed Project')?.checked, true);
	assert.equal(f.button.getAttribute('aria-expanded'), 'true');

	f.projects[0] = { ...f.projects[0]!, revision: 3, archived: true };
	f.projectsChanged.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.projectDetailReads.length, 3);
	assert.equal(f.button.textContent, 'Renamed Project');
	assert.ok(!f.labels.includes('Renamed Project'));
});

test('Reopening the menu shares a pending Dev Container probe and reuses its result in the first frame', async () => {
	using f = fixture();
	const available = new DeferredPromise<boolean>();
	f.setContainerConfig(URI.file('/project/.devcontainer.json'));
	f.setContainerProbe(() => available.p);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 1);
	await f.open();
	f.button.click();
	await f.open();
	assert.equal(f.containerRequests.length, 1);
	assert.equal(f.containerRequests[0]!.token.isCancellationRequested, false);
	assert.ok(!f.labels.includes('Use Dev Container'));
	await available.complete(true);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(f.labels.includes('Use Dev Container'));

	f.button.click();
	f.button.click();
	assert.ok(f.labels.includes('Use Dev Container'));
	assert.equal(f.containerRequests.length, 1);
});

test('Only relevant configuration and provider changes refresh the Dev Container rows', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using f = fixture();
	await f.open();
	f.button.click();
	f.fileChanges.fire({ resources: [URI.file('/project/README.md'), URI.file('/other/.devcontainer.json'), URI.file('/project/.devcontainer/README.md')] });
	mock.timers.tick(60_000);
	await f.open();
	assert.equal(f.containerRequests.length, 0);
	f.button.click();

	f.setContainerProbe(async () => true);
	f.setContainerConfig(URI.file('/project/.devcontainer/devcontainer.json'));
	f.fileChanges.fire({ resources: [URI.file('/project/.devcontainer.json')] });
	f.fileChanges.fire({ resources: [URI.file('/project/.devcontainer/devcontainer.json')] });
	mock.timers.tick(100);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 1);
	f.button.click();
	assert.ok(f.labels.includes('Use Dev Container'));
	assert.equal(f.containerRequests.length, 1);
	await new Promise<void>(resolve => setImmediate(resolve));

	const unchangedItems = f.items;
	f.containerAvailabilityChanges.fire();
	mock.timers.tick(100);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 2);
	assert.equal(f.items, unchangedItems);

	f.setContainerConfig(undefined);
	f.fileChanges.fire({ resources: [URI.file('/project/.devcontainer')] });
	mock.timers.tick(100);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 2);
	assert.ok(!f.labels.includes('Use Dev Container'));
	mock.timers.tick(30_000);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 2);
});

test('Hosts without a Docker watch update the cache at the low-frequency fallback interval', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using f = fixture();
	let engineAvailable = false;
	f.setContainerConfig(URI.file('/project/.devcontainer.json'));
	f.setContainerProbe(async () => engineAvailable);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 1);

	engineAvailable = true;
	mock.timers.tick(10_000);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 1);
	mock.timers.tick(20_000);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 2);
	f.button.click();
	assert.ok(f.labels.includes('Use Dev Container'));
	assert.equal(f.containerRequests.length, 2);
	await new Promise<void>(resolve => setImmediate(resolve));
	const availableItems = f.items;
	mock.timers.tick(30_000);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.items, availableItems);
	assert.equal(f.containerRequests.length, 3);

	engineAvailable = false;
	mock.timers.tick(30_000);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(!f.labels.includes('Use Dev Container'));
	assert.equal(f.containerRequests.length, 4);
	f.control.setVisible(false);
	mock.timers.tick(60_000);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 4);
});

test('Docker watch results update the cached rows and re-arm without requesting an extra probe', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using f = fixture();
	const waits: { previous: boolean; token: CancellationToken; result: DeferredPromise<boolean>; }[] = [];
	f.setContainerConfig(URI.file('/project/.devcontainer.json'));
	f.setContainerWatch(async (_workspace, previous, token) => {
		const result = new DeferredPromise<boolean>();
		waits.push({ previous, token, result });
		return result.p;
	});
	mock.timers.tick(100);
	await new Promise<void>(resolve => setImmediate(resolve));
	mock.timers.tick(1);
	assert.equal(f.containerRequests.length, 1);
	assert.deepEqual(waits.map(wait => wait.previous), [false]);

	await waits[0]!.result.complete(true);
	await new Promise<void>(resolve => setImmediate(resolve));
	mock.timers.tick(1);
	await f.open();
	assert.ok(f.labels.includes('Use Dev Container'));
	assert.deepEqual(waits.map(wait => wait.previous), [false, true]);

	const shown = f.items;
	await waits[1]!.result.complete(true);
	await new Promise<void>(resolve => setImmediate(resolve));
	mock.timers.tick(1);
	assert.equal(f.items, shown);
	await waits[2]!.result.complete(false);
	await new Promise<void>(resolve => setImmediate(resolve));
	mock.timers.tick(1);
	assert.ok(!f.labels.includes('Use Dev Container'));
	assert.deepEqual(waits.map(wait => wait.previous), [false, true, true, false]);
	assert.equal(f.containerRequests.length, 1);
	f.control.setVisible(false);
	assert.equal(waits.at(-1)!.token.isCancellationRequested, true);
});

test('A retired Dev Container probe cannot publish after reconnect', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	using restoreTimers = toDisposable(() => mock.timers.reset());
	using f = fixture();
	f.setContainerConfig(URI.file('/project/.devcontainer.json'));
	f.setContainerProbe(async () => true);
	await f.open();

	const pending = new DeferredPromise<boolean>();
	f.setContainerProbe(() => pending.p);
	f.fileChanges.fire({ resources: [URI.file('/project/.devcontainer.json')] });
	mock.timers.tick(100);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 2);
	assert.ok(f.labels.includes('Use Dev Container'));

	f.connectionStatus.set('disconnected', undefined);
	assert.equal(f.containerRequests[1]!.token.isCancellationRequested, true);
	assert.ok(!f.labels.includes('Use Dev Container'));
	f.setContainerProbe(async () => false);
	f.connectionStatus.set('connected', undefined);
	await pending.complete(true);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.containerRequests.length, 3);
	assert.ok(!f.labels.includes('Use Dev Container'));
	f.button.click();
	await f.open();
	assert.equal(f.containerRequests.length, 3);
	assert.ok(!f.labels.includes('Use Dev Container'));
});

test('Code project picker skips unrelated worktree changes and updates a changed branch submenu', async () => {
	const source = { type: 'local', root: URI.file('/project').fsPath } as const;
	const other = { type: 'local', root: URI.file('/unrelated').fsPath } as const;
	const worktrees = [{ label: 'main', target: source, repository: source }, { label: 'trunk', target: other, repository: other }];
	const project: Project = { id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], sessionCount: 0, materials: [] };
	using f = fixture(source, [], [], worktrees, undefined, undefined, undefined, undefined, project);
	await f.open();
	assert.equal(f.worktreeRequests, 1);

	f.button.click();
	worktrees.pop();
	f.button.click();
	const beforeUnrelatedRefresh = f.items;
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.worktreeRequests, 2);
	assert.equal(f.items, beforeUnrelatedRefresh);

	f.button.click();
	worktrees.push({ label: 'review', target: { type: 'local', root: URI.file('/checkouts/review').fsPath }, repository: source });
	f.button.click();
	const branchLabels = () => f.items.find(item => item.label === 'main')?.submenu?.map(item => item.label);
	assert.deepEqual(branchLabels(), ['main']);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(f.worktreeCatalogScopes, [false, false, false]);
	assert.deepEqual(branchLabels(), ['main', 'review']);
});

test('Watched worktrees refresh independently of opening the Code project menu', async () => {
	const source = { type: 'local', root: URI.file('/project').fsPath } as const;
	const worktrees = [{ label: 'main', target: source, repository: source }];
	const project: Project = { id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], sessionCount: 0, materials: [] };
	using watcher = new Emitter<GitWorktreeWatchEvent>();
	using f = fixture(source, [], [], worktrees, undefined, undefined, undefined, undefined, project, watcher);
	await f.open();
	assert.equal(f.worktreeRequests, 0);
	watcher.fire('ready');
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(f.labels.includes('main'));
	f.button.click();
	await f.open();
	assert.equal(f.worktreeRequests, 1);
	worktrees[0] = { ...worktrees[0]!, label: 'renamed' };
	watcher.fire('changed');
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.ok(f.labels.includes('renamed'));
	assert.equal(f.worktreeRequests, 2);

	f.control.setVisible(false);
	watcher.fire('changed');
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.worktreeRequests, 2);
});

test('Workspace picker hides when the composer moves from a draft to a session', () => {
	using f = fixture();
	const host = f.button.parentElement!;
	assert.equal(host.hidden, false);
	f.model.untitledSessionId = undefined;
	f.updated.fire();
	assert.equal(host.hidden, true);
	assert.equal(f.button.disabled, true);
});

test('Retrying trust reopens the declined folder and completes the original project selection', async () => {
	const requested: string[] = [];
	const folder = URI.file('/ash-docs');
	using f = fixture(undefined, [], [], undefined, { name: 'ash', uri: URI.file('/ash') }, undefined,
		async (paths, _signal, options) => {
			requested.push(...paths);
			if (requested.length === 3) return true;
			options?.onTrustDeclined?.();
			return false;
		}, undefined, {
		id: 'saved', name: 'Saved Project', description: '', archived: false, revision: 1, sessionIds: [], createdAtMs: 1, updatedAtMs: 1, sessionCount: 0,
		materials: [{ kind: 'folder', name: 'ash', resource: URI.file('/ash') }],
	});

	await f.open();
	const selection = f.choose('Create project from folder…');
	await f.dialog.complete([folder]);
	await selection;
	assert.equal(f.drafts[0]?.projectId, undefined);
	assert.equal(f.folderTrustRetry.pending.get()?.path, folder.fsPath);
	await f.folderTrustRetry.pending.get()!.run();
	assert.equal(f.drafts[0]?.projectId, undefined);
	assert.equal(f.folderTrustRetry.pending.get()?.path, folder.fsPath);
	await f.folderTrustRetry.pending.get()!.run();
	assert.equal(f.folderTrustRetry.pending.get(), undefined);
	assert.deepEqual(requested, [folder.fsPath, folder.fsPath, folder.fsPath]);
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: folder.fsPath });
	const selectedProject = f.projects.find(project => project.id === f.drafts[0]?.projectId);
	assert.equal(selectedProject?.materials.find(material => material.kind === 'folder')?.resource.fsPath, folder.fsPath);
	assert.equal(f.drafts[1]?.projectId, undefined);
});

test('Changing the active draft discards its declined trust request', async () => {
	let requests = 0;
	using f = fixture(undefined, [], [], undefined, undefined, undefined, async (_path, _signal, options) => {
		requests++;
		options?.onTrustDeclined?.();
		return false;
	});
	await f.open();
	await f.choose('review');
	const retry = f.folderTrustRetry.pending.get()!;
	assert.equal(retry.path, '/checkouts/review');
	f.model.untitledSessionId = 'second';
	f.updated.fire();
	assert.equal(f.folderTrustRetry.pending.get(), undefined);
	await retry.run();
	assert.equal(requests, 1);
});

test('A declined worktree grant leaves the draft on its original folder', async () => {
	const requested: string[] = [];
	using f = fixture(undefined, [], [], undefined, undefined, undefined, async paths => {
		requested.push(...paths);
		return false;
	});
	await f.open();
	await f.choose('review');
	assert.deepEqual(requested, ['/checkouts/review']);
	assert.equal(f.folderTrustRetry.pending.get(), undefined);
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: URI.file('/project').fsPath });
});

test('Workspace picks an existing worktree for only its owning independent conversation', async () => {
	using f = fixture();
	await f.open();
	await f.choose('review');
	assert.equal(f.drafts[0]?.workspace.type, 'local');
	assert.equal((f.drafts[0]?.workspace as SessionExecutionTarget).root, '/checkouts/review');
	assert.equal((f.drafts[1]?.workspace as SessionExecutionTarget).root, URI.file('/project').fsPath);
	assert.equal(f.button.getAttribute('aria-expanded'), 'false');
	assert.equal(f.button.ownerDocument.activeElement, f.button);
	assert.deepEqual(f.errors, []);
});

test('Worktree controls are present while loading and become ready independently', async () => {
	const worktrees = new DeferredPromise<void>();
	const sourceWorktrees = new DeferredPromise<void>();
	const container = new DeferredPromise<boolean>();
	const history = new DeferredPromise<void>();
	using f = fixture(undefined, [], [], undefined, undefined, { worktrees: worktrees.p, sourceWorktrees: sourceWorktrees.p, container: container.p, history: history.p });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(f.worktreeRequests, 1);
	await f.open();
	assert.equal(f.worktreeRequests, 1);
	assert.deepEqual(f.worktreeCatalogScopes, [true]);
	assert.deepEqual(f.labels.slice(-2), ['Loading branches…', 'New worktree']);
	assert.equal(f.items.at(-1)?.disabled, true);

	const updated = new Promise<void>(resolve => Event.once(f.loaded)(resolve));
	await sourceWorktrees.complete();
	await updated;
	assert.deepEqual(f.labels.slice(-2), ['main', 'New worktree']);
	assert.equal(f.items.at(-1)?.disabled, false);
	assert.deepEqual(f.items.at(-2)?.submenu?.map(item => item.label), ['main']);
	assert.ok(!f.labels.includes('Recent project'));
	const catalogReady = new Promise<void>(resolve => Event.once(f.loaded)(resolve));
	await worktrees.complete();
	await catalogReady;
	assert.deepEqual(f.items.at(-2)?.submenu?.map(item => item.label), ['main', 'review']);
	await container.complete(false);
	await history.complete();
});

test('Branches and the worktree toggle form the last group', async () => {
	using f = fixture();
	await f.open();
	assert.deepEqual(f.items.map(item => item.kind === ActionListItemKind.Separator ? null : item.label), [
		'Recent project', null,
		'Clone Repository…', 'Open Folder…', null,
		'main', 'New worktree',
	]);
	const branches = f.items.find(item => item.label === 'main');
	assert.equal(branches?.group?.icon?.id, 'git-branch');
	assert.deepEqual(branches?.submenu?.map(item => [item.label, item.checked]), [['main', true], ['review', false]]);
	const toggle = f.items.find(item => item.label === 'New worktree');
	assert.equal(toggle?.group?.icon?.id, 'worktree');
	assert.equal(toggle?.standaloneToggle?.label, 'New worktree');
	assert.equal(toggle?.standaloneToggle?.checked, false);
	await f.choose('Recent project');
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: URI.file('/recent').fsPath });
});

test('Workspace rows show the folder name and use the full path for hover and accessibility', async () => {
	const project = URI.file('/work/project');
	const checkout = URI.file('/work/checkout');
	const archive = URI.file('/work/archive');
	using f = fixture(undefined, [], [
		{ folderUri: checkout },
		{ folderUri: archive, label: archive.fsPath },
	], undefined, { name: 'project', uri: project });
	await f.open();
	for (const [name, uri] of [['project', project], ['checkout', checkout], ['archive', archive]] as const) {
		const row = f.items.find(item => item.label === name);
		assert.ok(row);
		assert.equal(row.description, undefined);
		assert.equal(row.tooltip, uri.fsPath);
		assert.equal(row.detail, uri.fsPath);
	}
	await f.choose('project');
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: project.fsPath });
});

test('A recent checkout verified by the current host appears once as a worktree', async () => {
	using f = fixture(undefined, [], [
		{ folderUri: URI.file('/project'), label: 'Selected repository' },
		{ folderUri: URI.file('/checkouts/review'), label: 'Duplicate checkout' },
		{ folderUri: URI.file('/other.worktrees/review'), label: 'Unverified folder' },
	]);
	await f.open();
	assert.ok(f.items.some(item => item.submenu?.some(branch => branch.label === 'review')));
	assert.ok(f.labels.includes('Selected repository'));
	assert.ok(!f.labels.includes('Duplicate checkout'));
	assert.ok(f.labels.includes('Unverified folder'));
});

test('Recents fold a verified checkout under a different visible repository', async () => {
	const target = (root: string): SessionExecutionTarget => ({ type: 'local', root: URI.file(root).fsPath });
	using f = fixture(undefined, [], [
		{ folderUri: URI.file('/another-repo'), label: 'Another repository' },
		{ folderUri: URI.file('/checkouts/another'), label: 'Another checkout' },
		{ folderUri: URI.file('/checkouts/alone'), label: 'Standalone checkout' },
	], [
		{ label: 'another', target: target('/checkouts/another'), repository: target('/another-repo') },
		{ label: 'alone', target: target('/checkouts/alone'), repository: target('/missing-repo') },
	]);
	await f.open();
	assert.ok(f.labels.includes('Another repository'));
	assert.ok(!f.labels.includes('Another checkout'));
	assert.ok(!f.items.some(item => item.submenu?.some(branch => branch.label === 'another')));
	assert.ok(f.labels.includes('Standalone checkout'));
});

test('Workspace includes recent active Session folders from the draft host after explicit recents', async () => {
	const session = (id: string, lastActivity: number, providerId = LOCAL_AGENT_HOST_PROVIDER_ID, status: ISession['status'] = 'active'): ISession => ({
		sessionId: id, kind: 'code' as const, title: id, status, providerId, nextApprovalMode: 'manual',
		workspace: { authorityId: 'local', root: URI.file(`/${id}`).fsPath },
		chats: [{ threadId: id, status: 'active', origin: { type: 'root' }, updatedAt: new Date(lastActivity) }],
	});
	using f = fixture(undefined, [
		session('earlier', 10), session('latest', 20), session('recent', 30),
		session('archived', 40, LOCAL_AGENT_HOST_PROVIDER_ID, 'archived'), session('other-host', 50, 'another-host'),
	]);
	await f.open();
	assert.deepEqual(f.labels.slice(0, f.labels.indexOf('')), ['Recent project', 'latest', 'earlier']);
	await f.choose('latest');
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: URI.file('/latest').fsPath });
});

test('Folder candidates require existing trust without prompting', async () => {
	const trusted = URI.file('/trusted');
	const unchecked = URI.file('/unchecked');
	const failed = URI.file('/failed');
	const permission = new DeferredPromise<boolean>();
	using f = fixture(undefined, [], [
		{ folderUri: trusted, label: 'Trusted folder' },
		{ folderUri: failed, label: 'Unavailable folder' },
	], undefined, { name: 'Unchecked folder', uri: unchecked }, undefined,
		async () => assert.fail('Listing candidates must not request authorization'), async path => {
			if (path === failed.fsPath) throw new Error('Trust unavailable');
			return path === trusted.fsPath || (path === unchecked.fsPath && await permission.p);
		});
	await f.open();
	assert.ok(f.labels.includes('Trusted folder'));
	assert.ok(f.labels.includes('Open Folder…'));
	assert.ok(!f.labels.includes('Recent project'));
	assert.ok(!f.labels.includes('Unavailable folder'));
	assert.ok(!f.labels.includes('Unchecked folder'));
	const updated = new Promise<void>(resolve => Event.once(f.loaded)(resolve));
	await permission.complete(true);
	await updated;
	assert.ok(f.labels.includes('Unchecked folder'));
});

test('New worktree toggles the draft without prompting and retains the selected branch checkout', async () => {
	using f = fixture();
	await f.open();
	await f.choose('New worktree');
	const generatedBranch = f.drafts[0]?.branchName;
	assert.match(generatedBranch ?? '', /^ash\/[a-f0-9-]{36}$/u);
	assert.equal(f.inputOptions, undefined);
	assert.equal(f.drafts[1]?.branchName, undefined);
	assert.equal(f.button.getAttribute('aria-expanded'), 'true');
	assert.equal(f.items.find(item => item.label === 'New worktree')?.standaloneToggle?.checked, true);
	await f.choose('review');
	assert.equal((f.drafts[0]?.workspace as SessionExecutionTarget).root, '/checkouts/review');
	assert.equal(f.drafts[0]?.branchName, generatedBranch);
	await f.open();
	await f.choose('New worktree');
	assert.equal(f.items.find(item => item.label === 'New worktree')?.standaloneToggle?.checked, false);
	assert.equal(f.drafts[0]?.branchName, undefined);
});

test('Enabling a worktree binds the inferred folder and uses the configured branch prefix', async () => {
	const uri = URI.file('/project');
	using f = fixture(undefined, [], [], undefined, { name: 'project', uri }, undefined, undefined, undefined, undefined, undefined, { type: 'current' });
	Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
		key: 'git.branchPrefix', scope: ConfigurationScope.RESOURCE, defaultValue: 'ash/', parse: value => String(value),
	});
	await f.configuration.write('{ "git.branchPrefix": "feature/" }');
	await f.open();
	await f.choose('New worktree');
	assert.match(f.drafts[0]?.branchName ?? '', /^feature\/[a-f0-9-]{36}$/u);
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: uri.fsPath });
	assert.equal(f.button.getAttribute('aria-expanded'), 'true');
	assert.equal(f.items.find(item => item.label === 'New worktree')?.standaloneToggle?.checked, true);
	await f.choose('New worktree');
	assert.equal(f.drafts[0]?.branchName, undefined);
	await f.configuration.write('{ "git.branchPrefix": "" }');
	await f.choose('New worktree');
	assert.match(f.drafts[0]?.branchName ?? '', /^[a-f0-9-]{36}$/u);
});

test('A native folder dialog cannot publish after its conversation was switched or disposed', async () => {
	for (const action of ['switch', 'dispose', 'submit', 'hide']) {
		using f = fixture();
		await f.open();
		f.choose('Open Folder…');
		if (action === 'dispose') { f.control.dispose(); }
		if (action === 'hide') { f.control.setVisible(false); }
		if (action === 'switch') { f.model.untitledSessionId = 'second'; }
		if (action === 'submit') { f.model.inputState.phase = 'submitting'; }
		f.updated.fire();
		await f.dialog.complete([URI.file('/late')]);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal((f.drafts[0]?.workspace as SessionExecutionTarget).root, URI.file('/project').fsPath);
		assert.equal((f.drafts[1]?.workspace as SessionExecutionTarget).root, URI.file('/project').fsPath);
		assert.deepEqual(f.errors, []);
	}
});

test('Browsing a local folder changes only the owning conversation without changing the Project window', async () => {
	using f = fixture();
	await f.open();
	f.choose('Open Folder…');
	const updated = new Promise<void>(resolve => Event.once(f.changed.event)(resolve));
	await f.dialog.complete([URI.file('/another')]);
	await updated;
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: URI.file('/another').fsPath });
	assert.deepEqual(f.drafts[1]?.workspace, { type: 'local', root: URI.file('/project').fsPath });
	await f.open();
	assert.equal(f.labels[0], 'another');
});

test('Local folder selection waits for permission before changing the draft or recents', async () => {
	for (const accept of [false, true]) {
		const target = URI.file('/new-project');
		const requested = new DeferredPromise<readonly string[]>();
		const answer = new DeferredPromise<boolean>();
		using f = fixture(undefined, [], [], undefined, undefined, undefined, async paths => {
			await requested.complete(paths);
			return answer.p;
		});
		await f.open();
		const selection = f.choose(accept ? 'Open Folder…' : 'Recent project');
		if (accept) { await f.dialog.complete([target]); }
		assert.deepEqual(await requested.p, [accept ? target.fsPath : URI.file('/recent').fsPath]);
		assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: URI.file('/project').fsPath });
		assert.equal(f.history.length, 1);
		await answer.complete(accept);
		await selection;
		assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: accept ? target.fsPath : URI.file('/project').fsPath });
		assert.equal(f.history.length, accept ? 2 : 1);
	}
});

test('Browsing a remote conversation preserves its host instead of opening a local native dialog', async () => {
	using f = fixture({ type: 'ssh', host: 'build', root: '/source' });
	await f.open();
	assert.ok(!f.labels.includes('Clone Repository…'));
	f.choose('Open Folder…');
	assert.equal(f.inputOptions?.value, '/source');
	const updated = new Promise<void>(resolve => Event.once(f.changed.event)(resolve));
	await f.branch.complete('/another');
	await updated;
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'ssh', host: 'build', root: '/another' });
});

test('Workspace cancellation keeps the draft and the Chinese picker exposes translated worktree actions', async () => {
	const translations = chineseCatalog.bundles;
	setNlsMessages('zh-CN', translations);
	try {
		assert.match(getSessionsChatAccessibilityHelp(), /打开不受信任的本地文件夹时会出现信任对话框/);
		using f = fixture();
		await f.open();
		assert.ok(f.labels.includes('克隆仓库…'));
		f.choose('打开文件夹…');
		await f.dialog.complete(undefined);
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(f.button.ownerDocument.activeElement, f.button);
		await f.open();
		await f.choose('新建工作树');
		assert.equal(f.inputOptions, undefined);
		assert.equal(f.items.find(item => item.label === '新建工作树')?.standaloneToggle?.checked, true);
		assert.equal(f.button.getAttribute('aria-expanded'), 'true');
	} finally {
		resetNlsResolver();
	}
});

test('Cloning from the workspace menu selects and records the new checkout after Git completes', async () => {
	using f = fixture();
	await f.open();
	const complete = f.choose('Clone Repository…');
	assert.ok(await f.inputOptions?.validateInput?.('https://example.test/org/CON.git'));
	assert.equal(await f.inputOptions?.validateInput?.('git@example.test:org/repo.git'), undefined);
	await f.branch.complete('git@example.test:org/repo.git');
	await f.dialog.complete([URI.file('/checkouts')]);
	const clone = await f.cloneStarted.p;
	assert.equal(clone.url, 'git@example.test:org/repo.git');
	assert.equal(clone.target, URI.file('/checkouts/repo').fsPath);
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: URI.file('/project').fsPath });
	await f.checkout.complete();
	await complete;
	assert.deepEqual(f.drafts[0]?.workspace, { type: 'local', root: clone.target });
	assert.deepEqual(f.drafts[1]?.workspace, { type: 'local', root: URI.file('/project').fsPath });
	assert.deepEqual(f.history[0], { folderUri: URI.file('/checkouts/repo'), label: 'repo' });
});

test('Switching drafts cancels the Git clone and ignores a late checkout result', async () => {
	using f = fixture();
	await f.open();
	const complete = f.choose('Clone Repository…');
	await f.branch.complete('https://example.test/org/repo.git');
	await f.dialog.complete([URI.file('/checkouts')]);
	const clone = await f.cloneStarted.p;
	f.model.untitledSessionId = 'second';
	f.updated.fire();
	await f.checkout.complete();
	await complete;
	assert.deepEqual(f.cancelled, [clone.operation]);
	assert.ok(f.drafts.every(draft => (draft.workspace as SessionExecutionTarget).root === URI.file('/project').fsPath));
	assert.equal(f.history.length, 1);
	assert.deepEqual(f.errors, []);
});
