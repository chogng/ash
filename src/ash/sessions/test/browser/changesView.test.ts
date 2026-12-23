import { constObservable } from '../../../base/common/observable.js';
import { SessionsWorkspaceFolderLabelService } from '../../../workbench/contrib/sessions/browser/sessionsWorkspaceFolderLabelService.js';
import { IWorkspaceFolderLabelService } from '../../../workbench/services/workspaces/common/workspaceFolderLabelService.js';
import { IChangesViewService } from '../../../workbench/contrib/sessions/common/changesViewService.js';
import { IAgentExecutionSettingsService } from '../../../platform/agentHost/common/agentExecutionSettingsService.js';
import { ChangesViewService } from '../../../workbench/contrib/sessionChanges/browser/changesViewService.js';
import { ISessionChangesService } from '../../../workbench/services/sessions/common/sessionChangesService.js';
import { SessionChangesService } from '../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { SessionChangesEditorInput } from '../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorGroupsService } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { IDecorationsService } from '../../../workbench/services/decorations/common/decorations.js';
import { DecorationsService } from '../../../workbench/services/decorations/browser/decorationsService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { emptyEditorServiceState } from '../../../workbench/test/common/testEditorService.js';
import { IPromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import type { IResourceEditorInput } from '../../../workbench/common/editor.js';
import '../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test, suite } from 'mocha';
import { JSDOM } from 'jsdom';
import { Event, Emitter } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { createTestEditorServices, registerTestComponentServices } from '../../../workbench/test/common/testEditorServices.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IAccessibleViewService, AccessibleViewType } from '../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IQuickInputService } from '../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { createDisconnectedRendererApi } from '../../../workbench/browser/rendererApi.js';
import type { TurnChangesReadResult } from '../../../../../.build/protocol/typescript/index.js';
import { TestConfigurationService as WorkbenchConfigurationService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import { IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../../../platform/agentHost/common/agentService.js';
import { IAgentModelsService } from '../../../platform/models/common/agentModels.js';
import { IAppServerApi, IServerEventApi } from '../../../platform/agentHost/common/appServerApi.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../../platform/agentHost/common/appServerApi.js';
import { ITurnChangesApi, type TurnChangesUpdate } from '../../../platform/agentHost/common/agentTurnChanges.js';
import { ChatService } from '../../../workbench/services/chat/browser/chatService.js';
import { IChatService } from '../../../workbench/services/chat/common/chatService.js';
import { IEditorService, type EditorOpenOptions } from '../../../workbench/services/editor/common/editorService.js';
import { isDiffEditorInput } from '../../../workbench/common/editor/diffEditorInput.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { SessionsViewSelection } from '../../../workbench/services/sessions/browser/visibleSessions.js';
import { ChangesViewPane } from '../../../workbench/contrib/sessionChanges/browser/changesView.js';
import { ISessionGitActionsService, SessionGitActionsService } from '../../../workbench/contrib/sessions/browser/sessionGitActionsService.js';
import { localize, setNlsMessages, resetNlsResolver } from '../../../nls.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { createTurnCommitPreviewInput, createTurnMultiDiffEditorInput } from '../../../workbench/contrib/sessionChanges/browser/turnMultiDiffSource.js';
import { IViewsService } from '../../../workbench/services/views/common/viewsService.js';
import { CHANGES_VIEW_ID } from '../../../workbench/contrib/sessions/common/changes.js';
import '../../contrib/changes/browser/changes.contribution.js';
import { IGitHubService as ISessionGitHubService } from '../../../workbench/contrib/sessions/browser/github/githubService.js';
import { IGitHubService as IGitHubApi } from '../../../platform/github/common/githubService.js';
import { IAccountService } from '../../../platform/accounts/common/accountService.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IChecksOperationService } from '../../contrib/github/common/checksOperationService.js';
import { ChecksOperationService } from '../../contrib/github/browser/checksOperationService.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { AccessibilityService } from '../../../platform/accessibility/browser/accessibilityService.js';
import { AnimatedCounterWidget } from '../../../workbench/browser/animatedCounterWidget.js';
import { observableValue } from '../../../base/common/observable.js';
import { ISessionProviderScopeService } from '../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { CustomViewService } from '../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../workbench/contrib/sessions/browser/customView.js';
import { ILogService, NullLoggerService } from '../../../platform/log/common/log.js';

test('Animated counters require the host accessibility service before creating DOM', () => {
	using services = new InstantiationService();
	const host = document.createElement('div');
	assert.throws(() => services.createInstance(AnimatedCounterWidget, host, { count: observableValue('count', 1) }), /Unknown service: accessibilityService/);
	assert.equal(host.childElementCount, 0);
});

for (const locale of ['en', 'zh-CN']) test(`Changes preserves file selection and immutable review across refresh and ownership changes (${locale})`, async () => {
	setNlsMessages(locale, productLanguagePackCatalogs.find(catalog => catalog.locale === locale)!.bundles);
	const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://changes.test' });
	try {
		using services = new InstantiationService();
		registerChecksServices(services, browser.window.document);
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IAppServerHookApi, { onDidChangeHooks: Event.None, list: async () => { throw new Error('Unexpected Hook read in Skill fixture'); } });
		using changed = new Emitter<void>();
		using ledgerChanged = new Emitter<TurnChangesUpdate>();
		using config = new WorkbenchConfigurationService();
		using contexts = new ContextKeyService();
		using notifications = new TestNotificationService();
		using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'sessions', flushInterval: 0 });
		let selection = selected('old');
		const sessions: ISessionsService = {
			chatSelection: constObservable(undefined), getChatSelection: () => undefined, async restoreChatSelection() { },
			openChatDraft() { }, recoverMissingThread: () => false, selectChatThread() { }, setChatModelPreference() { },
			navigationRevision: 0,
			getLastViewedAt: () => undefined,
			markVisibleThreadViewed() { },
			onDidChange: changed.event, get activeSelection() { return selection; }, get visibleSelections() { return [selection]; },
			canNavigateBack: false, canNavigateForward: false, recentSessions: [], savedDrafts: constObservable([]),
			getSelection() { return { activeSelection: selection, visibleSelections: [selection] }; },
			async initialize() { }, async openThread() { }, async openSession() { }, async openUntitledSession() { },
			openNewSession(): never { throw new Error('This test selects durable conversations'); },
			activateSelection() { }, closeVisibleSelection() { }, discardUnusedDraft() { }, async reopenLastClosedItem() { }, recordEntryNavigation() { },
			async openPreviousSession() { }, async openNextSession() { },
		};
		const old = new DeferredPromise<{ changeSets: TurnChangesReadResult['summary'][]; }>();
		const details = changes('current');
		const publishChanges = () => ledgerChanged.fire({ sessionId: details.summary.sessionId, threadId: details.summary.threadId, changeSets: [details.summary] });
		const requests: unknown[] = [];
		const host = createDisconnectedRendererApi();
		let truncated = false;
		let loadFailure = false;
		let pendingRefresh: DeferredPromise<{ changeSets: TurnChangesReadResult['summary'][]; }> | undefined;
		let pendingRead: DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }> | undefined;
		services.registerInstance(IAgentModelsService, host.model);
		services.registerInstance(IAgentExecutionSettingsService, host.executionSettings);
		services.registerInstance(IAgentSessionService, host.session);
		services.registerInstance(IAgentThreadService, host.thread);
		services.registerInstance(IAgentTurnService, host.turn);
		services.registerInstance(IAppServerSkillApi, host.skills);
		services.registerInstance(IAppServerApi, host.appServer);
		services.registerInstance(IServerEventApi, host.events);
		services.registerInstance(ITurnChangesApi, {
			...host.turnChanges,
			onDidChange: ledgerChanged.event,
			list: async params => {
				if (loadFailure) { throw new Error('Repository unavailable'); }
				return params.sessionId === 'old' ? old.p : pendingRefresh ? pendingRefresh.p : { changeSets: [details.summary] };
			},
			summary: async params => ({ sequence: 1, revision: 'checkpoint', statistics: details.summary.statistics, repositories: [{ repositoryId: 'repo', files: details.files }], warnings: [] }),
			read: async params => { requests.push(params); return details; },
			readFile: async params => { requests.push(params); return pendingRead ? pendingRead.p : { path: 'main.ts', binary: false, truncated, before: 'before', after: 'after' }; },
		});
		services.registerInstance(IConfigurationService, config);
		using chat = services.createInstance(ChatService);
		const opened: IResourceEditorInput[] = [];
		const openOptions: (EditorOpenOptions | undefined)[] = [];
		const editors: IEditorService = { ...emptyEditorServiceState, onDidActiveEditorChange: Event.None, onDidVisibleEditorsChange: Event.None, activeEditor: undefined, visibleEditors: [], async openEditor(input, options) { opened.push(input); openOptions.push(options); }, focusActiveEditor() { } };
		services.registerInstance(IQuickInputService, { input: async () => 'feat: reviewed selection', createQuickPick() { throw new Error('This scenario uses a message input'); } } as unknown as IQuickInputService);
		services.registerInstance(ISessionsService, sessions);
		services.registerInstance(IChatService, chat);
		services.registerInstance(IEditorService, editors);
		services.registerInstance(IContextKeyService, contexts);
		services.registerInstance(INotificationService, notifications);
		services.registerInstance(IAccessibleViewService, { show: () => false, getOpenAriaHint: () => 'Press Alt+F1 for accessibility help.', disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } });
		services.registerInstance(IStorageService, storage);
		services.registerSingleton(IChangesViewService, () => services.createInstance(ChangesViewService));
		using viewServices = createTestEditorServices(config, services, browser.window.document);
		using view = viewServices.createInstance(ChangesViewPane, browser.window.document.body, { id: 'changes', title: 'Changes' });
		services.registerInstance(IViewsService, { getViewWithId: (id: string) => id === CHANGES_VIEW_ID ? view : undefined } as unknown as IViewsService);
		view.setVisible(true);
		selection = selected('current', true);
		changed.fire();
		await settle();
		await old.complete({ changeSets: [] });
		await settle();
		const repositoryLabel = locale === 'zh-CN' ? 'source（feature/topic）' : 'source (feature/topic)';
		assert.match(view.getAccessibleContent(), /feature\/topic/u);
		const agentPicker = view.element.querySelector<HTMLSelectElement>(`select[aria-label="${localize('sessions.changes.viewMode', 'Changes view mode')}"]`)!;
		agentPicker.value = 'tree';
		agentPicker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		assert.ok(Array.from(view.element.querySelectorAll('.ash-sessions-changes-tree .ash-multi-diff-file-list-row')).some(row => row.textContent === repositoryLabel));
		agentPicker.value = 'list';
		agentPicker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		const initialPicker = view.element.querySelector<HTMLSelectElement>(`select[aria-label="${localize('sessions.changes.chooseTurn', 'Changes from Turn')}"]`)!;
		initialPicker.value = details.summary.changeSetId;
		initialPicker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		await settle();
		assert.match(view.getAccessibleContent(), /main.ts: \+1 −1/u);
		assert.equal(view.element.querySelector('.ash-sessions-changes-summary')!.textContent, locale === 'zh-CN' ? '1 个文件 +1 −1' : '1 file +1 −1');
		const accessibility = AccessibleViewRegistry.getImplementations().filter(provider => provider.name.startsWith('sessionsChanges.'));
		for (const implementation of accessibility) {
			using provider = implementation.getProvider(services)!;
			if (implementation.type === AccessibleViewType.View) {
				assert.equal(provider.provideContent(), view.getAccessibleContent());
			} else {
				assert.match(provider.provideContent(), locale === 'zh-CN' ? /方向键/u : /arrow keys/u);
			}
		}
		const preview = view.element.querySelectorAll<HTMLButtonElement>('.ash-sessions-changes button')[1]!;
		assert.equal(preview.textContent, locale === 'zh-CN' ? '预览选中的更改' : 'Preview selected changes');
		const tree = view.element.querySelector<HTMLElement>('[role="tree"]')!;
		assert.equal(tree.getAttribute('aria-description'), 'Press Alt+F1 for accessibility help.');
		view.focus();
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await settle();
		assert.equal(opened.length, 1);
		assert.deepEqual(openOptions[0], { pinned: false, preserveFocus: true });
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await settle();
		assert.equal(opened.length, 2);
		assert.deepEqual(openOptions[1], { pinned: true, preserveFocus: false });
		const diff = opened[0]!;
		assert.ok(isDiffEditorInput(diff));
		assert.deepEqual(Object.fromEntries(new URLSearchParams(diff.original.resource.query)), { session: 'current', thread: 'current-thread', revision: '1', side: 'before' });
		assert.equal(new URLSearchParams(diff.modified.resource.query).get('side'), 'after');
		assert.deepEqual([diff.original.initialText, diff.modified.initialText, diff.original.readOnly, diff.modified.readOnly], ['before', 'after', true, true]);
		assert.deepEqual(requests.find(request => typeof request === 'object' && request !== null && 'path' in request), { sessionId: 'current', threadId: 'current-thread', changeSetId: 'change-current', path: 'main.ts' });
		const turnPicker = view.element.querySelector<HTMLSelectElement>(`select[aria-label="${localize('sessions.changes.chooseTurn', 'Changes from Turn')}"]`)!;
		turnPicker.value = 'change-current';
		turnPicker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		view.element.querySelector<HTMLButtonElement>('.ash-sessions-changes button')!.click();
		await settle();
		assert.equal(opened.length, 3);
		const review = opened[2]!;
		assert.ok(review instanceof SessionChangesEditorInput);
		assert.equal(review.resource.toString(), 'ash-session-changes:/current?thread=current-thread');
		assert.deepEqual(review.changesetSelection, { kind: 'id', id: 'change-current' });
		assert.equal(openOptions[2]?.forceReload, true);
		turnPicker.value = 'change-current';
		turnPicker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		truncated = true;
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await settle();
		assert.equal(opened.length, 3);
		assert.match(notifications.model.getNotifications()[0]!.message, locale === 'zh-CN' ? /过大/u : /too large/u);
		assert.equal(selection.kind, 'session');
		if (selection.kind === 'session') await assert.rejects(createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn'), locale === 'zh-CN' ? /过大/u : /too large/u);
		view.element.querySelector<HTMLElement>('[role=treeitem]')!.click();
		assert.equal(preview.disabled, false);
		pendingRefresh = new DeferredPromise();
		publishChanges();
		assert.equal(preview.disabled, true);
		assert.equal(tree.getAttribute('aria-busy'), 'true');
		assert.equal(view.element.querySelectorAll('[role=treeitem]').length, 1);
		await pendingRefresh.complete({ changeSets: [details.summary] });
		await settle();
		pendingRefresh = undefined;
		assert.equal(preview.disabled, false);
		assert.equal(tree.hasAttribute('aria-busy'), false);
		loadFailure = true;
		publishChanges();
		await settle();
		assert.equal(preview.disabled, true);
		assert.equal(view.element.querySelectorAll('[role=treeitem]').length, 0);
		assert.match(view.getAccessibleContent(), /Repository unavailable/u);
		const retry = view.element.querySelectorAll<HTMLButtonElement>('.ash-sessions-changes button')[2]!;
		assert.equal(retry.hidden, false);
		assert.equal(retry.textContent, locale === 'zh-CN' ? '重新加载更改' : 'Retry loading changes');
		loadFailure = false;
		retry.click();
		await settle();
		assert.equal(retry.hidden, true);
		assert.equal(view.element.querySelectorAll('[role=treeitem]').length, 1);
		details.summary.commitState = 'conflict';
		publishChanges();
		await settle();
		assert.match(view.getAccessibleContent(), locale === 'zh-CN' ? /存在冲突/u : /Conflict/u);
		details.summary.committedPaths = ['main.ts'];
		details.summary.commitState = 'committed';
		publishChanges();
		await settle();
		assert.equal(preview.disabled, true);
		assert.match(view.getAccessibleContent(), locale === 'zh-CN' ? /已提交/u : /Committed/u);
		pendingRead = new DeferredPromise();
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await settle();
		selection = selected('other');
		changed.fire();
		await settle();
		await pendingRead.complete({ path: 'main.ts', binary: false, truncated: false, before: 'before', after: 'after' });
		await settle();
		assert.equal(opened.length, 3);
		assert.equal(preview.disabled, true);
	} finally { resetNlsResolver(); browser.window.close(); }
});

function selected(id: string, worktree = false): SessionsViewSelection {
	const threadId = `${id}-thread`;
	return {
		kind: 'session',
		active: {
			threadId,
			session: {
				sessionId: id, title: id, status: 'active', nextApprovalMode: 'manual',
				workspace: worktree ? { authorityId: 'local', root: '/source' } : undefined,
				chats: [{ threadId, status: 'active', origin: { type: 'root' }, workspace: worktree ? { authorityId: 'local', root: '/worktrees/checkout' } : undefined }],
			},
		},
	};
}

function registerChecksServices(services: InstantiationService, document: Document): void {
	services.registerSingleton(IWorkspaceFolderLabelService, () => services.createInstance(SessionsWorkspaceFolderLabelService));
	services.registerInstance(ILogService, new NullLoggerService());
	services.registerSingleton(ICustomViewService, () => services.createInstance(CustomViewService, undefined));
	services.registerInstance(ISessionProviderScopeService, {
		onDidChangeScopes: Event.None,
		getScope: () => ({
			assertCurrent() { },
			backendIdentity: (id: string) => id,
			services: {
				host: {
					automation: undefined,
					appServer: { connectionGeneration: 1 },
					localGit: {
						readRepositoryContexts: async (directory: { sessionId: string; path: string; }) => {
							assert.deepEqual(directory, { sessionId: 'current', path: '/worktrees/checkout' });
							return [{ rootPath: directory.path, head: { type: 'branch', name: 'feature/topic' } }];
						},
					},
				}
			},
		}),
	} as unknown as ISessionProviderScopeService);
	services.registerSingleton(IAccessibilityService, accessor => new AccessibilityService({
		root: document.body,
		configurationService: accessor.get(IConfigurationService),
		contextKeyService: accessor.get(IContextKeyService),
	}));
	services.registerSingleton(IChecksOperationService, () => services.createInstance(ChecksOperationService));
	services.registerSingleton(ISessionChangesService, () => services.createInstance(SessionChangesService));
	services.registerSingleton(ISessionGitActionsService, () => services.createInstance(SessionGitActionsService));
	services.registerInstance(ISessionsManagementService, {
		get sessions() {
			const selection = services.get(ISessionsService).activeSelection;
			return selection?.kind === 'session' ? [selection.active.session] : [];
		},
	} as unknown as ISessionsManagementService);
	services.registerInstance(IEditorGroupsService, { groups: [] } as unknown as IEditorGroupsService);
	services.registerSingleton(IDecorationsService, () => services.createInstance(DecorationsService, document));
	services.registerInstance(ICommandService, { executeCommand: async () => [] } as unknown as ICommandService);
	services.registerInstance(ISessionGitHubService, { onDidChange: Event.None, getSessionPullRequests: () => [] } as unknown as ISessionGitHubService);
	services.registerInstance(IGitHubApi, {} as IGitHubApi);
	services.registerInstance(IAccountService, { onDidChangeAccounts: Event.None } as unknown as IAccountService);
	services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
}

function changes(id: string): TurnChangesReadResult {
	return { summary: { changeSetId: `change-${id}`, sessionId: id, threadId: `${id}-thread`, turnId: 'turn', repositoryId: 'repo', statistics: { files: 1, additions: 1, deletions: 1 }, captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [], dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [], revision: 1 }, files: [{ path: 'main.ts', kind: 'modified', binary: false, additions: 1, deletions: 1 }] };
}

async function settle(): Promise<void> { await new Promise<void>(resolve => setImmediate(resolve)); }

test('Turn comparison cancellation finishes before the in-flight read and prevents later reads', async () => {
	const details = changes('session');
	details.files.push({ ...details.files[0]!, path: 'next.ts' });
	const pending = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
	const reads: string[] = [];
	const chat = {
		listTurnChanges: async () => [details.summary],
		readTurnChange: async () => { reads.push('capture'); return details; },
		readTurnChangeFile: (_session: string, _thread: string, _capture: string, path: string) => { reads.push(path); return pending.p; },
	} as unknown as IChatService;
	const selection = selected('session');
	if (selection.kind !== 'session') { throw new Error('Expected a durable conversation'); }
	const controller = new AbortController();
	const comparison = createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn', undefined, controller.signal);
	const rejected = assert.rejects(comparison, { name: 'CancellationError' });
	await settle();
	controller.abort();
	await rejected;
	await pending.complete({ path: 'main.ts', binary: false, truncated: false, before: 'before', after: 'after' });
	await settle();
	assert.deepEqual(reads, ['capture', 'main.ts']);
	await assert.rejects(createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn', undefined, controller.signal), { name: 'CancellationError' });
	assert.deepEqual(reads, ['capture', 'main.ts']);
});

test('Turn comparisons reject a capture revised or discarded while its file contents load', async () => {
	for (const discarded of [false, true]) {
		let current = changes('session');
		const pending = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
		const chat = {
			listTurnChanges: async () => [current.summary],
			readTurnChange: async () => current,
			readTurnChangeFile: () => pending.p,
		} as unknown as IChatService;
		const selection = selected('session');
		assert.equal(selection.kind, 'session');
		if (selection.kind !== 'session') { throw new Error('Expected a durable conversation'); }
		const comparison = createTurnMultiDiffEditorInput(chat, selection.active, 'currentTurn');
		const rejected = assert.rejects(comparison, /Turn capture changed while loading/u);
		await settle();
		current = { ...current, summary: { ...current.summary, revision: discarded ? 1 : 2, captureState: discarded ? 'discarded' : 'sealed' } };
		await pending.complete({ path: 'main.ts', binary: false, truncated: false, before: 'old', after: 'new revision' });
		await rejected;
	}
});

suite('Changes visibility lifecycle', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const revision of [1, 2, 3]) test(`a pending file comparison survives only an unchanged capture revision (${revision === 3 ? 'changed before notification' : revision})`, async () => {
		const browser = new JSDOM('<!doctype html><body></body>');
		using browserOwner = toDisposable(() => browser.window.close());
		using services = new InstantiationService();
		registerChecksServices(services, browser.window.document);
		using changed = new Emitter<void>();
		using ledgerChanged = new Emitter<{ sessionId: string; threadId: string; }>();
		using configuration = new WorkbenchConfigurationService();
		using contexts = new ContextKeyService();
		using notifications = new TestNotificationService();
		const pendingFile = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
		const opened: IResourceEditorInput[] = [];
		using openedOwner = toDisposable(() => {
			for (const input of opened) {
				if (isDiffEditorInput(input)) { input.dispose(); }
			}
		});
		let details = changes('a');
		let reads = 0;
		services.registerInstance(ISessionsService, {
			onDidChange: changed.event, activeSelection: selected('a'),
		} as unknown as ISessionsService);
		services.registerInstance(IChatService, {
			onDidUpdateThread: Event.None, onDidUpdateTurnChanges: ledgerChanged.event,
			onDidBecomeReady: Event.None,
			readThreadChanges: async () => ({ sequence: 1, revision: 'checkpoint', statistics: details.summary.statistics, repositories: [{ repositoryId: 'repo', files: details.files }], warnings: [] }),
			listTurnChanges: async () => [details.summary],
			readTurnChange: async () => details,
			readTurnChangeFile: async () => { reads++; return pendingFile.p; },
		} as unknown as IChatService);
		services.registerInstance(IEditorService, {
			...emptyEditorServiceState, openEditor: async (input: IResourceEditorInput) => { opened.push(input); },
		} as unknown as IEditorService);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IContextKeyService, contexts);
		services.registerInstance(INotificationService, notifications);
		services.registerInstance(IQuickInputService, { input: async () => undefined } as unknown as IQuickInputService);
		services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
		services.registerSingleton(IChangesViewService, () => services.createInstance(ChangesViewService));
		using viewServices = createTestEditorServices(undefined, registerTestComponentServices(services, browser.window.document), browser.window.document);
		using view = viewServices.createInstance(ChangesViewPane, browser.window.document.body, { id: CHANGES_VIEW_ID, title: 'Changes' });
		view.setVisible(true);
		await settle();
		const picker = view.element.querySelector<HTMLSelectElement>(`select[aria-label="${localize('sessions.changes.chooseTurn', 'Changes from Turn')}"]`)!;
		picker.value = details.summary.changeSetId;
		picker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		await settle();
		const tree = view.element.querySelector<HTMLElement>('[role="tree"]')!;
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await settle();
		assert.equal(reads, 1);
		details = { ...details, summary: { ...details.summary, revision: revision === 1 ? 1 : 2 } };
		if (revision !== 3) { ledgerChanged.fire({ sessionId: 'a', threadId: 'a-thread' }); }
		await settle();
		await pendingFile.complete({ path: 'main.ts', binary: false, truncated: false, before: 'before', after: 'after' });
		await settle();
		assert.equal(opened.length, revision === 1 ? 1 : 0);
		if (revision === 3) { assert.match(notifications.model.getNotifications()[0]!.message, /Turn capture changed/u); }
	});

	test('hidden views stop ledger reads, ignore late operations and restore live accessibility content', async () => {
		const browser = new JSDOM('<!doctype html><body></body>');
		using browserOwner = toDisposable(() => browser.window.close());
		using services = new InstantiationService();
		registerChecksServices(services, browser.window.document);
		using changed = new Emitter<void>();
		using ready = new Emitter<void>();
		using ledgerChanged = new Emitter<{ sessionId: string; threadId: string; }>();
		using configuration = new WorkbenchConfigurationService();
		using contexts = new ContextKeyService();
		using notifications = new TestNotificationService();
		let selection = selected('a');
		const pendingList = new DeferredPromise<readonly TurnChangesReadResult['summary'][]>();
		const pendingFile = new DeferredPromise<{ path: string; binary: boolean; truncated: boolean; before: string; after: string; }>();
		const pendingMessage = new DeferredPromise<string>();
		const listCalls: string[] = [];
		const detailReads: string[] = [];
		const opened: IResourceEditorInput[] = [];
		let fileRead = false;
		let prepares = 0;
		services.registerInstance(ISessionsService, {
			onDidChange: changed.event,
			get activeSelection() { return selection; },
		} as unknown as ISessionsService);
		services.registerInstance(IChatService, {
			onDidUpdateThread: Event.None, onDidUpdateTurnChanges: ledgerChanged.event,
			onDidBecomeReady: ready.event,
			readThreadChanges: async (id: string) => ({ sequence: 1, revision: 'checkpoint', statistics: changes(id).summary.statistics, repositories: [{ repositoryId: 'repo', files: changes(id).files }], warnings: [] }),
			listTurnChanges: async (sessionId: string) => {
				listCalls.push(sessionId);
				return listCalls.length === 1 ? pendingList.p : [changes(sessionId).summary];
			},
			readTurnChange: async (sessionId: string) => {
				detailReads.push(sessionId);
				return changes(sessionId);
			},
			readTurnChangeFile: async () => { fileRead = true; return pendingFile.p; },
			prepareTurnCommit: async () => { prepares++; throw new Error('A stale preview must not reach the backend'); },
		} as unknown as IChatService);
		services.registerInstance(IEditorService, {
			...emptyEditorServiceState,
			openEditor: async (input: IResourceEditorInput) => { opened.push(input); },
		} as unknown as IEditorService);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IContextKeyService, contexts);
		services.registerInstance(INotificationService, notifications);
		services.registerInstance(IQuickInputService, { input: async () => pendingMessage.p } as unknown as IQuickInputService);
		services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
		services.registerSingleton(IChangesViewService, () => services.createInstance(ChangesViewService));
		using viewServices = createTestEditorServices(undefined, registerTestComponentServices(services, browser.window.document), browser.window.document);
		using view = viewServices.createInstance(ChangesViewPane, browser.window.document.body, { id: CHANGES_VIEW_ID, title: 'Changes' });
		services.registerInstance(IViewsService, { getViewWithId: (id: string) => id === CHANGES_VIEW_ID ? view : undefined } as unknown as IViewsService);

		changed.fire();
		ready.fire();
		assert.deepEqual(listCalls, []);
		view.setVisible(true);
		assert.deepEqual(listCalls, ['a']);
		view.setVisible(false);
		selection = selected('b');
		changed.fire();
		ready.fire();
		ledgerChanged.fire({ sessionId: 'b', threadId: 'b-thread' });
		await pendingList.complete([changes('a').summary]);
		await settle();
		assert.deepEqual({ listCalls, detailReads }, { listCalls: ['a'], detailReads: [] });
		view.setVisible(true);
		await settle();
		assert.deepEqual({ listCalls, detailReads }, { listCalls: ['a', 'b'], detailReads: [] });
		view.setVisible(true);
		assert.equal(listCalls.length, 2);
		assert.match(view.getAccessibleContent(), /main.ts/u);

		const picker = view.element.querySelector<HTMLSelectElement>(`select[aria-label="${localize('sessions.changes.chooseTurn', 'Changes from Turn')}"]`)!;
		picker.value = 'change-b';
		picker.dispatchEvent(new browser.window.Event('change', { bubbles: true }));
		await settle();
		assert.deepEqual(detailReads, ['b']);
		const tree = view.element.querySelector<HTMLElement>('[role="tree"]')!;
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await settle();
		assert.equal(fileRead, true);
		view.setVisible(false);
		view.setVisible(true);
		await settle();
		await pendingFile.complete({ path: 'main.ts', binary: false, truncated: false, before: 'before', after: 'after' });
		await settle();
		assert.deepEqual(opened, []);

		view.element.querySelector<HTMLElement>('[role="treeitem"]')!.click();
		await settle();
		const preview = view.element.querySelectorAll<HTMLButtonElement>('.ash-sessions-changes button')[1]!;
		assert.equal(preview.disabled, false);
		preview.click();
		await settle();
		selection = selected('c');
		changed.fire();
		selection = selected('b');
		changed.fire();
		await settle();
		await pendingMessage.complete('feat: stale preview');
		await settle();
		assert.equal(prepares, 0);

		const providers = AccessibleViewRegistry.getImplementations().filter(provider => provider.name.startsWith('sessionsChanges.'));
		assert.equal(providers.length, 2);
		for (const implementation of providers) {
			using provider = implementation.getProvider(services)!;
			assert.ok(provider);
			if (implementation.type === AccessibleViewType.View) {
				assert.equal(provider.provideContent(), view.getAccessibleContent());
			} else {
				assert.match(provider.provideContent(), /arrow keys/u);
			}
			provider.dispose();
			assert.equal(browser.window.document.activeElement, tree);
		}
		view.dispose();
		assert.equal(ready.hasListeners(), false);
		assert.equal(ledgerChanged.hasListeners(), false);
		// Window-owned view snapshots outlive a pane; their selection subscription
		// is released with the window service scope rather than with this view.
		services.dispose();
		assert.equal(changed.hasListeners(), false);
	});
});


test('Turn review and commit preview retain binary-only files without text placeholders', async () => {
	const details = changes('session');
	const summary = details.summary;
	const file = { ...details.files[0], path: 'image.bin', binary: true };
	const chat = {
		listTurnChanges: async () => [summary],
		readTurnChange: async () => ({ summary, files: [file] }),
		readTurnChangeFile: async () => ({ path: file.path, binary: true, truncated: false, before: undefined, after: undefined }),
		readTurnCommitFile: async () => ({ path: file.path, binary: true, truncated: false, before: undefined, after: undefined }),
	} as unknown as IChatService;
	const review = await createTurnMultiDiffEditorInput(chat, { session: { sessionId: 'session' }, threadId: 'thread' } as never, 'currentTurn');
	const preview = await createTurnCommitPreviewInput(chat, 'session', 'thread', { commitId: 'commit', targetBranch: 'main', message: 'Binary changes', files: [file], warnings: [] } as never);
	for (const input of [review, preview]) {
		assert.deepEqual(input.items.map(item => ({ binary: item.binary, before: item.original.initialText, after: item.modified.initialText })), [{ binary: true, before: '', after: '' }]);
		assert.equal(input.readOnly, true);
	}
});
