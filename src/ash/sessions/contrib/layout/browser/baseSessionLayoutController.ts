import { raceCancellationError } from '../../../../base/common/async.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { extUri, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { sessionWorkspaceUri } from '../../../../workbench/services/sessions/common/session.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, constObservable, derived, observableFromEvent, observableSignalFromEvent } from '../../../../base/common/observable.js';
import type { IReader } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { Emitter } from '../../../../base/common/event.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ChatLayoutContext, ChatLayoutPresentation, chatLayoutOwnersEqual, type IChatLayoutOwner, type IChatLayoutSnapshot } from '../../../common/chatLayout.js';
import '../common/sessionsLayoutConfiguration.js';
import { Menus } from '../../../browser/menus.js';
import { ChatConversationPageContext } from '../../../common/contextkeys.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { EditorAreaVisibleContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { FILE_EDITOR_INPUT_ID } from '../../../../workbench/contrib/files/browser/editors/fileEditorInput.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import type { EditorWorkingSet } from '../../../../workbench/services/editor/common/editorWorkingSet.js';
import { ILifecycleService, LifecyclePhase } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { ISessionsService, type SessionsViewSelection } from '../../../services/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionEditorWorkingSetService } from '../common/sessionEditorWorkingSet.js';

const layoutStateKey = 'sessions.singlePane.layoutState';
const resourceEditorInputType = 'workbench.editorInput.resource';

/** Editor working sets follow the selected session, independently of window geometry. */
export abstract class BaseLayoutController extends Disposable {
	static registerSidePaneToggleAction(toggle: () => Promise<void> | undefined): IDisposable {
		const conversation = ContextKeyExpr.or(ChatConversationPageContext.isEqualTo(true), SessionsCodeEditorContext.isEqualTo(true));
		return registerAction2(class ToggleSidePaneAction extends Action2 {
			constructor() {
				super({
					id: 'workbench.action.agentToggleSidePanel',
					title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleSidePane' }, 'Toggle Side Panel'),
					icon: Lxicon.layoutSidebarRightOff,
					toggled: { condition: EditorAreaVisibleContext.isEqualTo(true), icon: Lxicon.layoutSidebarRight },
					precondition: conversation,
					f1: true,
					menu: [
						{ id: Menus.TitleBarSidePane, when: conversation, group: 'navigation', order: 2 },
						{ id: MenuId.MenubarViewMenu, when: conversation, group: '2_code_layout', order: 0 },
					],
				});
			}

			override run(): Promise<void> | undefined { return toggle(); }
		});
	}

	private readonly workingSets = new Map<string, EditorWorkingSet>();

	private readonly chatVisibility = new Map<string, { readonly editor: boolean; readonly auxiliarybar: boolean; }>();
	protected readonly chatLayoutPresentation: ChatLayoutPresentation;
	private readonly chatLayoutContext: ChatLayoutContext;
	private readonly restored = this._register(new Emitter<void>());
	public readonly onDidEndSessionLayoutRestore = this.restored.event;
	private editorSession: string | undefined;
	private requestedSession: string | undefined;
	private requestedThread: string | undefined;
	private requestedDraftRoot: string | undefined;
	private requestedLayout: IChatLayoutSnapshot | undefined;
	private revision = 0;
	private scheduledRevision = -1;
	private pendingRestore = Promise.resolve();
	private directoryRestore = new AbortController();
	protected restoring = false;

	constructor(
		@ISessionsService protected readonly sessions: ISessionsService,
		@ISessionsManagementService protected readonly management: ISessionsManagementService,
		@IEditorPart protected readonly editor: IEditorPart,
		@IEditorService protected readonly editors: IEditorService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILayoutService protected readonly layout: IAgentWorkbenchLayoutService,
		@IStorageService protected readonly storage: IStorageService,
		@INotificationService protected readonly notifications: INotificationService,
		@ILogService private readonly logService: ILogService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
		@IInstantiationService instantiation: IInstantiationService,
		@ISessionEditorWorkingSetService private readonly editorWorkingSets: ISessionEditorWorkingSetService,
	) {
		super();
		this.chatLayoutPresentation = this._register(instantiation.createInstance(ChatLayoutPresentation, true, constObservable(false)));
		const owner = derived<IChatLayoutOwner | undefined>(reader => {
			const selected = sessions.getSelection(reader).activeSelection;
			if (!selected) { return undefined; }
			const key = selected.kind === 'session' ? selected.active.session.sessionId : selected.session.untitledSessionId;
			return {
				sessionResource: URI.from({ scheme: 'ash-session', path: `/${key}` }),
				chatResource: URI.from({ scheme: 'ash-chat', path: `/${selected.kind === 'session' ? selected.active.threadId : key}` }),
			};
		});
		this.chatLayoutContext = this._register(new ChatLayoutContext(this.chatLayoutPresentation, owner));
		this._register(toDisposable(() => this.directoryRestore.abort()));
		const raw = storage.get(layoutStateKey, StorageScope.WORKSPACE);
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
					this.workingSets.set(entry.sessionResource, removeLegacyPageEditors(entry.editorWorkingSet as unknown as EditorWorkingSet));
				}

				if (entry.partVisibility !== undefined) {
					if (!isRecord(entry.partVisibility) || typeof entry.partVisibility.editor !== 'boolean' || typeof entry.partVisibility.auxiliarybar !== 'boolean') {
						throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
					}
					this.chatVisibility.set(entry.sessionResource, { editor: entry.partVisibility.editor, auxiliarybar: entry.partVisibility.auxiliarybar });
				}
			}
		}
	}

	public start(): void {

		this._register(this.storage.onWillSaveState(() => this.saveState()));
		this._register(this.lifecycle.onWillShutdown(event => event.join(this.whenSettled().then(() => this.saveState()), 'session editor layout')));
		// The service scope outlives editor Parts; stop capturing state before those Parts are released.
		this._register(this.lifecycle.onDidShutdown(() => this.dispose()));
		this._register(this.editors.onDidVisibleEditorsChange(() => {
			if (this.isEditorAutoVisibilitySuppressed()) {
				return;
			}
			if (this.shouldShowEditor()) {
				this.layout.showPart('editor');
			} else {
				this.layout.hidePart('editor');
			}
		}));
		this._register(this.management.onDidChange(() => this.pruneWorkingSets()));
		void this.lifecycle.when(LifecyclePhase.Restored).then(() => {
			if (!this.isDisposed) {
				this.pruneWorkingSets();
			}
		});
		const workspaceChanged = observableSignalFromEvent(this, this.workspace.onDidChangeWorkspace);
		const workspaceFolders = observableFromEvent(this, this.workspace.onDidChangeWorkspaceFolders, () => this.workspace.getWorkspace().folders);
		const partVisibilityChanged = observableSignalFromEvent(this, this.layout.onDidChangePartVisibility);
		this._register(autorun(reader => {
			for (const [draft, created] of this.management.materializedSessions.read(reader)) {
				const from = `untitled:${draft}`;
				const to = this.persistedSessionKey(created.sessionId, created.threadId);
				const saved = this.workingSets.get(from);
				if (saved) {
					this.workingSets.set(to, saved);
					this.workingSets.delete(from);
				}

				const visibility = this.chatVisibility.get(from);
				if (visibility) {
					this.chatVisibility.set(to, visibility);
					this.chatVisibility.delete(from);
				}
				if (this.editorSession === from) {
					this.editorSession = to;
					this.revision++;
				}
				this.onSessionIdentityChanged(from, to);
				if (this.requestedSession === from) {
					this.requestedSession = to;
				}
			}
			const selected = this.sessions.getSelection(reader);
			const layoutSnapshot = this.chatLayoutContext.state.read(reader);
			const selection = selected.activeSelection;
			const key = selection ? this.sessionKey(selection) : undefined;
			const threadId = selection?.kind === 'session' ? selection.active.threadId : undefined;
			const draftRoot = selection?.kind === 'untitled' && selection.session.workspace.type === 'local' ? selection.session.workspace.root : undefined;
			// Directory readiness follows the selected Thread or draft folder, even when the working set owner stays the same.
			const draftFolderChanged = key !== this.editorSession && draftRoot !== this.requestedDraftRoot;
			this.requestedDraftRoot = draftRoot;
			if (key !== this.requestedSession || threadId !== this.requestedThread || draftFolderChanged || layoutSnapshot.presentation !== this.requestedLayout?.presentation) {
				if (key !== this.requestedSession || layoutSnapshot.presentation !== this.requestedLayout?.presentation) this.captureEditors();
				if (key && this.editorSession && this.requestedLayout && layoutSnapshot.presentation.mode !== this.requestedLayout.presentation.mode
					&& chatLayoutOwnersEqual(layoutSnapshot.owner, this.requestedLayout.owner) && !this.workingSets.has(key)) {
					// A newly selected scope adopts the current documents. A setting change must
					// not close live editors before that scope has ever acquired a working set.
					this.workingSets.set(key, this.getWorkingSet(key));

				}
				this.requestedSession = key;
				this.requestedThread = threadId;
				this.requestedLayout = layoutSnapshot;
				this.directoryRestore.abort();
				this.directoryRestore = new AbortController();
				this.revision += 1;
				this.editorWorkingSets.setRestoreState({ ...this.editorWorkingSets.restoreState.get(), restoring: !!selection, applying: false });
			}
			if (selection?.kind === 'session') {
				workspaceChanged.read(reader);
			} else {
				workspaceFolders.read(reader);
			}
			partVisibilityChanged.read(reader);

			if (!this.canRestoreSessionEditors(reader) || !selection || selected.visibleSelections.length !== 1) {
				this.editorWorkingSets.setRestoreState({ ...this.editorWorkingSets.restoreState.get(), restoring: false, applying: false });
				return;
			}
			if (this.scheduledRevision === this.revision) {
				return;
			}
			// Workspace switching precedes editor deserialization; file inputs must use the incoming directory.
			if (selection.kind === 'session' && this.workspace.getWorkspace().id !== selection.active.session.sessionId) {
				return;
			}
			const revision = this.revision;
			this.scheduledRevision = revision;
			const signal = this.directoryRestore.signal;
			this.pendingRestore = this.pendingRestore.then(async () => {
				if (this.isDisposed || revision !== this.revision) {
					return;
				}
				if (selection.kind === 'session') {
					const saved = key === this.editorSession || !key ? undefined : this.workingSets.get(key);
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
					const latest = this.sessions.getSelection().activeSelection;
					if (latest?.kind !== 'session' || latest.active.session.sessionId !== selection.active.session.sessionId || latest.active.threadId !== selection.active.threadId) { throw canceled(); }
					const directory = latest.active.session.chats.find(chat => chat.threadId === latest.active.threadId)?.workspace;
					if (directory === undefined) { throw canceled(); }
					const uri = directory ? sessionWorkspaceUri(directory) : undefined;
					const currentFolders = this.workspace.getWorkspace().folders;
					if (uri ? currentFolders.length !== 1 || !extUriBiasedIgnorePathCase.isEqual(currentFolders[0]!.uri, uri) : currentFolders.length !== 0) { throw canceled(); }
				} else if (draftRoot && key && this.editorSession !== key && this.workingSets.has(key)) {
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
				await this.restoreEditors(selection);
				if (revision !== this.revision || this.isDisposed) {
					return;
				}
				this.restoring = true;
				try {
					await this.onSessionRestored(selection, this.workingSets.has(this.sessionKey(selection)));
				} finally {
					this.restoring = false;
				}
				if (!this.isDisposed) {
					this.restored.fire();
				}
			}).catch(error => {
				if (!this.isDisposed && !isCancellationError(error)) {
					this.reportRestoreError(error);
				}
			}).finally(() => {
				if (revision === this.revision && !this.isDisposed) {
					const selectedOwner = selection.kind === 'session' ? {
						sessionResource: URI.from({ scheme: 'ash-session', path: '/' + selection.active.session.sessionId }),
						chatResource: this.chatLayoutPresentation.configured !== 'session-shared' ? URI.from({ scheme: 'ash-thread', path: '/' + selection.active.threadId }) : undefined,
					} : undefined;
					this.editorWorkingSets.setRestoreState({ owner: selectedOwner, restoring: false, applying: false });
				}
			});
		}));
	}

	public async whenSettled(): Promise<void> {
		let pending: Promise<void>;
		do {
			pending = this.pendingRestore;
			await pending;
		} while (pending !== this.pendingRestore);
	}

	protected captureEditors(force = false): void {
		if (this.editorSession && this.canRestoreSessionEditors() && (force || !this.isEditorAutoVisibilitySuppressed())) {
			let snapshot = this.getWorkingSet(this.editorSession);
			const previous = this.workingSets.get(this.editorSession);
			if (previous && !this.layout.isPartVisible('editor') && this.editor.groups.some(group => group.inputs.some(input => this.editorWorkingSets.shouldRetainEditor(input)))
				&& snapshot.groups.length === previous.groups.length && snapshot.groups.every(group => group.id !== undefined && previous.groups.some(saved => saved.id === group.id))) {
				// A hidden retained page has no new geometry. Preserve its split sizes while still capturing changes to tabs.
				snapshot = { ...snapshot, ...(previous.layout ? { layout: previous.layout } : {}), groups: snapshot.groups.map(group => ({ ...group, size: previous.groups.find(saved => saved.id === group.id)!.size })) };
			}
			this.workingSets.set(this.editorSession, snapshot);
			if (this.chatLayoutPresentation.configured === 'chat') {
				this.chatVisibility.set(this.editorSession, { editor: this.layout.isPartRequested('editor'), auxiliarybar: this.layout.isPartRequested('auxiliarybar') });
			}
		}
	}

	protected getWorkingSet(key: string): EditorWorkingSet { return this.editor.saveWorkingSet(key); }
	protected isEditorAutoVisibilitySuppressed(): boolean { return this.restoring || this.layout.isEditorPartAutoVisibilitySuppressed(); }
	protected shouldShowEditor(): boolean { return this.editors.visibleEditors.length > 0 || !this.layout.isPartVisible('sessions'); }
	protected canRestoreSessionEditors(_reader?: IReader): boolean { return this.layout.isPartVisible('sessions'); }
	protected applyWorkingSet(saved: EditorWorkingSet | 'empty', _key?: string): Promise<void> { return this.editor.applyWorkingSet(saved, { preserveFocus: true }); }
	protected async onSessionRestored(_selection: SessionsViewSelection, _hasSavedEditors: boolean): Promise<void> { }
	protected onSessionIdentityChanged(_from: string, _to: string): void { }
	protected onSessionLayoutRemoved(_key: string): void { }

	/** User transitions share the restore queue so they never mutate an incoming working set. */
	protected enqueueLayoutOperation(operation: () => Promise<void>): Promise<void> {
		const revision = this.revision;
		const owner = this.chatLayoutContext.state.get();
		this.pendingRestore = this.pendingRestore.then(async () => {
			if (!this.isDisposed && revision === this.revision && (!owner.presentation.active || this.chatLayoutContext.isCurrent(owner))) {
				await operation();
			}
		}).catch(error => {
			if (!this.isDisposed) {
				this.reportRestoreError(error);
			}
		});
		return this.pendingRestore;
	}

	private reportRestoreError(error: unknown): void {
		this.logService.error('sessions.layout', 'Could not restore the editors for this session', error instanceof Error ? error : String(error));
		this.notifications.error(localize('sessions.layout.restoreFailed', 'Could not restore the editors for this session. See the Window log for details.'));
	}

	private async restoreEditors(selection: SessionsViewSelection): Promise<void> {
		const key = this.sessionKey(selection);
		if (this.editorSession === key) {
			return;
		}
		this.captureEditors();
		const saved = this.workingSets.get(key);
		// New drafts and the initial unsaved composition adopt live editors rather than closing them.
		if (!saved && (selection.kind === 'untitled' || this.editorSession === undefined)) {
			this.editorSession = key;
			return;
		}
		this.restoring = true;
		const revision = this.revision;
		this.editorWorkingSets.setRestoreState({ ...this.editorWorkingSets.restoreState.get(), applying: true });
		try {
			await this.applyWorkingSet(saved ?? 'empty', key);
			const visibility = revision === this.revision && this.chatLayoutPresentation.configured === 'chat' ? this.chatVisibility.get(key) : undefined;
			if (visibility) {
				for (const part of ['editor', 'auxiliarybar'] as const) {
					if (visibility[part]) { this.layout.showPart(part); } else { this.layout.hidePart(part); }
				}
			}
			if (!this.isDisposed) {
				this.editorSession = this.sessionKey(selection);
			}
		} finally {
			this.restoring = false;
			this.editorWorkingSets.setRestoreState({ ...this.editorWorkingSets.restoreState.get(), applying: false });
		}
	}

	protected saveState(): void {
		this.pruneWorkingSets();
		this.captureEditors();
		const keys = new Set([...this.workingSets.keys(), ...this.chatVisibility.keys()]);
		this.storage.store(layoutStateKey, JSON.stringify([...keys].map(sessionResource => ({ sessionResource, editorWorkingSet: this.workingSets.get(sessionResource), partVisibility: this.chatVisibility.get(sessionResource) }))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private pruneWorkingSets(): void {
		// Catalog readiness precedes restoration of local drafts; absence is authoritative only after both finish.
		if (this.lifecycle.phase < LifecyclePhase.Restored || this.management.state !== 'ready') {
			return;
		}
		const live = new Set([
			...this.management.sessions.filter(session => session.status === 'active').map(session => `session:${session.sessionId}`),
			...this.management.sessions.filter(session => session.status === 'active').flatMap(session => session.chats.filter(chat => chat.status === 'active').map(chat => `chat:${JSON.stringify([session.sessionId, chat.threadId])}`)),
			...this.management.untitledSessions.map(session => `untitled:${session.untitledSessionId}`),
		]);
		for (const key of this.workingSets.keys()) {
			if (!live.has(key)) {
				this.workingSets.delete(key);
				this.onSessionLayoutRemoved(key);
			}
		}

		for (const key of this.chatVisibility.keys()) {
			if (!live.has(key)) { this.chatVisibility.delete(key); }
		}
		if (this.editorSession && !live.has(this.editorSession)) {
			this.editorSession = undefined;
		}
	}

	protected sessionKey(selection: SessionsViewSelection): string {
		if (selection.kind === 'session') {
			return this.persistedSessionKey(selection.active.session.sessionId, selection.active.threadId);
		}
		const created = this.management.materializedSessions.get().get(selection.session.untitledSessionId);
		return created ? this.persistedSessionKey(created.sessionId, created.threadId) : `untitled:${selection.session.untitledSessionId}`;
	}

	private persistedSessionKey(sessionId: string, threadId: string): string {
		return this.chatLayoutPresentation.state.get().active ? `chat:${JSON.stringify([sessionId, threadId])}` : `session:${sessionId}`;
	}
}

/** Retired page resources must not return as Code tabs when restoring an older working set. */
function removeLegacyPageEditors(workingSet: EditorWorkingSet): EditorWorkingSet {
	return {
		...workingSet,
		groups: workingSet.groups.map(group => {
			const active = group.editors[group.activeEditorIndex];
			const editors = group.editors.filter(editor => {
				if (editor.input.typeId !== resourceEditorInputType) { return true; }
				const value = editor.input.value;
				if (!isRecord(value) || typeof value.resource !== 'string') { return true; }
				const scheme = URI.parse(value.resource).scheme;
				return scheme !== 'ash-design';
			});
			if (editors.length === group.editors.length) { return group; }
			return { ...group, editors, activeEditorIndex: active && editors.includes(active) ? editors.indexOf(active) : editors.length - 1 };
		}),
	};
}
