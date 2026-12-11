import {
	defaultButtonStyles,
	defaultInputBoxStyles,
	defaultListStyles,
	defaultSelectBoxStyles,
} from '../../../../platform/theme/browser/defaultStyles.js';
import { addDisposableListener, getWindow, h, type IDimension } from '../../../../base/browser/dom.js';
import { observeResize } from '../../../../base/browser/observer.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputbox.js';
import { List } from '../../../../base/browser/ui/list/listWidget.js';
import { ScrollableElement } from '../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { SelectBox } from '../../../../base/browser/ui/selectbox/selectbox.js';
import { Separator, SubmenuAction } from '../../../../base/common/actions.js';
import { equals } from '../../../../base/common/arrays.js';
import { Disposable, DisposableMap, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { localize } from '../../../../nls.js';
import { AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import type { SymphonyBoardStage, SymphonyConversation, SymphonyControl, SymphonyStatus, SymphonyWorkflow } from '../../../../platform/symphony/common/symphonyService.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { ViewPane, type IViewPaneOptions } from '../../../../workbench/browser/parts/views/viewPane.js';
import type { IResourceEditorInput } from '../../../../workbench/common/editor.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { getPullRequestLabel, type IResolvedSessionPullRequest } from '../../../../workbench/contrib/sessions/browser/github/pullRequestIconStatus.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { selectionFromWorkspace } from '../../../../workbench/services/sessions/common/workspaceSelection.js';
import { SymphonyDialogs } from './symphonyDialogs.js';
import { ISymphonyService } from './symphonyService.js';
import './symphony.css';

interface SymphonyIssueRow {
	readonly id: string;
	readonly title: string;
	readonly summary: string;
}

export class SymphonyTasksView extends ViewPane {
	private readonly loadingProgress = this._register(new MutableDisposable());
	private readonly manage: Button;

	constructor(parent: HTMLElement, options: IViewPaneOptions,
		@ISymphonyService symphony: ISymphonyService,
		@IConfigurationService configuration: IConfigurationService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IFileDialogService files: IFileDialogService,
		@IContextMenuService menus: IContextMenuService,
		@ILayoutService layout: ILayoutService,
		@IClipboardService clipboard: IClipboardService,
	) {
		super(parent, options);
		const container = this.contentElement;
		container.classList.add('ash-symphony-tasks');
		this._register(contextKeys.createScoped(container)).createKey('sessionsSymphonyFocused', true);
		const document = container.ownerDocument;
		const dialogs = this._register(new SymphonyDialogs(symphony, files));
		const summary = h(document, 'div', { className: 'ash-symphony-workflow-summary' });
		const name = h(document, 'h2');
		const dispatch = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		const workflowActions = h(document, 'div', { className: 'ash-symphony-actions' });
		summary.append(name, dispatch);
		container.append(summary, workflowActions);
		this.manage = this._register(new Button(workflowActions, {
			...defaultButtonStyles, label: localize('symphony.manageWorkflows', 'Manage workflows'), presentation: 'secondary', icon: Lxicon.chevronDown,
			onClick: () => {
				const state = symphony.state.get();
				const workflow = state.workflows.find(workflow => workflow.id === state.workflowId);
				const switching = state.workflows.length ? [{
					id: 'symphony.useBuiltin', label: builtinWorkflowName(), tooltip: '', enabled: true, checked: !workflow, run: () => symphony.selectWorkflow(undefined),
				}, ...state.workflows.map(candidate => ({
					id: candidate.id, label: candidate.builtin ? workflowName(candidate) : candidate.path,
					tooltip: candidate.path, enabled: true, checked: candidate.id === state.workflowId, run: () => symphony.selectWorkflow(candidate.id),
				}))] : [];
				const stateActions = workflow ? [{
					id: 'symphony.toggleDispatch',
					label: workflow.enabled ? localize('symphony.disableWorkflow', 'Pause dispatch') : localize('symphony.enableWorkflow', 'Resume dispatch'),
					tooltip: '', enabled: true,
					run: () => symphony.enable(workflow.id, !workflow.enabled),
				}] : [];
				const copy = workflow ? [{
					id: 'symphony.copyWorkflowPath', label: localize('symphony.copyWorkflowPath', 'Copy workflow path'), tooltip: '', enabled: true,
					run: () => clipboard.writeText(workflow.path),
				}] : [];
				menus.showContextMenu({
					getAnchor: () => this.manage.element,
					getActions: () => Separator.join(switching.length > 2 ? [new SubmenuAction('symphony.switchWorkflow', localize('symphony.switchWorkflow', 'Switch workflow'), switching)] : switching, stateActions, copy, [{
						id: 'symphony.importWorkflow',
						label: localize('symphony.importWorkflowMenu', 'Import workflow...'),
						tooltip: '', enabled: true,
						run: () => dialogs.importWorkflow(layout.getContainer(getWindow(container))),
					}]),
				});
			},
		}));
		this.manage.element.setAttribute('aria-haspopup', 'menu');
		const pull = this._register(new Button(workflowActions, {
			...defaultButtonStyles, label: localize('symphony.pullIssues', 'Pull issues'), presentation: 'secondary',
			onClick: () => { const id = symphony.state.get().workflowId; if (id) void symphony.pull(id); },
		}));
		const issueListLabel = localize('symphony.issueList', 'Issues');
		const listHeader = h(document, 'div', { className: 'ash-symphony-issue-list-header' }, h(document, 'h2', {}, issueListLabel));
		const source = this._register(new SelectBox(listHeader, {
			ariaLabel: localize('symphony.issueSource', 'Issue source'), presentation: 'field', options: [
				{ value: 'all', label: localize('symphony.allSources', 'All sources') },
				{ value: 'local', label: localize('symphony.localSource', 'Local') },
				{ value: 'github', label: 'GitHub' },
			],
		}, defaultSelectBoxStyles));
		const selectedSource = observableValue(this, 'all');
		this._register(source.onDidSelect(() => selectedSource.set(source.value ?? 'all')));
		const listHost = h(document, 'div', { className: 'ash-symphony-issue-list' });
		const emptyList = h(document, 'p', { className: 'ash-symphony-muted', attributes: { role: 'status' } });
		container.append(error, listHeader, listHost, emptyList);
		const issues = this._register(new List<SymphonyIssueRow>(listHost, {
			styles: defaultListStyles, ariaLabel: issueListLabel, scrolling: 'managed', keyboardNavigation: true,
			acceptOnClick: true, getId: item => item.id, getHeight: () => 48,
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: item => item.title },
			accessibilityProvider: { getAriaLabel: item => `${item.title} · ${item.summary}` },
			renderItem: item => h(document, 'div', { className: 'ash-symphony-issue-row' },
				h(document, 'span', { className: 'ash-symphony-issue-row-title' }, item.title),
				h(document, 'span', { className: 'ash-symphony-muted' }, item.summary)),
		}));
		this._register(observeResize(listHost, () => issues.layout(listHost.clientHeight)));
		this._register(issues.onDidAccept(({ item }) => symphony.revealIssue(item.id)));
		this._register(addDisposableListener(container, 'focusin', event => {
			if (!container.contains(event.relatedTarget as Node) && configuration.getValue<boolean>(AccessibilityVerbositySettingId.Symphony)) status(localize('symphony.helpHint', 'Press Alt+F1 for Symphony keyboard help.'));
		}));
		this._register(autorun(reader => {
			const state = symphony.state.read(reader);
			const issueSource = selectedSource.read(reader);
			if (state.loading && !this.loadingProgress.value) {
				const progress = this.getProgressIndicator().show(true, 150);
				this.loadingProgress.value = toDisposable(() => progress.done());
			} else if (!state.loading) this.loadingProgress.clear();
			const workflow = state.workflows.find(workflow => workflow.id === state.workflowId);
			const tracker = workflow?.tracker === 'github';
			summary.hidden = !state.loaded;
			updateText(name, workflow ? workflowName(workflow) : builtinWorkflowName());
			name.title = workflow?.path ?? '';
			updateText(dispatch, workflow ? dispatchLabel(workflow) : '');
			dispatch.title = workflow && !workflow.enabled ? localize('symphony.dispatchHint', 'Pausing dispatch keeps current conversations running.') : '';
			dispatch.hidden = !workflow;
			this.manage.enabled = symphony.available && state.loaded && !state.loading;
			pull.hidden = !tracker;
			pull.enabled = symphony.available && !state.loading && !workflow?.pullRequested;
			const pullLabel = workflow?.pullRequested ? localize('symphony.pullingIssues', 'Pulling issues…') : localize('symphony.pullIssues', 'Pull issues');
			if (pull.label !== pullLabel) pull.label = pullLabel;
			error.textContent = workflow?.error ?? '';
			error.hidden = !error.textContent;
			const workflows = new Map(state.workflows.map(workflow => [workflow.id, workflow]));
			const rows: SymphonyIssueRow[] = [];
			for (const item of state.conversations) {
				const workflow = workflows.get(item.workflowId);
				if (issueSource !== 'all' && (item.issueState === undefined ? 'local' : workflow?.tracker) !== issueSource) continue;
				rows.push({ id: item.id, title: item.title, summary: [sourceLabel(item, workflow), item.identifier, stageLabel(item.stage)].filter(Boolean).join(' · ') });
			}
			if (!equals(issues.items, rows, (a, b) => a.id === b.id && a.title === b.title && a.summary === b.summary)) issues.items = rows;
			const selected = rows.findIndex(item => item.id === state.selected);
			issues.setSelection(selected < 0 ? [] : [selected]);
			listHost.hidden = !rows.length;
			updateText(emptyList, issueSource === 'all' ? localize('symphony.noIssues', 'No issues yet') : localize('symphony.noIssuesFromSource', 'No issues from this source'));
			emptyList.hidden = !state.loaded || !!rows.length;
		}));
		const watching = this._register(new MutableDisposable());
		this._register(this.onDidChangeBodyVisibility(visible => { watching.value = visible ? symphony.watch() : undefined; }));
		if (this.isBodyVisible()) { watching.value = symphony.watch(); }
	}
	public override focus(): void { this.manage.focus(); }
}

function dispatchLabel(workflow: SymphonyWorkflow): string {
	if (!workflow.enabled) return localize('symphony.dispatchPaused', 'Dispatch paused');
	if (workflow.tracker === 'local') return localize('symphony.dispatchEnabled', 'Dispatch active');
	return workflow.autoDispatch ? localize('symphony.autoDispatch', 'Automatic dispatch') : localize('symphony.manualDispatch', 'Manual dispatch');
}

function workflowName(workflow: SymphonyWorkflow): string {
	const name = workflow.path.split(/[\\/]/u).filter(Boolean).at(-1) || workflow.path;
	return workflow.builtin ? localize('symphony.localWorkflowFolder', 'Local · {0}', name) : name;
}

function builtinWorkflowName(): string { return localize('symphony.builtinWorkflow', 'Built-in local workflow'); }

export class SymphonyMonitorEditor extends EditorPane {
	public readonly id = 'sessions.editor.symphony';
	private domNode!: HTMLElement;
	private readonly watching = this._register(new MutableDisposable());
	private readonly pullRequestWatch = this._register(new MutableDisposable());
	private readonly inputActive = observableValue(this, false);
	private readonly visible = observableValue(this, false);
	constructor(@ISymphonyService private readonly symphony: ISymphonyService,
		@IContextKeyService private readonly contextKeys: IContextKeyService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ISessionsService private readonly sessions: ISessionsService,
		@ISessionsManagementService private readonly sessionCatalog: ISessionsManagementService,
		@IGitHubService private readonly github: IGitHubService,
		@IEditorService private readonly editors: IEditorService,
		@IOpenerService private readonly opener: IOpenerService,
		@IQuickInputService private readonly quickInput: IQuickInputService,
		@INotificationService private readonly notifications: INotificationService,
		@IFileDialogService private readonly files: IFileDialogService,
		@ILayoutService private readonly layoutService: ILayoutService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IThemeService theme: IThemeService, @IStorageService storage: IStorageService,
	) { super('sessions.editor.symphony', theme, storage); }
	public override create(parent: HTMLElement): void {
		const document = parent.ownerDocument;
		this.domNode = h(document, 'section', { className: 'ash-symphony-monitor', attributes: { 'aria-label': 'Symphony' }, properties: { tabIndex: 0 } });
		parent.append(this.domNode); super.create(this.domNode);
		this._register(this.contextKeys.createScoped(this.domNode)).createKey('sessionsSymphonyFocused', true);
		this._register(addDisposableListener(this.domNode, 'focusin', event => {
			if (!this.domNode.contains(event.relatedTarget as Node) && this.configuration.getValue<boolean>(AccessibilityVerbositySettingId.Symphony)) {
				status(localize('symphony.helpHint', 'Press Alt+F1 for Symphony keyboard help.'));
			}
		}));
		const toolbar = h(document, 'div', { className: 'ash-symphony-board-toolbar' }, h(document, 'h1', {}, localize('symphony.title', 'Symphony')));
		this.domNode.append(toolbar);
		const toolbarActions = h(document, 'div', { className: 'ash-symphony-board-actions' });
		toolbar.append(toolbarActions);
		const filter = this._register(new InputBox(toolbarActions, {
			inputBoxStyles: defaultInputBoxStyles, placeholder: localize('symphony.filterIssues', 'Filter issues'),
			ariaLabel: localize('symphony.filterIssues', 'Filter issues'), type: 'search', presentation: 'search', leadingIcon: Lxicon.search,
		}));
		const query = observableValue(this, '');
		this._register(filter.onDidChange(value => query.set(value.trim().toLocaleLowerCase())));
		const board = this._register(new SymphonyBoard(this.domNode, id => this.symphony.select(id)));
		this._register(this.symphony.onDidRevealIssue(id => {
			if (!this.visible.get()) return;
			const state = this.symphony.state.get();
			const item = state.conversations.find(item => item.id === id);
			const workflow = state.workflows.find(workflow => workflow.id === item?.workflowId);
			if (item && !matchesIssue(item, workflow, query.get())) filter.value = '';
			board.revealCard(id);
		}));
		const dialogs = this._register(new SymphonyDialogs(this.symphony, this.files));
		const host = () => this.layoutService.getContainer(getWindow(this.domNode));
		const createIssue = async (): Promise<void> => {
			const state = this.symphony.state.get();
			const workflow = state.workflows.find(workflow => workflow.id === state.workflowId);
			const project = selectionFromWorkspace(this.workspace.getWorkspace());
			const draft = { workflowId: workflow?.id, workflowLabel: workflow ? workflowName(workflow) : builtinWorkflowName(), defaultDirectory: project.type === 'local' ? project.root : '' };
			if (await dialogs.newIssue(host(), draft) && this.visible.get()) {
				filter.value = '';
				board.focusCard(this.symphony.state.get().selected);
			}
		};
		const newIssueLabel = localize('symphony.newIssue', 'New issue');
		const newIssue = this._register(new Button(toolbarActions, { ...defaultButtonStyles, label: newIssueLabel, presentation: 'primary', icon: Lxicon.add, onClick: createIssue }));
		const empty = h(document, 'section', { className: 'ash-symphony-empty', attributes: { 'aria-label': localize('symphony.boardStatus', 'Board status') } });
		const emptyHeading = h(document, 'h2', { attributes: { 'aria-live': 'polite' } });
		empty.append(emptyHeading);
		const emptyActions = h(document, 'div', { className: 'ash-symphony-actions' });
		empty.append(emptyActions);
		const emptyCreate = this._register(new Button(emptyActions, { ...defaultButtonStyles, label: newIssueLabel, presentation: 'primary', onClick: createIssue }));
		const importWorkflow = this._register(new Button(emptyActions, {
			...defaultButtonStyles, label: localize('symphony.importWorkflow', 'Import workflow'), presentation: 'secondary',
			onClick: async () => { if (await dialogs.importWorkflow(host()) && this.visible.get()) (newIssue.hidden ? emptyCreate : newIssue).focus(); },
		}));
		const clear = this._register(new Button(emptyActions, {
			...defaultButtonStyles, label: localize('symphony.clearFilter', 'Clear filter'), presentation: 'secondary',
			onClick: () => { filter.value = ''; filter.focus(); },
		}));
		const details = h(document, 'section', { className: 'ash-symphony-details', attributes: { 'aria-label': localize('symphony.issueDetails', 'Issue details') } });
		const error = h(document, 'p', { className: 'ash-symphony-error', attributes: { role: 'status' } });
		this.domNode.append(error, empty, details);
		const heading = h(document, 'h2');
		const metadata = h(document, 'p', { className: 'ash-symphony-muted' });
		metadata.title = localize('symphony.cumulative', 'Totals include every run, resume and retry in this conversation. Runtime excludes paused time.');
		const actions = h(document, 'div', { className: 'ash-symphony-actions' });
		details.append(heading, metadata, actions);
		const control = (value: SymphonyControl): void => {
			const id = this.symphony.state.get().selected;
			if (id) void this.symphony.control(id, value);
		};
		const pause = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: localize('symphony.pause', 'Pause'),
			presentation: 'secondary',
			onClick: () => control('pause'),
		}));
		const resume = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: localize('symphony.resume', 'Resume'),
			presentation: 'secondary',
			onClick: () => control('run'),
		}));
		const complete = this._register(new Button(actions, {
			...defaultButtonStyles,
			label: localize('symphony.complete', 'Complete'),
			presentation: 'secondary',
			onClick: () => control('complete'),
		}));
		const openConversation = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.openConversation', 'Open conversation'), presentation: 'secondary',
			onClick: () => {
				const item = this.selectedTask();
				if (item?.sessionId && item.threadId) void this.sessions.openSession(item.sessionId, item.threadId, { reveal: 'code' }).catch(error => this.reportError(error));
			},
		}));
		const openIssue = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.openIssue', 'Open issue'), presentation: 'secondary',
			onClick: () => {
				const url = this.selectedTask()?.issueUrl;
				if (url) void this.opener.open(url, { openExternal: true }).catch(error => this.reportError(error));
			},
		}));
		const attach = this._register(new Button(actions, {
			...defaultButtonStyles, label: localize('symphony.attachPullRequest', 'Link pull request'), presentation: 'secondary',
			onClick: () => { void this.attachPullRequest().catch(error => this.reportError(error)); },
		}));
		const blocked = h(document, 'p', { attributes: { role: 'status' } });
		const description = h(document, 'p', { className: 'ash-symphony-description' });
		const pullRequests = h(document, 'ul', { className: 'ash-symphony-pull-requests', attributes: { 'aria-label': localize('symphony.pullRequests', 'Pull requests') } });
		const messages = h(document, 'div', { className: 'ash-symphony-messages', attributes: { role: 'region', 'aria-label': localize('symphony.messages', 'Messages') }, properties: { tabIndex: 0 } });
		details.append(blocked);
		const scrollable = this._register(new ScrollableElement(details, { horizontal: 'hidden', vertical: 'auto' }));
		scrollable.contentElement.append(description, pullRequests, messages);
		const reviewButtons = this._register(new DisposableMap<string, Button>());
		const reviewRows = new Map<string, HTMLLIElement>();
		const githubRevision = observableValue(this, 0);
		this._register(this.github.onDidChange(() => githubRevision.set(githubRevision.get() + 1)));
		const catalogRevision = observableValue(this, 0);
		this._register(this.sessionCatalog.onDidChange(() => catalogRevision.set(catalogRevision.get() + 1)));
		const requestsFor = (item: SymphonyConversation): readonly IResolvedSessionPullRequest[] => item.sessionId ? this.github.getSessionPullRequests(item.sessionId) : [];
		let watchedSessions = '';
		this._register(autorun(reader => {
			const state = this.symphony.state.read(reader);
			const visibleCards = board.visibleCards.read(reader);
			catalogRevision.read(reader);
			const active = this.inputActive.read(reader) && this.visible.read(reader);
			const catalog = active ? new Set(this.sessionCatalog.sessions.map(session => session.sessionId)) : new Set<string>();
			// A new job can report its Session before the window's catalog sees it.
			const ids = [...new Set(state.conversations.flatMap(item =>
				item.sessionId && catalog.has(item.sessionId) && (item.id === state.selected || visibleCards.has(item.id)) ? [item.sessionId] : []))];
			const key = JSON.stringify(ids);
			if (watchedSessions !== key) {
				watchedSessions = key;
				this.pullRequestWatch.value = ids.length ? this.github.watchSessionPullRequests(ids) : undefined;
			}
		}));
		let previousMessages = '';
		let previousRequests = '';
		this._register(autorun(reader => {
			const state = this.symphony.state.read(reader);
			const filterText = query.read(reader);
			githubRevision.read(reader);
			const workflows = new Map(state.workflows.map(workflow => [workflow.id, workflow]));
			const filtered = state.conversations.filter(item => matchesIssue(item, workflows.get(item.workflowId), filterText));
			const hasIssues = state.conversations.length > 0;
			const canCreate = this.symphony.available && state.loaded;
			const noMatches = hasIssues && !filtered.length;
			board.update(filtered, state.selected, workflows, requestsFor);
			board.setVisible(filtered.length > 0);
			filter.element.hidden = !hasIssues;
			newIssue.hidden = !canCreate || !hasIssues;
			newIssue.enabled = emptyCreate.enabled = canCreate && !state.loading;
			empty.hidden = !!filtered.length;
			updateText(emptyHeading, noMatches ? localize('symphony.noMatchingIssues', 'No matching issues.')
				: state.loaded ? localize('symphony.noIssues', 'No issues yet')
					: this.symphony.available && !state.error ? localize('symphony.loadingBoard', 'Loading issues…') : '');
			importWorkflow.hidden = !canCreate || hasIssues || state.workflowId !== undefined;
			importWorkflow.enabled = !state.loading;
			emptyCreate.hidden = !canCreate || hasIssues;
			clear.hidden = !noMatches;
			const item = filtered.find(item => item.id === state.selected);
			details.hidden = !item;
			heading.textContent = item?.title ?? '';
			metadata.textContent = item ? [item.identifier, item.issueState, metrics(item, boardStatus(item)), ...item.labels].filter(Boolean).join(' · ') : '';
			description.textContent = state.description;
			description.hidden = !state.description;
			pause.hidden = !item || ['paused', 'completed', 'stopping'].includes(item.status);
			const fromTracker = item?.issueState !== undefined;
			resume.hidden = !item || !['paused', 'completed'].includes(item.status) || (fromTracker && ['inReview', 'done'].includes(item.stage));
			resume.label = item?.stage === 'todo' ? localize('symphony.dispatchIssue', 'Dispatch issue') : localize('symphony.resume', 'Resume');
			complete.hidden = !item || item.stage === 'done' || (fromTracker && (item.status === 'completed' || (item.stage === 'todo' && item.status === 'paused')));
			complete.label = fromTracker ? localize('symphony.stopExecution', 'Stop execution') : localize('symphony.complete', 'Complete');
			openConversation.hidden = !item?.threadId || !item.sessionId;
			openIssue.hidden = !item?.issueUrl;
			attach.hidden = !item?.sessionId;
			pause.enabled = resume.enabled = complete.enabled = !state.loading;
			error.textContent = state.error ?? item?.error ?? '';
			error.hidden = !error.textContent;
			blocked.textContent = item?.status === 'blocked' ? localize('symphony.blockedHint', 'This conversation is waiting for approval or input. Respond in its Chat to continue.') : '';
			blocked.hidden = !blocked.textContent;
			const requests = item ? requestsFor(item) : [];
			const requestKey = JSON.stringify([item?.id, requests.map(request => [request.uri.toString(), getPullRequestLabel(request)])]);
			if (requestKey !== previousRequests) {
				previousRequests = requestKey;
				const currentKeys = new Set(requests.map(request => request.uri.toString()));
				for (const [key, row] of reviewRows) {
					if (currentKeys.has(key)) continue;
					reviewButtons.deleteAndDispose(key);
					reviewRows.delete(key);
					row.remove();
				}
				for (const request of requests) {
					const key = request.uri.toString();
					const label = getPullRequestLabel(request);
					const existing = reviewButtons.get(key);
					if (existing) {
						if (existing.label !== label) { existing.label = label; existing.setTitle(label); }
						continue;
					}
					const row = h(document, 'li');
					const button = new Button(row, {
						...defaultButtonStyles, label, title: label, presentation: 'secondary',
						onClick: () => {
							const resource = request.uri.with({ scheme: 'ash-github', query: '', fragment: '' });
							void this.editors.openEditor({ resource, label: button.label, readOnly: true, showBreadcrumbs: false }).catch(error => this.reportError(error));
						},
					});
					reviewButtons.set(key, button);
					reviewRows.set(key, row);
					pullRequests.append(row);
				}
			}
			pullRequests.hidden = !requests.length;
			const serialized = JSON.stringify([state.selected, state.messages]);
			if (serialized !== previousMessages) {
				const follow = scrollable.scrollableElement.scrollHeight - scrollable.scrollableElement.scrollTop - scrollable.scrollableElement.clientHeight < 48;
				messages.replaceChildren(...state.messages.map(message => {
					const article = h(document, 'article', { className: 'ash-symphony-message' });
					article.append(h(document, 'h2', {}, message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant')), h(document, 'p', {}, message.text));
					return article;
				}));
				previousMessages = serialized;
				if (follow) { scrollable.scrollableElement.scrollTop = scrollable.scrollableElement.scrollHeight; }
			}
			scrollable.layout();
		}));
	}
	private selectedTask(): SymphonyConversation | undefined {
		const state = this.symphony.state.get();
		return state.conversations.find(item => item.id === state.selected);
	}
	private async attachPullRequest(): Promise<void> {
		const sessionId = this.selectedTask()?.sessionId;
		if (!sessionId) return;
		const url = await this.quickInput.input({
			title: localize('symphony.attachPullRequest', 'Link pull request'), placeHolder: 'https://github.com/owner/repo/pull/123',
		});
		if (url && !this.isDisposed && this.inputActive.get() && this.selectedTask()?.sessionId === sessionId) {
			await this.github.attachPullRequest(sessionId, url.trim());
		}
	}
	private reportError(error: unknown): void {
		if (!this.isDisposed && !isCancellationError(error)) this.notifications.error(error instanceof Error ? error : String(error));
	}
	public override async setInput(_input: IResourceEditorInput, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		this.inputActive.set(true);
		this.updateWatching();
	}
	public override clearInput(): void { this.inputActive.set(false); this.watching.clear(); }
	public override setVisible(visible: boolean): void {
		super.setVisible(visible);
		this.visible.set(visible);
		this.updateWatching();
	}
	private updateWatching(): void {
		if (this.inputActive.get() && this.visible.get()) this.watching.value ??= this.symphony.watch();
		else this.watching.clear();
	}
	public override layout(_dimension: IDimension): void { }
	public override focus(): void { this.domNode.focus(); }
	public override getControl(): HTMLElement { return this.domNode; }
}

const boardStages: readonly SymphonyBoardStage[] = ['todo', 'inProgress', 'attention', 'inReview', 'done'];

function stageLabel(stage: SymphonyBoardStage): string {
	switch (stage) {
		case 'todo': return localize('symphony.board.todo', 'To do');
		case 'inProgress': return localize('symphony.board.inProgress', 'In progress');
		case 'attention': return localize('symphony.board.attention', 'Needs attention');
		case 'inReview': return localize('symphony.board.inReview', 'In review');
		case 'done': return localize('symphony.board.done', 'Done');
	}
}

function sourceLabel(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined): string {
	if (item.issueState === undefined) return localize('symphony.localIssue', 'Local issue');
	return workflow?.tracker === 'github' ? 'GitHub' : '';
}

function matchesIssue(item: SymphonyConversation, workflow: SymphonyWorkflow | undefined, filter: string): boolean {
	return !filter || [item.title, item.identifier, item.issueState, sourceLabel(item, workflow), workflow?.path, ...item.labels]
		.some(value => value?.toLocaleLowerCase().includes(filter));
}

function boardStatus(item: SymphonyConversation): string {
	if (item.stage === 'todo' && item.status === 'paused') return localize('symphony.backlog', 'Backlog');
	if (item.stage === 'attention' && item.status === 'completed') return localize('symphony.stopped', 'Stopped');
	if (item.stage === 'inReview' && item.status === 'completed') return localize('symphony.runFinished', 'Run finished');
	return statusLabel(item.status);
}

class SymphonyBoard extends Disposable {
	private readonly element: HTMLElement;
	private readonly columns = new Map<SymphonyBoardStage, { list: HTMLUListElement; count: HTMLElement; }>();
	private readonly cards = new Map<string, {
		row: HTMLLIElement; button: HTMLButtonElement; reference: HTMLElement; title: HTMLElement; status: HTMLElement; pullRequest: HTMLElement;
	}>();
	private readonly intersection: IntersectionObserver | undefined;
	private readonly visible = observableValue<ReadonlySet<string>>(this, new Set());
	readonly visibleCards = this.visible;

	constructor(parent: HTMLElement, select: (id: string) => void) {
		super();
		const document = parent.ownerDocument;
		const board = this.element = h(document, 'div', {
			className: 'ash-symphony-board', attributes: { role: 'region', 'aria-label': localize('symphony.issueBoard', 'Issue board') },
			properties: { tabIndex: 0 },
		});
		parent.append(board);
		for (const stage of boardStages) {
			const label = stageLabel(stage);
			const count = h(document, 'span', { className: 'ash-symphony-muted' });
			const heading = h(document, 'h2', { className: 'ash-symphony-column-heading' }, label, count);
			const list = h(document, 'ul', { className: 'ash-symphony-column-list', attributes: { 'aria-label': label } });
			board.append(h(document, 'section', { className: 'ash-symphony-column', attributes: { 'data-stage': stage } }, heading, list));
			this.columns.set(stage, { list, count });
		}
		const BrowserObserver = getWindow(board).IntersectionObserver;
		if (BrowserObserver) {
			const intersection = this.intersection = new BrowserObserver(entries => {
				const visible = new Set(this.visible.get());
				let changed = false;
				for (const entry of entries) {
					const id = (entry.target as HTMLElement).dataset.conversation!;
					if (entry.isIntersecting && this.cards.has(id)) {
						if (!visible.has(id)) { visible.add(id); changed = true; }
					} else if (visible.delete(id)) changed = true;
				}
				if (changed) this.visible.set(visible);
			}, { root: board });
			this._register(toDisposable(() => intersection.disconnect()));
		}
		this._register(addDisposableListener(board, 'click', event => {
			const id = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-symphony-card')?.dataset.conversation;
			if (id) select(id);
		}));
		this._register(addDisposableListener(board, 'keydown', event => {
			const card = (event.target as HTMLElement).closest<HTMLButtonElement>('.ash-symphony-card');
			const column = card?.closest<HTMLElement>('.ash-symphony-column');
			if (!card || !column) return;
			const siblings = [...column.querySelectorAll<HTMLButtonElement>('.ash-symphony-card')];
			const index = siblings.indexOf(card);
			let next: HTMLButtonElement | undefined;
			switch (event.key) {
				case 'ArrowUp': next = siblings[index - 1]; break;
				case 'ArrowDown': next = siblings[index + 1]; break;
				case 'Home': next = siblings[0]; break;
				case 'End': next = siblings.at(-1); break;
				case 'ArrowLeft':
				case 'ArrowRight': {
					let adjacent = event.key === 'ArrowLeft' ? column.previousElementSibling : column.nextElementSibling;
					while (adjacent && !next) {
						next = adjacent.querySelector<HTMLButtonElement>('.ash-symphony-card') ?? undefined;
						adjacent = event.key === 'ArrowLeft' ? adjacent.previousElementSibling : adjacent.nextElementSibling;
					}
					break;
				}
			}
			if (next) { event.preventDefault(); next.focus(); }
		}));
	}

	setVisible(visible: boolean): void { this.element.hidden = !visible; }

	focusCard(id: string | undefined): void { if (id) this.cards.get(id)?.button.focus(); }

	revealCard(id: string): void { this.cards.get(id)?.button.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }

	update(items: readonly SymphonyConversation[], selected: string | undefined, workflows: ReadonlyMap<string, SymphonyWorkflow>, requestsFor: (item: SymphonyConversation) => readonly IResolvedSessionPullRequest[]): void {
		const ids = new Set(items.map(item => item.id));
		const visible = this.visible.get();
		if ([...visible].some(id => !ids.has(id))) this.visible.set(new Set([...visible].filter(id => ids.has(id))));
		for (const [id, card] of this.cards) {
			if (ids.has(id)) continue;
			this.intersection?.unobserve(card.button);
			this.cards.delete(id);
			card.row.remove();
		}
		const counts = new Map<SymphonyBoardStage, number>();
		for (const item of items) {
			const list = this.columns.get(item.stage)!.list;
			let card = this.cards.get(item.id);
			if (!card) {
				const document = list.ownerDocument;
				const reference = h(document, 'span', { className: 'ash-symphony-muted' });
				const title = h(document, 'span', { className: 'ash-symphony-card-title' });
				const status = h(document, 'span', { className: 'ash-symphony-card-status' });
				const pullRequest = h(document, 'span', { className: 'ash-symphony-card-pr ash-symphony-muted' });
				const button = h(document, 'button', {
					className: 'ash-symphony-card', attributes: { type: 'button', 'data-conversation': item.id },
				}, reference, title, status, pullRequest);
				card = { row: h(document, 'li', {}, button), button, reference, title, status, pullRequest };
				this.cards.set(item.id, card);
				this.intersection?.observe(button);
			}
			if (card.row.parentElement !== list) {
				const restore = card.button === list.ownerDocument.activeElement;
				list.append(card.row);
				if (restore) card.button.focus({ preventScroll: true });
			}
			const requests = requestsFor(item);
			const prLabel = requests[0] ? getPullRequestLabel(requests[0]) : '';
			updateText(card.title, item.title);
			updateText(card.reference, [sourceLabel(item, workflows.get(item.workflowId)), item.identifier].filter(Boolean).join(' · '));
			updateText(card.status, [item.issueState, boardStatus(item), item.priority ? localize('symphony.priority', 'P{0}', item.priority) : undefined].filter(Boolean).join(' · '));
			card.pullRequest.hidden = !prLabel;
			updateText(card.pullRequest, requests.length > 1 ? localize('symphony.morePullRequests', '{0} (+{1})', prLabel, requests.length - 1) : prLabel);
			card.pullRequest.title = requests.map(getPullRequestLabel).join('\n');
			card.button.setAttribute('aria-pressed', String(item.id === selected));
			counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1);
		}
		for (const [stage, column] of this.columns) {
			updateText(column.count, String(counts.get(stage) ?? 0));
		}
	}
}

function updateText(element: HTMLElement, value: string): void {
	if (element.textContent !== value) element.textContent = value;
}

export function statusLabel(value: SymphonyStatus): string {
	switch (value) {
		case 'pending': return localize('symphony.pending', 'Queued');
		case 'starting': return localize('symphony.starting', 'Starting');
		case 'running': return localize('symphony.running', 'Running');
		case 'blocked': return localize('symphony.blocked', 'Needs response');
		case 'retrying': return localize('symphony.retrying', 'Retrying');
		case 'stopping': return localize('symphony.stopping', 'Stopping');
		case 'paused': return localize('symphony.paused', 'Paused');
		case 'completed': return localize('symphony.completed', 'Completed');
	}
}
function metrics(item: SymphonyConversation, status = statusLabel(item.status)): string {
	const seconds = Math.floor(item.durationMs / 1000);
	const runtime = `${Math.floor(seconds / 3600)}:${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	return localize('symphony.metrics', '{0} · {1} tokens · {2}', status, `${item.tokensComplete ? '' : '≥'}${item.tokens.toLocaleString()}`, runtime);
}
export function symphonyAccessibleContent(service: ISymphonyService, github: IGitHubService): string {
	const state = service.state.get();
	const item = state.conversations.find(item => item.id === state.selected);
	const lanes = boardStages.map(stage => [stageLabel(stage), ...state.conversations.filter(item => item.stage === stage).map(item =>
		[item.identifier, item.title, item.issueState, boardStatus(item)].filter(Boolean).join(' · '))].join('\n'));
	const requests = item?.sessionId ? github.getSessionPullRequests(item.sessionId).map(getPullRequestLabel) : [];
	return ['Symphony', state.error, ...state.workflows.map(workflow => [workflow.path, workflow.error].filter(Boolean).join('\n')),
		...lanes, item?.title, item && metrics(item, boardStatus(item)), item?.error, state.description, ...requests, ...state.messages.map(message =>
			[message.role === 'user' ? localize('symphony.you', 'You') : localize('symphony.assistant', 'Assistant'), message.text].join('\n'))].filter(Boolean).join('\n\n');
}
