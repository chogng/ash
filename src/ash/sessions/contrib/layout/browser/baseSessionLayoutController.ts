import { status } from '../../../../base/browser/ui/aria/aria.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableMap, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableFromEvent, observableSignalFromEvent, observableValue, type ISettableObservable } from '../../../../base/common/observable.js';
import { extUri, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { ProjectScope, ProjectSummary } from '../../../../platform/projects/common/projectService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEditorPart, parseEditorPartState, type IEditorPartUIState } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorAreaVisibleContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { type IResourceEditorInput, editorFactoryRegistry } from '../../../../workbench/common/editor.js';
import { FILE_EDITOR_INPUT_ID } from '../../../../workbench/contrib/files/common/files.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { getSessionById, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { isUntitledArtifact, onDidResolveUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import type { ISerializedEditorGroupEntry, ISerializedEditorGroups } from '../../../../workbench/common/editor/editorGroupModel.js';
import { ILifecycleService, LifecyclePhase } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import { type SessionsViewSelection, type SessionsViewReference, referenceForSelection, referenceKey } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { SessionsConfiguration, type SessionsLayoutScope } from '../../../../workbench/services/sessions/common/configuration.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { ChatConversationPageContext, SessionsEditorPageHasConversationContext, SessionsSidePaneAvailable } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { projectContextId, projectThreadsId } from '../../../../workbench/contrib/sessions/browser/projects/projectsView.js';
import { AGENT_WINDOW_ENTRY_VISIBILITY_KEY, IAgentWindowService, type IPageWorkingSet } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { LEGACY_CODE_BROWSER_STATE_KEY, artifactWorkingSetKey, isArtifactWorkingSet, conversationWorkingSetKey, isConversationWorkingSet, isProjectWorkingSet, projectWorkingSetKey, type ISessionEditorWorkingSetHost, type ISessionEditorWorkingSetRestoreState, type ISessionEditorWorkingSetService } from '../../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { hasSessionWorkspaceProjection } from '../../../../workbench/contrib/sessions/browser/workspaceFolderManagement.js';
import { DOCS_EDITOR_ID } from '../../docs/common/docs.js';

const legacyArtifactEditorsKey = 'sessions.artifacts.editors';
const conversationEditorsKey = 'sessions.layout.conversationEditors';
const emptyWindowKey = 'window:documents';
const layoutStateKey = 'sessions.singlePane.layoutState';
const resourceEditorInputType = 'workbench.editorInput.resource';

export interface ISessionPartVisibility {
	/** The outer side pane can be collapsed while Files remains requested inside it. */
	readonly editor: boolean;
	readonly auxiliarybar: boolean;
	readonly editorContentHidden?: boolean;
}

class WorkingSetLayout extends Disposable {
	editorWorkingSet?: IEditorPartUIState;
	untitledArtifacts?: ReadonlyMap<ISerializedEditorGroupEntry, URI>;
	partVisibility?: ISessionPartVisibility;
	private views?: Map<string, ISettableObservable<string | undefined>>;

	constructor(private readonly onViewChange: () => void) { super(); }

	get viewState(): Record<string, string> | undefined {
		if (!this.views) return undefined;
		const selected: Record<string, string> = Object.create(null);
		for (const [id, state] of this.views) {
			const value = state.get();
			if (value !== undefined) selected[id] = value;
		}
		return Object.keys(selected).length ? selected : undefined;
	}

	getViewState(id: string, initial?: string): ISettableObservable<string | undefined> {
		const existing = this.views?.get(id);
		if (existing) return existing;
		const state = observableValue<string | undefined>(this, initial);
		(this.views ??= new Map()).set(id, state);
		this._register(state.onDidChange(this.onViewChange));
		return state;
	}
}

const closedSidePane: ISessionPartVisibility = { editor: false, auxiliarybar: false };
const sharedVisibilityKeys = { 'chat-shared': 'visibility:chat-shared', 'session-shared': 'visibility:session-shared' } as const;
const sessionScopeKey = (sessionId: string) => 'session-shared:' + sessionId;
const sharedChatScopeKey = (thread: string) => 'chat-shared:' + thread;

/** Keep the existing per-thread keys and separate saved layouts when the user changes modes. */
function codeWorkingSetKey(reference: SessionsViewReference, scope: SessionsLayoutScope): string {
	if (reference.kind === 'untitled' || scope === 'chat') return referenceKey(reference)!;
	return scope === 'session-shared' ? sessionScopeKey(reference.sessionId) : sharedChatScopeKey(referenceKey(reference)!);
}

/** Coordinates side pane actions and editor working sets for the selected session. */
export abstract class BaseLayoutController extends Disposable implements ISessionEditorWorkingSetService {
	declare readonly _serviceBrand: undefined;
	static registerSidePaneToggleAction(): IDisposable {
		return registerAction2(class ToggleSidePaneAction extends Action2 {
			constructor() {
				super({
					id: TOGGLE_SIDE_PANEL_COMMAND_ID,
					title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleSidePane' }, 'Toggle Side Panel'),
					icon: Lxicon.layoutSidebarRightOff,
					toggled: { condition: EditorAreaVisibleContext.isEqualTo(true), icon: Lxicon.layoutSidebarRight },
					precondition: SessionsSidePaneAvailable,
					f1: true,
					menu: [
						{ id: Menus.TitleBarSidePane, when: SessionsSidePaneAvailable, group: 'navigation', order: 2 },
						{ id: MenuId.MenubarViewMenu, when: SessionsSidePaneAvailable, group: '2_code_layout', order: 0 },
					],
				});
			}

			override async run(accessor: ServicesAccessor): Promise<void> {
				const contextKeys = accessor.get(IContextKeyService);
				if (!contextKeys.contextMatchesRules(SessionsSidePaneAvailable)) return;
				const layout = accessor.get(IAgentWorkbenchLayoutService);
				const window = accessor.get(IAgentWindowService);
				const announce = (visible: boolean) => status(visible
					? localize('sessions.layout.sidePaneShown', 'Side panel shown')
					: localize('sessions.layout.sidePaneHidden', 'Side panel hidden'));
				// A standalone document must select its own thread before the editor gives way to Chat.
				if (contextKeys.getValue(SessionsEditorPageHasConversationContext.key) && layout.isPartVisible('editor') && !layout.isPartAvailable('sessions')) {
					await window.setConversationVisible(true, { hideEditor: true });
					if (!layout.isPartVisible('editor')) announce(false);
					return;
				}
				const editor = accessor.get(IEditorPart) as EditorParts;
				return window.runForCurrentEntry(async () => {
					if (!contextKeys.contextMatchesRules(SessionsSidePaneAvailable)) return;
					const visible = await layout.toggleSidePane();
					if (visible && (contextKeys.getValue(SessionsCodeEditorContext.key) || contextKeys.getValue(ChatConversationPageContext.key)) && !editor.mainPart.hasContent) {
						editor.showEmptyGroup();
					}
					announce(visible);
				});
			}
		});
	}

	private readonly workingSets = this._register(new DisposableMap<string, WorkingSetLayout>());
	private activePage: IPageWorkingSet | undefined;
	private activeVisibilityKey: string | undefined;
	private visibilityAtRequest: ISessionPartVisibility | undefined;
	private multipleCodePanes = false;
	private configuredScope: SessionsLayoutScope | undefined;
	private readonly state = observableValue<ISessionEditorWorkingSetRestoreState>(this, { owner: undefined, restoring: false, applying: false });
	public readonly restoreState = this.state;
	private readonly retainedEditors = new Set<IResourceEditorInput>();
	private host: ISessionEditorWorkingSetHost | undefined;
	private startupCheckpointReached = false;
	private activeWorkingSet: string | undefined;
	private requestedWorkingSet: string | undefined;
	private requestedOwner: string | undefined;
	private requestedDraftRoot: string | undefined;
	private restoreAllowed = false;
	private revision = 0;
	private scheduledRevision = -1;
	private pendingRestore = Promise.resolve();
	private directoryRestore = new AbortController();
	private restoring = false;

	constructor(
		@ISessionsService private readonly sessions: ISessionsService,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@IEditorPart private readonly editorPart: IEditorPart,
		@IEditorService protected readonly editors: IEditorService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILayoutService protected readonly layout: IAgentWorkbenchLayoutService,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
		@ILogService private readonly logService: ILogService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@IConfigurationService private readonly configuration: IConfigurationService,
	) {
		super();
	}

	public get activeWorkingSetId(): string | undefined {
		return this.activePage ? this.activePage.id : this.activeWorkingSet;
	}

	private layoutFor(key: string): WorkingSetLayout {
		return this.workingSets.get(key) ?? this.workingSets.set(key, new WorkingSetLayout(() => this.storeLayouts()));
	}

	public getViewState(workingSetId: string, viewId: string): ISettableObservable<string | undefined> {
		// View selections can be followed immediately by a reload, before a periodic save.
		return this.layoutFor(workingSetId).getViewState(viewId);
	}

	public pruneProjectWorkingSets(scope: ProjectScope, projects: readonly Pick<ProjectSummary, 'id'>[]): void {
		const prefix = projectWorkingSetKey(scope, '');
		const live = new Set(projects.map(project => projectWorkingSetKey(scope, project.id)));
		if (this.removeExpiredLayouts(key => key.startsWith(prefix) && !live.has(key))) this.storeLayouts();
	}

	/** Read once after configuration is ready, before the first Code selection. */
	private get layoutScope(): SessionsLayoutScope {
		return this.configuredScope ??= this.configuration.getValue<SessionsLayoutScope>(SessionsConfiguration.layoutScope);
	}

	public get isRestoringEditors(): boolean {
		return this.restoring || this.layout.isEditorPartAutoVisibilitySuppressed();
	}

	protected get editor(): EditorParts { return this.editorPart as EditorParts; }

	public registerEditorToRetain(input: IResourceEditorInput): IDisposable {
		this.retainedEditors.add(input);
		return toDisposable(() => this.retainedEditors.delete(input));
	}

	public shouldRetainEditor(input: IResourceEditorInput): boolean {
		return this.retainedEditors.has(input);
	}

	public getArtifactWorkingSet(owner: string | undefined): IEditorPartUIState | undefined {
		return this.workingSets.get(artifactWorkingSetKey(owner))?.editorWorkingSet;
	}

	public saveArtifactWorkingSet(owner: string | undefined, state: ISerializedEditorGroups | undefined): void {
		const key = artifactWorkingSetKey(owner);
		if (state) {
			const layout = this.layoutFor(key);
			layout.editorWorkingSet = { ...state, id: key };
			const untitled = new Map<ISerializedEditorGroupEntry, URI>();
			for (const group of state.groups) for (const tab of group.editors) {
				const resource = editorFactoryRegistry.deserialize(tab.input).resource;
				if (isUntitledArtifact(this.storage, resource)) untitled.set(tab, resource);
			}
			layout.untitledArtifacts = untitled.size ? untitled : undefined;
		} else {
			if (!this.workingSets.has(key)) return;
			this.workingSets.deleteAndDispose(key);
		}
		this.storeLayouts();
	}

	public hasDraftEditors(draftId: string): boolean {
		const key = `untitled:${draftId}`;
		return (this.activeWorkingSet === key && this.editor.documentGroups.some(group => !this.editor.isGroupEmpty(group.id)))
			|| !!this.getArtifactWorkingSet(key) || !!this.workingSets.get(key)?.editorWorkingSet?.groups.some(group => group.editors.length > 0);
	}

	private loadState(): void {
		const raw = this.storage.get(layoutStateKey, StorageScope.WORKSPACE);
		if (raw !== undefined) {
			const entries: unknown = JSON.parse(raw);
			if (!Array.isArray(entries)) {
				throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
			}
			for (const entry of entries) {
				if (!isRecord(entry) || typeof entry.sessionResource !== 'string' || (entry.editorWorkingSet !== undefined && !isRecord(entry.editorWorkingSet))) {
					throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
				}
				// The editor owns validation and deserialization of its persisted working sets.
				if (entry.editorWorkingSet) {
					const saved = entry.editorWorkingSet as unknown as IEditorPartUIState;
					if (isArtifactWorkingSet(entry.sessionResource)) {
						this.loadArtifactWorkingSet(entry.sessionResource, saved);
					} else {
						this.layoutFor(entry.sessionResource).editorWorkingSet = isConversationWorkingSet(entry.sessionResource) ? saved : removeLegacyPageEditors(saved);
					}
				}

				if (entry.partVisibility !== undefined) {
					if (!isRecord(entry.partVisibility) || typeof entry.partVisibility.editor !== 'boolean' || typeof entry.partVisibility.auxiliarybar !== 'boolean'
						|| (entry.partVisibility.editorContentHidden !== undefined && typeof entry.partVisibility.editorContentHidden !== 'boolean')) {
						throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
					}
					this.layoutFor(entry.sessionResource).partVisibility = {
						editor: entry.partVisibility.editor, auxiliarybar: entry.partVisibility.auxiliarybar,
						...(entry.partVisibility.editorContentHidden === true && { editorContentHidden: true }),
					};
				}
				if (isRecord(entry.views)) {
					for (const [viewId, value] of Object.entries(entry.views)) {
						if (typeof value === 'string') this.layoutFor(entry.sessionResource).getViewState(viewId, value);
					}
				}
			}
		}
		const legacy = this.storage.get(conversationEditorsKey, StorageScope.WORKSPACE);
		if (legacy !== undefined) {
			const stored: unknown = JSON.parse(legacy);
			if (!isRecord(stored)) throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
			const migrated = new Map<string, IEditorPartUIState>();
			for (const [id, state] of Object.entries(stored)) {
				const key = conversationWorkingSetKey(id.startsWith('files:') ? id.slice(6) : id);
				if (this.workingSets.get(key)?.editorWorkingSet) continue;
				const saved = parseEditorPartState(state as IEditorPartUIState, Math.max(0, ...this.editor.groups.map(group => group.id)));
				const previous = migrated.get(key);
				migrated.set(key, previous ? this.editor.mergeWorkingSets(previous, saved) : { ...saved, id: key });
			}
			for (const [key, saved] of migrated) this.layoutFor(key).editorWorkingSet = saved;
		}
		if (!this.layout.isPhoneLayout) this.migrateProjectLayouts();
		const artifacts = this.storage.get(legacyArtifactEditorsKey, StorageScope.WORKSPACE);
		if (artifacts !== undefined) {
			// The old window-wide strip has no conversation owner.
			if (!this.getArtifactWorkingSet(undefined)) {
				this.loadArtifactWorkingSet(artifactWorkingSetKey(), artifacts);
				this.storeLayouts();
			}
			this.storage.remove(legacyArtifactEditorsKey, StorageScope.WORKSPACE);
		}
	}

	private loadArtifactWorkingSet(key: string, raw: IEditorPartUIState | string): void {
		try {
			const state = parseEditorPartState(typeof raw === 'string' ? JSON.parse(raw) : raw, Math.max(0, ...this.editor.groups.map(group => group.id)));
			if (state.groups.length === 1) this.layoutFor(key).editorWorkingSet = { ...state, id: key };
		} catch {
			// A damaged tab strip must not block unrelated layouts at startup.
		}
	}

	/** Import the former page, composite and Threads preferences before the window reads entry visibility. */
	private migrateProjectLayouts(): void {
		const project = (id: string) => this.layoutFor(projectWorkingSetKey('code', id));
		const obsoleteKeys: [key: string, scope: StorageScope][] = [];
		let visibility: Record<string, unknown> | undefined;
		const raw = this.storage.get(AGENT_WINDOW_ENTRY_VISIBILITY_KEY, StorageScope.PROFILE);
		if (raw?.includes('projects')) {
			const entries: unknown = JSON.parse(raw);
			if (isRecord(entries)) {
				for (const [owner, state] of Object.entries(entries)) {
					const id = legacyProjectId(owner);
					if (!id || !isRecord(state) || typeof state.details !== 'boolean') continue;
					project(id).partVisibility ??= { editor: true, auxiliarybar: state.details };
					delete entries[owner];
					visibility = entries;
				}
			}
		}
		const tabsPrefix = 'editor-details.activeViewContainer.';
		for (const key of this.storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)) {
			if (!key.startsWith(tabsPrefix)) continue;
			const id = legacyProjectId(key.slice(tabsPrefix.length));
			if (!id) continue;
			const tab = this.storage.get(key, StorageScope.WORKSPACE);
			if (tab === projectThreadsId || tab === projectContextId) project(id).getViewState('auxiliarybar', tab);
			obsoleteKeys.push([key, StorageScope.WORKSPACE]);
		}
		const threadsPrefix = 'sessions.projects.threads.layout.';
		for (const key of this.storage.keys(StorageScope.PROFILE, StorageTarget.USER)) {
			if (!key.startsWith(threadsPrefix)) continue;
			const mode = this.storage.get(key, StorageScope.PROFILE);
			if (mode === 'list' || mode === 'board') project(key.slice(threadsPrefix.length)).getViewState(projectThreadsId, mode);
			obsoleteKeys.push([key, StorageScope.PROFILE]);
		}
		if (!visibility && !obsoleteKeys.length) return;
		this.storeLayouts();
		if (visibility) this.storage.store(AGENT_WINDOW_ENTRY_VISIBILITY_KEY, JSON.stringify(visibility), StorageScope.PROFILE, StorageTarget.MACHINE);
		for (const [key, scope] of obsoleteKeys) this.storage.remove(key, scope);
	}

	private transferWorkingSet(from: string, to: string): void {
		const saved = this.workingSets.deleteAndLeak(from);
		if (!saved) return;
		if (saved.editorWorkingSet) saved.editorWorkingSet = { ...saved.editorWorkingSet, id: to };
		this.workingSets.set(to, saved);
	}

	public start(host: ISessionEditorWorkingSetHost): void {
		this.loadState();
		this.host = host;
		this._register(toDisposable(() => this.directoryRestore.abort()));
		this.registerEditorVisibility(host);
		this._register(this.layout.onDidChangePartVisibility(({ partId }) => {
			if (partId === 'auxiliarybar' && this.capturePageVisibility()) this.storeLayouts();
		}));
		this._register(this.storage.onWillSaveState(() => this.saveState()));
		this._register(onDidResolveUntitledArtifact(event => {
			// Autosave can finish after another working set has taken the foreground.
			if (event.storage === this.storage && event.saved) this.storeLayouts();
		}));
		this._register(this.lifecycle.onWillShutdown(event => event.join(this.whenSettled().then(() => this.saveState()), 'session editor layout')));
		// The service scope outlives editor Parts; stop capturing state before those Parts are released.
		this._register(this.lifecycle.onDidShutdown(() => this.dispose()));
		this._register(this.management.onDidChange(() => this.pruneWorkingSets()));
		void this.lifecycle.when(LifecyclePhase.Restored).then(() => {
			if (!this.isDisposed) {
				this.pruneWorkingSets();
			}
		});
		const workspaceChanged = observableSignalFromEvent(this, this.workspace.onDidChangeWorkspace);
		const workspaceFolders = observableFromEvent(this, this.workspace.onDidChangeWorkspaceFolders, () => this.workspace.getWorkspace().folders);
		this._register(this.management.onDidReplaceSession(({ from: { sessionId: draft }, to: session, chat }) => {
			const from = `untitled:${draft}`;
			const to = codeWorkingSetKey({ kind: 'session', sessionId: session.sessionId, threadId: chat.threadId }, this.layoutScope);
			this.transferWorkingSet(from, to);
			const thread = referenceKey({ kind: 'session', sessionId: session.sessionId, threadId: chat.threadId })!;
			this.transferWorkingSet(artifactWorkingSetKey(from), artifactWorkingSetKey(thread));
			host.onArtifactOwnerChanged?.(from, thread);
			if (this.activeWorkingSet === from) {
				this.activeWorkingSet = to;
				if (this.activeVisibilityKey === from) this.activeVisibilityKey = to;
				if (this.requestedWorkingSet === from) this.revision++;
			}
			if (this.requestedWorkingSet === from) {
				this.requestedWorkingSet = to;
			}
		}));
		this._register(autorun(reader => {
			const page = host.pageWorkingSet?.read(reader);
			const conversation = page ? undefined : host.conversation?.read(reader);
			const selection = conversation || page ? undefined : this.sessions.codeHost.selection.read(reader);
			const key = page ? page.id : conversation ? conversationWorkingSetKey(conversation.id) : selection ? this.sessionKey(selection)
				: isConversationWorkingSet(this.activeWorkingSet) ? emptyWindowKey : undefined;
			const owner = selection ? referenceKey(referenceForSelection(selection)) : page ? 'page' : key;
			const restoreAllowed = !!page || host.restoreEnabled.read(reader);
			// Editors follow the focused pane. The window controls visibility while panes are side by side.
			const multipleCodePanes = !!selection && this.sessions.codePanes.read(reader).filter(pane => pane.selection.read(reader)).length > 1;
			if (conversation?.draftId && key) {
				const from = conversationWorkingSetKey(conversation.draftId);
				if (from !== key && !this.workingSets.has(key) && (this.activeWorkingSet === from || this.workingSets.has(from))) {
					this.transferWorkingSet(from, key);
					if (this.activeWorkingSet === from) this.activeWorkingSet = key;
				}
			}
			const draftRoot = selection?.kind === 'untitled' && selection.session.workspace.type === 'local' ? selection.session.workspace.root : undefined;
			// Directory readiness follows the selected Thread or draft folder, even when the working set owner stays the same.
			const draftFolderChanged = key !== this.activeWorkingSet && draftRoot !== this.requestedDraftRoot;
			this.requestedDraftRoot = draftRoot;
			const ownerChanged = key !== this.requestedWorkingSet || owner !== this.requestedOwner || multipleCodePanes !== this.multipleCodePanes;
			if (ownerChanged || draftFolderChanged || restoreAllowed !== this.restoreAllowed) {
				// A session-owned tab can open before the first directory has loaded.
				// Capture it under that session before the draft replaces the pending request.
				if (selection?.kind === 'untitled' && !this.activeWorkingSet && this.requestedWorkingSet && this.requestedOwner !== 'page'
					&& !this.workingSets.get(this.requestedWorkingSet)?.editorWorkingSet && this.requestedWorkingSet !== key
					&& this.editor.documentInputs.some(host.isSessionScopedEditor)) {
					this.activeWorkingSet = this.requestedWorkingSet;
				}
				if (ownerChanged) this.captureEditors();
				this.activePage = undefined;
				this.visibilityAtRequest = selection && restoreAllowed && !multipleCodePanes && host.isDocumentEntry() && host.canCapture()
					? this.readPartVisibility() : undefined;
				this.multipleCodePanes = multipleCodePanes;
				this.requestedWorkingSet = key;
				this.requestedOwner = owner;
				this.restoreAllowed = restoreAllowed;
				this.directoryRestore.abort();
				this.directoryRestore = new AbortController();
				this.revision += 1;
				this.state.set({ ...this.state.get(), restoring: !!key && restoreAllowed, applying: false }, undefined);
			}
			if (selection?.kind === 'session') {
				workspaceChanged.read(reader);
			} else if (selection) {
				workspaceFolders.read(reader);
			}
			if (!restoreAllowed || (!key && !page)) {
				this.state.set({ ...this.state.get(), restoring: false, applying: false }, undefined);
				return;
			}
			if (this.scheduledRevision === this.revision) {
				return;
			}
			// Workspace switching precedes editor deserialization; file inputs must use the incoming directory.
			if (selection?.kind === 'session' && this.workspace.getWorkspace().id !== selection.active.session.sessionId) {
				return;
			}
			const revision = this.revision;
			this.scheduledRevision = revision;
			const signal = this.directoryRestore.signal;
			this.pendingRestore = this.pendingRestore.then(async () => {
				if (this.isDisposed || revision !== this.revision) {
					return;
				}
				if (page) {
					// Pages share the restore queue and cover the live document groups.
					this.activePage = page;
					this.restoring = true;
					try {
						this.applyPageWorkingSet(page, key ? this.workingSets.get(key)?.partVisibility : undefined);
					} finally {
						this.restoring = false;
					}
					return;
				}
				if (!key) return;
				const saved = key === this.activeWorkingSet ? undefined : this.workingSets.get(key)?.editorWorkingSet;
				// An empty Code layout has no inputs to resolve. Waiting for its directory
				// would leave newly opened Code tabs attached to the outgoing Chat.
				const enteringEmptyCode = isConversationWorkingSet(this.activeWorkingSet) && !saved?.groups.some(group => group.editors.length);
				if (selection?.kind === 'session' && !enteringEmptyCode) {
					const folders = this.workspace.getWorkspace().folders;
					const needsOtherDirectories = saved?.groups.some(group => group.editors.some(({ input }) => {
						// Extensible inputs can restore more than one resource. Keep all directory
						// routes available unless the saved input is a known workspace file.
						if (input.typeId !== FILE_EDITOR_INPUT_ID && input.typeId !== resourceEditorInputType) return true;
						if (!isRecord(input.value) || typeof input.value.resource !== 'string') return true;
						try {
							const resource = URI.parse(input.value.resource).with({ query: null, fragment: null });
							return !folders.some(folder => extUri.isEqualOrParent(resource, folder.uri));
						} catch {
							return true;
						}
					}));
					await this.management.whenDirectoriesReady(signal, needsOtherDirectories ? undefined : [selection.active.session.sessionId]);
					if (this.isDisposed || revision !== this.revision) { return; }
					const latest = this.sessions.codeHost.selection.get();
					if (latest?.kind !== 'session' || latest.active.session.sessionId !== selection.active.session.sessionId || latest.active.threadId !== selection.active.threadId) { throw canceled(); }
					if (!hasSessionWorkspaceProjection(this.workspace.getWorkspace(), latest.active)) { throw canceled(); }
				} else if (draftRoot && saved && !enteringEmptyCode) {
					const target = URI.file(draftRoot);
					if (!workspaceFolders.get().some(folder => extUriBiasedIgnorePathCase.isEqual(folder.uri, target))) {
						// A completed projection can be empty when its directory cannot be mounted.
						const completedWorkspace = this.workspace.getCompleteWorkspace?.();
						if (completedWorkspace) {
							await raceCancellationError(completedWorkspace, signal);
							if (this.isDisposed || revision !== this.revision) { return; }
						}
					}
				}
				await this.restoreEditors(selection, key, host);
				if (signal.aborted || this.isDisposed || !host.isDocumentEntry()) {
					return;
				}
				this.restoring = true;
				try {
					this.activeVisibilityKey = selection?.kind === 'session' && this.layoutScope !== 'chat' && this.workspace.getWorkspace().folders.length
						? sharedVisibilityKeys[this.layoutScope] : key;
					const firstVisit = selection?.kind === 'session' && !this.workingSets.get(key)?.editorWorkingSet && !this.editor.hasDocumentEditors;
					const savedVisibility = this.workingSets.get(this.activeVisibilityKey)?.partVisibility ?? (firstVisit ? closedSidePane : undefined);
					await this.applyEditorVisibility(host, signal, this.visibilityForRestore(savedVisibility));
				} finally {
					this.restoring = false;
				}
			}).catch(error => {
				if (!signal.aborted && !this.isDisposed && !isCancellationError(error)) {
					this.reportRestoreError(error);
				}
			}).finally(() => {
				if (revision === this.revision && !this.isDisposed) {
					const selectedOwner = selection?.kind === 'session' ? {
						sessionResource: URI.from({ scheme: 'ash-session', path: '/' + selection.active.session.sessionId }),
						chatResource: this.layoutScope === 'session-shared' ? undefined : URI.from({ scheme: 'ash-thread', path: '/' + selection.active.threadId }),
					} : undefined;
					this.state.set({ owner: selectedOwner, restoring: false, applying: false }, undefined);
				}
			});
		}));
	}

	protected abstract registerEditorVisibility(host: ISessionEditorWorkingSetHost): void;
	protected abstract applyPageWorkingSet(page: IPageWorkingSet, visibility: ISessionPartVisibility | undefined): void;
	protected abstract applyEditorVisibility(host: ISessionEditorWorkingSetHost, signal: AbortSignal, visibility: ISessionPartVisibility | undefined): Promise<void>;

	public async whenSettled(): Promise<void> {
		let pending: Promise<void>;
		do {
			pending = this.pendingRestore;
			await pending;
		} while (pending !== this.pendingRestore);
	}

	public async captureOutgoingEditors(): Promise<void> {
		await this.whenSettled();
		if (!this.isDisposed) this.captureEditors();
	}

	public async checkpoint(): Promise<void> {
		await this.whenSettled();
		if (this.isDisposed || !this.host) return;
		this.startupCheckpointReached = true;
		const captured = this.saveState(true);
		if (this.host.isDocumentEntry() && captured) {
			this.storage.remove(LEGACY_CODE_BROWSER_STATE_KEY, StorageScope.WORKSPACE);
		}
	}

	public async checkpointEntry(): Promise<void> {
		if (this.startupCheckpointReached) await this.checkpoint();
	}

	private readPartVisibility(): ISessionPartVisibility {
		return {
			editor: this.layout.isPartRequested('editor'),
			auxiliarybar: this.layout.isPartRequested('auxiliarybar'),
			...(this.editor.filesDetailsOpen && this.editor.fileEditorsVisible && !this.editor.mainPart.isEditorVisible && { editorContentHidden: true }),
		};
	}

	private visibilityForRestore(saved: ISessionPartVisibility | undefined): ISessionPartVisibility | undefined {
		if (this.multipleCodePanes) return undefined;
		const before = this.visibilityAtRequest;
		if (!before || !saved) return saved;
		// Keep explicit changes made while directories or editors were loading. Expanding
		// only the outer panel still restores the destination's own Files preference.
		const current = this.readPartVisibility();
		if (current.auxiliarybar !== before.auxiliarybar) return current;
		return current.editor !== before.editor ? { ...saved, editor: current.editor } : saved;
	}

	private capturePageVisibility(force = false): boolean {
		const page = this.activePage;
		if (!page?.id || !page.detailsContainerId || page.id !== this.requestedWorkingSet) return false;
		if (!force && (this.isRestoringEditors || !this.host?.canCapture())) return false;
		const auxiliarybar = this.layout.isPartRequested('auxiliarybar');
		if ((this.workingSets.get(page.id)?.partVisibility?.auxiliarybar ?? true) === auxiliarybar) return false;
		this.layoutFor(page.id).partVisibility = auxiliarybar ? undefined : { editor: true, auxiliarybar };
		return true;
	}

	private captureEditors(force = false): boolean {
		if (this.activePage) {
			this.capturePageVisibility(force);
			return false;
		}
		// Never recapture the departing owner with the incoming layout during directory hydration.
		if (this.activeWorkingSet !== this.requestedWorkingSet) return false;
		if (this.activeWorkingSet && this.host?.restoreEnabled.get() && (force || (!this.isRestoringEditors && this.host.canCapture()))) {
			let snapshot = this.editor.createState(this.activeWorkingSet);
			const previous = this.workingSets.get(this.activeWorkingSet)?.editorWorkingSet;
			if (previous && !this.layout.isPartVisible('editor') && this.editor.groups.some(group => group.inputs.some(input => this.shouldRetainEditor(input)))
				&& snapshot.groups.length === previous.groups.length && snapshot.groups.every(group => group.id !== undefined && previous.groups.some(saved => saved.id === group.id))) {
				// A hidden retained page has no new geometry. Preserve its split sizes while still capturing changes to tabs.
				snapshot = { ...snapshot, ...(previous.layout ? { layout: previous.layout } : {}), groups: snapshot.groups.map(group => ({ ...group, size: previous.groups.find(saved => saved.id === group.id)!.size })) };
			}
			this.layoutFor(this.activeWorkingSet).editorWorkingSet = snapshot;
			if (!this.multipleCodePanes && this.host.isDocumentEntry() && !isConversationWorkingSet(this.activeWorkingSet)) {
				this.layoutFor(this.activeVisibilityKey ?? this.activeWorkingSet).partVisibility = this.readPartVisibility();
			}
			return true;
		}
		return false;
	}

	private reportRestoreError(error: unknown): void {
		this.logService.error('sessions.layout', 'Could not restore the editors for this session', error instanceof Error ? error : String(error));
		this.notifications.error(localize('sessions.layout.restoreFailed', 'Could not restore the editors for this session. See the Window log for details.'));
	}

	private async restoreEditors(selection: SessionsViewSelection | undefined, key: string, host: ISessionEditorWorkingSetHost): Promise<void> {
		if (this.activeWorkingSet === key) {
			return;
		}
		let from = this.activeWorkingSet;
		if (isConversationWorkingSet(key) && !from && this.editor.documentInputs.length > 0) {
			// A window can have live documents before its first Code selection.
			from = this.activeWorkingSet = emptyWindowKey;
			this.layoutFor(from).editorWorkingSet = this.editor.createState(from);
		}
		let saved = this.workingSets.get(key)?.editorWorkingSet;
		if (!saved && selection && !isConversationWorkingSet(this.activeWorkingSet) && (selection.kind === 'untitled' || this.activeWorkingSet === undefined)) {
			// Reuse the live groups when all their tabs can move to the draft.
			const outgoing = this.activeWorkingSet ? this.workingSets.get(this.activeWorkingSet)?.editorWorkingSet : undefined;
			saved = outgoing && createDraftWorkingSet(outgoing, key, host.isSessionScopedEditor);
			if (!saved) {
				this.activeWorkingSet = key;
				return;
			}
		}
		this.restoring = true;
		this.state.set({ ...this.state.get(), applying: true }, undefined);
		try {
			await this.editor.applyState(saved ?? 'empty', { preserveFocus: true });
			if (this.isDisposed) return;
			// The live groups still belong to the applied working set if a newer request has queued.
			this.activeWorkingSet = selection ? this.sessionKey(selection) : key;
			if (from?.startsWith('untitled:') && host.isDocumentEntry()) {
				const draft = from.slice('untitled:'.length);
				if (!this.hasDraftEditors(draft)) host.onEmptyDraftReleased(draft);
			}
		} finally {
			this.restoring = false;
			this.state.set({ ...this.state.get(), applying: false }, undefined);
		}
	}

	private saveState(forceCapture = false): boolean {
		this.pruneWorkingSets();
		const captured = this.captureEditors(forceCapture);
		this.storeLayouts();
		this.storage.remove(conversationEditorsKey, StorageScope.WORKSPACE);
		return captured;
	}

	private storeLayouts(): void {
		const entries = [];
		for (const [sessionResource, { editorWorkingSet, untitledArtifacts, partVisibility, viewState: views }] of this.workingSets) {
			if (sessionResource === emptyWindowKey || (!editorWorkingSet && !partVisibility && !views)) continue;
			if (editorWorkingSet && untitledArtifacts) {
				// Pristine tabs participate in live switches but have no file to restore after a restart.
				const groups = editorWorkingSet.groups.map(group => {
					const editors = group.editors.filter(tab => {
						const resource = untitledArtifacts.get(tab);
						return !resource || !isUntitledArtifact(this.storage, resource);
					});
					const index = editors.indexOf(group.editors[group.activeEditorIndex]);
					return { ...group, editors, activeEditorIndex: editors.length ? Math.max(0, index) : -1 };
				});
				if (groups.some(group => group.editors.length)) entries.push({ sessionResource, editorWorkingSet: { ...editorWorkingSet, groups } });
			} else {
				entries.push({ sessionResource, editorWorkingSet, partVisibility, views });
			}
		}
		this.storage.store(layoutStateKey, JSON.stringify(entries), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private pruneWorkingSets(): void {
		// Catalog readiness precedes restoration of local drafts; absence is authoritative only after both finish.
		if (this.lifecycle.phase < LifecyclePhase.Restored || this.management.state !== 'ready') {
			return;
		}
		const live = new Set<string>(Object.values(sharedVisibilityKeys));
		for (const session of this.management.sessions) {
			if (session.isArchived.get()) continue;
			live.add(sessionScopeKey(session.sessionId));
			for (const chat of session.chats.get()) {
				if (chat.isArchived.get()) continue;
				const thread = referenceKey({ kind: 'session', sessionId: session.sessionId, threadId: chat.threadId })!;
				live.add(thread);
				live.add(sharedChatScopeKey(thread));
			}
		}
		for (const draft of this.management.untitledSessions) live.add(`untitled:${draft.untitledSessionId}`);
		// Chat and Project lifetimes are independent of the Code session catalog.
		this.removeExpiredLayouts(key => !isConversationWorkingSet(key) && !isArtifactWorkingSet(key) && !isProjectWorkingSet(key) && key !== emptyWindowKey && !live.has(key));
	}

	private removeExpiredLayouts(expired: (key: string) => boolean): boolean {
		const before = this.workingSets.size;
		for (const key of this.workingSets.keys()) {
			if (expired(key)) this.workingSets.deleteAndDispose(key);
		}
		if (this.activePage?.id && expired(this.activePage.id)) this.activePage = undefined;
		if (this.activeWorkingSet && expired(this.activeWorkingSet)) this.activeWorkingSet = undefined;
		if (this.activeVisibilityKey && expired(this.activeVisibilityKey)) this.activeVisibilityKey = undefined;
		return this.workingSets.size < before;
	}

	private sessionKey(selection: SessionsViewSelection): string {
		if (selection.kind === 'untitled') {
			// Promotion can publish the new session before the catalog index is refreshed.
			const created = this.management.getSessionReplacement(selection.session.untitledSessionId);
			if (created && getSessionById(this.management, created.sessionId)) {
				return codeWorkingSetKey({ kind: 'session', sessionId: created.sessionId, threadId: created.threadId }, this.layoutScope);
			}
		}
		return codeWorkingSetKey(referenceForSelection(selection), this.layoutScope);
	}
}

function legacyProjectId(owner: string): string | undefined {
	if (!owner.startsWith('["projects",')) return undefined;
	try {
		const pair: unknown = JSON.parse(owner);
		return Array.isArray(pair) && pair.length === 2 && typeof pair[1] === 'string' ? pair[1] : undefined;
	} catch {
		return undefined;
	}
}

/** Preserve group IDs referenced by the layout, including groups left empty by the switch. */
function createDraftWorkingSet(outgoing: IEditorPartUIState, id: string, isSessionScoped: ISessionEditorWorkingSetHost['isSessionScopedEditor']): IEditorPartUIState | undefined {
	if (!outgoing.groups.some(group => group.editors.some(entry => isSessionScoped(entry.input)))) return undefined;
	const groups = outgoing.groups.map(group => {
		const editors = group.editors.filter(entry => !isSessionScoped(entry.input));
		if (editors.length === group.editors.length) return group;
		const active = group.editors[group.activeEditorIndex];
		const index = active ? editors.indexOf(active) : -1;
		return { ...group, editors, activeEditorIndex: editors.length ? Math.max(0, index) : -1 };
	});
	const activeGroupIndex = groups[outgoing.activeGroupIndex]?.editors.length
		? outgoing.activeGroupIndex : Math.max(0, groups.findIndex(group => group.editors.length));
	return { ...outgoing, id, groups, activeGroupIndex };
}

/** Retired page resources must not return as Code tabs when restoring an older working set. */
function removeLegacyPageEditors(workingSet: IEditorPartUIState): IEditorPartUIState {
	return {
		...workingSet,
		groups: workingSet.groups.map(group => {
			let active: (typeof group.editors)[number] | undefined = group.editors[group.activeEditorIndex];
			const withoutDesign = group.editors.filter(editor => {
				if (editor.input.typeId !== resourceEditorInputType) { return true; }
				const value = editor.input.value;
				if (!isRecord(value) || typeof value.resource !== 'string') { return true; }
				const scheme = URI.parse(value.resource).scheme;
				return scheme !== 'ash-design';
			});
			if (withoutDesign.length !== group.editors.length && (!active || !withoutDesign.includes(active))) {
				active = withoutDesign.at(-1);
			}
			const isDocs = (id: unknown): boolean => id === DOCS_EDITOR_ID;
			const editors = withoutDesign.filter(({ input, paneId }) => !isDocs(paneId)
				&& !(input.typeId === resourceEditorInputType && isRecord(input.value) && isDocs(input.value.editorId)));
			if (editors.length === group.editors.length) return group;
			const index = active ? editors.indexOf(active) : -1;
			return { ...group, editors, activeEditorIndex: editors.length ? Math.max(0, index) : -1 };
		}),
	};
}
