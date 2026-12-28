import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, extUriBiasedIgnorePathCase } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { isRemoteResource } from '../../../../../platform/remote/common/remote.js';
import { IWorkspacesService, type IRecentlyOpened } from '../../../../../platform/workspaces/common/workspaces.js';
import { sessionWorkspaceUri, type ISessionComposerState } from '../../../../services/sessions/common/session.js';
import { type SessionExecutionTarget, selectionFromResource, selectionFromWorkspace } from '../../../../services/sessions/common/workspaceSelection.js';
import { buildAgentHostSessionWorkspace } from '../../common/agentHostSessionWorkspace.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { trackChatInputPickerFocus } from '../../../chat/browser/widget/input/chatInputPickerActionItem.js';
import { ActionWidgetDropdown } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { worktreeBranchPrefix } from '../../../../services/sessions/common/configuration.js';
import { ISessionsRecentWorkspacesService } from '../sessionsRecentWorkspacesService.js';
import { SessionWorkspaceFallback } from './sessionWorkspaceFallback.js';
import { createProjectForSelection } from '../projects/projectsActions.js';
import { newProjectLabel, projectForFolder, readLocalProjects } from './sessionWorkspaceProjects.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { autorun, observableValue, type IObservable, type ISettableObservable } from '../../../../../base/common/observable.js';
import { disposableTimeout, raceCancellation, RunOnceScheduler } from '../../../../../base/common/async.js';
import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../../base/common/cancellation.js';
import { arrayEquals, equalsIfDefined, structuralEquals } from '../../../../../base/common/equals.js';
import { getErrorMessage, isCancellationError } from '../../../../../base/common/errors.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileKind, FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../../platform/files/common/files.js';
import { ILocalGitService } from '../../../../../platform/git/common/localGitService.js';
import { cloneRepository } from '../cloneRepository.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { projectFolders, IProjectService, type Project } from '../../../../../platform/projects/common/projectService.js';
import { Emitter, type Event } from '../../../../../base/common/event.js';
import { IActionWidgetService } from '../../../../../platform/actionWidget/browser/actionWidget.js';
import { ActionListItemKind, type IActionListItem, type IActionListItemInlineToggle } from '../../../../../platform/actionWidget/browser/actionList.js';
import { Separator, type IAction } from '../../../../../base/common/actions.js';
import { getHoverDelegate } from '../../../../../base/browser/ui/hover/hoverDelegate.js';
import { chatInputStateChanges } from '../../../chat/browser/widget/input/chatInput.js';
import type { IChatWidgetModel } from '../../../chat/browser/widget/chatWidget.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID, type IAgentHostSessionsProvider } from '../../common/agentHostSessionsProvider.js';
import { ISessionFolderAuthorizationService } from '../../../../services/sessions/common/sessionFolderAuthorizationService.js';
import { ISessionsProvidersService } from '../sessionsProvidersService.js';
import { getSessionById, ISessionsManagementService } from '../../common/sessionsManagement.js';
import { AgentWindowModeContext } from '../../common/sessionContextKeys.js';
import { ISessionFolderTrustRetryService } from '../../../../services/sessions/browser/sessionFolderTrustRetryService.js';

/** Owns execution-folder choices and the lifetime of the pending quick pick. */
export class SessionWorkspaceFolderPicker extends Disposable {
	private readonly pending = this._register(new MutableDisposable<DisposableStore>());

	constructor(
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@IWorkspacesService private readonly workspaces: IWorkspacesService,
	) { super(); }

	public async getRecentFolders(
		folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[],
		accepts: (target: SessionExecutionTarget) => boolean,
	): Promise<readonly { readonly label: string; readonly target: SessionExecutionTarget; }[]> {
		const known = new Set(folders.map(({ target }) => sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!).toString()));
		return this.resolveRecentFolders(await this.workspaces.getRecentlyOpened(), known, accepts);
	}

	private resolveRecentFolders(history: IRecentlyOpened, known: Set<string>, accepts: (target: SessionExecutionTarget) => boolean) {
		return history.workspaces.flatMap(recent => {
			if (!('folderUri' in recent) || known.has(recent.folderUri.toString()) || (recent.folderUri.scheme !== 'file' && !isRemoteResource(recent.folderUri))) { return []; }
			let target: SessionExecutionTarget;
			try { target = selectionFromResource(recent.folderUri); }
			catch { return []; }
			if (!accepts(target)) { return []; }
			known.add(recent.folderUri.toString());
			const label = recent.label && recent.label !== recent.folderUri.path && recent.label !== target.root
				? recent.label : basename(recent.folderUri) || target.root;
			return [{ label, target }];
		});
	}

	public pick(folders: readonly { readonly label: string; readonly target: SessionExecutionTarget; }[], accepts: (target: SessionExecutionTarget) => boolean = () => true): Promise<SessionExecutionTarget | undefined> {
		this.pending.clear();
		if (this.isDisposed) { return Promise.resolve(undefined); }
		const lifetime = new DisposableStore();
		this.pending.value = lifetime;
		const picker = lifetime.add(this.quickInput.createQuickPick<{ label: string; description: string; folderUri: URI; target: SessionExecutionTarget; }>());
		picker.items = folders.filter(folder => accepts(folder.target)).map(folder => ({
			label: folder.label, description: folder.target.root,
			folderUri: sessionWorkspaceUri(buildAgentHostSessionWorkspace(folder.target)!), target: folder.target,
		}));
		picker.placeholder = localize('sessions.selectExecutionFolder', 'Select a folder for this session');
		picker.ariaLabel = picker.placeholder;
		picker.busy = true;
		return new Promise(resolve => {
			let settled = false;
			const finish = (target: SessionExecutionTarget | undefined): void => {
				if (settled) { return; }
				settled = true;
				resolve(target);
				lifetime.dispose();
			};
			lifetime.add(toDisposable(() => finish(undefined)));
			lifetime.add(picker.onDidAccept(() => {
				const item = picker.selectedItems[0];
				if (!item) { return; }
				finish(item.target);
			}));
			lifetime.add(picker.onDidHide(() => finish(undefined)));
			picker.show();
			void this.workspaces.getRecentlyOpened().then(history => {
				if (settled) { return; }
				const known = new Set(picker.items.flatMap(item => 'folderUri' in item ? [item.folderUri.toString()] : []));
				const recents = this.resolveRecentFolders(history, known, accepts).map(({ label, target }) => ({
					label, description: target.root, folderUri: sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!),
					target,
				}));
				picker.items = [...picker.items, ...recents];
				picker.busy = false;
			}, () => {
				if (settled) { return; }
				picker.busy = false;
			});
		});
	}
}

const MAX_NEW_PICKER_RECENT_WORKSPACES = 10;
const MAX_SETUP_RECENT_PROJECTS = 3;
const DEV_CONTAINER_PROBE_INTERVAL_MS = 30_000;
const DEV_CONTAINER_PROBE_TIMEOUT_MS = 8_000;
const DEV_CONTAINER_WATCH_TIMEOUT_MS = 60_000;

type RecentFolder = { readonly label: string; readonly target: SessionExecutionTarget; };

interface IWorkspaceProjectChoice {
	readonly id: string;
	readonly revision: number;
	readonly name: string;
	/** Archived projects still label existing drafts, but have no menu entry. */
	readonly folders: readonly URI[] | undefined;
	readonly primaryFolder: URI | undefined;
}

interface IWorkspaceContainerQuery {
	readonly provider: IAgentHostSessionsProvider;
	readonly workspaceKey: string;
	readonly available: IObservable<boolean>;
}

type WorktreeCatalog = Awaited<ReturnType<NonNullable<IAgentHostSessionsProvider['getWorktrees']>>>;

interface IWorkspaceWorktreeQuery {
	readonly provider: IAgentHostSessionsProvider;
	readonly sourceKey: string;
	readonly includeOtherRepositories: boolean;
	readonly worktrees: ISettableObservable<WorktreeCatalog | undefined>;
	readonly refresh: () => void;
	watchState: 'pending' | 'ready' | 'unavailable';
	request?: Promise<void>;
	opened?: boolean;
	error?: unknown;
}

interface IWorkspacePickerAction extends IAction {
	readonly recent?: boolean;
	readonly rowTooltip?: string;
	readonly submenu?: readonly IWorkspacePickerAction[];
	readonly standaloneToggle?: IActionListItemInlineToggle;
}

interface IWorkspaceModeItem {
	readonly recent?: boolean;
	readonly label: string;
	readonly picked?: boolean;
	readonly mode: 'workspace' | 'container' | 'browse' | 'clone' | 'worktree' | 'folder';
	readonly target?: SessionExecutionTarget;
}

/** Edits the owning draft; container startup remains part of first-send preparation. */
export class SessionWorkspacePicker extends Disposable {
	private readonly picker: WorkspacePicker;
	private readonly folderPicker: SessionWorkspaceFolderPicker;
	private readonly host: HTMLElement;
	private readonly workspaceFallback: SessionWorkspaceFallback;
	private readonly presentationChanged = this._register(new Emitter<void>());
	private label = '';
	private tooltip = '';
	private enabled = false;
	private pickerDraft: ISessionComposerState | undefined;
	private readonly pending = this._register(new MutableDisposable<DisposableStore>());
	private readonly trustRetry = this._register(new MutableDisposable<IDisposable & { isCurrent(): boolean; }>());
	private pendingDraftId: string | undefined;
	private visible = true;
	private readonly worktreeRequest = this._register(new MutableDisposable());
	private worktreeQuery: IWorkspaceWorktreeQuery | undefined;
	private readonly containerRequest = this._register(new MutableDisposable<DisposableStore>());
	private containerQuery: IWorkspaceContainerQuery | undefined;
	private readonly projectChoices = observableValue<readonly IWorkspaceProjectChoice[]>(this, []);
	private needsProjectChoices = true;
	private loadingProjectChoices = false;

	constructor(
		container: HTMLElement,
		private readonly model: IChatWidgetModel,
		@IInstantiationService instantiation: IInstantiationService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@ISessionsProvidersService private readonly providers: ISessionsProvidersService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ICommandService private readonly commands: ICommandService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IFileDialogService private readonly fileDialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IActionWidgetService actionWidget: IActionWidgetService,
		@IWorkspacesService private readonly workspaces: IWorkspacesService,
		@ILocalGitService private readonly git: ILocalGitService,
		@ISessionFolderAuthorizationService private readonly folderAuthorization: ISessionFolderAuthorizationService,
		@IProjectService private readonly projects: IProjectService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@ISessionFolderTrustRetryService private readonly folderTrustRetry: ISessionFolderTrustRetryService,
		@ISessionsRecentWorkspacesService private readonly recentWorkspaces: ISessionsRecentWorkspacesService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
		const owner = this;
		this.folderPicker = this._register(instantiation.createInstance(SessionWorkspaceFolderPicker));
		this.workspaceFallback = instantiation.createInstance(SessionWorkspaceFallback);
		this.picker = this._register(instantiation.createInstance(WorkspacePicker, {
			trigger: {
				actionWidget,
				action: {
					id: 'sessions.chat.workspace', icon: Lxicon.folder,
					get label() { return owner.label; },
					get tooltip() { return owner.tooltip; },
					get enabled() { return owner.enabled; },
					run: () => this.openPicker(),
				},
				onDidChange: this.presentationChanged.event,
				get placeholder() {
					const draft = owner.draft;
					return draft && owner.usesProjectPicker(draft, owner.workspaceSource(draft))
						? localize({ bundle: 'ash.sessions', key: 'sessions.project.search' }, 'Search projects')
						: localize('sessions.workspace.searchFolders', 'Search folders');
				},
			},
		}));
		this.host = this.picker.render(container);
		this._register(sessions.onDidChange(() => this.render()));
		this._register(chatInputStateChanges(model)(() => this.render()));
		this._register(workspace.onDidChangeWorkspaceFolders(() => this.render()));
		this._register(providers.onDidChangeProviders(() => this.render()));
		this._register(projects.onDidChange(() => {
			this.needsProjectChoices = true;
			void this.refreshProjectChoices();
		}));
		this._register(contextKeys.onDidChangeContext(event => {
			if (event.affectsSome(new Set([AgentWindowModeContext.key]))) {
				this.picker.hide();
				this.pending.clear();
				this.trustRetry.clear();
				this.render();
			}
		}));
		this.render();
	}

	private get draft(): ISessionComposerState | undefined {
		return this.sessions.untitledSessions.find(draft => draft.untitledSessionId === this.model.untitledSessionId);
	}

	private get isCode(): boolean { return this.contextKeys.getValue(AgentWindowModeContext.key) === 'code'; }

	private get noProjectLabel(): string {
		return localize({ bundle: 'ash.sessions', key: 'sessions.project.none' }, 'No project');
	}

	private usesLocalProjects(draft: ISessionComposerState): boolean {
		return this.isCode && (!draft.providerId || draft.providerId === LOCAL_AGENT_HOST_PROVIDER_ID);
	}

	private usesProjectPicker(draft: ISessionComposerState, source: SessionExecutionTarget | undefined): boolean {
		return this.usesLocalProjects(draft) && (!source || source.type === 'local');
	}

	private async refreshProjectChoices(draft = this.draft): Promise<void> {
		if (this.isDisposed || !this.visible || !draft || !this.needsProjectChoices || this.loadingProjectChoices
			|| !this.usesLocalProjects(draft) || (!draft.projectId && !this.usesProjectPicker(draft, this.workspaceSource(draft)))) { return; }
		this.needsProjectChoices = false;
		this.loadingProjectChoices = true;
		const choices = await this.readProjectChoices().catch(() => undefined);
		this.loadingProjectChoices = false;
		if (this.isDisposed) { return; }
		if (this.needsProjectChoices) {
			// An invalidation during the read makes its result stale and schedules one follow-up read.
			void this.refreshProjectChoices();
			return;
		}
		if (!choices) {
			this.needsProjectChoices = true;
			return;
		}
		const previous = this.projectChoices.get();
		if (!arrayEquals(previous, choices)) {
			this.projectChoices.set(choices, undefined);
			const current = this.draft;
			const projectId = current && this.usesLocalProjects(current) ? current.projectId : undefined;
			if (projectId && previous.find(choice => choice.id === projectId)?.name !== choices.find(choice => choice.id === projectId)?.name) {
				this.render();
			}
		}
	}

	private async readProjectChoices(): Promise<readonly IWorkspaceProjectChoice[]> {
		const summaries = await this.projects.list('code');
		const cached = new Map(this.projectChoices.get().map(choice => [choice.id, choice]));
		return Promise.all(summaries.map(async summary => {
			const previous = cached.get(summary.id);
			if (previous?.revision === summary.revision) { return previous; }
			const project = summary.archived || summary.folders ? summary : await this.projects.read(summary.id, 'code');
			return {
				id: project.id, revision: project.revision, name: project.name, folders: project.archived ? undefined : projectFolders(project),
				primaryFolder: project.primaryFolder,
			};
		}));
	}

	public setVisible(visible: boolean): void {
		this.visible = visible;
		if (visible) {
			this.prepareWorktrees(this.draft);
			this.prepareContainerAvailability(this.enabled ? this.draft : undefined);
			void this.refreshProjectChoices();
		} else {
			this.pending.clear();
			this.trustRetry.clear();
			this.picker.hide();
			this.prepareWorktrees(undefined);
			this.prepareContainerAvailability(undefined);
		}
		this.presentationChanged.fire();
	}

	public renderRecentProjects(container: HTMLElement): DisposableStore {
		const lifetime = new DisposableStore();
		const rowListeners = lifetime.add(new DisposableStore());
		const document = container.ownerDocument;
		const group = h(document, 'div', {
			className: 'ash-sessions-environment-card-projects',
			attributes: { role: 'group', 'aria-label': localize({ bundle: 'ash.sessions', key: 'sessions.project.recent' }, 'Recent projects') },
		});
		container.prepend(group);
		lifetime.add(toDisposable(() => group.remove()));
		let history: readonly RecentFolder[] | undefined;
		let choices: readonly RecentFolder[] = [];
		let request = 0;
		let loading = false;
		const rows = new Map<string, { readonly button: HTMLButtonElement; readonly check: HTMLElement; }>();
		const keyFor = (target: SessionExecutionTarget) => extUriBiasedIgnorePathCase.getComparisonKey(sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!));
		const render = () => {
			const draft = this.draft;
			if (!draft || !this.isCode || !this.visible) { group.hidden = true; return; }
			if (!history && !loading) refresh();
			const source = this.workspaceSource(draft);
			const next = (history ?? []).filter(({ target }) => source
				? acceptsWorkspaceTarget(target, source) : this.usesLocalProjects(draft) && target.type === 'local').slice(0, MAX_SETUP_RECENT_PROJECTS);
			group.hidden = next.length === 0;
			if (!structuralEquals(choices, next)) {
				const focused = [...rows].find(([, row]) => row.button === document.activeElement)?.[0];
				choices = next;
				rowListeners.clear();
				rows.clear();
				group.replaceChildren();
				for (const { label, target } of choices) {
					const key = keyFor(target);
					if (rows.has(key)) continue;
					const button = h(document, 'button', {
						className: 'ash-sessions-environment-card-folder',
						attributes: { type: 'button' },
					});
					appendIcon(Lxicon.folder, button);
					button.append(h(document, 'span', { className: 'ash-sessions-environment-card-folder-label' }, label));
					rowListeners.add(getHoverDelegate().setupDelayedHover(button, { content: target.root }));
					const check = appendIcon(Lxicon.checkLarge, button);
					rows.set(key, { button, check });
					rowListeners.add(addDisposableListener(button, 'click', () => {
						const current = this.draft;
						if (!current || !this.enabled || !this.visible || !this.isCode) return;
						const localProject = this.usesLocalProjects(current) && target.type === 'local';
						if (button.getAttribute('aria-pressed') === 'true' && (!localProject || current.projectId)) return;
						void this.selectWorkspace(current, 'folder', target, undefined, localProject ? () => readLocalProjects(this.projects) : undefined,
							() => { if (this.isCode && !group.hidden) rows.get(key)?.button.focus(); });
					}));
					group.append(button);
				}
				if (focused) rows.get(focused)?.button.focus();
			}
			const selected = draft.workspace.type === 'current' ? undefined : source && keyFor(source);
			for (const [key, { button, check }] of rows) {
				button.disabled = !this.enabled;
				button.setAttribute('aria-pressed', String(key === selected));
				check.hidden = key !== selected;
			}
		};
		const refresh = () => {
			const generation = ++request;
			loading = true;
			void this.folderPicker.getRecentFolders([], () => true).then(folders => this.trustedFolders(folders)).catch(() => []).then(folders => {
				if (lifetime.isDisposed || generation !== request) return;
				loading = false;
				history = folders;
				render();
			});
		};
		lifetime.add(this.presentationChanged.event(render));
		lifetime.add(this.workspaces.onDidChangeRecentlyOpened(() => {
			if (this.visible && this.isCode && this.draft) refresh();
			else {
				request++;
				loading = false;
				history = undefined;
			}
		}));
		render();
		return lifetime;
	}

	private render(): void {
		const draft = this.draft;
		if (this.trustRetry.value && !this.trustRetry.value.isCurrent()) this.trustRetry.clear();
		this.host.hidden = !draft;
		const session = getSessionById(this.sessions, this.model.sessionId);
		const selection = draft?.workspace;
		const root = selection && 'root' in selection ? selection.root : session?.workspace.get()?.root;
		const folderName = root?.replace(/[/\\]+$/, '').split(/[/\\]/).pop()
			|| this.workspace.getWorkspace().folders.map(folder => folder.name).join(', ');
		const chooseProject = localize({ bundle: 'ash.sessions', key: 'sessions.project.choose' }, 'Choose project');
		const localProjects = draft && this.usesLocalProjects(draft);
		const projectId = localProjects ? draft.projectId : undefined;
		const project = projectId ? this.projectChoices.get().find(choice => choice.id === projectId) : undefined;
		const name = localProjects
			? !projectId && this.sessions.hasDefaultSessionFolder && selection?.type === 'current' ? this.noProjectLabel
				: (projectId && (project?.name || folderName)) || chooseProject
			: folderName || (this.isCode ? chooseProject : localize('sessions.workspace.select', 'Choose folder'));
		const label = draft?.devContainer || session?.workspace.get()?.runtime?.providerId === 'ash.dev-containers'
			? localize('sessions.workspace.containerLabel', 'Dev Container · {0}', name) : name;
		this.label = label;
		const detail = root ? `${label}\n${root}` : label;
		this.tooltip = this.isCode
			? root ? localize({ bundle: 'ash.sessions', key: 'sessions.project.label' }, 'Project: {0}', detail) : label
			: localize('sessions.workspace.label', 'Folder: {0}', detail);
		this.enabled = !!draft && !this.model.inputState.aiDisabled && this.model.inputState.phase !== 'submitting';
		if (!this.enabled || this.pendingDraftId && this.pendingDraftId !== draft?.untitledSessionId) { this.pending.clear(); }
		if (this.pickerDraft && (this.pickerDraft.untitledSessionId !== draft?.untitledSessionId || this.pickerDraft.workspace !== draft?.workspace
			|| this.pickerDraft.providerId !== draft?.providerId || this.pickerDraft.projectId !== draft?.projectId
			|| !!this.pickerDraft.devContainer !== !!draft?.devContainer)) {
			this.picker.hide();
		}
		this.prepareWorktrees(this.visible ? draft : undefined);
		const previousContainerQuery = this.containerQuery;
		if (previousContainerQuery !== this.prepareContainerAvailability(this.visible && this.enabled ? draft : undefined)) this.picker.hide();
		void this.refreshProjectChoices(draft);
		this.presentationChanged.fire();
	}

	public showPicker(): void {
		if (!this.visible) { return; }
		this.picker.focus();
		this.openPicker();
	}

	private workspaceSource(draft: ISessionComposerState): SessionExecutionTarget | undefined {
		if (draft.workspace.type === 'current' && this.sessions.hasDefaultSessionFolder && this.usesLocalProjects(draft)) return undefined;
		const selected = draft.workspace.type === 'current' ? selectionFromWorkspace(this.workspace.getWorkspace()) : draft.workspace;
		return selected.type === 'local' || selected.type === 'ssh' || selected.type === 'remote' ? selected : undefined;
	}

	private prepareContainerAvailability(draft: ISessionComposerState | undefined): IWorkspaceContainerQuery | undefined {
		const source = draft && this.workspaceSource(draft);
		const provider = draft && this.providers.getProvider(draft.providerId ?? '') as IAgentHostSessionsProvider | undefined;
		if (!source || !provider?.isDevContainerWorkspaceAvailable) {
			this.containerRequest.clear();
			return this.containerQuery = undefined;
		}
		const workspace = sessionWorkspaceUri(buildAgentHostSessionWorkspace(source)!);
		const workspaceKey = workspace.toString();
		const previous = this.containerQuery;
		if (previous?.provider === provider && previous.workspaceKey === workspaceKey) return previous;

		const lifetime = new DisposableStore();
		this.containerRequest.value = lifetime;
		const available = observableValue(this, false);
		const probe = lifetime.add(new MutableDisposable());
		const engineObservation = lifetime.add(new MutableDisposable());
		const configs = [workspace.joinPathSegment('.devcontainer.json'), workspace.joinPathSegment('.devcontainer').joinPathSegment('devcontainer.json')];
		let pending: Promise<void> | undefined;
		let configured: boolean | undefined;
		let checkConfiguration = true;
		let supportsWatch = !!provider.waitForDevContainerAvailability;
		const refresh = (): void => {
			if (lifetime.isDisposed || provider.connectionStatus.get() !== 'connected' || pending) return;
			const cancellation = new CancellationTokenSource();
			const token = cancellation.token;
			probe.value = toDisposable(() => cancellation.dispose(true));
			const watch = !checkConfiguration && supportsWatch && configured === true;
			const request = (async () => {
				if (checkConfiguration) {
					let observed = await this.hasDevContainerConfiguration(configs);
					if (!token.isCancellationRequested && observed === undefined && provider.checkDevContainerWorkspaceConfiguration) {
						using deadline = disposableTimeout(() => cancellation.cancel(), DEV_CONTAINER_PROBE_TIMEOUT_MS);
						observed = await raceCancellation(provider.checkDevContainerWorkspaceConfiguration(workspace, token).catch(() => undefined), token);
					}
					if (token.isCancellationRequested) return;
					configured = observed;
					checkConfiguration = false;
				}
				if (configured === false) {
					available.set(false, undefined);
					return;
				}
				const engine = configured && provider.observeDevContainerEngineAvailability?.(workspace);
				if (engine) {
					engineObservation.value = autorun(reader => available.set(engine.read(reader) === true, undefined));
					return;
				}
				using deadline = disposableTimeout(() => {
					if (watch) supportsWatch = false;
					cancellation.cancel();
				}, watch ? DEV_CONTAINER_WATCH_TIMEOUT_MS : DEV_CONTAINER_PROBE_TIMEOUT_MS);
				const result = await raceCancellation(watch
					? provider.waitForDevContainerAvailability!(workspace, available.get(), token)
					: provider.isDevContainerWorkspaceAvailable!(workspace, token), token);
				if (token.isCancellationRequested) return;
				if (result === undefined) {
					supportsWatch = false;
					return;
				}
				if (result) configured = true;
				available.set(result, undefined);
			})().catch(() => {
				if (watch && !token.isCancellationRequested) supportsWatch = false;
			}).finally(() => {
				if (pending !== request) return;
				pending = undefined;
				probe.clear();
				// Re-arm the host watch promptly; older or unavailable hosts get a low-frequency probe.
				if (configured && !lifetime.isDisposed && !engineObservation.value) scheduled.schedule(supportsWatch ? 0 : DEV_CONTAINER_PROBE_INTERVAL_MS);
			});
			pending = request;
		};
		const scheduled = lifetime.add(new RunOnceScheduler(refresh, DEV_CONTAINER_PROBE_INTERVAL_MS));
		const invalidate = (): void => {
			checkConfiguration = true;
			supportsWatch = !!provider.waitForDevContainerAvailability;
			pending = undefined;
			probe.clear();
			engineObservation.clear();
			scheduled.schedule(100);
		};
		lifetime.add(this.files.onDidChangeFiles(({ resources }) => {
			if (resources?.some(resource => configs.some(config => extUriBiasedIgnorePathCase.isEqualOrParent(config, resource)))) invalidate();
		}));
		lifetime.add(this.workspace.onDidChangeWorkspaceFolders(({ added, changed }) => {
			// Selecting a draft folder can finish binding its filesystem route after the first check.
			if ([...added, ...changed].some(folder => extUriBiasedIgnorePathCase.isEqualOrParent(workspace, folder.uri))) {
				invalidate();
			}
		}));
		if (provider.onDidChangeDevContainerAvailability) lifetime.add(provider.onDidChangeDevContainerAvailability(invalidate));
		lifetime.add(autorun(reader => {
			const state = provider.connectionStatus.read(reader);
			scheduled.cancel();
			checkConfiguration = true;
			supportsWatch = !!provider.waitForDevContainerAvailability;
			pending = undefined;
			probe.clear();
			engineObservation.clear();
			if (state === 'connected') {
				refresh();
			} else {
				available.set(false, undefined);
			}
		}));
		return this.containerQuery = { provider, workspaceKey, available };
	}

	private async hasDevContainerConfiguration(configs: readonly URI[]): Promise<boolean | undefined> {
		let missing = true;
		for (const resource of configs) {
			try {
				const { kind } = await this.files.stat(resource);
				if (kind === FileKind.File) return true;
				// A metadata read doesn't follow a symlink to prove that its target exists.
				if (kind === FileKind.SymbolicLink) missing = false;
			} catch (error) {
				// If metadata is unavailable, the runtime can still answer for its own workspace.
				if (toFileSystemProviderErrorCode(error as Error) !== FileSystemProviderErrorCode.FileNotFound) missing = false;
			}
		}
		return missing ? false : undefined;
	}

	private prepareWorktrees(draft: ISessionComposerState | undefined, refresh = false): IWorkspaceWorktreeQuery | undefined {
		const source = draft && this.workspaceSource(draft);
		const provider = draft && this.providers.getProvider(draft.providerId ?? '') as IAgentHostSessionsProvider | undefined;
		if (!draft || !source || !provider?.getWorktrees) {
			this.worktreeRequest.clear();
			return this.worktreeQuery = undefined;
		}
		const sourceKey = sessionWorkspaceUri(buildAgentHostSessionWorkspace(source)!).toString();
		// The Code project menu only displays the selected repository's worktree choices.
		const includeOtherRepositories = !this.usesProjectPicker(draft, source);
		const previous = this.worktreeQuery;
		const sameSource = previous?.provider === provider && previous.sourceKey === sourceKey;
		if (sameSource && previous.includeOtherRepositories === includeOtherRepositories) {
			if (refresh) {
				if (!previous.request && (previous.error !== undefined || (previous.watchState === 'unavailable' && previous.opened))) {
					previous.refresh();
				}
				previous.opened = true;
			}
			return previous;
		}

		const lifetime = new DisposableStore();
		const cancellation = new CancellationTokenSource();
		lifetime.add(toDisposable(() => cancellation.dispose(true)));
		this.worktreeRequest.value = lifetime;
		const worktrees = observableValue<WorktreeCatalog | undefined>(this, sameSource ? previous.worktrees.get() : undefined);
		const publish = (result: WorktreeCatalog): void => {
			if (!cancellation.token.isCancellationRequested && !structuralEquals(worktrees.get(), result)) {
				worktrees.set(result, undefined);
			}
		};
		let refreshPending = false;
		const refreshWorktrees = (): void => {
			if (cancellation.token.isCancellationRequested) { return; }
			if (query.request) { refreshPending = true; return; }
			query.error = undefined;
			const request = Promise.resolve().then(async () => {
				try {
					if (cancellation.token.isCancellationRequested) return;
					const result = await provider.getWorktrees!(source, cancellation.token, {
						includeOtherRepositories,
						onSourceWorktrees: includeOtherRepositories ? result => {
							// Keep other repositories' checkout metadata while refreshing a warm menu.
							if (query.request === request && !worktrees.get()?.length) publish(result);
						} : undefined,
					});
					if (!refreshPending) publish(result);
				} catch (error) {
					if (!cancellation.token.isCancellationRequested) query.error = error;
					if (worktrees.get() === undefined) publish([]);
				} finally {
					query.request = undefined;
					if (refreshPending) {
						refreshPending = false;
						refreshWorktrees();
					}
				}
			});
			query.request = request;
		};
		const query: IWorkspaceWorktreeQuery = {
			provider, sourceKey, includeOtherRepositories, opened: refresh, worktrees,
			watchState: 'pending', refresh: refreshWorktrees,
		};
		this.worktreeQuery = query;
		const watch = !includeOtherRepositories ? provider.watchWorktrees?.(source, event => {
			if (event !== 'changed') { query.watchState = event; }
			refreshWorktrees();
		}) : undefined;
		if (watch) {
			lifetime.add(watch);
		} else {
			query.watchState = 'unavailable';
			refreshWorktrees();
		}
		return query;
	}

	private openPicker(): void {
		const initialDraft = this.draft;
		if (!initialDraft || !this.enabled || !this.visible) { return; }
		let draft = initialDraft;
		this.pending.clear();
		this.pickerDraft = draft;
		const source = this.workspaceSource(draft);
		const usesProjects = this.usesProjectPicker(draft, source);
		const readProjectCatalog = usesProjects ? () => readLocalProjects(this.projects) : undefined;
		let projectChoices = usesProjects ? this.projectChoices.get() : [];
		const worktreeQuery = this.prepareWorktrees(draft, true);
		const containerQuery = this.containerQuery;
		const isCurrent = (): boolean => !this.isDisposed && this.visible && this.enabled
			&& this.draft?.untitledSessionId === draft.untitledSessionId
			&& this.draft.workspace === draft.workspace && this.draft.providerId === draft.providerId
			&& this.draft.projectId === draft.projectId;
		const folderUri = (target: SessionExecutionTarget): URI => sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!);
		const toAction = (item: IWorkspaceModeItem): IWorkspacePickerAction => ({
			recent: item.recent,
			id: `sessions.workspace.${item.mode}.${item.target ? folderUri(item.target).toString() : ''}`,
			label: item.label, rowTooltip: item.mode === 'folder' ? item.target?.root : undefined,
			tooltip: item.target?.root ?? '', enabled: true, checked: item.picked,
			icon: item.mode === 'worktree' ? Lxicon.gitBranch
				: item.mode === 'clone' ? Lxicon.githubAlt
					: item.mode === 'folder' || item.mode === 'browse' ? Lxicon.folder : undefined,
			run: async () => {
				if (!isCurrent()) return;
				if (item.mode === 'browse' || item.mode === 'clone' || item.mode === 'folder' || item.mode === 'worktree') {
					await this.selectWorkspace(draft, item.mode, item.target ?? source, undefined, readProjectCatalog);
				} else {
					this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, item.target ?? source ?? draft.workspace, {
						devContainer: item.mode === 'container',
						branchName: undefined,
					});
					status(item.label);
				}
			},
		});
		const toProjectAction = (project: IWorkspaceProjectChoice, folders: readonly URI[]): IWorkspacePickerAction => {
			const folder = project.primaryFolder ?? folders[0];
			return {
				id: `sessions.project.${project.id}`, label: project.name, icon: Lxicon.folder,
				tooltip: folder?.fsPath ?? project.name, enabled: true,
				checked: draft.projectId === project.id,
				run: () => {
					if (!isCurrent()) return;
					if (folder) return this.selectWorkspace(draft, 'folder', selectionFromResource(folder), project.id);
					if (this.sessions.hasDefaultSessionFolder) {
						this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, { type: 'current' }, { projectId: project.id });
						return;
					}
					return this.selectWorkspace(draft, 'browse', source, project.id);
				},
			};
		};
		const openFolder = toAction({ label: localize('sessions.workspace.changeFolder', 'Open Folder…'), mode: 'browse' });
		const newProject: IWorkspacePickerAction = {
			id: 'sessions.project.new', label: newProjectLabel(), tooltip: newProjectLabel(), icon: Lxicon.addLarge, enabled: true,
			run: async () => {
				if (!isCurrent()) return;
				try {
					const result = await createProjectForSelection(this.commands, isCurrent, 'code');
					if (result && isCurrent()) this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, result.workspace ?? { type: 'current' }, { projectId: result.projectId });
				} catch (error) {
					if (!isCancellationError(error)) this.notifications.error(getErrorMessage(error));
				}
			},
		};
		const actions: IWorkspacePickerAction[] = [];
		if (usesProjects && this.sessions.hasDefaultSessionFolder) {
			actions.push({
				id: 'sessions.project.none', label: this.noProjectLabel, tooltip: '', enabled: true, icon: Lxicon.folder,
				checked: !draft.projectId && draft.workspace.type === 'current',
				run: () => {
					if (isCurrent()) this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, { type: 'current' });
				},
			});
		}
		if ((!draft.providerId || draft.providerId === LOCAL_AGENT_HOST_PROVIDER_ID) && (!source || source.type === 'local')) {
			actions.push(toAction({ label: localize('sessions.workspace.cloneRepository', 'Clone Repository…'), mode: 'clone' }));
		}
		let allWorktrees = worktreeQuery?.worktrees.get();
		let hasContainer = containerQuery?.available.get() ?? false;
		const workspace = this.workspace.getWorkspace();
		const folders = selectionFromWorkspace(workspace);
		const workspaceFolders = folders.type === 'multiple' ? folders.folders
			: folders.type === 'current' ? [] : [{ label: workspace.folders[0]!.name, target: folders }];
		const accepts = (candidate: SessionExecutionTarget): boolean => acceptsWorkspaceTarget(candidate, source);
		const windowFolders = workspaceFolders.filter(folder => accepts(folder.target));
		let candidates: readonly RecentFolder[] = [];
		let recents: readonly RecentFolder[] = [];
		const buildActions = () => {
			const environmentItems: IWorkspaceModeItem[] = [];
			if (hasContainer) {
				environmentItems.push({ label: localize('sessions.workspace.useHost', 'Use this host'), mode: 'workspace', picked: !draft.devContainer });
				environmentItems.push({ label: localize('sessions.workspace.useContainer', 'Use Dev Container'), mode: 'container', picked: draft.devContainer });
			}
			const worktreesOnHost = allWorktrees ?? [];
			const sourceKey = source && folderUri(source).toString();
			const sourceRepositories = new Set(worktreesOnHost.flatMap(worktree => {
				if (!worktree.repository) return [];
				const repository = folderUri(worktree.repository).toString();
				return folderUri(worktree.target).toString() === sourceKey || repository === sourceKey ? [repository] : [];
			}));
			const sourceWorktrees = worktreesOnHost.filter(worktree => !worktree.repository || sourceRepositories.has(folderUri(worktree.repository).toString()));
			const worktreeActions: IWorkspacePickerAction[] = [];
			const loadingWorktrees = !!worktreeQuery && allWorktrees === undefined;
			if (source && (loadingWorktrees || sourceWorktrees.length)) {
				const branches = sourceWorktrees.map(worktree => toAction({
					label: worktree.label, mode: 'worktree', target: worktree.target,
					picked: folderUri(worktree.target).toString() === sourceKey,
				}));
				const owner = this;
				const worktreeLabel = localize('sessions.workspace.newWorktree', 'New worktree');
				worktreeActions.push({
					id: 'sessions.workspace.branches',
					label: loadingWorktrees ? localize('sessions.workspace.loadingBranches', 'Loading branches…')
						: branches.find(branch => branch.checked)?.label ?? localize('sessions.workspace.branch', 'Branch'),
					tooltip: branches.map(branch => branch.label).join(' '),
					enabled: !loadingWorktrees, icon: Lxicon.gitBranch, submenu: loadingWorktrees ? undefined : branches,
					run: () => { },
				}, {
					id: 'sessions.workspace.newWorktree',
					label: worktreeLabel,
					tooltip: '', enabled: !loadingWorktrees, icon: Lxicon.worktree,
					run: () => { },
					standaloneToggle: {
						label: worktreeLabel,
						get checked() { return !!owner.draft?.branchName; },
						onChange: checked => {
							if (!isCurrent()) return;
							const current = this.draft!;
							// Keep the generated name in the draft so first-send retries use the same branch.
							const workspace = current.workspace.type === 'current' ? source : current.workspace;
							const previous = draft;
							// Binding the inferred folder is part of this toggle, not an external selection.
							draft = this.pickerDraft = { ...current, workspace };
							try {
								this.sessions.setUntitledSessionWorkspace(current.untitledSessionId, workspace, {
									projectId: current.projectId,
									devContainer: current.devContainer,
									branchName: checked ? current.branchName ?? `${worktreeBranchPrefix(this.configuration, folderUri(source))}${generateUuid()}` : undefined,
								});
							} catch (error) {
								if (this.pickerDraft === draft) this.pickerDraft = previous;
								draft = previous;
								this.notifications.error(getErrorMessage(error));
							}
						},
					},
				});
			}
			const folderAction = (folder: typeof candidates[number], recent: boolean) => toAction({
				recent, label: folder.label, mode: 'folder', target: folder.target,
				picked: source?.type === folder.target.type && source.root === folder.target.root,
			});
			// Keep the selected folder in recents even when Git lists it as a checkout.
			// Other confirmed checkouts are available under the branch submenu.
			const worktrees = new Set(sourceWorktrees.map(worktree => folderUri(worktree.target).toString()));
			const recentFolders = recents.filter(folder => {
				const key = folderUri(folder.target).toString();
				return key === sourceKey || !worktrees.has(key);
			});
			const visibleFolders = new Set([
				...candidates.map(folder => folderUri(folder.target).toString()),
				...recentFolders.map(folder => folderUri(folder.target).toString()),
			]);
			const collapsed = new Set(worktreesOnHost.flatMap(worktree => {
				if (!worktree.repository) return [];
				const checkout = folderUri(worktree.target).toString();
				const repository = folderUri(worktree.repository).toString();
				return checkout !== sourceKey && checkout !== repository && visibleFolders.has(repository) ? [checkout] : [];
			}));
			const folderActions = [
				...candidates.map(folder => folderAction(folder, false)),
				...recentFolders.filter(folder => {
					const key = folderUri(folder.target).toString();
					return !collapsed.has(key);
				}).map(folder => folderAction(folder, true)),
			];
			return Separator.join(
				[...projectChoices.flatMap(project => project.folders ? [toProjectAction(project, project.folders)] : []), ...folderActions, ...environmentItems.map(toAction)],
				[...actions, usesProjects ? newProject : openFolder],
				worktreeActions,
			);
		};
		let shownActions = buildActions();
		this.picker.showPicker(shownActions, async (token, publish) => {
			const update = () => {
				if (token.isCancellationRequested || !isCurrent()) { return; }
				const actions = buildActions();
				// The host catalog can change outside the repositories represented in this menu.
				if (arrayEquals(shownActions, actions, sameWorkspacePickerAction)) { return; }
				shownActions = actions;
				publish(actions);
			};
			if (usesProjects) {
				const subscription = autorun(reader => {
					const choices = this.projectChoices.read(reader);
					if (choices === projectChoices) return;
					projectChoices = choices;
					update();
				});
				token.onCancellationRequested(() => subscription.dispose());
				void this.refreshProjectChoices(draft);
			}
			if (containerQuery) {
				const subscription = autorun(reader => {
					const available = containerQuery.available.read(reader);
					if (available === hasContainer) return;
					hasContainer = available;
					update();
				});
				token.onCancellationRequested(() => subscription.dispose());
			}
			await Promise.all([
				worktreeQuery && (async () => {
					const subscription = autorun(reader => {
						const result = worktreeQuery.worktrees.read(reader);
						if (result === allWorktrees) return;
						allWorktrees = result;
						update();
					});
					token.onCancellationRequested(() => subscription.dispose());
					if (worktreeQuery.request) await raceCancellation(worktreeQuery.request, token);
					if (!token.isCancellationRequested && isCurrent() && worktreeQuery.error !== undefined && !isCancellationError(worktreeQuery.error)) {
						this.notifications.error(getErrorMessage(worktreeQuery.error));
					}
				})(),
				!usesProjects && this.trustedFolders(windowFolders).then(result => {
					candidates = result;
					if (candidates.length) update();
				}),
				!usesProjects && this.folderPicker.getRecentFolders(windowFolders, accepts).catch(() => []).then(async history => {
					if (token.isCancellationRequested || !isCurrent()) return;
					const known = new Set([...windowFolders, ...history].map(({ target }) => folderUri(target).toString()));
					const sessionFolders = this.workspaceFallback.getWorkspaces(draft.providerId, known, accepts);
					recents = await this.trustedFolders([...history, ...sessionFolders]);
					if (recents.length) update();
				}),
			]);
		});
	}

	private async trustedFolders(folders: readonly RecentFolder[]): Promise<readonly RecentFolder[]> {
		const trusted = await Promise.all(folders.map(({ target }) => target.type !== 'local'
			|| this.folderAuthorization.isTrusted(target.root).catch(() => false)));
		return folders.filter((_, index) => trusted[index]);
	}

	private async selectWorkspace(
		draft: ISessionComposerState,
		mode: 'browse' | 'clone' | 'folder' | 'worktree',
		source: SessionExecutionTarget | undefined,
		projectId?: string,
		projectCatalog?: () => Promise<readonly Project[]>,
		restoreFocus = () => this.picker.focus(),
		retryTarget?: SessionExecutionTarget,
	): Promise<void> {
		this.trustRetry.clear();
		const lifetime = new DisposableStore();
		this.pending.value = lifetime;
		this.pendingDraftId = draft.untitledSessionId;
		const cancellation = new CancellationTokenSource();
		const authorization = new AbortController();
		lifetime.add(toDisposable(() => authorization.abort()));
		lifetime.add(toDisposable(() => cancellation.dispose(true)));
		lifetime.add(toDisposable(() => {
			this.pendingDraftId = undefined;
			if (!this.isDisposed && this.enabled && this.visible) { restoreFocus(); }
		}));
		try {
			let target = retryTarget ?? source;
			if (!retryTarget && mode === 'clone') {
				const title = localize('sessions.workspace.cloneRepository', 'Clone Repository…');
				const url = await this.quickInput.input({
					title,
					placeHolder: localize('sessions.workspace.cloneUrl', 'HTTPS, SSH or file Git repository URL'),
					validateInput: async value => cloneFolderName(value) ? undefined
						: localize('sessions.workspace.invalidCloneUrl', 'Enter a Git repository URL with a valid folder name.'),
				}, cancellation.token);
				const name = url === undefined ? undefined : cloneFolderName(url);
				if (!name || !url || cancellation.token.isCancellationRequested) { return; }
				const parent = (await this.fileDialogs.showOpenDialog({
					title: localize('sessions.workspace.cloneParent', 'Select a parent folder for the clone'),
					canSelectFiles: false, canSelectFolders: true, canSelectMany: false,
					defaultUri: source?.type === 'local' ? URI.file(source.root) : undefined,
				}))?.[0];
				if (!parent || parent.scheme !== 'file' || parent.authority || cancellation.token.isCancellationRequested) { return; }
				target = selectionFromResource(await cloneRepository(this.git, url.trim(), parent, name, cancellation.token));
			} else if (!retryTarget && mode === 'browse') {
				if (source && source.type !== 'local') {
					const root = await this.quickInput.input({
						title: localize('sessions.workspace.browseTitle', 'Choose a folder'),
						value: source.root,
						placeHolder: localize('sessions.workspace.remotePath', 'Absolute folder path on this session’s host'),
						validateInput: async value => value.startsWith('/') && !value.includes('\0') ? undefined
							: localize('sessions.workspace.absolutePath', 'Enter an absolute folder path.'),
					}, cancellation.token);
					if (root === undefined) { return; }
					target = { ...source, root };
				} else {
					const defaultUri = source && sessionWorkspaceUri(buildAgentHostSessionWorkspace(source)!);
					const folders = await this.fileDialogs.showOpenDialog({
						title: localize('sessions.workspace.browseTitle', 'Choose a folder'),
						canSelectFiles: false, canSelectFolders: true, canSelectMany: false, defaultUri,
					});
					if (!folders?.[0]) { return; }
					target = selectionFromResource(folders[0]);
				}
			}
			// Native dialogs may outlive their composer; a late result must not change another draft.
			const ownsSelection = () => this.visible && !this.isDisposed && this.draft?.untitledSessionId === draft.untitledSessionId
				&& this.draft.workspace === draft.workspace && this.draft.providerId === draft.providerId
				&& this.draft.projectId === draft.projectId && !this.model.inputState.aiDisabled && this.model.inputState.phase !== 'submitting';
			const isCurrent = () => !authorization.signal.aborted && ownsSelection();
			if (!target || !isCurrent()) { return; }
			const folder = target;
			const getProvider = () => draft.providerId
				? this.providers.getProvider(draft.providerId) as IAgentHostSessionsProvider | undefined : undefined;
			const provider = getProvider();
			let declined = false;
			const onTrustDeclined = () => { declined = true; };
			const accepted = provider && provider.authorizeWorkspace
				? await provider.authorizeWorkspace(folder, authorization.signal, onTrustDeclined)
				: folder.type !== 'local' || await this.folderAuthorization.authorize([folder.root], authorization.signal, { onTrustDeclined });
			if (!isCurrent()) { return; }
			if (!accepted) {
				if (declined && getProvider() === provider) {
					const isRetryCurrent = () => ownsSelection() && getProvider() === provider;
					const retry = {
						path: folder.root,
						run: async (): Promise<void> => {
							if (this.folderTrustRetry.pending.get() === retry && isRetryCurrent() && !this.pending.value) {
								await this.selectWorkspace(draft, mode, source, projectId, projectCatalog, restoreFocus, folder);
							}
						},
					};
					this.trustRetry.value = Object.assign(this.folderTrustRetry.offer(retry), { isCurrent: isRetryCurrent });
				}
				return;
			}
			let project: Project | undefined;
			if (projectId) {
				project = await this.projects.read(projectId, 'code');
				if (!isCurrent()) return;
				const resource = URI.file(target.root);
				const belongs = projectFolders(project).some(folder => extUriBiasedIgnorePathCase.isEqual(folder, resource));
				if (project.archived || (!belongs && mode !== 'browse')) {
					throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.project.unavailable' }, 'This project is unavailable. Choose another project.'));
				}
				if (!belongs) {
					project = await this.projects.update(project, project.name, project.description, [
						...project.materials, { kind: 'folder', name: basename(resource) || target.root, resource },
					]);
				}
			} else if (!projectId && projectCatalog && target.type === 'local' && (mode !== 'worktree' || !draft.projectId)) {
				const checkoutSource = mode === 'worktree' ? this.workspaceSource(draft) : undefined;
				const resource = URI.file(checkoutSource?.type === 'local' ? checkoutSource.root : target.root);
				const projects = await projectCatalog();
				if (!isCurrent()) return;
				project = await projectForFolder(this.projects, projects, resource);
			}
			if (!isCurrent()) return;
			this.sessions.setUntitledSessionWorkspace(draft.untitledSessionId, target, mode === 'worktree'
				? { devContainer: this.draft?.devContainer, branchName: this.draft?.branchName, projectId: draft.projectId ?? project?.id }
				: { projectId: projectId ?? project?.id });
			status(this.isCode ? localize({ bundle: 'ash.sessions', key: 'sessions.project.folderSelected' }, 'Project folder: {0}', target.root)
				: localize('sessions.workspace.selected', 'Session folder: {0}', target.root));
			if (mode !== 'worktree') await this.recordRecentFolder(draft.providerId, target);
		} catch (error) {
			if (!cancellation.token.isCancellationRequested && !isCancellationError(error)) { this.notifications.error(getErrorMessage(error)); }
		} finally {
			if (this.pending.value === lifetime) { this.pending.clear(); }
		}
	}

	private async recordRecentFolder(providerId: string | undefined, target: SessionExecutionTarget): Promise<void> {
		if (providerId) this.recentWorkspaces.setSelected(providerId, target);
		const folderUri = sessionWorkspaceUri(buildAgentHostSessionWorkspace(target)!);
		const label = target.root.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || target.root;
		await this.workspaces.addRecentlyOpened([{ folderUri, label }]);
	}

}

function sameWorkspacePickerAction(left: IWorkspacePickerAction, right: IWorkspacePickerAction): boolean {
	// Action IDs include the destination. Callbacks for the same ID share the popup's draft and source.
	return left.id === right.id && left.label === right.label && left.enabled === right.enabled
		&& left.tooltip === right.tooltip && left.rowTooltip === right.rowTooltip
		&& left.checked === right.checked && left.icon?.id === right.icon?.id && left.recent === right.recent
		&& equalsIfDefined(left.standaloneToggle, right.standaloneToggle, (a, b) => a.label === b.label && a.checked === b.checked && a.disabled === b.disabled)
		&& equalsIfDefined(left.submenu, right.submenu, (a, b) => arrayEquals(a, b, sameWorkspacePickerAction));
}

function acceptsWorkspaceTarget(candidate: SessionExecutionTarget, source: SessionExecutionTarget | undefined): boolean {
	if (source?.type === 'ssh') return candidate.type === 'ssh' && candidate.host === source.host;
	if (source?.type === 'remote') return candidate.type === 'remote' && candidate.authority === source.authority;
	return candidate.type === 'local';
}

// Restrict the derived name to one portable path segment before giving it to the host.
function cloneFolderName(input: string): string | undefined {
	const value = input.trim();
	let path: string;
	try {
		const url = new URL(value);
		if (url.password || url.search || url.hash) { return undefined; }
		if (url.protocol === 'file:') {
			if (url.hostname) { return undefined; }
		} else if (!['https:', 'ssh:'].includes(url.protocol) || !url.hostname) {
			return undefined;
		}
		path = url.pathname;
	} catch {
		const match = /^[\w.-]+@[\w.-]+:([^\s]+)$/.exec(value);
		if (!match) { return undefined; }
		path = match[1]!;
	}
	const name = path.replace(/\/+$/, '').split('/').pop()?.replace(/\.git$/i, '');
	return name && /^[a-z0-9_][a-z0-9_.-]*$/i.test(name) && !name.endsWith('.')
		&& !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
		&& !name.toLowerCase().endsWith('.code-workspace') ? name : undefined;
}

/** Owns the composer workspace trigger and its action list. */
export class WorkspacePicker extends Disposable {
	private readonly renderDisposables = this._register(new DisposableStore());
	private dropdown: ActionWidgetDropdown | undefined;

	constructor(
		private readonly options: { readonly trigger?: { readonly actionWidget: IActionWidgetService; readonly action: IAction; readonly onDidChange: Event<void>; readonly placeholder: string; }; },
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	public render(container: HTMLElement): HTMLElement {
		this.renderDisposables.clear();
		const trigger = this.options.trigger!;
		const slot = h(container.ownerDocument, 'div', { className: 'ash-sessions-chat-input-workspace' });
		container.prepend(slot);
		const dropdown = this.dropdown = this.renderDisposables.add(new ActionWidgetDropdown(slot, {
			label: trigger.action.label, ariaLabel: trigger.action.tooltip,
			buttonOptions: { icon: trigger.action.icon, presentation: 'secondary', size: 'small' },
			onOpen: () => { trigger.action.run(); },
			tabLeavesPopup: true,
			onError: error => this.reportError(error),
			listOptions: {
				className: 'ash-action-widget-accent-checks',
				menuIconPlacement: 'leading-with-trailing-check',
				showRowTooltips: true,
				showFilter: true,
				focusFilterOnOpen: true,
				get filterPlaceholder() { return trigger.placeholder; },
				get ariaLabel() { return trigger.placeholder; },
			},
		}, trigger.actionWidget));
		dropdown.element.classList.add('ash-sessions-workspace-picker');
		this.renderDisposables.add(trackChatInputPickerFocus(slot));
		const hover = this.renderDisposables.add(getHoverDelegate().setupHover({ target: dropdown.element, content: trigger.action.tooltip }));
		let currentEnabled: boolean | undefined;
		let currentTooltip = trigger.action.tooltip;
		const update = (): void => {
			const { label, enabled, tooltip } = trigger.action;
			dropdown.setLabel(label, { keepOpen: true });
			if (enabled !== currentEnabled) {
				currentEnabled = enabled;
				dropdown.setEnabled(enabled);
				dropdown.element.tabIndex = enabled ? 0 : -1;
			}
			if (tooltip !== currentTooltip) {
				currentTooltip = tooltip;
				dropdown.element.setAttribute('aria-label', tooltip);
				hover.update(tooltip);
			}
		};
		this.renderDisposables.add(trigger.onDidChange(update));
		this.renderDisposables.add(toDisposable(() => {
			this.dropdown = undefined;
			slot.remove();
		}));
		update();
		return slot;
	}
	public focus(): void {
		this.dropdown?.focus();
	}

	/** Show immediate choices while loading provider capabilities within this popup's cancellation scope. */
	public showPicker(actions: readonly IWorkspacePickerAction[], loadActions?: (token: CancellationToken, publish: (actions: readonly IWorkspacePickerAction[]) => void) => Promise<readonly IWorkspacePickerAction[] | void>): void {
		if (this.isDisposed || !this.options.trigger!.action.enabled) { return; }
		const toItem = (action: IWorkspacePickerAction): IActionListItem<IWorkspacePickerAction> => action.id === Separator.ID ? {
			kind: ActionListItemKind.Separator, label: '',
		} : {
			kind: ActionListItemKind.Action, id: action.id, label: action.label,
			tooltip: action.rowTooltip,
			detail: action.tooltip,
			disabled: !action.enabled, checked: action.checked, item: action.standaloneToggle ? undefined : action,
			submenu: action.submenu?.map(toItem), standaloneToggle: action.standaloneToggle,
			group: action.icon ? { title: '', icon: action.icon } : undefined,
		};
		this.dropdown?.showItems({
			load: () => actions.map(toItem),
			refresh: loadActions && (async (token, publish) => {
				const result = await loadActions(token, choices => publish(choices.map(toItem)));
				return result?.map(toItem);
			}),
			filterItems: (items, query) => {
				if (query.trim()) { return items; }
				let recentCount = 0;
				return items.filter(entry => !entry.item?.recent || ++recentCount <= MAX_NEW_PICKER_RECENT_WORKSPACES);
			},
			select: action => action.run(),
			restoreFocusOnSelect: true,
		});
	}

	public hide(): void {
		this.dropdown?.hide();
	}

	private reportError(error: unknown): void {
		if (!this.isDisposed && !isCancellationError(error)) {
			this.notifications.error(error instanceof Error ? error : String(error));
		}
	}
}
