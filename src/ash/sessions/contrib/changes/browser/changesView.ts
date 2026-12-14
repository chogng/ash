import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import './media/changesView.css';
import './media/changesViewActions.css';
import { h, addDisposableListener } from '../../../../base/browser/dom.js';
import { getHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import type { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IAccessibleViewService, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { MultiDiffEditorFileList, type IMultiDiffEditorFileListItem } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorFileList.js';
import { ChangesStatsWidget } from '../../../../workbench/browser/changesStatsWidget.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { IChatService, canPreviewTurnChange, createThreadChangeFileResource } from '../../../../workbench/services/chat/common/chatService.js';
import type { ThreadChangesSummary, TurnChangeSetSummary } from '../../../../platform/agentHost/common/agentTurnChanges.js';
import { createDiffEditorInput } from '../../../../workbench/common/editor/diffEditorInput.js';
import { createMultiDiffEditorInput } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { autorun, derived, observableValue } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ISessionGitActionsService } from '../../../services/sessions/browser/sessionGitActionsService.js';
import { IChangesViewService } from '../../../../workbench/contrib/sessions/common/changesViewService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ChangesViewMode, type IChangesThreadFileItem } from '../../../../workbench/contrib/sessions/common/changes.js';
import { SessionChangesEditorInput } from './sessionChangesEditorInput.js';
import { SessionChangesStatsCache } from '../../../../workbench/services/sessions/common/sessionChangesStatsCache.js';
import { createSessionFileChange, matchesSessionFileChange, type IActiveSessionThread, type ISessionFileChange } from '../../../../workbench/services/sessions/common/session.js';
import { IWorkspaceFolderLabelService } from '../../../../workbench/services/workspaces/common/workspaceFolderLabelService.js';
import { ISessionChangesService } from '../../../../workbench/services/sessions/common/sessionChangesService.js';

interface IChangesTurnFileItem extends ISessionFileChange {
	readonly type: 'file';
	readonly id: string;
	readonly turnNumber: number;
}

type IChangesFileItem = IChangesTurnFileItem | IChangesThreadFileItem;

type ChangesListFile = IChangesFileItem & IMultiDiffEditorFileListItem;

/** Reviews the current checkpoint or a selected Turn capture for the Code conversation. */
export class ChangesViewPane extends ViewPane {
	private readonly files: MultiDiffEditorFileList<ChangesListFile>;
	private get tree() { return this.files.tree; }
	private readonly summary: HTMLParagraphElement;
	private readonly statusDomNode: HTMLParagraphElement;
	private readonly review: Button;
	private readonly preview: Button;
	private readonly retry: Button;
	private readonly retryCheckout: Button;
	private readonly statsCache: SessionChangesStatsCache;
	private readonly statistics = observableValue<TurnChangeSetSummary['statistics'] | undefined>(this, undefined);
	private turns: readonly TurnChangeSetSummary[] = [];
	private turnRows: readonly IChangesTurnFileItem[] = [];
	private threadRows: readonly IChangesThreadFileItem[] = [];
	private threadSummary: ThreadChangesSummary | undefined;
	private renderedRepositoryId: string | undefined;
	private readonly repositoryPicker: HTMLSelectElement;
	private readonly changesetPicker: HTMLSelectElement;
	private readonly workingTree: HTMLOptionElement;
	private readonly modePicker: HTMLSelectElement;
	private readonly markReviewed: Button;
	private readonly markUnread: Button;
	private viewMode = ChangesViewMode.List;
	private stateResource: URI | undefined;
	private request = 0;
	private owner: string | undefined;
	private loading = false;
	private readonly loadingProgress = this._register(new MutableDisposable());
	private readonly worktreeLabelRequest = this._register(new MutableDisposable());
	private readonly worktreeReview = this._register(new MutableDisposable());
	private readonly commitPreview = this._register(new MutableDisposable());
	// Returning to the same conversation must not revive work started before hiding or switching.
	private ownerEpoch = 0;

	constructor(
		container: HTMLElement,
		options: IViewPaneOptions,
		@ISessionsService private readonly sessions: ISessionsService,
		@IChatService private readonly chat: IChatService,
		@IEditorService private readonly editors: IEditorService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@INotificationService private readonly notifications: INotificationService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
		@IInstantiationService instantiation: IInstantiationService,
		@IChangesViewService private readonly viewState: IChangesViewService,
		@ISessionChangesService private readonly changesService: ISessionChangesService,
		@IStorageService storage: IStorageService,
		@IWorkspaceFolderLabelService private readonly folderLabels: IWorkspaceFolderLabelService,
		@ISessionGitActionsService private readonly git: ISessionGitActionsService,
	) {
		super(container, options);
		this.statsCache = new SessionChangesStatsCache(storage);
		this.contentElement.classList.add('ash-sessions-changes');
		this.statusDomNode = h(container.ownerDocument, 'p');
		this.statusDomNode.setAttribute('role', 'status');
		this.contentElement.append(this.statusDomNode);
		const actions = h(container.ownerDocument, 'div', { className: 'ash-sessions-changes-primary-actions' });
		this.contentElement.append(actions);
		this.review = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: localize('sessions.changes.review', 'Review all changes'),
			onClick: () => {
				const epoch = this.ownerEpoch;
				void this.openReview().catch(error => this.reportOperationError(error, epoch));
			},
		}));
		this.preview = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: localize('sessions.changes.previewSelected', 'Preview selected changes'),
			onClick: () => {
				const epoch = this.ownerEpoch;
				void this.previewSelection().catch(error => this.reportOperationError(error, epoch));
			},
		}));
		this.preview.enabled = false;
		this.review.enabled = false;
		this.retry = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: localize('sessions.changes.retry', 'Retry loading changes'),
			onClick: () => { void this.refresh(); },
		}));
		this.retry.hidden = true;
		this.retryCheckout = this._register(new Button(actions, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: localize({ bundle: 'ash.sessions', key: 'sessions.changes.retryCheckout' }, 'Retry checkout'),
			onClick: () => {
				const epoch = this.ownerEpoch;
				void this.retryCommitCheckout().catch(error => this.reportOperationError(error, epoch));
			},
		}));
		this.retryCheckout.hidden = true;
		this.summary = h(container.ownerDocument, 'p', { className: 'ash-sessions-changes-summary' });
		this.contentElement.append(this.summary);
		this._register(autorun(reader => { this.summary.hidden = !this.statistics.read(reader); }));
		this._register(instantiation.createInstance(ChangesStatsWidget, this.summary, derived(reader => {
			const statistics = this.statistics.read(reader);
			return statistics && { files: statistics.files, insertions: statistics.additions, deletions: statistics.deletions };
		}), true));
		const controls = h(container.ownerDocument, 'div', { className: 'ash-sessions-changes-view-actions' });
		this.contentElement.append(controls);
		this.repositoryPicker = h(container.ownerDocument, 'select');
		this.repositoryPicker.hidden = true;
		this.repositoryPicker.setAttribute('aria-label', localize('sessions.changes.chooseRepository', 'Choose a session repository'));
		this._register(addDisposableListener(this.repositoryPicker, 'change', () => {
			if (!this.stateResource || this.loading) return;
			this.saveTreeState();
			this.commitPreview.clear();
			this.viewState.setRepositoryId(this.repositoryPicker.value || undefined, this.stateResource);
		}));
		this.changesetPicker = h(container.ownerDocument, 'select');
		this.changesetPicker.setAttribute('aria-label', localize('sessions.changes.chooseTurn', 'Changes from Turn'));
		this.workingTree = h(container.ownerDocument, 'option');
		this.workingTree.textContent = localize('sessions.changes.workingTree', 'Review working tree');
		const updateWorkingTree = () => {
			this.workingTree.hidden = !git.canReviewWorkingTree;
			this.workingTree.disabled = this.workingTree.hidden || git.busy;
		};
		this._register(git.onDidChange(updateWorkingTree));
		updateWorkingTree();
		this.modePicker = h(container.ownerDocument, 'select');
		this.modePicker.setAttribute('aria-label', localize('sessions.changes.viewMode', 'Changes view mode'));
		for (const [value, text] of [
			[ChangesViewMode.List, localize('sessions.changes.listMode', 'List')],
			[ChangesViewMode.Tree, localize('sessions.changes.treeMode', 'Tree')],
		] as const) {
			const option = h(container.ownerDocument, 'option');
			option.value = value;
			option.textContent = text;
			this.modePicker.append(option);
		}
		controls.append(this.repositoryPicker, this.changesetPicker, this.modePicker);
		this.markReviewed = this._register(new Button(controls, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: localize('sessions.changes.markReviewed', 'Mark reviewed'),
			onClick: () => this.setReviewState(true),
		}));
		this.markUnread = this._register(new Button(controls, {
			...defaultButtonStyles,
			presentation: 'secondary',
			size: 'small',
			label: localize('sessions.changes.markUnread', 'Mark unreviewed'),
			onClick: () => this.setReviewState(false),
		}));
		this._register(addDisposableListener(this.changesetPicker, 'change', () => {
			if (this.changesetPicker.selectedOptions[0] === this.workingTree) {
				// The working-tree diff opens separately and does not change the conversation filter.
				this.changesetPicker.value = this.changesetId ?? '';
				if (this.workingTree.disabled) { return; }
				const controller = new AbortController();
				const review = this.worktreeReview.value = toDisposable(() => controller.abort());
				void this.git.run('git.openChangesSource', controller.signal).finally(() => {
					if (this.worktreeReview.value === review) { this.worktreeReview.clear(); }
				});
				return;
			}
			const selectedTurn = this.changesetPicker.value || undefined;
			if (selectedTurn === this.changesetId) { return; }
			this.saveTreeState();
			this.changesetId = selectedTurn;
			void this.refresh('selectedTurn');
		}));
		this._register(addDisposableListener(this.modePicker, 'change', () => {
			this.viewState.setViewMode(this.modePicker.value === ChangesViewMode.Tree ? ChangesViewMode.Tree : ChangesViewMode.List);
		}));
		const treeContainer = h(container.ownerDocument, 'div');
		treeContainer.className = 'ash-sessions-changes-tree';
		this.contentElement.append(treeContainer);
		this.trackBodyMinimum(treeContainer, this.minimumBodySize);
		this.files = this._register(instantiation.createInstance(MultiDiffEditorFileList<ChangesListFile>, treeContainer, {
			openOnSingleClick: false,
			ariaLabel: localize('sessions.changes.title', 'Changes'),
			group: (row: ChangesListFile) => 'summary' in row
				? { id: `turn:${row.summary.changeSetId}`, label: localize('sessions.changes.turn', 'Turn {0}', row.turnNumber) }
				: { id: `repository:${row.repositoryId}`, label: row.repositoryLabel ?? localize('sessions.changes.conversationChanges', 'Session Changes') },
			renderDetails: (element: HTMLElement, row: ChangesListFile) => this.renderFileDetails(element, row),
		}));
		this._register(autorun(reader => {
			const mode = viewState.viewModeObs.read(reader);
			if (mode !== this.viewMode) {
				this.saveTreeState();
				this.viewMode = mode;
				this.renderRows();
			}
			this.modePicker.value = mode;
		}));
		this._register(viewState.reviewedFilesObs.onDidChange(() => {
			this.tree.rerender();
			this.updatePreviewSelection();
		}));
		this._register(autorun(reader => {
			const id = viewState.getChangesetId(this.stateResource, reader);
			const repositoryId = viewState.getRepositoryId(this.stateResource, reader);
			if (this.loading || !this.threadSummary) { return; }
			if (this.changesetPicker.value !== (id ?? '')) {
				this.changesetPicker.value = id ?? '';
				void this.refresh('selectedTurn');
			} else if (repositoryId !== this.renderedRepositoryId) {
				// Repository filtering only changes visible rows, not the loaded Turn detail.
				this.renderRows();
			}
		}));
		this._register(this.tree.onDidChangeSelection(event => {
			this.updatePreviewSelection();
			if (event.browserEvent) { this.saveTreeState(); }
		}));
		this._register(this.tree.onDidChangeFocus(event => { if (event.browserEvent) { this.saveTreeState(); } }));
		this._register(this.tree.onDidChangeCollapseState(event => { if (event.browserEvent) { this.saveTreeState(); } }));
		const scoped = this._register(contextKeys.createScoped(this.contentElement));
		scoped.createKey('sessionsChangesFocused', true);
		const updateHint = (): void => {
			const hint = accessibleViews.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsChanges);
			if (hint) { this.tree.domNode.setAttribute('aria-description', hint); }
			else { this.tree.domNode.removeAttribute('aria-description'); }
		};
		this._register(configuration.onDidChangeConfiguration(updateHint));
		updateHint();
		this._register(this.tree.onDidOpen(event => {
			const epoch = this.ownerEpoch;
			const request = this.request;
			if (event.element.type === 'file') {
				const resource = event.element.uri;
				void this.openFile(event.element, event.editorOptions, event.sideBySide).catch(error => {
					if (request === this.request && this.visibleRows().some(row => matchesSessionFileChange(row, resource))) { this.reportOperationError(error, epoch); }
				});
			}
		}));
		this._register(sessions.onDidChange(() => {
			const selection = sessions.activeSelection;
			const resource = selection && SessionChangesEditorInput.resourceForSelection(selection);
			if (resource?.toString() !== this.stateResource?.toString()) { void this.refresh(); }
		}));
		this._register(chat.onDidUpdateTurnChanges(event => {
			const active = sessions.activeSelection;
			if (active?.kind === 'session' && active.active.session.sessionId === event.sessionId && active.active.threadId === event.threadId) { void this.refresh(); }
		}));
		this._register(chat.onDidBecomeReady(event => {
			const active = sessions.activeSelection;
			if (active?.kind === 'session' && (!event || event.affectsSession(active.active.session.sessionId))) { void this.refresh(); }
		}));
		this._register(chat.onDidUpdateThread(event => {
			if (event.update.type !== 'committed' || event.update.event.type !== 'threadHistoryMoved') { return; }
			const active = sessions.activeSelection;
			if (active?.kind === 'session' && active.active.session.sessionId === event.sessionId && active.active.threadId === event.threadId) { void this.refresh(); }
		}));
		this._register(addDisposableListener(this.tree.domNode, 'focus', updateHint));
		this._register(storage.onWillSaveState(() => this.saveTreeState()));
	}

	public override setVisible(visible: boolean): void {
		if (visible === this.isVisible()) { return; }
		super.setVisible(visible);
		if (visible) {
			void this.refresh();
		} else {
			this.saveTreeState();
			this.loadingProgress.clear();
			this.worktreeLabelRequest.clear();
			this.worktreeReview.clear();
			this.commitPreview.clear();
			this.request++;
			this.ownerEpoch++;
		}
	}

	public focus(): void { this.tree.domFocus(); }

	public override dispose(): void {
		if (this.isDisposed) { return; }
		this.saveTreeState();
		this.request++;
		this.ownerEpoch++;
		super.dispose();
	}

	private reportOperationError(error: unknown, epoch: number): void {
		if (!this.isDisposed && this.isVisible() && epoch === this.ownerEpoch) { this.notifications.error(getErrorMessage(error)); }
	}

	public getAccessibleContent(): string {
		const selected = new Set(this.tree.selection.map(row => row.id));
		const files = this.visibleRows().map(row => [
			`${row.file.path}: +${row.file.additions} −${row.file.deletions}`,
			'summary' in row ? localize('sessions.changes.turn', 'Turn {0}', row.turnNumber) : row.repositoryLabel,
			fileState(row),
			this.viewState.reviewedFilesObs.get().has(row.uri.toString()) ? localize('sessions.changes.reviewed', 'Reviewed') : undefined,
			selected.has(row.id) ? localize('sessions.changes.fileSelected', 'Selected') : undefined,
			...('summary' in row ? [row.summary.failureMessage, ...row.summary.warnings] : row.warnings),
		].filter(Boolean).join('; '));
		return [
			localize('sessions.changes.title', 'Changes'),
			this.statusDomNode.textContent,
			this.summary.textContent,
			this.repositoryId ? this.repositoryPicker.selectedOptions[0]?.textContent : undefined,
			...files,
		].filter(Boolean).join('\n');
	}

	private renderFileDetails(element: HTMLElement, row: IChangesFileItem): IDisposable {
		const state = h(element.ownerDocument, 'span', { className: 'ash-sessions-change-state' });
		state.textContent = [
			'summary' in row ? localize('sessions.changes.turn', 'Turn {0}', row.turnNumber) : row.repositoryLabel,
			fileState(row),
			this.viewState.reviewedFilesObs.get().has(row.uri.toString()) ? localize('sessions.changes.reviewed', 'Reviewed') : undefined,
		].filter(Boolean).join(' · ');
		const content = [state.textContent, ...('summary' in row ? [row.summary.failureMessage, ...row.summary.warnings] : row.warnings)].filter(Boolean).join('\n');
		const counts = h(element.ownerDocument, 'span');
		counts.textContent = `+${row.insertions} −${row.deletions}`;
		element.append(state, counts);
		return getHoverDelegate().setupDelayedHover(state, { content });
	}

	private updatePreviewSelection(): void {
		const selected = this.tree.selection.filter(row => row.type === 'file');
		const onlyFiles = selected.length > 0 && selected.length === this.tree.selection.length;
		this.preview.enabled = !this.loading && onlyFiles && selected.every(row => 'summary' in row && canPreviewTurnChange(row.summary, row.file.path) && 'summary' in selected[0]! && row.summary.repositoryId === selected[0].summary.repositoryId);
		this.markReviewed.enabled = !this.loading && onlyFiles;
		this.markUnread.enabled = !this.loading && onlyFiles;
	}

	private visibleRows(): readonly IChangesFileItem[] {
		const id = this.changesetId;
		const rows = id ? (this.turnRows[0]?.summary.changeSetId === id ? this.turnRows : []) : this.threadRows;
		const repositoryId = this.repositoryId;
		return repositoryId ? rows.filter(row => repositoryOf(row) === repositoryId) : rows;
	}

	private get repositoryId(): string | undefined {
		return this.viewState.getRepositoryId(this.stateResource);
	}

	private get detailsResource(): URI | undefined {
		const resource = this.stateResource;
		if (!resource) return undefined;
		const query = new URLSearchParams(resource.query);
		if (this.repositoryId) query.set('repository', this.repositoryId);
		return resource.with({ query: query.toString(), fragment: this.changesetId ?? '' });
	}

	private get changesetId(): string | undefined {
		return this.stateResource ? this.viewState.getChangesetId(this.stateResource) : undefined;
	}

	private set changesetId(id: string | undefined) {
		if (!this.stateResource) { return; }
		this.viewState.setChangesetId(id, this.stateResource);
	}

	private setReviewState(reviewed: boolean): void {
		if (!this.isVisible() || this.loading) { return; }
		this.viewState.setChangesetFilesReviewState(this.tree.selection.filter(row => row.type === 'file').map(row => row.uri), reviewed);
	}

	private saveTreeState(): void {
		const resource = this.detailsResource;
		if (!resource || !this.visibleRows().length) { return; }
		const expanded: Record<string, 0 | 1> = {};
		for (const item of this.tree.getVisibleElements()) {
			if (item.type === 'folder') { expanded[item.id] = this.tree.isCollapsed(item.id) ? 0 : 1; }
		}
		this.viewState.setDetailsViewState(resource, this.viewMode, {
			focus: this.tree.focus ? [this.tree.focus.id] : [],
			selection: this.tree.selection.map(row => row.id), expanded, scrollTop: this.tree.scrollTop,
		});
	}

	private get blockedCheckout(): TurnChangeSetSummary | undefined {
		const repositoryId = this.repositoryId;
		return this.turns.find(turn => (!repositoryId || turn.repositoryId === repositoryId) && turn.commitState === 'recovering');
	}

	private async retryCommitCheckout(): Promise<void> {
		const blocked = this.blockedCheckout;
		if (!this.isVisible() || this.loading || !this.retryCheckout.enabled || !blocked?.commitId) {
			return;
		}
		const epoch = this.ownerEpoch;
		this.retryCheckout.enabled = false;
		try {
			await this.chat.commitTurnChange(blocked.sessionId, blocked.threadId, blocked.commitId);
		} finally {
			if (!this.isDisposed && this.isVisible() && epoch === this.ownerEpoch) {
				this.retryCheckout.enabled = !this.loading && !!this.blockedCheckout?.commitId;
			}
		}
	}

	private renderRows(): void {
		const repositoryId = this.repositoryId;
		this.renderedRepositoryId = repositoryId;
		this.repositoryPicker.value = repositoryId ?? '';
		for (const option of this.changesetPicker.options) {
			if (option.dataset.repositoryId) option.hidden = !!repositoryId && option.dataset.repositoryId !== repositoryId;
		}
		this.changesetPicker.value = this.changesetId ?? '';
		if (this.changesetPicker.selectedOptions[0]?.hidden && this.changesetId) {
			this.changesetId = undefined;
			return;
		}
		const rows = this.visibleRows();
		this.files.setFiles(rows.map(row => ({
			...row, path: row.file.path, resource: row.modifiedUri,
			label: row.file.previousPath ? `${row.file.previousPath} → ${row.file.path}` : undefined,
		})), this.viewMode);
		for (const row of this.tree.getVisibleElements()) {
			if (row.type === 'folder') { this.tree.expandRecursive(row.id); }
		}
		const resource = this.detailsResource;
		const state = resource && this.viewState.getDetailsViewState(resource, this.viewMode);
		if (state) {
			for (const [id, expanded] of Object.entries(state.expanded)) {
				if (!expanded && this.tree.isCollapsed(id) !== undefined) { this.tree.collapse(id); }
			}
			this.tree.setSelection(state.selection);
			if (state.focus[0]) { this.tree.setFocus(state.focus[0]); }
			this.tree.scrollTop = state.scrollTop;
		} else {
			this.tree.setSelection([]);
			this.tree.scrollTop = 0;
		}
		this.review.enabled = !this.loading && rows.length > 0;
		this.updatePreviewSelection();
		this.statistics.set(!this.changesetId && !repositoryId ? this.threadSummary?.statistics : rows.length || repositoryId ? {
			files: rows.length, additions: rows.reduce((sum, row) => sum + row.file.additions, 0),
			deletions: rows.reduce((sum, row) => sum + row.file.deletions, 0),
		} : undefined);
		if (!this.loading) {
			const message = rows.length ? localize('sessions.changes.count', '{0} changed files', rows.length)
				: repositoryId ? localize('sessions.changes.repositoryEmpty', 'No changes in this repository.')
					: localize('sessions.changes.empty', 'No changes in this session.');
			const blocked = this.blockedCheckout;
			const unavailable = this.turns.some(turn => (!repositoryId || turn.repositoryId === repositoryId) && turn.commitState === 'recoveryUnavailable');
			if (!blocked && this.retryCheckout.element === this.contentElement.ownerDocument.activeElement) {
				this.focus();
			}
			this.retryCheckout.hidden = !blocked?.commitId;
			this.retryCheckout.enabled = !!blocked?.commitId;
			this.statusDomNode.textContent = [
				message,
				blocked && checkoutBlockedMessage(blocked),
				unavailable && localize({ bundle: 'ash.sessions', key: 'sessions.changes.checkoutUnavailable' }, 'The commit was published, but Ash cannot finish updating the working tree because its recovery log is missing. Check the repository in Git.'),
				...(!this.changesetId ? this.threadSummary?.warnings ?? [] : []),
			].filter(Boolean).join('\n');
		}
	}

	private async refresh(scope: 'conversation' | 'selectedTurn' = 'conversation'): Promise<void> {
		if (!this.isVisible() || this.isDisposed) { return; }
		if (scope === 'conversation' && !this.loading) { this.saveTreeState(); }
		const request = ++this.request;
		this.worktreeLabelRequest.clear();
		this.statusDomNode.hidden = false;
		this.loadingProgress.clear();
		this.loading = true;
		this.updatePreviewSelection();
		this.review.enabled = false;
		this.preview.enabled = false;
		this.retry.hidden = true;
		this.retryCheckout.enabled = false;
		this.tree.domNode.setAttribute('aria-busy', 'true');
		const selection = this.sessions.activeSelection;
		const resource = selection && SessionChangesEditorInput.resourceForSelection(selection);
		const owner = selection?.kind === 'session' ? resource?.toString() : undefined;
		const ownerChanged = owner !== this.owner;
		if (ownerChanged) {
			this.ownerEpoch++;
			this.commitPreview.clear();
		}
		this.owner = owner;
		this.stateResource = resource;
		if (ownerChanged || !owner) {
			this.repositoryPicker.hidden = true;
			this.repositoryPicker.replaceChildren();
			this.changesetPicker.replaceChildren();
			this.turns = [];
			this.turnRows = [];
			this.threadRows = [];
			this.threadSummary = undefined;
			this.retryCheckout.hidden = true;
			this.files.setFiles([], this.viewMode);
			this.review.enabled = false;
			this.preview.enabled = false;
			this.statistics.set(owner && !this.changesetId && !this.repositoryId ? this.statsCache.get(owner) : undefined, undefined);
		}
		if (selection?.kind !== 'session' || !owner) {
			this.loading = false;
			this.changesetPicker.disabled = false;
			this.tree.domNode.removeAttribute('aria-busy');
			this.statusDomNode.textContent = '';
			this.statusDomNode.hidden = true;
			return;
		}
		this.statusDomNode.textContent = localize('sessions.changes.loading', 'Loading changes…');
		this.statusDomNode.hidden = false;
		let needsCatalogue = scope === 'conversation' || !this.threadSummary;
		this.changesetPicker.disabled = needsCatalogue;
		const progress = this.getProgressIndicator().show(true, 150);
		this.loadingProgress.value = toDisposable(() => progress.done());
		let requestedTurn: string | undefined;
		try {
			const active = selection.active;
			if (needsCatalogue) {
				const [summaries, summary] = await Promise.all([
					this.chat.listTurnChanges(active.session.sessionId, active.threadId),
					this.chat.readThreadChanges(active.session.sessionId, active.threadId),
				]);
				if (this.isDisposed || request !== this.request) { return; }
				this.setCatalogue(active, owner, summaries, summary);
				needsCatalogue = false;
			}
			const selectedTurn = this.changesetId;
			this.turnRows = [];
			const index = selectedTurn ? this.turns.findIndex(turn => turn.changeSetId === selectedTurn) : -1;
			if (selectedTurn && index !== -1) {
				requestedTurn = selectedTurn;
				this.changesetPicker.value = selectedTurn;
				const details = await this.chat.readTurnChange(active.session.sessionId, active.threadId, selectedTurn);
				if (this.isDisposed || request !== this.request) { return; }
				// A shared view preference can change while the detail request is pending.
				if (this.changesetId !== selectedTurn) { return this.refresh('selectedTurn'); }
				this.turnRows = details.files.map(file => ({
					type: 'file', id: `${details.summary.changeSetId}:${file.path}`,
					...createSessionFileChange(details.summary, file), turnNumber: index + 1,
				}));
			} else if (selectedTurn !== undefined) {
				// Only an authoritative successful catalogue can clear a missing preference.
				this.changesetId = undefined;
			}
			this.loading = false;
			this.changesetPicker.value = this.changesetId ?? '';
			this.renderRows();
			if (this.threadSummary?.repositories.length === 1 && this.threadRows[0] && !this.threadRows[0].repositoryLabel) {
				void this.updateWorktreeLabel(active, request).catch(error => {
					if (request === this.request) this.reportOperationError(error, this.ownerEpoch);
				});
			}
		} catch (error) {
			if (this.isDisposed || request !== this.request) { return; }
			if (requestedTurn && this.changesetId !== requestedTurn) { return this.refresh('selectedTurn'); }
			this.turnRows = [];
			if (needsCatalogue) {
				this.turns = [];
				this.threadRows = [];
				this.threadSummary = undefined;
			}
			this.files.setFiles([], this.viewMode);
			this.statistics.set(owner && !this.changesetId && !this.repositoryId ? this.statsCache.get(owner) : undefined, undefined);
			this.retry.hidden = false;
			this.retryCheckout.hidden = true;
			this.statusDomNode.textContent = localize('sessions.changes.error', 'Could not load changes: {0}', error instanceof Error ? error.message : String(error));
		} finally {
			if (!this.isDisposed && request === this.request) {
				this.loadingProgress.clear();
				this.loading = false;
				this.statusDomNode.hidden = false;
				this.changesetPicker.disabled = !this.threadSummary;
				this.repositoryPicker.disabled = !this.threadSummary;
				this.updatePreviewSelection();
				this.tree.domNode.removeAttribute('aria-busy');
			}
		}
	}

	private setCatalogue(active: IActiveSessionThread, owner: string, summaries: readonly TurnChangeSetSummary[], summary: ThreadChangesSummary): void {
		this.turns = summaries.filter(turn => turn.captureState !== 'discarded');
		this.threadSummary = summary;
		this.statsCache.set(owner, summary.statistics);
		const { session, threadId } = active;
		this.threadRows = summary.repositories.flatMap((repository, index) => repository.files.map(file => {
			const uri = createThreadChangeFileResource(session.sessionId, threadId, summary.revision, repository.repositoryId, file.path);
			return {
				type: 'file' as const, id: JSON.stringify([repository.repositoryId, file.path]),
				sessionId: session.sessionId, threadId, repositoryId: repository.repositoryId, revision: summary.revision,
				repositoryLabel: summary.repositories.length > 1 ? localize('sessions.changes.repository', 'Repository {0}', index + 1) : undefined,
				uri, originalUri: uri.with({ query: `${uri.query}&side=before` }), modifiedUri: uri.with({ query: `${uri.query}&side=after` }),
				file, insertions: file.additions, deletions: file.deletions, warnings: summary.warnings,
			};
		}));
		const document = this.contentElement.ownerDocument;
		const repositories = [...new Set([...summary.repositories.map(repository => repository.repositoryId), ...this.turns.map(turn => turn.repositoryId)])];
		const repositoryOptions = document.createDocumentFragment();
		const allRepositories = h(document, 'option');
		allRepositories.value = '';
		allRepositories.textContent = localize('sessions.changes.allRepositories', 'All repositories');
		repositoryOptions.append(allRepositories);
		for (const [index, id] of repositories.entries()) {
			const option = h(document, 'option');
			option.value = id;
			option.textContent = localize('sessions.changes.repository', 'Repository {0}', index + 1) + ' · ' + id;
			repositoryOptions.append(option);
		}
		this.repositoryPicker.replaceChildren(repositoryOptions);
		this.repositoryPicker.hidden = repositories.length < 2;
		const resource = this.stateResource;
		if (resource && this.repositoryId && (this.repositoryPicker.hidden || !repositories.includes(this.repositoryId))) this.viewState.setRepositoryId(undefined, resource);
		const options = document.createDocumentFragment();
		const all = h(document, 'option');
		all.value = '';
		all.textContent = localize('sessions.changes.conversationChanges', 'Session Changes');
		options.append(all);
		for (const [index, turn] of this.turns.entries()) {
			const option = h(document, 'option');
			option.value = turn.changeSetId;
			option.dataset.repositoryId = turn.repositoryId;
			option.textContent = localize('sessions.changes.turn', 'Turn {0}', index + 1);
			options.append(option);
		}
		this.changesetPicker.replaceChildren(options, this.workingTree);
	}

	private async updateWorktreeLabel(active: IActiveSessionThread, request: number): Promise<void> {
		using cancellation = new CancellationTokenSource();
		const lifetime = this.worktreeLabelRequest.value = toDisposable(() => cancellation.cancel());
		try {
			const label = await this.folderLabels.readWorktreeLabel(active, cancellation.token);
			if (!label || cancellation.token.isCancellationRequested || request !== this.request) return;
			this.threadRows = this.threadRows.map(row => ({ ...row, repositoryLabel: label }));
			if (!this.changesetId) {
				this.saveTreeState();
				this.renderRows();
			}
		} finally {
			if (this.worktreeLabelRequest.value === lifetime) this.worktreeLabelRequest.clear();
		}
	}

	private async openReview(): Promise<void> {
		const selection = this.sessions.activeSelection;
		if (!this.isVisible() || selection?.kind !== 'session') { return; }
		await this.changesService.openChangesEditor(new SessionChangesEditorInput(selection).sessionResource, {
			changesetSelection: { kind: 'id', id: this.changesetId, ...(this.repositoryId && { repositoryId: this.repositoryId }) },
		});
	}

	private async previewSelection(): Promise<void> {
		const selection = this.sessions.activeSelection;
		if (!this.isVisible() || selection?.kind !== 'session') { return; }
		const selected = this.tree.selection.filter(row => row.type === 'file' && 'summary' in row);
		if (!selected.length) return;
		const cancellation = new CancellationTokenSource();
		const request = toDisposable(() => cancellation.dispose(true));
		this.commitPreview.value = request;
		try {
			await this.changesService.previewSelectedFiles(new SessionChangesEditorInput(selection).sessionResource, cancellation.token, selected);
		} catch (error) {
			if (!cancellation.token.isCancellationRequested) throw error;
		} finally {
			if (this.commitPreview.value === request) this.commitPreview.clear();
		}
	}

	private async openFile(row: IChangesFileItem, options: IEditorOptions, sideBySide: boolean): Promise<void> {
		if (!this.isVisible() || this.loading) { return; }
		const ownerEpoch = this.ownerEpoch;
		const resource = row.uri;
		const contents = 'summary' in row
			? await this.chat.readTurnChangeFile(row.summary.sessionId, row.summary.threadId, row.summary.changeSetId, row.file.path)
			: await this.chat.readThreadChangeFile(row.sessionId, row.threadId, row.revision, row.repositoryId, row.file.path);
		// A refresh can replace a capture without changing the selected conversation.
		if (this.isDisposed || ownerEpoch !== this.ownerEpoch || this.loading || !this.visibleRows().some(row => matchesSessionFileChange(row, resource))) { return; }
		if (contents.truncated && !contents.binary) { throw new Error(localize('sessions.changes.truncated', 'This change is too large to compare in full.')); }
		const current = 'summary' in row
			? await this.chat.readTurnChange(row.summary.sessionId, row.summary.threadId, row.summary.changeSetId)
			: await this.chat.readThreadChanges(row.sessionId, row.threadId);
		if (this.isDisposed || ownerEpoch !== this.ownerEpoch || this.loading || !this.visibleRows().some(row => matchesSessionFileChange(row, resource))) { return; }
		if ('summary' in row ? !('summary' in current) || current.summary.revision !== row.summary.revision || current.summary.captureState === 'discarded' : !('revision' in current) || current.revision !== row.revision) {
			throw new Error(localize('sessions.changes.captureChanged', 'This Turn capture changed while loading. Reopen its changes to review the latest revision.'));
		}
		const before = resource.with({ query: `${resource.query}&side=before` });
		const after = resource.with({ query: `${resource.query}&side=after` });
		if (contents.binary) {
			await this.editors.openEditor(createMultiDiffEditorInput(resource.with({ scheme: 'ash-multi-diff' }), [{
				label: row.file.path, binary: true,
				original: { resource: before, readOnly: true },
				modified: { resource: after, readOnly: true },
			}], row.file.path), options, sideBySide ? 'sideGroup' : 'activeGroup');
			return;
		}
		await this.editors.openEditor(createDiffEditorInput(
			{ resource: before, initialText: contents.before ?? '', readOnly: true },
			{ resource: after, initialText: contents.after ?? '', readOnly: true },
			row.file.path,
		), options, sideBySide ? 'sideGroup' : 'activeGroup');
	}
}

function repositoryOf(row: IChangesFileItem): string {
	return 'summary' in row ? row.summary.repositoryId : row.repositoryId;
}

function fileState(row: IChangesFileItem): string {
	if (!('summary' in row)) { return ''; }
	const summary = row.summary;
	if (summary.committedPaths.includes(row.file.path)) { return localize('sessions.changes.fileCommitted', 'Committed'); }
	if (summary.captureState !== 'sealed') { return localize('sessions.changes.fileUnsealed', 'Not sealed'); }
	switch (summary.commitState) {
		case 'queued': return localize('sessions.changes.fileQueued', 'Queued');
		case 'committing': return localize('sessions.changes.fileCommitting', 'Committing');
		case 'recovering': return localize({ bundle: 'ash.sessions', key: 'sessions.changes.fileCheckoutBlocked' }, 'Checkout needs attention');
		case 'recoveryUnavailable': return summary.conflictPaths.includes(row.file.path)
			? localize({ bundle: 'ash.sessions', key: 'sessions.changes.fileCheckoutUnavailable' }, 'Published, checkout incomplete')
			: localize('sessions.changes.fileRemaining', 'Not committed');
		case 'conflict': return localize('sessions.changes.fileConflict', 'Conflict — preview again after resolving');
		case 'failed': return localize('sessions.changes.fileFailed', 'Commit failed: {0}', summary.failureMessage ?? '');
		case 'idle': case 'partiallyCommitted': case 'committed': return localize('sessions.changes.fileRemaining', 'Not committed');
	}
}

function checkoutBlockedMessage(summary: TurnChangeSetSummary): string {
	if (summary.conflictPaths.length) {
		return localize({ bundle: 'ash.sessions', key: 'sessions.changes.checkoutBlockedFiles' }, 'The commit was published, but local changes block checkout for {0}. Resolve them before retrying.', summary.conflictPaths.join(', '));
	}
	if (summary.failureMessage) {
		return localize({ bundle: 'ash.sessions', key: 'sessions.changes.checkoutBlockedError' }, 'The commit was published, but checkout failed: {0}', summary.failureMessage);
	}
	return localize({ bundle: 'ash.sessions', key: 'sessions.changes.checkoutBlockedRef' }, 'The commit was published, but its branch or checkout changed. Check the branch in Git before retrying checkout.');
}
