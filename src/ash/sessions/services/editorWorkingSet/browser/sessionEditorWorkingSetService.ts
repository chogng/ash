import { raceCancellationError } from '../../../../base/common/async.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { extUri, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { DockedEditorInput } from '../../../../workbench/browser/parts/editor/dockedEditorInput.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { FILE_EDITOR_INPUT_ID } from '../../../../workbench/contrib/files/common/files.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { DOCS_EDITOR_ID } from '../../../contrib/docs/common/docs.js';
import { LEGACY_CODE_BROWSER_STATE_KEY } from '../../../contrib/browserView/common/sessionBrowserConfiguration.js';
import type { EditorWorkingSet } from '../../../../workbench/services/editor/common/editorWorkingSet.js';
import { ILifecycleService, LifecyclePhase } from '../../../../workbench/services/lifecycle/common/lifecycle.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { ISession } from '../../../../workbench/services/sessions/common/session.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { referenceForSelection, referenceKey } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import { hasSessionWorkspaceProjection } from '../../workspace/browser/workspaceContextService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import type { ISessionEditorWorkingSetHost, ISessionEditorWorkingSetRestoreState, ISessionEditorWorkingSetService } from '../common/sessionEditorWorkingSetService.js';

const layoutStateKey = 'sessions.singlePane.layoutState';
const resourceEditorInputType = 'workbench.editorInput.resource';

/** Editor working sets follow the selected session, independently of window geometry. */
export class SessionEditorWorkingSetService extends Disposable implements ISessionEditorWorkingSetService {
	private readonly workingSets = new Map<string, EditorWorkingSet>();

	private readonly partVisibility = new Map<string, { readonly editor: boolean; readonly auxiliarybar: boolean; }>();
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
		@IEditorService private readonly editors: IEditorService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILayoutService private readonly layout: IAgentWorkbenchLayoutService,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
		@ILogService private readonly logService: ILogService,
		@ILifecycleService private readonly lifecycle: ILifecycleService,
	) {
		super();
	}

	public get isRestoringEditors(): boolean {
		return this.restoring || this.layout.isEditorPartAutoVisibilitySuppressed();
	}

	private get editor(): EditorParts { return this.editorPart as EditorParts; }

	public registerEditorToRetain(input: IResourceEditorInput): IDisposable {
		this.retainedEditors.add(input);
		return toDisposable(() => this.retainedEditors.delete(input));
	}

	public shouldRetainEditor(input: IResourceEditorInput): boolean {
		return this.retainedEditors.has(input);
	}

	public hasDraftEditors(draftId: string): boolean {
		const key = `untitled:${draftId}`;
		return (this.activeWorkingSet === key && this.editor.documentGroups.some(group => !this.editor.isGroupEmpty(group.id)))
			|| !!this.workingSets.get(key)?.groups.some(group => group.editors.length > 0);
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
					this.workingSets.set(entry.sessionResource, removeLegacyPageEditors(entry.editorWorkingSet as unknown as EditorWorkingSet));
				}

				if (entry.partVisibility !== undefined) {
					if (!isRecord(entry.partVisibility) || typeof entry.partVisibility.editor !== 'boolean' || typeof entry.partVisibility.auxiliarybar !== 'boolean') {
						throw new TypeError(localize('sessions.layout.invalidState', 'Saved session editor layout is invalid.'));
					}
					this.partVisibility.set(entry.sessionResource, { editor: entry.partVisibility.editor, auxiliarybar: entry.partVisibility.auxiliarybar });
				}
			}
		}
	}

	public start(host: ISessionEditorWorkingSetHost): void {
		this.loadState();
		this.host = host;
		this._register(toDisposable(() => this.directoryRestore.abort()));
		const canUpdateVisibility = () => host.isDocumentEntry() && host.canCapture() && !this.isRestoringEditors;
		this._register(this.editors.onDidVisibleEditorsChange(() => {
			if (!canUpdateVisibility()) return;
			const hasVisibleTabs = this.editor.documentGroups.some(group => this.editor.isGroupVisible(group.id) && !!group.activeInput);
			if (hasVisibleTabs && (this.layout.isPartRequested('editor') || !(this.editors.activeEditor instanceof DockedEditorInput))) {
				this.layout.showPart('editor');
			} else {
				this.layout.hidePart('editor');
			}
		}));
		this._register(this.editor.onDidCloseLastDocumentEditor(canUpdateVisibility, restoreFocus => {
			this.layout.hidePart('editor');
			if (restoreFocus) this.layout.focus();
		}));

		this._register(this.storage.onWillSaveState(() => this.saveState()));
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
		this._register(autorun(reader => {
			for (const [draft, created] of this.management.materializedSessions.read(reader)) {
				const from = `untitled:${draft}`;
				const to = this.materializedKey(created);
				if (!to) continue;
				const saved = this.workingSets.get(from);
				if (saved) {
					this.workingSets.set(to, saved);
					this.workingSets.delete(from);
				}

				const visibility = this.partVisibility.get(from);
				if (visibility) {
					this.partVisibility.set(to, visibility);
					this.partVisibility.delete(from);
				}
				if (this.activeWorkingSet === from) {
					this.activeWorkingSet = to;
					this.revision++;
				}
				this.editor.renameDocumentWorkingSet(from, to);
				if (this.requestedWorkingSet === from) {
					this.requestedWorkingSet = to;
				}
			}
			const selected = this.sessions.getSelection(reader);
			const selection = selected.activeSelection;
			const key = selection ? this.sessionKey(selection) : undefined;
			const owner = selection && referenceKey(referenceForSelection(selection));
			const restoreAllowed = host.restoreEnabled.read(reader) && selected.visibleSelections.length === 1;
			const draftRoot = selection?.kind === 'untitled' && selection.session.workspace.type === 'local' ? selection.session.workspace.root : undefined;
			// Directory readiness follows the selected Thread or draft folder, even when the working set owner stays the same.
			const draftFolderChanged = key !== this.activeWorkingSet && draftRoot !== this.requestedDraftRoot;
			this.requestedDraftRoot = draftRoot;
			if (key !== this.requestedWorkingSet || owner !== this.requestedOwner || draftFolderChanged || restoreAllowed !== this.restoreAllowed) {
				// A session-owned tab can open before the first directory has loaded.
				// Capture it under that session before the draft replaces the pending request.
				if (selection?.kind === 'untitled' && !this.activeWorkingSet && this.requestedWorkingSet
					&& !this.workingSets.has(this.requestedWorkingSet) && this.requestedWorkingSet !== key
					&& this.editor.documentGroups.some(group => group.inputs.some(host.isSessionScopedEditor))) {
					this.activeWorkingSet = this.requestedWorkingSet;
				}
				if (key !== this.requestedWorkingSet || owner !== this.requestedOwner) this.captureEditors();
				this.requestedWorkingSet = key;
				this.requestedOwner = owner;
				this.restoreAllowed = restoreAllowed;
				this.directoryRestore.abort();
				this.directoryRestore = new AbortController();
				this.revision += 1;
				this.state.set({ ...this.state.get(), restoring: !!selection, applying: false }, undefined);
			}
			if (selection?.kind === 'session') {
				workspaceChanged.read(reader);
			} else {
				workspaceFolders.read(reader);
			}
			if (!restoreAllowed || !selection || !key) {
				this.state.set({ ...this.state.get(), restoring: false, applying: false }, undefined);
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
					const saved = key === this.activeWorkingSet || !key ? undefined : this.workingSets.get(key);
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
					if (!hasSessionWorkspaceProjection(this.workspace.getWorkspace(), latest.active)) { throw canceled(); }
				} else if (draftRoot && key && this.activeWorkingSet !== key && this.workingSets.has(key)) {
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
					const visibility = this.partVisibility.get(key);
					if (visibility) {
						this.layout.updateParts(() => {
							for (const part of ['editor', 'auxiliarybar'] as const) {
								if (visibility[part]) this.layout.showPart(part);
								else this.layout.hidePart(part);
							}
						});
					}
					if (signal.aborted || this.isDisposed) return;
					this.editor.activateDocumentGroup();
					await host.onRestored(signal);
					if (!signal.aborted && !this.isDisposed && host.isDocumentEntry() && this.editor.filesDetailsOpen && this.layout.isPartVisible('editor')
						&& this.editor.filesPart.fileGroups.some(group => this.editor.isGroupVisible(group.id))) {
						this.editor.filesPart.showDetails();
					}
				} finally {
					this.restoring = false;
				}
			}).catch(error => {
				if (!signal.aborted && !this.isDisposed && !isCancellationError(error)) {
					this.reportRestoreError(error);
				}
			}).finally(() => {
				if (revision === this.revision && !this.isDisposed) {
					const selectedOwner = selection.kind === 'session' ? {
						sessionResource: URI.from({ scheme: 'ash-session', path: '/' + selection.active.session.sessionId }),
						chatResource: selection.active.session.kind === 'chat' ? URI.from({ scheme: 'ash-thread', path: '/' + selection.active.threadId }) : undefined,
					} : undefined;
					this.state.set({ owner: selectedOwner, restoring: false, applying: false }, undefined);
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

	public async captureOutgoingEditors(): Promise<void> {
		await this.whenSettled();
		if (!this.isDisposed) this.captureEditors();
	}

	public async checkpoint(): Promise<void> {
		await this.whenSettled();
		if (this.isDisposed || !this.host) return;
		this.startupCheckpointReached = true;
		if (this.host.isDocumentEntry() && this.saveState(true)) {
			this.storage.remove(LEGACY_CODE_BROWSER_STATE_KEY, StorageScope.WORKSPACE);
		}
	}

	public async checkpointEntry(): Promise<void> {
		if (this.startupCheckpointReached) await this.checkpoint();
	}

	private captureEditors(force = false): boolean {
		if (this.activeWorkingSet && this.host?.restoreEnabled.get() && (force || (!this.isRestoringEditors && this.host.canCapture()))) {
			let snapshot = this.editor.saveDocumentWorkingSet(this.activeWorkingSet);
			const previous = this.workingSets.get(this.activeWorkingSet);
			if (previous && !this.layout.isPartVisible('editor') && this.editor.groups.some(group => group.inputs.some(input => this.shouldRetainEditor(input)))
				&& snapshot.groups.length === previous.groups.length && snapshot.groups.every(group => group.id !== undefined && previous.groups.some(saved => saved.id === group.id))) {
				// A hidden retained page has no new geometry. Preserve its split sizes while still capturing changes to tabs.
				snapshot = { ...snapshot, ...(previous.layout ? { layout: previous.layout } : {}), groups: snapshot.groups.map(group => ({ ...group, size: previous.groups.find(saved => saved.id === group.id)!.size })) };
			}
			this.workingSets.set(this.activeWorkingSet, snapshot);
			this.partVisibility.set(this.activeWorkingSet, { editor: this.layout.isPartRequested('editor'), auxiliarybar: this.layout.isPartRequested('auxiliarybar') });
			return true;
		}
		return false;
	}

	private reportRestoreError(error: unknown): void {
		this.logService.error('sessions.layout', 'Could not restore the editors for this session', error instanceof Error ? error : String(error));
		this.notifications.error(localize('sessions.layout.restoreFailed', 'Could not restore the editors for this session. See the Window log for details.'));
	}

	private async restoreEditors(selection: SessionsViewSelection, key: string, host: ISessionEditorWorkingSetHost): Promise<void> {
		if (this.activeWorkingSet === key) {
			return;
		}
		this.captureEditors();
		let saved = this.workingSets.get(key);
		if (!saved && (selection.kind === 'untitled' || this.activeWorkingSet === undefined)) {
			// Reuse the live groups when all their tabs can move to the draft.
			const outgoing = this.activeWorkingSet ? this.workingSets.get(this.activeWorkingSet) : undefined;
			saved = outgoing && createDraftWorkingSet(outgoing, key, host.isSessionScopedEditor);
			if (!saved) {
				this.activeWorkingSet = key;
				return;
			}
		}
		this.restoring = true;
		this.state.set({ ...this.state.get(), applying: true }, undefined);
		try {
			const released = await this.editor.restoreDocumentWorkingSet(saved ?? 'empty', key);
			if (this.isDisposed) return;
			// The live groups still belong to the applied working set if a newer request has queued.
			this.activeWorkingSet = this.sessionKey(selection);
			if (host.isDocumentEntry()) {
				for (const owner of released) {
					if (owner.startsWith('untitled:')) host.onEmptyDraftReleased(owner.slice('untitled:'.length));
				}
			}
		} finally {
			this.restoring = false;
			this.state.set({ ...this.state.get(), applying: false }, undefined);
		}
	}

	private saveState(forceCapture = false): boolean {
		this.pruneWorkingSets();
		const captured = this.captureEditors(forceCapture);
		const keys = new Set([...this.workingSets.keys(), ...this.partVisibility.keys()]);
		this.storage.store(layoutStateKey, JSON.stringify([...keys].map(sessionResource => ({ sessionResource, editorWorkingSet: this.workingSets.get(sessionResource), partVisibility: this.partVisibility.get(sessionResource) }))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		return captured;
	}

	private pruneWorkingSets(): void {
		// Catalog readiness precedes restoration of local drafts; absence is authoritative only after both finish.
		if (this.lifecycle.phase < LifecyclePhase.Restored || this.management.state !== 'ready') {
			return;
		}
		const live = new Set([
			...this.management.sessions.filter(session => session.status === 'active').flatMap(session => session.kind === 'code'
				? [`session:${session.sessionId}`]
				: session.chats.filter(chat => chat.status === 'active').map(chat => this.persistedSessionKey(session, chat.threadId))),
			...this.management.untitledSessions.map(session => `untitled:${session.untitledSessionId}`),
		]);
		for (const key of this.workingSets.keys()) {
			if (!live.has(key)) {
				this.workingSets.delete(key);
				this.editor.forgetDocumentWorkingSet(key);
			}
		}

		for (const key of this.partVisibility.keys()) {
			if (!live.has(key)) { this.partVisibility.delete(key); }
		}
		if (this.activeWorkingSet && !live.has(this.activeWorkingSet)) {
			this.activeWorkingSet = undefined;
		}
	}

	private sessionKey(selection: SessionsViewSelection): string {
		if (selection.kind === 'session') {
			return this.persistedSessionKey(selection.active.session, selection.active.threadId);
		}
		const created = this.management.materializedSessions.get().get(selection.session.untitledSessionId);
		return (created && this.materializedKey(created)) ?? `untitled:${selection.session.untitledSessionId}`;
	}

	private materializedKey(created: { readonly sessionId: string; readonly threadId: string; }): string | undefined {
		// Promotion publishes the new session before the catalog index is refreshed.
		const session = this.management.getSession?.(created.sessionId) ?? this.management.sessions.find(candidate => candidate.sessionId === created.sessionId);
		return session && this.persistedSessionKey(session, created.threadId);
	}

	private persistedSessionKey(session: ISession, threadId: string): string {
		return session.kind === 'chat' ? `chat:${JSON.stringify([session.sessionId, threadId])}` : `session:${session.sessionId}`;
	}
}

/** Preserve group IDs referenced by the layout, including groups left empty by the switch. */
function createDraftWorkingSet(outgoing: EditorWorkingSet, id: string, isSessionScoped: ISessionEditorWorkingSetHost['isSessionScopedEditor']): EditorWorkingSet | undefined {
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
function removeLegacyPageEditors(workingSet: EditorWorkingSet): EditorWorkingSet {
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
