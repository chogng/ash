import { ChangesActionModel, ChangesHasActionsContext, IChangesPullRequestService } from './changesActionBar.js';
import { constObservable, observableFromEvent } from '../../../../base/common/observable.js';
import { IMenuService } from '../../../../platform/actions/common/actions.js';
import { ChangesEmptyState } from './changesEmptyState.js';
import { ChangesHasRepositoriesContext, ChangesViewModel, changesScopeLabel } from './changesViewService.js';
import { pickChangesItem, pickChangesScope } from './changesPicker.js';
import { changeRepositories, pickChangesRepository } from './changesRepositoryPicker.js';
import { IChangesViewService, type ChangesSelection, type IChangesRepository } from '../../sessions/common/changesViewService.js';
import { branchRef, pickBaseBranch } from './changesBaseBranchPicker.js';
import { createChangesFileActions, createChangesFileListActions } from './changesFileActions.js';
import { observeWindowActivity, WindowActivity } from '../../../services/userActivity/browser/domActivityTracker.js';
import { getMultiDiffEditorFileListViewMode, isMultiDiffEditorFileListEnabled, onDidChangeMultiDiffEditorFileList, toggleMultiDiffEditorFileList } from '../../multiDiffEditor/common/multiDiffEditor.js';
import type { IMultiDiffFileListPresentation, MultiDiffFileListPosition } from '../../multiDiffEditor/browser/multiDiffEditorWithFileListWidget.js';
import { ChangesFileListPosition, ChangesGroupByFolder, ChangesSeparateFiles, ChangesShowFileList, getChangeCategory, getChangePath, getFileListPosition } from './changesFileList.js';
import { showChangesSearch } from './changesSearch.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { IResourceEditorInput } from '../../../common/editor.js';
import { Dimension, h, addDisposableListener, type IDimension } from '../../../../base/browser/dom.js';
import './media/sessionChangesEditor.css';
import { DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { extUri, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IChatService, createThreadChangeFileResource } from '../../../services/chat/common/chatService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import type { IEditorPaneWithViewState } from '../../../browser/parts/editor/editorWithViewState.js';
import { getSessionById, ISessionsManagementService } from '../../sessions/common/sessionsManagement.js';
import { createDeferredTurnChangesInput, createTurnChangesSelectionInput, createTurnMultiDiffEditorInput, readCapturedTurnFile } from '../../sessions/browser/turnMultiDiffSource.js';
import { readThreadChangesComparison } from '../../chat/browser/chatEditing/chatEditingActions.js';
import type { MultiDiffEditorInput, MultiDiffEditorInputItem } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { CodeEditorConfiguration } from '../../codeEditor/common/editorConfiguration.js';
import { MultiDiffEditor, MultiDiffEditorAllCollapsed } from '../../multiDiffEditor/browser/multiDiffEditor.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IAccessibleViewService, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { CancellationTokenSource, throwIfCancelled } from '../../../../base/common/cancellation.js';
import { raceCancellationError, RunOnceScheduler } from '../../../../base/common/async.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { canceled, isCancellationError } from '../../../../base/common/errors.js';
import { ISessionChangesService, type SessionCommitCandidate } from '../../../services/sessions/common/sessionChangesService.js';
import { SessionChangesEditorInput } from './sessionChangesEditorInput.js';
import { createGitComparisonEditorInput } from './gitComparisonEditorInput.js';
import { SESSION_CHANGES_EDITOR_ID, migrateChangesViewMode, getDraftChangesTarget, getCapturedTurnIds, type IChangesThreadFileItem } from '../../sessions/common/changes.js';
import { chatExecutionWorkspace, matchesSessionFileChange, type ISessionChangeset, type ISessionFileChange, SessionChangesetOperationScope, SessionChangesetOperationStatus, sessionWorkspaceUri } from '../../../services/sessions/common/session.js';
import { ISessionsService } from '../../sessions/browser/sessionsService.js';
import { URI } from '../../../../base/common/uri.js';
import type { MultiDiffEditorViewState } from '../../../../editor/browser/widget/multiDiffEditor/multiDiffEditorViewModel.js';
import type { DiffEditorWidget } from '../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';

import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ISessionProviderScopeService } from '../../sessions/browser/sessionProviderScope.js';

export type ChangesScope = ChangesSelection['scope'];
export const ChangesScopeContext = new RawContextKey<ChangesScope>('sessions.changes.scope', 'all');
export const ChangesHasWorkspaceContext = new RawContextKey<boolean>('sessions.changes.hasWorkspace', false);

interface SessionChangesEditorOptions {
	readonly readOnlyReview?: boolean;
	readonly showFileList?: boolean;
	/** Optional host policy for a temporary, pane-local file list. */
	readonly fileListLayout?: {
		layout(width: number): boolean;
		presentation(position: MultiDiffFileListPosition): IMultiDiffFileListPresentation | undefined;
		toggle(): boolean;
	};
}

export { CHANGESET_REVIEW_ACTION_ID } from '../../sessions/common/changes.js';

/** Resolves the selected conversation's changes only while its editor content is visible. */
export class SessionChangesEditor extends EditorPane implements IEditorPaneWithViewState {
	public static readonly ID = SESSION_CHANGES_EDITOR_ID;
	public readonly id = SessionChangesEditor.ID;
	public readonly viewStateTypeId = SessionChangesEditor.ID;
	private comparison: MultiDiffEditor | undefined;
	private domNode!: HTMLDivElement;
	private emptyState!: ChangesEmptyState;
	private messageDomNode!: HTMLParagraphElement;
	private input: IResourceEditorInput | undefined;
	private comparisonInput: MultiDiffEditorInput | undefined;
	private viewState: unknown;
	private readonly deferredTurns = new WeakMap<MultiDiffEditorInputItem, ISessionFileChange>();
	private dimension: IDimension = Dimension.Zero;
	private visible = false;
	private revision = 0;
	private inputRequest = 0;
	private readonly pending = this._register(new MutableDisposable<IDisposable & { readonly signal: AbortSignal; completion?: Promise<void>; }>());
	private readonly navigation = this._register(new MutableDisposable<DisposableStore>());
	private readonly scopeRequest = this._register(new MutableDisposable<IDisposable>());
	private activity = WindowActivity.Active;
	private nextWorktreeRefresh = 0;
	private readonly worktreeWatch = this._register(new MutableDisposable<DisposableStore>());
	private readonly worktreeRefresh = this._register(new RunOnceScheduler(() => { void this.refreshWorktree(); }, 4_000));
	// Hidden tabs can outlive their workspace. Retain the virtualized rows only across short panel toggles.
	private readonly releaseHiddenComparison = this._register(new RunOnceScheduler(() => this.comparison?.clearInput(), 10_000));
	private readonly scopeContext;
	private readonly hasWorkspace;
	private readonly hasActions;
	private readonly multipleRepositories;
	private pullRequestResource?: URI;
	readonly headerActions = this._register(new ChangesActionModel());
	private draftTarget: ReturnType<typeof getDraftChangesTarget>;
	readonly changesView: ChangesViewModel;
	readonly allCollapsed;
	private gitRoot?: URI;

	constructor(
		private readonly options: SessionChangesEditorOptions,
		@IChatService private readonly chat: IChatService,
		@ISessionsManagementService private readonly sessions: ISessionsManagementService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IAccessibleViewService private readonly accessibleViews: IAccessibleViewService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IThemeService themeService: IThemeService,
		@IStorageService private readonly fileListStorage: IStorageService,
		@IChangesViewService private readonly views: IChangesViewService,
		@ISessionChangesService private readonly changesService: ISessionChangesService,
		@IFileService private readonly files: IFileService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
	) {
		super(SessionChangesEditor.ID, themeService, fileListStorage);
		this.scopeContext = ChangesScopeContext.bindTo(contextKeys);
		this.changesView = new ChangesViewModel(views);
		this.allCollapsed = observableFromEvent(this, contextKeys.onDidChangeContext, () => contextKeys.getValue(MultiDiffEditorAllCollapsed.key) === true);
		this.multipleRepositories = contextKeys.createKey<boolean>(ChangesHasRepositoriesContext, false);
		this._register(this.changesView.state.onDidChange(() => {
			if (!this.visible) return;
			const state = this.changesView.state.get();
			this.scopeContext.set(state.scope);
			this.multipleRepositories.set(state.repositories.length > 1 || (!!state.repositoryId && !state.pending && state.repositories.some(repo => repo.id !== state.repositoryId)));
		}));
		this.hasWorkspace = ChangesHasWorkspaceContext.bindTo(contextKeys);
		this.hasActions = ChangesHasActionsContext.bindTo(contextKeys);
		this._register(this.headerActions.state.onDidChange(state => {
			if (this.visible) this.hasActions.set(state.actions.length > 0);
		}));
		if (options.showFileList) {
			migrateChangesViewMode(fileListStorage);
			this.updateFileListPreferences();
			this._register(onDidChangeMultiDiffEditorFileList(fileListStorage, () => this.updateFileListPreferences()));
			this._register(fileListStorage.onDidChangeValue(event => {
				if (event.scope === StorageScope.PROFILE && (event.key === ChangesFileListPosition.key || event.key === ChangesSeparateFiles.key)) {
					this.updateFileListPreferences();
				}
			}));
			this._register(instantiation.get(ISessionsService).onDidChange(() => {
				this.updateWorkspaceContext();
				if (this.visible && this.input && !structuralEquals(this.draftTarget, this.getDraftTarget(this.input.resource))) {
					this.clearComparison();
					this.viewState = undefined;
					void this.refresh();
				}
			}));
		}
		this._register(chat.onDidUpdateTurnChanges(event => {
			if (!this.changesView.isGit && this.input?.resource.path === `/${event.sessionId}` && new URLSearchParams(this.input.resource.query).get('thread') === event.threadId) {
				void this.refresh();
			}
		}));
		this._register(chat.onDidBecomeReady(event => {
			if (this.input && (!event || event.affectsSession(this.input.resource.path.slice(1)))) { void this.refresh(); }
		}));
		this._register(chat.onDidUpdateThread(event => {
			if (event.update.type !== 'committed' || event.update.event.type !== 'threadHistoryMoved') { return; }
			if (!this.changesView.isGit && this.input?.resource.path === `/${event.sessionId}` && new URLSearchParams(this.input.resource.query).get('thread') === event.threadId) { void this.refresh(); }
		}));
	}

	public override create(parent: HTMLElement): void {
		this.domNode = h(parent.ownerDocument, 'div', { className: 'ash-session-changes-editor' });
		this.messageDomNode = h(parent.ownerDocument, 'p', { className: 'ash-sessions-editor-message' });
		this.messageDomNode.setAttribute('role', 'status');
		this.domNode.tabIndex = 0;
		this.domNode.setAttribute('aria-label', localize('sessions.changes.title', 'Changes'));
		const context = this._register(this.contextKeys.createScoped(this.domNode));
		context.createKey('sessionsChangesEditorFocused', true);
		const updateHint = (): void => {
			const hint = this.accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsChanges);
			if (hint) {
				this.domNode.setAttribute('aria-description', hint);
			} else {
				this.domNode.removeAttribute('aria-description');
			}
		};
		this._register(this.configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AccessibilityVerbositySettingId.SessionsChanges)) {
				updateHint();
			}
		}));
		updateHint();
		this.domNode.append(this.messageDomNode);
		const scope = this._register(this.instantiation.createChild(new ServiceCollection([IContextKeyService, context])));
		this.emptyState = this._register(scope.createInstance(ChangesEmptyState, this.domNode));
		parent.append(this.domNode);
		super.create(this.domNode);
		this._register(observeWindowActivity(parent.ownerDocument, state => {
			if (state === this.activity) return;
			this.activity = state;
			if (state !== WindowActivity.Active) this.worktreeRefresh.cancel();
			if (state >= WindowActivity.Idle) this.worktreeWatch.clear();
			if (state === WindowActivity.Active) {
				if (!this.worktreeWatch.value) this.updateWorktreeWatch();
				if (this.worktreeWatch.value) this.worktreeRefresh.schedule(0);
			}
		}));
		this._register(toDisposable(() => this.domNode.remove()));
	}

	public override async setInput(input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		throwIfCancelled(signal);
		if (this.isDisposed) { throw canceled(); }
		if (this.input && (!extUri.isEqual(this.input.resource, input.resource) || this.options.readOnlyReview && this.input !== input)) {
			this.clearInput();
		}
		if (this.input !== input) {
			this.scopeRequest.clear();
			this.gitRoot = undefined;
			this.updateWorktreeWatch();
		}
		this.input = input;
		const selection = input instanceof SessionChangesEditorInput ? input.changesetSelection : undefined;
		this.changesView.bind(input.resource, selection);
		this.updateWorkspaceContext();
		const inputRequest = ++this.inputRequest;
		let loading = this.refresh(signal);
		for (; ;) {
			const request = this.pending.value;
			try {
				await raceCancellationError(request ? raceCancellationError(loading, request.signal) : loading, signal);
				throwIfCancelled(signal);
				if (inputRequest !== this.inputRequest) { throw canceled(); }
				return;
			} catch (error) {
				const current = this.pending.value;
				// A background refresh belongs to the same open; follow it. A new setInput supersedes the caller.
				if (isCancellationError(error) && !signal.aborted && inputRequest === this.inputRequest && this.visible && current?.completion && current !== request) {
					loading = current.completion;
					continue;
				}
				if (signal.aborted && inputRequest === this.inputRequest) { this.clearInput(); }
				throw error;
			}
		}
	}

	public override clearInput(): void {
		this.inputRequest++;
		this.input = undefined;
		this.draftTarget = undefined;
		if (this.visible) this.resetHeaderContext();
		this.pullRequestResource = undefined;
		this.headerActions.bindPullRequests(undefined);
		this.scopeRequest.clear();
		this.gitRoot = undefined;
		this.updateWorktreeWatch();
		this.clearComparison();
		this.headerActions.clear();
		this.viewState = undefined;
		this.revision++;
		this.pending.clear();
		this.emptyState?.hide();
		this.domNode?.setAttribute('aria-busy', 'false');
	}

	public override dispose(): void {
		if (this.isDisposed) { return; }
		this.clearInput();
		super.dispose();
	}

	private async resolveItem(item: MultiDiffEditorInputItem, signal: AbortSignal): Promise<MultiDiffEditorInputItem> {
		if (!this.isDeferred(item)) return item;
		signal.throwIfAborted();
		const query = new URLSearchParams(item.modified.resource.query);
		const path = item.fileList!.path;
		const capture = this.deferredTurns.get(item);
		const contents = capture ? await readCapturedTurnFile(this.chat, capture, signal)
			: await raceCancellationError(this.chat.readThreadChangeFile(query.get('session')!, query.get('thread')!,
				query.get('revision')!, query.get('repository')!, path), signal);
		signal.throwIfAborted();
		if (contents.path !== path || contents.binary || contents.truncated) throw new Error(localize('sessions.changes.truncated', 'This change is too large to compare in full.'));
		return {
			...item,
			original: { ...item.original, initialText: contents.before ?? '' },
			modified: { ...item.modified, initialText: contents.after ?? '' },
		};
	}

	private isDeferred(item: MultiDiffEditorInputItem): boolean {
		return !item.binary && !!item.fileList && (item.modified.resource.scheme === 'ash-thread-change' || this.deferredTurns.has(item)) && item.modified.initialText === undefined;
	}

	/** Only the explicit Accessible View needs every file, including those outside the viewport. */
	public async readAccessibleContent(signal: AbortSignal): Promise<string | undefined> {
		const input = this.comparisonInput;
		if (!input?.items.some(item => this.isDeferred(item))) return undefined;
		const items: MultiDiffEditorInputItem[] = [];
		for (const item of input.items) {
			if (signal.aborted || this.comparisonInput !== input) return undefined;
			items.push(await this.resolveItem(item, signal));
		}
		return this.comparisonInput === input ? this.getAccessibleContent(items) : undefined;
	}

	public getAccessibleContent(items = this.comparisonInput?.items): string {
		return items?.map(item => this.isDeferred(item) ? item.label : item.unavailableMessage
			? `${item.label}\n${item.unavailableMessage}`
			: localize('sessions.changes.editorComparison', '{0}\nBefore:\n{1}\nAfter:\n{2}', item.label, item.original.initialText ?? '', item.modified.initialText ?? '')).join('\n\n')
			?? this.emptyState.accessibleContent
			?? (this.messageDomNode.hidden ? this.emptyState.defaultTitle : this.messageDomNode.textContent);
	}

	public override setVisible(visibility: boolean): void {
		if (!visibility && this.visible) {
			this.viewState = this.saveViewState();
		}
		super.setVisible(visibility);
		const visible = visibility;
		if (this.visible === visible) {
			return;
		}
		if (!visible) this.resetHeaderContext();
		this.visible = visible;
		this.updateWorktreeWatch();
		this.updateWorkspaceContext();
		if (this.visible) {
			void this.refresh();
		} else {
			this.revision++;
			this.scopeRequest.clear();
			this.pending.clear();
			if (this.comparisonInput && !this.options.readOnlyReview) {
				this.hideComparison();
				this.releaseHiddenComparison.schedule();
			} else if (!this.releaseHiddenComparison.isScheduled()) {
				this.clearComparison();
			}
			this.headerActions.clear();
		}
	}

	private getDraftTarget(resource: URI): ReturnType<typeof getDraftChangesTarget> {
		if (!resource.path.startsWith('/draft/')) return undefined;
		const id = resource.path.slice('/draft/'.length);
		return getDraftChangesTarget(this.sessions.untitledSessions.find(candidate => candidate.untitledSessionId === id));
	}

	// A replaced pane can be disposed after its successor has populated the same group keys.
	private resetHeaderContext(): void {
		this.contextKeys.bufferChangeEvents(() => {
			this.scopeContext.reset();
			this.hasWorkspace.reset();
			this.hasActions.reset();
			this.multipleRepositories.reset();
		});
	}

	private updateWorkspaceContext(): void {
		const selection = this.options.showFileList && this.visible && this.input
			? this.instantiation.get(ISessionsService).codeHost.selection.get() : undefined;
		const resource = selection?.kind === 'session' && extUri.isEqual(this.input?.resource, new SessionChangesEditorInput(selection).resource)
			? this.input?.resource : undefined;
		if (!extUri.isEqual(resource, this.pullRequestResource)) {
			this.pullRequestResource = resource;
			this.headerActions.bindPullRequests(resource && this.instantiation.getOptional(IChangesPullRequestService), resource, this.changesView.state);
		}
		if (!resource || selection?.kind !== 'session') {
			if (this.visible) this.hasWorkspace.set(false);
			return;
		}
		const { session, threadId } = selection.active;
		this.hasWorkspace.set(!!chatExecutionWorkspace(session, session.getChat(threadId)));
	}

	public toggleFileList(): void {
		if (this.options.fileListLayout?.toggle()) this.updateFileListPreferences();
		else toggleMultiDiffEditorFileList(this.fileListStorage);
	}

	private updateFileListPreferences(): void {
		const storage = this.fileListStorage;
		const position = getFileListPosition(storage);
		const presentation = this.options.fileListLayout?.presentation(position);
		const separate = storage.getBoolean(ChangesSeparateFiles.key, StorageScope.PROFILE, false);
		this.contextKeys.bufferChangeEvents(() => {
			this.contextKeys.setContext(ChangesShowFileList.key, presentation?.enabled ?? isMultiDiffEditorFileListEnabled(storage));
			this.contextKeys.setContext(ChangesGroupByFolder.key, getMultiDiffEditorFileListViewMode(storage) === 'tree');
			this.contextKeys.setContext(ChangesFileListPosition.key, position);
			this.contextKeys.setContext(ChangesSeparateFiles.key, separate);
		});
		this.comparison?.setFileListPresentation({ position, ...presentation, category: separate ? getChangeCategory : undefined });
	}

	public collapseAll(): void { this.comparison?.collapseAll(); }
	public expandAll(): void { this.comparison?.expandAll(); }
	public toggleCollapseAll(): void { this.comparison?.toggleCollapseAll(); }
	public reload(): Promise<void> { return this.refresh(); }

	public async goToFile(): Promise<void> {
		const input = this.comparisonInput;
		if (!input?.items.length) return;
		const lifetime = this.navigation.value = new DisposableStore();
		const controller = new AbortController();
		lifetime.add(toDisposable(() => controller.abort()));
		try {
			const selected = await pickChangesItem(this.instantiation.get(IQuickInputService), input.items.map(item => ({ label: getChangePath(item), item })),
				localize('sessions.changes.goToFile', 'Go to File'), controller.signal);
			if (!selected || controller.signal.aborted || input !== this.comparisonInput) return;
			const { original, modified } = selected.item;
			this.comparison?.reveal({ original: original.resource, modified: modified.resource }, { highlight: false });
			this.comparison?.focus();
		} finally {
			lifetime.dispose();
		}
	}

	public findInChanges(): void {
		if (!this.comparisonInput || !this.comparison) return;
		showChangesSearch(this.comparison, this.instantiation.get(IQuickInputService), this.navigation.value = new DisposableStore());
	}

	private async previewCommit(candidates: readonly SessionCommitCandidate[]): Promise<void> {
		if (!this.visible || !this.input || !candidates.length) return;
		const cancellation = new CancellationTokenSource();
		const request = toDisposable(() => cancellation.dispose(true));
		this.scopeRequest.value = request;
		try {
			const input = this.input instanceof SessionChangesEditorInput ? this.input : new SessionChangesEditorInput(this.input.resource);
			await this.changesService.previewCommit(input.sessionResource, candidates, cancellation.token);
		} catch (error) {
			if (!cancellation.token.isCancellationRequested) throw error;
		} finally {
			if (this.scopeRequest.value === request) this.scopeRequest.clear();
		}
	}

	public async selectScope(requested: ChangesScope | 'picker' | 'repository', groupId: number): Promise<void> {
		const input = this.input;
		const threadId = input && new URLSearchParams(input.resource.query).get('thread');
		if (!input || !threadId || !this.visible) return;
		const session = getSessionById(this.sessions, input.resource.path.slice(1));
		if (!session) return;
		const controller = new AbortController();
		const signal = controller.signal;
		const request = toDisposable(() => controller.abort());
		this.scopeRequest.value = request;
		try {
			const quickInput = this.instantiation.get(IQuickInputService);
			const previous = this.changesView.selection;
			const state = this.changesView.state.get();
			const workspace = chatExecutionWorkspace(session, session.getChat(threadId));
			const scope = requested === 'picker' ? (await pickChangesScope(quickInput, state, !!workspace, signal))?.scope
				: requested === 'repository' ? previous.scope : requested;
			if (!scope || signal.aborted) return;
			let selection: ChangesSelection;
			if (requested === 'repository' && (previous.scope === 'all' || previous.scope === 'turn')) {
				const picked = await pickChangesRepository(quickInput, state.repositories, previous.repositoryId, true, signal);
				if (!picked || signal.aborted || picked.id === previous.repositoryId) return;
				selection = { ...previous, repositoryId: picked.id };
			} else if (scope === 'all') {
				selection = { scope };
			} else if (scope === 'turn') {
				const captures = await raceCancellationError(this.chat.listTurnChanges(session.sessionId, threadId), signal);
				const items = getCapturedTurnIds(captures).map((turnId, index) => ({
					turnId, label: localize('sessions.changes.turn', 'Turn {0}', index + 1), picked: previous.scope === 'turn' && previous.turnId === turnId,
				}));
				if (!items.length) throw new Error(localize('sessions.changes.noTurns', 'No Turn changes are available.'));
				const picked = await pickChangesItem(quickInput, items, changesScopeLabel('turn'), signal);
				if (!picked || signal.aborted) return;
				selection = { scope, turnId: picked.turnId };
			} else {
				const { provider, directory, repositories } = await this.gitContext(input.resource, signal);
				const current = this.changesView.isGit ? previous.repositoryId : undefined;
				let repository = requested === 'repository' ? undefined : repositories.find(repo => repo.id === current);
				if (!repository) {
					const id = repositories.length === 1 ? repositories[0].id
						: (await pickChangesRepository(quickInput, repositories, current, false, signal))?.id;
					repository = repositories.find(repo => repo.id === id);
				}
				if (!repository || signal.aborted) return;
				const repositoryId = repository.id;
				if (scope === 'branch') {
					if (!repository.head.objectId) throw new Error(localize('sessions.changes.noHead', 'The repository has no current commit to compare.'));
					const base = this.views.getBaseBranch(input.resource, repositoryId);
					let baseRef = requested === 'repository' ? base : undefined;
					if (!baseRef) {
						const branch = await pickBaseBranch(quickInput, base, async () => {
							const result = await provider.services.host.localGit.readSessionComparison(directory, repositoryId, { kind: 'branches' }, signal);
							provider.assertCurrent();
							return result;
						}, signal);
						if (!branch || signal.aborted) return;
						baseRef = branchRef(branch);
					}
					selection = { scope, repositoryId, baseRef };
				} else {
					selection = { scope, repositoryId };
				}
				provider.assertCurrent();
			}
			if (signal.aborted || this.input !== input) return;
			const explicit = input instanceof SessionChangesEditorInput && input.changesetSelection;
			if (!explicit && structuralEquals(previous, selection) && (this.comparisonInput || this.emptyState.accessibleContent)) return;
			if (explicit) {
				this.views.setSelection(input.resource, selection);
				await this.changesService.openChangesEditor(input.sessionResource, { forceReload: true }, { groupId });
				return;
			}
			this.changesView.select(selection);
			this.gitRoot = undefined;
			this.updateWorktreeWatch();
			this.clearComparison();
			this.viewState = undefined;
			await this.refresh();
		} catch (error) {
			if (!signal.aborted && !isCancellationError(error)) throw error;
		} finally {
			if (this.scopeRequest.value === request) this.scopeRequest.clear();
		}
	}

	private async gitContext(resource: URI, signal: AbortSignal) {
		throwIfCancelled(signal);
		const session = getSessionById(this.sessions, resource.path.slice(1));
		const thread = new URLSearchParams(resource.query).get('thread');
		const workspace = session && chatExecutionWorkspace(session, thread ? session.getChat(thread) : undefined);
		if (!session || !workspace) throw new Error(localize('sessions.changes.noRepository', 'No Git repository is available in this session directory.'));
		const provider = this.instantiation.get(ISessionProviderScopeService).getScope(session.sessionId);
		const directory = { sessionId: provider.backendIdentity(session.sessionId), path: workspace.root };
		using cancellation = new CancellationTokenSource();
		using cancel = addDisposableListener(signal, 'abort', () => cancellation.cancel(), { once: true });
		const repositories = await provider.services.host.localGit.readRepositoryContexts(directory, cancellation.token);
		throwIfCancelled(signal);
		provider.assertCurrent();
		if (!repositories.length) throw new Error(localize('sessions.changes.noRepository', 'No Git repository is available in this session directory.'));
		return { provider, directory, repositories, workspace };
	}

	private updateWorktreeWatch(): void {
		this.worktreeRefresh.cancel();
		this.worktreeWatch.clear();
		const root = this.draftTarget ? sessionWorkspaceUri(this.draftTarget.workspace)
			: this.gitRoot;
		if (!this.visible || this.activity >= WindowActivity.Idle || !root) return;
		const watch = new DisposableStore();
		this.worktreeWatch.value = watch;
		this.nextWorktreeRefresh = 0;
		if (this.files.hasProvider(root)) watch.add(this.files.watch(root, { recursive: true, excludes: [] }));
		watch.add(this.files.onDidChangeFiles(({ resources }) => {
			if (this.activity !== WindowActivity.Active || this.domNode.ownerDocument.visibilityState === 'hidden') return;
			if (!resources || resources.some(resource => extUriBiasedIgnorePathCase.isEqualOrParent(resource, root)
				|| extUriBiasedIgnorePathCase.isEqualOrParent(root, resource))) {
				// Refresh isolated saves promptly. Coalesce a burst without postponing
				// the trailing read indefinitely under continuous writes.
				this.worktreeRefresh.schedule(Math.max(0, this.nextWorktreeRefresh - performance.now()));
			}
		}));
	}

	private async refreshWorktree(): Promise<void> {
		const watch = this.worktreeWatch.value;
		if (!watch) return;
		this.nextWorktreeRefresh = performance.now() + 150;
		const pending = this.pending.value;
		await pending?.completion;
		if (this.activity === WindowActivity.Active && this.worktreeWatch.value === watch && this.pending.value === pending) await this.refresh(undefined, true);
	}

	public override layout(dimension: IDimension): void {
		this.dimension = dimension;
		if (this.options.fileListLayout?.layout(dimension.width)) this.updateFileListPreferences();
		if (this.comparisonInput) this.comparison?.layout(dimension);
	}

	public override focus(): void {
		if (this.comparisonInput) this.comparison?.focus();
		else if (!this.emptyState.focus()) this.domNode.focus();
	}

	public override getControl(): DiffEditorWidget | undefined {
		return this.comparisonInput ? this.comparison?.getControl() : undefined;
	}

	public saveViewState(): unknown {
		return (this.comparisonInput && this.comparison?.saveViewState()) ?? this.viewState ?? null;
	}

	public restoreViewState(state: unknown): void {
		if (state != null && this.comparisonInput) {
			this.comparison?.restoreViewState(state);
		}
		this.viewState = state;
	}

	/** Resolves either comparison side to its checkpoint or Turn capture; stale revisions cannot be reviewed. */
	public async getFileChange(resource: URI, options: { readonly review?: boolean; } = {}): Promise<ISessionFileChange | IChangesThreadFileItem | undefined> {
		const comparison = this.comparisonInput;
		const input = this.input;
		const item = this.findComparisonItem(resource);
		const signal = this.pending.value?.signal;
		if (this.options.readOnlyReview || this.changesView.isGit || !this.visible || !input || this.draftTarget || !comparison || !item || !signal) { return undefined; }
		// A cumulative comparison may start in an earlier Turn; its modified side identifies the capture being reviewed.
		const currentResource = item.modified.resource;
		if (currentResource.scheme === 'ash-thread-change') {
			const query = new URLSearchParams(currentResource.query);
			const sessionId = query.get('session')!;
			const threadId = query.get('thread')!;
			const repositoryId = query.get('repository')!;
			const summary = await raceCancellationError(this.chat.readThreadChanges(sessionId, threadId), signal);
			if (this.isDisposed || !this.visible || this.comparisonInput !== comparison || summary.revision !== query.get('revision')) { return undefined; }
			const file = summary.repositories.find(repository => repository.repositoryId === repositoryId)?.files.find(file =>
				extUri.isEqual(currentResource, createThreadChangeFileResource(sessionId, threadId, summary.revision, repositoryId, file.path).with({ query: currentResource.query })));
			if (!file) { return undefined; }
			query.delete('side');
			return {
				type: 'file', id: JSON.stringify([repositoryId, file.path]), sessionId, threadId, repositoryId, revision: summary.revision,
				uri: currentResource.with({ query: query.toString() }), originalUri: item.original.resource, modifiedUri: currentResource,
				file, insertions: file.additions, deletions: file.deletions, warnings: summary.warnings,
			};
		}
		const id = currentResource.path.split('/')[1];
		if (!id) { return undefined; }
		const sessionResource = new SessionChangesEditorInput(input.resource).sessionResource;
		const selection = input instanceof SessionChangesEditorInput ? input.changesetSelection : undefined;
		const changeset = selection?.kind === 'transient' ? selection.changeset : await raceCancellationError(this.changesService.resolveChangeset(sessionResource, id), signal).catch(error => {
			if (this.isDisposed || !this.visible || this.comparisonInput !== comparison) { return undefined; }
			throw error;
		});
		if (this.isDisposed || this.comparisonInput !== comparison || !changeset?.isEnabled.get() || options.review && !changeset.capabilities?.review) { return undefined; }
		return changeset.changes.get().find(change => matchesSessionFileChange(change, currentResource));
	}

	public setFileCollapsed(resource: URI, collapsed: boolean): void {
		const item = this.findComparisonItem(resource);
		if (item) { this.comparison?.setFileCollapsed(item, collapsed); }
	}

	private findComparisonItem(resource: URI): MultiDiffEditorInputItem | undefined {
		const query = new URLSearchParams(resource.query);
		const modified = query.has('side') ? resource : resource.with({ query: `${resource.query}&side=after` });
		return this.comparisonInput?.items.find(item => extUri.isEqual(item.original.resource, resource) || extUri.isEqual(item.modified.resource, resource) || extUri.isEqual(item.modified.resource, modified));
	}

	private hideComparison(): void {
		this.navigation.clear();
		this.comparisonInput = undefined;
		// Only the visible pane can clear its editor title context keys.
		this.comparison?.setFileListAvailable(false);
		this.comparison?.setVisible(false);
	}

	private clearComparison(): void {
		this.releaseHiddenComparison.cancel();
		this.hideComparison();
		this.comparison?.clearInput();
	}

	private showEmptyComparison(resource: URI): void {
		const hadFocus = this.domNode.contains(this.domNode.ownerDocument.activeElement);
		this.clearComparison();
		this.changesService.setChangesCount(resource, 0);
		this.messageDomNode.hidden = true;
		this.emptyState.show(this.changesView.selection.scope === 'branch' ? 'branch' : this.changesView.isGit || this.draftTarget ? 'uncommitted' : 'session');
		if (hadFocus && !this.domNode.contains(this.domNode.ownerDocument.activeElement)) this.focus();
	}

	private refresh(signal?: AbortSignal, background = false): Promise<void> {
		const loading = this.loadChanges(signal, background);
		if (this.pending.value) { this.pending.value.completion = loading; }
		return loading;
	}

	private async updateCommitCandidates(input: IResourceEditorInput, comparison: MultiDiffEditorInput, signal: AbortSignal): Promise<void> {
		if (!this.options.showFileList || this.changesView.isGit || this.draftTarget) return;
		const sessionResource = new SessionChangesEditorInput(input.resource).sessionResource;
		// A capture lookup failure only affects commit eligibility. The loaded comparison is still readable.
		const candidates = await this.changesService.resolveCommitCandidates(sessionResource, comparison.items.map(item => item.modified.resource), signal).catch(() => []);
		if (!signal.aborted && this.comparisonInput === comparison && candidates.length) {
			this.headerActions.setSource({
				operations: constObservable([{
					id: 'preview', label: localize('sessions.changes.previewCommit', 'Preview commit…'),
					scopes: [SessionChangesetOperationScope.Changeset], status: SessionChangesetOperationStatus.Idle,
				}]),
				invokeOperation: () => this.previewCommit(candidates),
			});
		}
	}

	private async loadChanges(signal: AbortSignal | undefined, background: boolean): Promise<void> {
		const input = this.input;
		if (!input || !this.visible || this.isDisposed) {
			return;
		}
		const revision = ++this.revision;
		this.headerActions.clear();
		// A suspended comparison already has its last visible scroll and collapse state.
		this.viewState = this.saveViewState();
		this.pending.clear();
		if (!background) {
			this.changesView.begin();
			this.changesService.setChangesCount(input.resource, undefined);
		}
		const threadId = new URLSearchParams(input.resource.query).get('thread');
		const session = threadId ? getSessionById(this.sessions, input.resource.path.slice(1)) : undefined;
		const draft = this.getDraftTarget(input.resource);
		if (!structuralEquals(this.draftTarget, draft)) {
			this.draftTarget = draft;
			this.updateWorktreeWatch();
		}
		if (!draft && !session) {
			this.changesView.finish(undefined, []);
			this.clearComparison();
			this.domNode.setAttribute('aria-busy', 'false');
			this.emptyState.hide();
			this.messageDomNode.textContent = this.options.readOnlyReview ? localize('chat.changes.loadFailed', 'Changes are unavailable. Open Changes to retry.') : '';
			this.messageDomNode.hidden = !this.options.readOnlyReview;
			this.layout(this.dimension);
			return;
		}
		if (!background) {
			this.emptyState.hide();
			this.messageDomNode.textContent = localize('sessions.changes.loading', 'Loading changes…');
			this.messageDomNode.hidden = false;
			this.domNode.setAttribute('aria-busy', 'true');
		}
		const controller = new AbortController();
		const abortListener = signal ? addDisposableListener(signal, 'abort', () => controller.abort(), { once: true }) : undefined;
		if (signal?.aborted) { controller.abort(); }
		this.pending.value = Object.assign(toDisposable(() => {
			abortListener?.dispose();
			controller.abort();
		}), { signal: controller.signal });
		let repositories: readonly IChangesRepository[] = [];
		const failures = new Map<string, string>();
		const failRepository = (id: string, error: unknown) => {
			failures.set(id, error instanceof Error ? error.message : String(error));
		};
		let scopeLabel: string | undefined;
		try {
			let comparison: MultiDiffEditorInput;
			let operationSource: ISessionChangeset | undefined;
			const selection = this.changesView.selection;
			const selected = selection.scope === 'turn' ? { kind: 'turn' as const, turnId: selection.turnId }
				: input instanceof SessionChangesEditorInput ? input.changesetSelection : undefined;
			if (draft) {
				const provider = this.instantiation.get(ISessionProviderScopeService).getProviderScope(draft.providerId);
				const result = await provider.services.host.localGit.readWorktreeChanges(draft.workspace.root, 'diff', controller.signal);
				provider.assertCurrent();
				if (result.kind !== 'diff') throw new TypeError('Expected Git worktree files');
				const root = sessionWorkspaceUri(draft.workspace);
				const source = URI.from({ scheme: 'ash-worktree-git-diff', authority: root.authority, path: root.path });
				comparison = createGitComparisonEditorInput(source, root, result.files, localize('sessions.changes.uncommittedChanges', 'Uncommitted Changes'));
			} else if (!session || !threadId) {
				return;
			} else if (selection.scope === 'branch' || selection.scope === 'uncommitted') {
				const context = await this.gitContext(input.resource, controller.signal);
				repositories = context.repositories;
				const repository = context.repositories.find(repo => repo.id === selection.repositoryId);
				if (!repository) throw new Error(localize('sessions.changes.repositoryChanged', 'The repository or branch changed. Start the operation again.'));
				const root = sessionWorkspaceUri(context.workspace).with({ path: URI.file(repository.rootPath).path });
				if (!extUri.isEqual(this.gitRoot, root)) {
					this.gitRoot = root;
					this.updateWorktreeWatch();
				}
				const query = selection.scope === 'branch' ? { kind: 'branch' as const, baseRef: selection.baseRef } : { kind: 'uncommitted' as const };
				const result = await context.provider.services.host.localGit.readSessionComparison(context.directory, repository.id, query, controller.signal);
				context.provider.assertCurrent();
				if (result.kind !== 'changes') throw new TypeError('Expected Git comparison files');
				const source = input.resource.with({ scheme: 'ash-session-git-diff', fragment: JSON.stringify([repository.id, query]) });
				comparison = createGitComparisonEditorInput(source, root, result.files, this.changesView.state.get().label);
			} else if (selected?.kind === 'transient' || selected?.kind === 'turn') {
				const read = <T>(promise: Promise<T>) => raceCancellationError(promise, controller.signal);
				const sessionResource = new SessionChangesEditorInput(input.resource).sessionResource;
				const captures = selected.kind === 'turn' ? await read(this.chat.listTurnChanges(session.sessionId, threadId)) : [];
				const turn = selected.kind === 'turn' ? captures.filter(capture => capture.turnId === selected.turnId && capture.captureState !== 'discarded' && capture.statistics.files > 0) : [];
				repositories = changeRepositories(turn.map(capture => capture.repositoryId));
				if (selection.scope === 'turn' && !(input instanceof SessionChangesEditorInput && input.changesetSelection)
					&& (!turn.length || (selection.repositoryId && !repositories.some(repo => repo.id === selection.repositoryId)))) {
					throwIfCancelled(controller.signal);
					this.changesView.select(turn.length ? { scope: 'turn', turnId: selection.turnId } : { scope: 'all' });
					return this.refresh(signal);
				}
				if (selected.kind === 'turn') {
					const number = getCapturedTurnIds(captures).indexOf(selected.turnId) + 1;
					if (number) scopeLabel = localize('sessions.changes.turn', 'Turn {0}', number);
				}
				const changesets = selected.kind === 'transient' ? [selected.changeset] : await Promise.all(
					turn.filter(capture => !selection.repositoryId || capture.repositoryId === selection.repositoryId)
						.map(async capture => {
							try {
								return await read(this.changesService.resolveChangeset(sessionResource, capture.changeSetId));
							} catch (error) {
								if (selection.repositoryId || repositories.length < 2 || isCancellationError(error)) throw error;
								failRepository(capture.repositoryId, error);
								return undefined;
							}
						}),
				);
				if (this.isDisposed || revision !== this.revision || controller.signal.aborted) { return; }
				if (changesets.length === 1) operationSource = changesets[0];
				const changes = changesets.flatMap(changeset => changeset?.isEnabled.get()
					? changeset.changes.get().map(change => ({ change, canReview: changeset.capabilities?.review === true })) : []);
				if (!changes.length) {
					if (failures.size) throw new Error([...failures.values()].join('\n'));
					this.showEmptyComparison(input.resource);
					return;
				}
				const label = selected.kind === 'transient' ? selected.changeset.label
					: scopeLabel ?? changesScopeLabel('turn');
				const resource = selected.kind === 'transient' ? input.resource
					: input.resource.with({ scheme: 'ash-multi-diff', fragment: selected.turnId });
				comparison = this.options.readOnlyReview
					? createDeferredTurnChangesInput(resource, label, changes.map(entry => entry.change), this.deferredTurns)
					: await createTurnChangesSelectionInput(this.chat, resource, label, changes, controller.signal,
						repositories.length > 1 && !selection.repositoryId ? failRepository : undefined);
			} else if (!selected?.id) {
				const result = await readThreadChangesComparison(this.chat, session.sessionId, threadId, selected?.revision, controller.signal,
					selection.repositoryId ? { repositoryId: selection.repositoryId, path: selected?.path } : undefined,
					this.options.readOnlyReview || this.configuration.getValue(CodeEditorConfiguration.diffReviewPreview), failRepository);
				repositories = changeRepositories(result.summary.repositories.map(repo => repo.repositoryId));
				if (selected?.path) scopeLabel = selected.path;
				comparison = this.options.readOnlyReview ? result.input : { ...result.input, items: result.input.items.map(item => ({ ...item, contextKeys: { ...item.contextKeys, 'sessions.changesCanReview': true } })) };
			} else {
				const changes = await raceCancellationError(this.chat.listTurnChanges(session.sessionId, threadId), controller.signal);
				if (this.isDisposed || revision !== this.revision || controller.signal.aborted) { return; }
				const candidates = selected?.id ? changes.filter(change => change.changeSetId === selected.id && (!selected.repositoryId || change.repositoryId === selected.repositoryId)) : changes;
				const turn = candidates[0] && getCapturedTurnIds(changes).indexOf(candidates[0].turnId) + 1;
				if (turn) scopeLabel = localize('sessions.changes.turn', 'Turn {0}', turn);
				if (!candidates.some(change => change.captureState !== 'discarded' && change.statistics.files > 0)) {
					this.showEmptyComparison(input.resource);
					return;
				}
				if (selected?.id) { operationSource = await raceCancellationError(this.changesService.resolveChangeset(new SessionChangesEditorInput(input.resource).sessionResource, selected.id), controller.signal); }
				if (this.isDisposed || revision !== this.revision || controller.signal.aborted) { return; }
				if (this.options.readOnlyReview && operationSource) {
					const target = input instanceof SessionChangesEditorInput ? input.revealFile : undefined;
					const files = operationSource.changes.get().filter(change => !target || extUri.isEqual(change.modifiedUri, target));
					if (!operationSource.isEnabled.get() || target && !files.length) throw new Error(localize('sessions.changes.captureChanged', 'This Turn capture changed while loading. Reopen its changes to review the latest revision.'));
					comparison = createDeferredTurnChangesInput(operationSource.resource ?? input.resource, scopeLabel ?? operationSource.label, files, this.deferredTurns);
				} else {
					comparison = await createTurnMultiDiffEditorInput(this.chat, { session, threadId }, 'throughCurrentTurn', selected?.id ? [selected.id] : undefined, controller.signal);
				}
			}
			if (this.isDisposed || revision !== this.revision || controller.signal.aborted) {
				return;
			}
			if (selection.scope === 'all' && selection.repositoryId && !repositories.some(repo => repo.id === selection.repositoryId)
				&& !(input instanceof SessionChangesEditorInput && input.changesetSelection)) {
				this.changesView.select({ scope: 'all' });
				return this.refresh(signal);
			}
			if (!comparison.items.length) {
				if (failures.size) throw new Error([...failures.values()].join('\n'));
				this.showEmptyComparison(input.resource);
				return;
			}
			if (background && this.comparisonInput && this.comparison?.updateInput(comparison)) {
				this.comparisonInput = comparison;
				this.changesService.setChangesCount(input.resource, comparison.items.length);
				return;
			}
			if (!this.comparison) {
				const reviewTarget = (item: MultiDiffEditorInputItem) => ({
					setCollapsed: (collapsed: boolean) => this.comparison?.setFileCollapsed(item, collapsed),
					canReview: async () => !!(await this.getFileChange(item.modified.resource, { review: true })),
				});
				this.comparison = this._register(this.instantiation.createInstance(MultiDiffEditor, {
					activeEditorId: this.id,
					...(this.options.readOnlyReview && { viewMode: 'inline' as const, previewOnly: true, fileHeaderHeight: 44 }),
					showFileListStatistics: this.options.showFileList,
					createFileListActions: this.options.showFileList
						? (row: HTMLElement, item: MultiDiffEditorInputItem) => createChangesFileListActions(this.instantiation, row, item, reviewTarget(item))
						: undefined,
					compactFileHeader: true,
					resolveItem: (item: MultiDiffEditorInputItem, signal: AbortSignal) => this.resolveItem(item, signal),
					createFileActions: this.options.readOnlyReview ? undefined : (container: HTMLElement, item: MultiDiffEditorInputItem) => {
						const resource = this.input!.resource;
						const thread = new URLSearchParams(resource.query).get('thread');
						const owner = thread && getSessionById(this.sessions, resource.path.slice(1));
						const workspace = owner && chatExecutionWorkspace(owner, owner.getChat(thread));
						return createChangesFileActions(this.instantiation, container, item, {
							root: workspace ? sessionWorkspaceUri(workspace) : undefined,
							session: owner && thread ? { id: owner.sessionId, thread } : undefined,
							resolveSnapshot: async side => {
								const signal = this.pending.value?.signal;
								if (!signal) throw canceled();
								return (await this.resolveItem(item, signal))[side];
							},
							showWholeFile: () => this.comparison?.showWholeFile(item),
							...reviewTarget(item),
						});
					},
				}));
				if (this.options.showFileList) this.updateFileListPreferences();
				this.comparison.create(this.domNode);
				this.comparison.setVisible(false);
			}
			const pane = this.comparison;
			// Revalidate against the provider before exposing any retained rows or actions.
			const resumed = this.releaseHiddenComparison.isScheduled() && pane.updateInput(comparison);
			this.releaseHiddenComparison.cancel();
			pane.setFileListAvailable(!!this.options.showFileList);
			pane.layout(this.dimension);
			this.navigation.clear();
			if (!resumed) await raceCancellationError(pane.setInput(comparison, controller.signal), controller.signal);
			if (this.isDisposed || revision !== this.revision || controller.signal.aborted) {
				return;
			}
			this.comparisonInput = comparison;
			this.emptyState.hide();
			this.messageDomNode.hidden = true;
			this.changesService.setChangesCount(input.resource, comparison.items.length);
			// A new conversation starts at the header; cancel deferred first-change
			// navigation just as restoring an existing conversation's state does.
			this.restoreViewState(this.viewState ?? { scrollTop: 0, collapsedItemIds: [], itemViewStates: [] });
			pane.setVisible(true);
			if (!failures.size && this.options.showFileList && session && !this.changesView.isGit && !draft) {
				this.headerActions.bindMenus(this.instantiation.get(IMenuService), this.contextKeys, session);
				if (operationSource) this.headerActions.setSource(operationSource);
				else void this.updateCommitCandidates(input, comparison, controller.signal);
			}
		} catch (error) {
			if (!this.isDisposed && revision === this.revision && !controller.signal.aborted) {
				const hadFocus = this.domNode.contains(this.domNode.ownerDocument.activeElement);
				// A failed capture cannot keep the previous comparison available for review.
				this.clearComparison();
				this.changesService.setChangesCount(input.resource, undefined);
				this.emptyState.hide();
				this.messageDomNode.textContent = localize('sessions.changes.error', 'Could not load changes: {0}', String(error));
				this.messageDomNode.hidden = false;
				if (hadFocus) { this.domNode.focus(); }
			}
		} finally {
			// The caller's open operation ends here; an open comparison owns its lazy models.
			abortListener?.dispose();
			if (!this.isDisposed && revision === this.revision) {
				if (!controller.signal.aborted) {
					if (failures.size) repositories = repositories.map(repo => ({ ...repo, failure: failures.get(repo.id) }));
					this.changesView.finish(this.comparisonInput?.items ?? (this.emptyState.accessibleContent ? [] : undefined), repositories, scopeLabel);
				}
				this.domNode.setAttribute('aria-busy', 'false');
				this.layout(this.dimension);
				// Session worktrees may have no renderer-visible file events. Recheck only while this scope is visible.
				if (this.activity === WindowActivity.Active && this.worktreeWatch.value && !this.worktreeRefresh.isScheduled()) this.worktreeRefresh.schedule();
			}
		}
	}
}
