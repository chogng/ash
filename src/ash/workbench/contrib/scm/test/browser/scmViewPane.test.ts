import { createTestMenuToolbarServices } from '../../../../../platform/actions/test/browser/testMenuToolbarServices.js';
import { TestViewDescriptorService } from '../../../../test/browser/workbenchTestServices.js';
import type { IQuickPick, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { TestQuickInputService } from '../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { createTestComponentServices } from '../../../../test/common/testEditorServices.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { EditorInputSerializers } from '../../../../services/editor/common/editorInputSerializer.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../../platform/progress/common/progress.js';
import { TestNotificationService } from '../../../../services/notification/test/common/testNotificationService.js';
import { isMultiDiffEditorInput } from '../../../multiDiffEditor/browser/multiDiffEditorInput.js';
import { ActivityService } from '../../../../services/activity/browser/activityService.js';
import { IActivityService } from '../../../../services/activity/common/activity.js';
import type { CompositeBar } from '../../../../browser/parts/compositeBar.js';
import { SCMActiveRepositoryController } from '../../browser/activity.js';
import { createTestEditorServices } from '../../../../test/common/testEditorServices.js';
import { IDecorationsService } from '../../../../services/decorations/common/decorations.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { productLanguagePackCatalogs } from '../../../../services/localization/common/localizationCatalogs.js';
import { formatNlsMessage, setNlsResolver, resetNlsResolver } from '../../../../../nls.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import type { IEditorOptions } from '../../../../../platform/editor/common/editor.js';
import { noFileIconTheme } from '../../../../../platform/theme/common/themeService.js';
import assert from 'node:assert/strict';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Separator, type IAction } from '../../../../../base/common/actions.js';
import { observableValue } from '../../../../../base/common/observable.js';
import type { ISCMHistoryItem, ISCMHistoryItemRef, ISCMHistoryProvider } from '../../common/history.js';
import { DialogResult, type IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';

import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { AnchorAxisAlignment, AnchorPosition } from '../../../../../base/common/layout.js';
import { URI } from '../../../../../base/common/uri.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { IMenuService, MenuId, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { KeybindingsRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { BrowserContextMenuService, transformContextMenuDelegate } from '../../../../../platform/contextview/browser/contextMenuService.js';
import { BrowserContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import type { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import type { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import type { HoverSetupOptions, IHoverService, IManagedHover } from '../../../../../platform/hover/browser/hoverService.js';
import { IResourceLabelService, ResourceLabels, DEFAULT_LABELS_CONTAINER, IResourceIconRenderer } from '../../../../browser/labels.js';
import { IEditorService, type EditorOpenOptions, type EditorOpenTarget } from '../../../../../workbench/services/editor/common/editorService.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { WorkbenchState, IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import type { IWorkingCopyService } from '../../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { isScmMergeEditorInput } from '../../../../../workbench/contrib/scm/browser/scmMergeEditorInput.js';
import { emptyEditorServiceState } from '../../../../../workbench/test/common/testEditorService.js';
import { SCMService } from '../../common/scmService.js';
import { SCMViewService } from '../../browser/scmViewService.js';
import { SCMRepositoriesViewPane } from '../../browser/scmRepositoriesViewPane.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ISCMService, ISCMViewService, VIEW_PANE_ID, type ISCMProvider } from '../../common/scm.js';
import type { ScmViewPane } from '../../browser/scmViewPane.js';
import type { ISCMResourceGroup } from '../../common/scm.js';

const testHistoryClipboard = { writeText: async () => { assert.fail('Unexpected clipboard write'); } } as unknown as IClipboardService;
const testHistoryOpener = { open: async () => { assert.fail('Unexpected external opening'); } } as unknown as IOpenerService;

const testDialogs: IDialogService = {
	_serviceBrand: undefined,
	onWillShowDialog: Event.None,
	onDidShowDialog: Event.None,
	about: async () => { throw new Error('Unexpected about dialog'); },
	info: async () => { },
	warn: async () => { },
	error: async () => { },
	confirm: async () => ({ confirmed: true }),
	prompt: async () => { throw new Error('Unexpected prompt'); },
	input: async () => ({ confirmed: false }),
};

test('SCM history services assemble through their production registrations', async () => {
	await import('../../browser/scm.service.contribution.js');
	using services = new InstantiationService();
	for (const [id, descriptor] of getSingletonServiceDescriptors()) {
		if (id === ISCMService || id === ISCMViewService) services.registerSingleton(id, () => services.createInstance(descriptor));
	}
	assert.ok(services.has(ISCMService));
	assert.ok(services.has(ISCMViewService));
	services.registerInstance(IEditorService, emptyEditorServiceState);
	const scmService = services.get(ISCMService);
	const viewService = services.get(ISCMViewService);
	using repository = scmService.registerSCMProvider(testSCMProvider('repo', 'repo', {} as ISCMHistoryProvider));
	assert.equal(viewService.activeRepository?.id, 'repo');
});

test('Git contribution registers Repositories before Changes and hides it for a single provider', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);

	try {
		const { WorkbenchViewRegistry, WorkbenchViewContainerId } = await import('../../../../../workbench/common/views.js');
		const { SCM_AGENT_REVIEW_VIEW_ID, SCM_HISTORY_VIEW_ID, registerSCMViews } = await import('../../../../../workbench/contrib/scm/browser/scm.contribution.js');
		using registry = new WorkbenchViewRegistry();

		registerSCMViews(registry);

		const views = registry.getViews(WorkbenchViewContainerId.SourceControl);
		assert.deepEqual(views.map((view) => view.id), ['workbench.scm.repositories', VIEW_PANE_ID, SCM_AGENT_REVIEW_VIEW_ID, SCM_HISTORY_VIEW_ID]);
		assert.deepEqual(views.map((view) => view.title), ['Repositories', 'Changes', 'Agent Review', 'Graph']);
		assert.deepEqual(views.map((view) => view.collapsed === true), [false, false, true, true]);
		const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
		using context = new ContextKeyService();
		const providerCount = context.createKey<number>('scm.providerCount', 0);
		assert.deepEqual([0, 1, 2].map(count => {
			providerCount.set(count);
			return views[0].when!.evaluate(context);
		}), [false, false, true]);
		context.setContext('chatIsEnabled', false);
		assert.equal(views[2].when!.evaluate(context), false);
		context.setContext('chatIsEnabled', true);
		assert.equal(views[2].when!.evaluate(context), true);
	} finally {
		browser.window.close();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCM panes follow repository and history availability through the window contribution', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	try {
		const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
		const { IContextKeyService } = await import('../../../../../platform/contextkey/common/contextkey.js');
		const { WorkbenchContributionsRegistry, WorkbenchPhase } = await import('../../../../common/contributions.js');
		const { WorkbenchViewRegistry, WorkbenchViewContainerId } = await import('../../../../common/views.js');
		const { SCM_AGENT_REVIEW_VIEW_ID, SCM_HISTORY_VIEW_ID, registerSCMViews } = await import('../../browser/scm.contribution.js');
		using context = new ContextKeyService();
		context.setContext('chatIsEnabled', true);
		using scm = new SCMService();
		using services = new InstantiationService();
		services.registerInstance(IContextKeyService, context);
		services.registerInstance(ISCMService, scm);
		using registry = new WorkbenchViewRegistry();
		registerSCMViews(registry);
		using descriptors = new TestViewDescriptorService({ registry }, context);
		const model = descriptors.getViewContainerModel(WorkbenchViewContainerId.SourceControl);
		using host = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['workbench.contrib.scmRepositories']);
		host.advance(WorkbenchPhase.BlockRestore);
		const visiblePanes = (): readonly string[] => model.visibleViewDescriptors.map(view => view.id);
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID]);

		using repository = scm.registerSCMProvider(testSCMProvider('resources', 'Resources'));
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID, SCM_AGENT_REVIEW_VIEW_ID]);
		const history = historyProviderFixture();
		using historyRepository = scm.registerSCMProvider(testSCMProvider('history', 'History', history));
		assert.deepEqual(visiblePanes(), ['workbench.scm.repositories', VIEW_PANE_ID, SCM_AGENT_REVIEW_VIEW_ID, SCM_HISTORY_VIEW_ID]);

		historyRepository.dispose();
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID, SCM_AGENT_REVIEW_VIEW_ID]);
		repository.dispose();
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID]);

		using restoredRepository = scm.registerSCMProvider(testSCMProvider('restored', 'Restored', history));
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID, SCM_AGENT_REVIEW_VIEW_ID, SCM_HISTORY_VIEW_ID]);
		host.dispose();
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID]);
		using afterDisposal = scm.registerSCMProvider(testSCMProvider('after-disposal', 'After disposal', history));
		assert.deepEqual(visiblePanes(), [VIEW_PANE_ID]);
	} finally {
		browser.window.close();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCM history title operations keep refresh and busy state with their starting repository', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	try {
		const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
		const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
		const { MenuService } = await import('../../../../../platform/actions/common/menuService.js');
		using context = new ContextKeyService();
		using services = new InstantiationService();
		const menus = new MenuService(new CommandService(services), context);
		using scm = new SCMService();
		using view = new SCMViewService(scm, emptyEditorServiceState);
		const refreshed: string[] = [];
		const loaded: string[] = [];
		const provider = (id: string): ISCMHistoryProvider => ({
			onDidChange: Event.None,
			historyItemRef: observableValue('historyRef', undefined),
			refresh: () => { refreshed.push(id); },
			provideHistoryItems: async () => { loaded.push(id); return []; },

			provideHistoryItemChanges: async () => [],
			resolveHistoryItemChangeContents: async () => { throw new Error('Unexpected content request'); },
			resolveHistoryItemChatContext: async () => undefined,
			resolveHistoryItemChangeRangeChatContext: async () => undefined,
		});
		using first = scm.registerSCMProvider(testSCMProvider('first', 'First', provider('first')));
		using second = scm.registerSCMProvider(testSCMProvider('second', 'Second', provider('second')));
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'history.operation.test', title: 'Graph' }, view, menus, { _serviceBrand: undefined } as IContextMenuService, context, {
			_serviceBrand: undefined,
			setupDelayedHover: () => testManagedHover(),
			setupHover: () => testManagedHover(),
			showHover: () => testManagedHover(),
			showManagedHover() { },
			showAndFocusLastHover() { },
			hideHover() { },
		}, testEditorService(), testResourceLabelService(), {
			_serviceBrand: undefined,
			show: () => false,
			getOpenAriaHint: () => undefined,
			disableHint: async () => { },
			showAccessibleViewHelp: () => { },
			dispose() { },
			[Symbol.dispose]() { },
		}, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), scm);
		pane.setVisible(true);
		await waitFor(() => pane.element.querySelector('.ash-scm-empty') !== null);
		const firstOperation = new DeferredPromise<void>();
		const firstResult = pane.runTitleOperation(() => firstOperation.p);
		assert.equal(context.getValue('scmHistoryBusy'), true);
		const choosingRepository = pane.pickRepository();
		// This service scenario owns no layout; choose through the real picker model.
		const picker = historyQuickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		assert.equal(picker.type, 'quickPick');
		const secondItem = picker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label === 'Second');
		assert.ok(secondItem);
		picker.activeItems = [secondItem];
		await historyQuickInput.accept();
		await choosingRepository;
		assert.equal(view.activeRepository, second);
		assert.equal(context.getValue('scmHistoryBusy'), false);
		await waitFor(() => loaded.includes('second'));
		const secondOperation = new DeferredPromise<void>();
		const secondResult = pane.runTitleOperation(() => secondOperation.p);
		await firstOperation.complete();
		await firstResult;
		assert.deepEqual(refreshed, [], 'The retired operation does not refresh the newly selected repository');
		assert.equal(context.getValue('scmHistoryBusy'), true, 'The retired operation cannot enable another repository’s actions');
		await secondOperation.complete();
		await secondResult;
		assert.deepEqual({ refreshed, loaded, busy: context.getValue('scmHistoryBusy') }, {
			refreshed: [], loaded: ['first', 'second'], busy: false,
		});
		await pane.runTitleOperation();
		assert.deepEqual({ refreshed, loaded }, { refreshed: ['second'], loaded: ['first', 'second', 'second'] }, 'Explicit refresh still bypasses the provider cache');
		const retiredOperation = new DeferredPromise<void>();
		const retiredResult = pane.runTitleOperation(() => retiredOperation.p);
		view.selectRepository(first.id);
		view.selectRepository(second.id);
		await retiredOperation.complete();
		await retiredResult;
		assert.deepEqual(refreshed, ['second'], 'Switching back does not revive an operation retired by a repository switch');
		await assert.rejects(pane.runTitleOperation(async () => { throw new Error('Fetch failed'); }), /Fetch failed/);
		assert.equal(context.getValue('scmHistoryBusy'), false, 'A failed operation releases its own busy state');
		const disposedOperation = new DeferredPromise<void>();
		const disposedResult = pane.runTitleOperation(() => disposedOperation.p);
		pane.dispose();
		await disposedOperation.complete();
		await disposedResult;
		assert.deepEqual(refreshed, ['second'], 'A disposed pane no longer refreshes its provider');
	} finally {
		browser.window.close();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
	}
});

for (const revisionSource of ['query', 'snapshot', 'id', 'current'] as const) {
	test(`SCM history includes fetched upstream commits with ${revisionSource} references`, async () => {
		const browser = new JSDOM('<!doctype html><body></body>');
		const globals = installDomGlobals(browser);
		try {
			const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
			await import('../../browser/scm.contribution.js');
			using context = new ContextKeyService();
			using services = new InstantiationService();
			const menus = new MenuService(new CommandService(services), context);
			using scm = new SCMService();
			using view = new SCMViewService(scm, emptyEditorServiceState);
			using changed = new Emitter<void>();
			const head = { id: 'refs/heads/main', name: 'main', revision: 'local', category: 'localBranch' };
			// Providers can publish an upstream identity before its revision is available.
			const upstream = { id: 'refs/remotes/origin/main', name: 'origin/main', category: 'remoteBranch' };
			const baseRef = { id: 'refs/heads/develop', name: 'develop', category: 'localBranch' };
			const retainedTag = { id: 'refs/tags/retained', name: 'retained', revision: 'local', category: 'tag' };
			const captured = revisionSource === 'snapshot' || revisionSource === 'current';
			let remote = 'remote';
			const upstreamRef = observableValue('fetched.upstream', { ...upstream, ...(captured ? { revision: remote } : {}) });
			let commits: ISCMHistoryItem[] = [
				{ id: remote, parentIds: ['base'], subject: 'Fetched upstream commit', message: '' },
				{ id: 'local', parentIds: ['base'], subject: 'Local outgoing commit', message: '' },
				{ id: 'base', parentIds: [], subject: 'Common base', message: '' },
			];
			const requests: Parameters<ISCMHistoryProvider['provideHistoryItems']>[0][] = [];
			const comparisons: (readonly string[])[] = [];
			const changes: (readonly (string | undefined)[])[] = [];
			let pauseQueries: DeferredPromise<void> | undefined;
			let referenceQueries = 0;
			const provider: ISCMHistoryProvider = {
				onDidChange: changed.event, historyItemRef: observableValue('fetched.head', head),
				historyItemRemoteRef: upstreamRef,
				historyItemBaseRef: observableValue('fetched.base', { ...baseRef, ...(revisionSource === 'current' ? { revision: 'base' } : {}) }), refresh() { },
				provideHistoryItemRefs: async () => {
					referenceQueries++;
					const resolved = revisionSource === 'query' || revisionSource === 'current';
					return [head, { ...upstream, ...(resolved ? { revision: remote } : {}) }, { ...baseRef, ...(resolved ? { revision: 'base' } : {}) }, retainedTag];
				},
				resolveHistoryItemRefsCommonAncestor: async refs => { comparisons.push(refs); return 'base'; },
				provideHistoryItems: async options => {
					requests.push(options);
					await pauseQueries?.p;
					const references = [head, { ...upstream, revision: remote }, retainedTag];
					return commits.slice(options.skip ?? 0, (options.skip ?? 0) + (options.limit ?? 50)).map(item => ({ ...item, references: references.filter(ref => ref.revision === item.id) }));
				},
				provideHistoryItemChanges: async (id, parent) => { changes.push([id, parent]); return []; },
				resolveHistoryItemChangeContents: async () => { throw new Error('Unexpected content read'); },
				resolveHistoryItemChatContext: async () => undefined,
				resolveHistoryItemChangeRangeChatContext: async () => undefined,
			};
			using registration = scm.registerSCMProvider(testSCMProvider('fetched', 'Fetched repository', provider));
			using configuration = new InMemoryConfigurationService();
			await configuration.updateValue('scm.graph.pageSize', 2);
			await configuration.updateValue('scm.graph.pageOnScroll', false);
			await configuration.updateValue('scm.graph.badges', 'all');
			using ui = createTestComponentServices(undefined, undefined, browser.window.document);
			using quickInput = new TestQuickInputService({ container: browser.window.document.body });
			using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'history.fetched.test', title: 'Graph' }, view, menus, { _serviceBrand: undefined } as IContextMenuService, context, {
				_serviceBrand: undefined,
				setupDelayedHover: () => testManagedHover(), setupHover: () => testManagedHover(), showHover: () => testManagedHover(),
				showManagedHover() { },
				showAndFocusLastHover() { },
				hideHover() { },
			}, testEditorService(), testResourceLabelService(), {
				_serviceBrand: undefined,
				show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp() { }, dispose() { }, [Symbol.dispose]() { },
			}, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, configuration, quickInput, ui.get(IStorageService), scm);
			assert.equal(referenceQueries, 0);
			assert.equal(requests.length, 0);
			pane.setVisible(true);
			const row = (id: string): HTMLElement | null => pane.element.querySelector(`[data-history-item-id="${id}"]`);
			await waitFor(() => row('remote') !== null && pane.element.querySelector('.ash-scm-graph-load-more button') !== null);
			const roots = (): string[] => ['local', revisionSource === 'id' ? upstream.id : remote, revisionSource === 'query' || revisionSource === 'current' ? 'base' : baseRef.id];
			assert.deepEqual(requests[0].historyItemRefs, roots());
			assert.equal(row('base'), null, 'The first page remains bounded');
			assert.equal(context.getValue('scmCurrentHistoryItemRefHasRemote'), true);
			assert.equal(context.getValue('scmCurrentHistoryItemRefHasBase'), true);
			pane.element.querySelector<HTMLButtonElement>('.ash-scm-graph-load-more button')!.click();
			await waitFor(() => row('base') !== null);
			assert.deepEqual(requests.at(-1)?.historyItemRefs, roots(), 'Pagination retains the upstream root');
			if (revisionSource !== 'id') {
				assert.deepEqual(comparisons[0], ['local', 'remote']);
				assert.ok(row('scm-graph-outgoing-changes'));
				row('scm-graph-incoming-changes')!.click();
				await waitFor(() => changes.length > 0);
				assert.deepEqual(changes[0], ['remote', 'base'], 'Incoming changes use captured commit IDs');
			}
			const beforeCollapse = requests.length;
			pane.setExpanded(false);
			remote = 'new-remote';
			commits = [{ id: remote, parentIds: ['remote'], subject: 'Newly fetched commit', message: '' }, ...commits];
			if (captured) upstreamRef.set({ ...upstream, revision: remote });
			changed.fire();
			changed.fire();
			await new Promise(resolve => setTimeout(resolve, 0));
			assert.equal(requests.length, beforeCollapse);
			pane.setExpanded(true);
			await waitFor(() => row(remote) !== null);
			assert.equal(requests.length, beforeCollapse + 1);
			assert.deepEqual(requests.at(-1)?.historyItemRefs, roots(), 'Refresh reads the latest fetched tip');
			assert.ok(row('local'));
			assert.ok(row('base'), 'Refresh retains the loaded tail');
			if (revisionSource !== 'id') {
				assert.deepEqual(comparisons.at(-1), ['local', 'new-remote']);
				row('scm-graph-incoming-changes')!.click();
				await waitFor(() => changes.length === 2);
				assert.deepEqual(changes[1], ['new-remote', 'base']);

				focusHistoryContent(row('local')!);
				const focused = browser.window.document.activeElement;
				const queryCount = requests.length;
				const pending = new DeferredPromise<void>();
				using releaseQuery = toDisposable(() => { void pending.complete(); });
				pauseQueries = pending;
				remote = 'local';
				if (captured) upstreamRef.set({ ...upstream, revision: remote });
				changed.fire();
				await waitFor(() => requests.length > queryCount);
				assert.equal(requests.length, queryCount + 1, 'Ref and history notifications from one publication share a refresh');
				assert.equal(row('scm-graph-outgoing-changes'), null, 'Confirmed synchronized refs remove the outgoing summary before the commit page finishes');
				assert.equal(row('scm-graph-incoming-changes'), null);
				assert.ok(row('local')!.querySelector('[aria-label="origin/main"]'), 'The upstream badge moves with the confirmed reference');
				assert.ok(row('local')!.querySelector('[aria-label="retained"]'), 'A captured endpoint update retains other reference badges');
				assert.equal(row('new-remote')!.querySelector('[aria-label="origin/main"]'), null, 'The old commit loses the moved badge');
				assert.equal(pane.element.querySelector('.ash-scm-graph')!.getAttribute('aria-busy'), 'true', 'The complete history refresh remains pending');
				assert.equal(browser.window.document.activeElement, focused);
				await pending.complete();
				await waitFor(() => pane.element.querySelector('.ash-scm-graph')!.getAttribute('aria-busy') === 'false');
				assert.equal(row('scm-graph-outgoing-changes'), null);
			}
			if (revisionSource === 'current') {
				assert.equal(referenceQueries, 0, 'Complete captured endpoints need no catalog query for automatic history');
				const picking = pane.pickHistoryItemRef();
				await waitFor(() => quickInput.currentQuickInput !== undefined);
				assert.equal(referenceQueries, 1, 'Opening the reference picker still reads the complete current catalog');
				const picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
				const tag = picker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label === retainedTag.name);
				assert.ok(tag);
				picker.selectedItems = [tag];
				await waitFor(() => referenceQueries === 2 && pane.element.querySelector('.ash-scm-graph')!.getAttribute('aria-busy') === 'false');
				assert.deepEqual(requests.at(-1)?.historyItemRefs, ['local'], 'Custom filters apply before accepting the picker');
				assert.equal(quickInput.currentQuickInput, picker, 'Applying a reference keeps the picker open');
				await quickInput.accept();
				await picking;
				assert.equal(referenceQueries, 2, 'Enter only closes the picker');
			}
		} finally {
			browser.window.close();
			for (const name of globals) Reflect.deleteProperty(globalThis, name);
		}
	});
}

test('SCM history reference changes apply immediately and survive dismissal, including an empty selection', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const globals = installDomGlobals(browser);
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
		using context = new ContextKeyService();
		using services = new InstantiationService();
		const menus = new MenuService(new CommandService(services), context);
		using scm = new SCMService();
		using view = new SCMViewService(scm, emptyEditorServiceState);
		const references = ['main', 'topic/one', 'topic/two'].map((name, index) => ({ id: `refs/heads/${name}`, name, revision: String(index + 1).repeat(40), category: 'localBranch' }));
		const commits = references.map(ref => ({ id: ref.revision, parentIds: [], subject: ref.name, message: '' }));
		const requests: Parameters<ISCMHistoryProvider['provideHistoryItems']>[0][] = [];
		const head = observableValue<ISCMHistoryItemRef | undefined>('test.head', references[0]);
		const provider = historyProviderFixture({
			historyItemRef: head,
			provideHistoryItemRefs: async () => references,
			provideHistoryItems: async options => {
				requests.push(options);
				return commits.filter(item => options.historyItemRefs === undefined || options.historyItemRefs.includes(item.id));
			},
		});
		using registration = scm.registerSCMProvider(testSCMProvider('live-filter', 'Live filter repository', provider));
		using configuration = new InMemoryConfigurationService();
		using ui = createTestComponentServices(undefined, undefined, browser.window.document);
		using quickInput = new TestQuickInputService({ container: browser.window.document.body });
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'history.live-filter.test', title: 'Graph' }, view, menus, { _serviceBrand: undefined } as IContextMenuService, context, {
			_serviceBrand: undefined,
			setupDelayedHover: () => testManagedHover(), setupHover: () => testManagedHover(), showHover: () => testManagedHover(),
			showManagedHover() { },
			showAndFocusLastHover() { },
			hideHover() { },
		}, testEditorService(), testResourceLabelService(), {
			_serviceBrand: undefined,
			show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp() { }, dispose() { }, [Symbol.dispose]() { },
		}, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, configuration, quickInput, ui.get(IStorageService), scm);
		pane.setVisible(true);
		browser.window.document.body.append(pane.element);
		const shownIds = () => [...pane.element.querySelectorAll<HTMLElement>('.ash-scm-graph-commit')].map(row => row.dataset.historyItemId);
		const settled = () => pane.element.querySelector('.ash-scm-graph')?.getAttribute('aria-busy') === 'false';
		const saved = () => JSON.parse(ui.get(IStorageService).get('scm.graphView.referencesFilter', StorageScope.WORKSPACE)!)[0][1];
		await waitFor(() => settled() && shownIds().length === 1);
		const filterButton = pane.element.querySelector<HTMLButtonElement>('[data-action-id="workbench.scm.action.graph.pickHistoryItemRefs"] > button')!;
		assert.equal(filterButton.textContent, '自动');
		let picking = pane.pickHistoryItemRef();
		await waitFor(() => (quickInput.currentQuickInput as IQuickPick<IQuickPickItem> | undefined)?.items.some(item => item.label === 'topic/two') === true);
		let picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		assert.equal(picker.placeholder, '筛选提交图中的分支和标签；更改立即生效。');
		assert.match(pane.element.querySelector('[role="tree"]')!.getAttribute('aria-description')!, /立即更新提交图/);
		const one = picker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label === 'topic/one')!;
		const two = picker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label === 'topic/two')!;
		picker.selectedItems = [...picker.selectedItems, one];
		await waitFor(() => settled() && shownIds()[0] === references[1].revision);
		assert.deepEqual(picker.selectedItems, [one], 'A branch replaces Auto');
		assert.deepEqual(saved(), [references[1].id]);
		assert.equal(filterButton.textContent, 'topic/one');
		assert.equal(quickInput.currentQuickInput, picker);
		picker.selectedItems = [one, two];
		await waitFor(() => settled() && shownIds().length === 2);
		assert.equal(filterButton.textContent, '2 项');
		assert.equal(filterButton.getAttribute('aria-description'), '2 项');
		picker.selectedItems = [two];
		await waitFor(() => settled() && shownIds()[0] === references[2].revision);
		assert.deepEqual(requests.at(-1)?.historyItemRefs, [references[2].revision]);
		await quickInput.cancel();
		await picking;
		assert.deepEqual(saved(), [references[2].id], 'Escape keeps the applied selection');
		assert.equal(filterButton.textContent, 'topic/two');

		picking = pane.pickHistoryItemRef();
		await waitFor(() => (quickInput.currentQuickInput as IQuickPick<IQuickPickItem> | undefined)?.selectedItems[0]?.label === 'topic/two');
		picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		quickInput.toggle();
		await waitFor(() => settled() && shownIds().length === 0);
		assert.deepEqual(requests.at(-1)?.historyItemRefs, []);
		assert.deepEqual(saved(), [], 'Clearing the last choice is distinct from Auto');
		assert.equal(pane.element.querySelector('.ash-scm-empty')?.textContent, '未选择分支或标签。');
		assert.equal(filterButton.textContent, '0 项');
		const emptyQueries = requests.length;
		await quickInput.accept();
		await picking;
		assert.equal(requests.length, emptyQueries, 'Enter closes an empty selection without querying again');

		picking = pane.pickHistoryItemRef();
		await waitFor(() => (quickInput.currentQuickInput as IQuickPick<IQuickPickItem> | undefined)?.items.some(item => item.label === 'topic/two') === true);
		picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		assert.deepEqual(picker.selectedItems, [], 'Reopening preserves the empty selection');
		const all = picker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label === '所有引用')!;
		picker.selectedItems = [all];
		await waitFor(() => settled() && shownIds().length === 3);
		assert.equal(requests.at(-1)?.historyItemRefs, undefined);
		picker.hide();
		await picking;
		assert.equal(saved(), 'all', 'Dismissing without Enter keeps All References');
		assert.equal(filterButton.textContent, '全部');
		assert.equal(pane.element.querySelector('[data-action-id="workbench.scm.action.graph.pickHistoryItemRefs"] > button'), filterButton, 'Selection updates retain the toolbar button');

		picking = pane.pickHistoryItemRef();
		await waitFor(() => (quickInput.currentQuickInput as IQuickPick<IQuickPickItem> | undefined)?.selectedItems[0]?.label === '所有引用');
		picker = quickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		head.set(undefined);
		const auto = picker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label.startsWith('自动'))!;
		picker.selectedItems = [...picker.selectedItems, auto];
		await waitFor(() => settled() && shownIds().length === 0);
		assert.deepEqual(picker.selectedItems, [auto], 'Auto replaces All References');
		assert.equal(saved(), 'auto');
		assert.equal(pane.element.querySelector('[data-action-id="workbench.scm.action.graph.pickHistoryItemRefs"] > button')?.textContent, '自动');
		assert.equal(pane.element.querySelector('.ash-scm-empty')?.textContent, '暂无提交。', 'Auto without a HEAD retains the ordinary empty repository message');
		picker.hide();
		await picking;
	} finally {
		resetNlsResolver();
		browser.window.close();
		for (const name of globals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCM history details expose copy and remote actions without extension menu entries', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const globals = installDomGlobals(browser);
	try {
		const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
		const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
		using context = new ContextKeyService();
		using services = new InstantiationService();
		const menus = new MenuService(new CommandService(services), context);
		using scm = new SCMService();
		services.registerInstance(ISCMService, scm);
		using view = new SCMViewService(scm, emptyEditorServiceState);
		const id = 'abcdef0123456789';
		const uri = URI.parse(`https://github.com/test/history/commit/${id}`);
		const openedEditors: Parameters<typeof testEditorService>[0] = [];
		services.registerInstance(IEditorService, testEditorService(openedEditors));
		services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, task) => task({ report() { } }) });
		let requestedLimit: number | undefined;
		let reads = 0;
		using referenceChanges = new Emitter<readonly ISCMHistoryItem[]>();
		const provider: ISCMHistoryProvider = {
			onDidChange: Event.None, onDidChangeHistoryItemRefs: referenceChanges.event, historyItemRef: observableValue('hoverHead', undefined), refresh() { },
			provideHistoryItems: async options => {
				requestedLimit = options.limit;
				reads++;
				return [{ id, displayId: 'abcdef0', parentIds: [], subject: 'Details', message: 'Details', tooltip: { authorName: 'Author', authorEmail: 'author@example.invalid', timestamp: 1700000000000, message: 'Details\n\nFull message\n\n[Documentation](https://example.invalid/docs)', statistics: { files: 1, additions: 2, deletions: 0 } }, remoteLinks: [{ name: 'origin', uri }], references: [{ id: 'tag:v1', name: 'v1', category: 'tag' }, { id: 'localBranch:topic', name: 'topic', category: 'localBranch' }] }];
			},
			provideHistoryItemChanges: async () => [{ uri: URI.file('/workspace/file.txt'), path: 'file.txt', status: 'added' }],
			resolveHistoryItemChangeContents: async () => ({ parentId: undefined, original: { kind: 'missing' }, modified: { kind: 'text', text: 'Committed contents' } }),
			resolveHistoryItemChatContext: async () => undefined,
			resolveHistoryItemChangeRangeChatContext: async () => undefined,
		};
		using registration = scm.registerSCMProvider(testSCMProvider('hover', 'Repository', provider));
		let hoverOptions: HoverSetupOptions | undefined;
		let copied: string | undefined;
		const opened: unknown[] = [];
		const hover: IHoverService = {
			_serviceBrand: undefined,
			setupDelayedHover: () => testManagedHover(),
			setupHover: options => { hoverOptions = options; return testManagedHover(); },
			showHover: () => testManagedHover(),
			showManagedHover() { },
			showAndFocusLastHover() { },
			hideHover() { },
		};
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		await historyConfiguration.updateValue('scm.graph.pageSize', 3);
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'history.hover.test', title: 'Graph' }, view, menus, testContextMenuProvider as IContextMenuService, context, hover, testEditorService(), testResourceLabelService(), {
			_serviceBrand: undefined,
			show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp() { }, dispose() { }, [Symbol.dispose]() { },
		}, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } },
			{ writeText: async (text: string) => { copied = text; } } as unknown as IClipboardService,
			{ open: async (...args: unknown[]) => { opened.push(args); return true; } } as unknown as IOpenerService, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), scm);
		pane.setVisible(true);
		await waitFor(() => hoverOptions !== undefined);
		assert.equal(requestedLimit, 4, 'The initial page respects the configured size, with one item of look-ahead');
		const content = hoverOptions!.content;
		assert.ok(typeof content === 'function');
		const card = content(CancellationToken.None);
		assert.ok(card instanceof browser.window.HTMLElement);
		assert.equal(card.querySelector('.ash-scm-graph-hover-status'), null, 'First-hover details are rendered synchronously from the item');
		assert.equal(card.querySelector('.ash-scm-graph-hover-details')?.getAttribute('aria-busy'), 'false');
		browser.window.document.body.append(card);
		await waitFor(() => card.querySelector('.ash-scm-graph-hover-message') !== null);
		const buttons = [...card.querySelectorAll<HTMLButtonElement>('.ash-scm-graph-hover-actions button')];
		assert.deepEqual(buttons.map(button => ({ label: button.getAttribute('aria-label'), text: button.textContent })), [
			{ label: 'Copy Commit Hash', text: '' }, { label: 'Open on GitHub', text: 'Open on GitHub' },
		]);
		buttons[0].click();
		await waitFor(() => copied !== undefined);
		assert.equal(copied, id, 'Copy uses the complete ID rather than the shortened display ID');
		buttons[1].click();
		await waitFor(() => opened.length > 0);
		assert.deepEqual(opened, [[uri, { openExternal: true, fromUserGesture: true, allowContributedOpeners: true }]]);
		const messageLink = card.querySelector<HTMLAnchorElement>('.ash-scm-graph-hover-message a')!;
		messageLink.click();
		await waitFor(() => opened.length === 2);
		assert.deepEqual(opened[1], ['https://example.invalid/docs', { fromUserGesture: true, allowContributedOpeners: true, allowCommands: false, skipValidation: undefined }]);
		assert.equal(card.querySelector('.ash-scm-graph-hover-message-scroll')?.getAttribute('aria-label'), 'Commit message');
		assert.equal(card.querySelector('.ash-scm-graph-hover-message p')?.textContent, 'Full message');
		assert.deepEqual([...card.querySelectorAll('.ash-scm-graph-hover-references > span')].map(label => label.textContent), ['topic', 'v1']);
		const openCommit = card.querySelector<HTMLButtonElement>('.ash-scm-graph-hover-hash button')!;
		assert.equal(openCommit.getAttribute('aria-label'), 'Open Commit abcdef0');
		openCommit.click();
		await waitFor(() => openedEditors.length === 1);
		assert.ok(isMultiDiffEditorInput(openedEditors[0].input));
		assert.equal(openedEditors[0].input.resource.path, `/scm-history/hover/parent/${id}`);
		hoverOptions!.onDidHide?.();
		messageLink.click();
		assert.equal(opened.length, 2, 'Closing the card disposes its Markdown link handler');
		const repeated = content(CancellationToken.None);
		assert.ok(repeated instanceof browser.window.HTMLElement);
		assert.equal(repeated.querySelector('.ash-scm-graph-hover-status'), null, 'Reopening the shared hover never inserts a loading status for warm data');
		assert.equal(repeated.querySelector('.ash-scm-graph-hover-message p')?.textContent, 'Full message');
		assert.equal(reads, 1, 'Neither the first nor the repeated hover reads history');
		hoverOptions!.onDidHide?.();
		referenceChanges.fire([{ id, parentIds: [], subject: 'Details', message: 'Details', references: [{ id: 'tag:v2', name: 'v2', category: 'tag' }] }]);
		const updatedContent = hoverOptions!.content;
		assert.ok(typeof updatedContent === 'function');
		const updated = updatedContent(CancellationToken.None);
		assert.ok(updated instanceof browser.window.HTMLElement);
		assert.equal(updated.querySelector('.ash-scm-graph-hover-message p')?.textContent, 'Full message', 'Reference-only updates retain the prepared tooltip');
		assert.deepEqual([...updated.querySelectorAll('.ash-scm-graph-hover-references > span')].map(label => label.textContent), ['v2']);
		assert.equal(reads, 1);
	} finally {
		browser.window.close();
		for (const name of globals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCM history restores a late HEAD and moves its marker without reloading or losing expansion', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const globals = installDomGlobals(browser);
	try {
		const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
		const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
		const { MenuService } = await import('../../../../../platform/actions/common/menuService.js');
		using context = new ContextKeyService();
		using services = new InstantiationService();
		const menus = new MenuService(new CommandService(services), context);
		using scm = new SCMService();
		using view = new SCMViewService(scm, emptyEditorServiceState);
		const head = observableValue<ISCMHistoryItemRef | undefined>('lateHead', undefined);
		let queries = 0;
		const provider: ISCMHistoryProvider = {
			onDidChange: Event.None, historyItemRef: head, refresh: () => assert.fail('Unexpected refresh'),
			provideHistoryItems: async () => {
				queries++; return [
					{ id: 'one', parentIds: ['two'], subject: 'First commit', message: 'First commit', references: [] },
					{ id: 'two', parentIds: [], subject: 'Second commit', message: 'Second commit', references: [] },
				];
			},
			provideHistoryItemChanges: async () => [],

			resolveHistoryItemChangeContents: async () => { throw new Error('Unexpected contents'); },
			resolveHistoryItemChatContext: async () => undefined,
			resolveHistoryItemChangeRangeChatContext: async () => undefined,
		};
		using registration = scm.registerSCMProvider(testSCMProvider('late-head', 'Repository', provider));
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'history.lateHead.test', title: 'Graph' }, view, menus, { _serviceBrand: undefined } as IContextMenuService, context, {
			_serviceBrand: undefined,
			setupDelayedHover: () => testManagedHover(), setupHover: () => testManagedHover(), showHover: () => testManagedHover(),
			showManagedHover() { },
			showAndFocusLastHover() { },
			hideHover() { },
		}, testEditorService(), testResourceLabelService(), {
			_serviceBrand: undefined,
			show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp() { }, dispose() { }, [Symbol.dispose]() { },
		}, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), scm);
		pane.setVisible(true);
		await waitFor(() => pane.element.querySelectorAll('.ash-scm-graph-commit').length === 2);
		const rows = [...pane.element.querySelectorAll<HTMLElement>('.ash-scm-graph-commit')];
		const tree = pane.element.querySelector<HTMLElement>('.ash-scm-graph-tree')!;
		focusHistoryContent(rows[0]);
		pressHistoryKey(tree, 'Enter');
		await waitFor(() => historyTreeRow(rows[0]).getAttribute('aria-expanded') === 'true' && tree.querySelector('.ash-scm-graph-change-state')?.textContent === 'No changed files.');
		const loaded = queries;
		head.set({ id: 'localBranch:main', name: 'main', revision: 'one', category: 'localBranch' });
		assert.equal(rows[0].getAttribute('aria-current'), 'true');
		assert.equal(rows[0].querySelector('.ash-scm-graph-label.head')?.textContent, 'main');
		head.set(undefined);
		assert.equal(pane.element.querySelector('.ash-scm-graph-label.head'), null);
		head.set({ id: 'localBranch:topic', name: 'topic', revision: 'two', category: 'localBranch' });
		assert.equal(rows[0].hasAttribute('aria-current'), false);
		assert.equal(rows[1].getAttribute('aria-current'), 'true');
		assert.equal(rows[1].querySelector('.ash-scm-graph-label.head')?.textContent, 'topic');
		assert.equal(historyTreeRow(rows[0]).getAttribute('aria-expanded'), 'true');
		assert.equal(historyTreeRow(rows[0]).getAttribute('aria-selected'), 'true');
		assert.equal(historyTreeRow(rows[1]).getAttribute('aria-selected'), 'false');
		assert.equal(pane.element.querySelectorAll('.ash-scm-graph-commit')[0], rows[0]);
		assert.equal(queries, loaded);
		focusHistoryContent(rows[0]);
		pressHistoryKey(tree, 'ArrowLeft');
		pressHistoryKey(tree, 'ArrowDown');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(rows[1]));
		pressHistoryKey(tree, 'ArrowDown');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(rows[1]), 'Navigation stops at the last commit');
		pressHistoryKey(tree, 'Home');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(rows[0]));
		pressHistoryKey(tree, 'ArrowLeft');
		assert.equal(historyTreeRow(rows[0]).getAttribute('aria-expanded'), 'false');
		pressHistoryKey(tree, 'ArrowRight');
		await waitFor(() => historyTreeRow(rows[0]).getAttribute('aria-expanded') === 'true');
		const reveal = menus.getMenuActions(MenuId.SCMHistoryTitle, { arg: pane }).flatMap(([, actions]) => actions).find(action => action.id === 'workbench.scm.action.graph.revealCurrentHistoryItem')!;
		assert.equal(reveal.enabled, true);
		services.registerInstance(IViewsService, { getActiveViewWithId: (id: string) => id === 'ash.gitGraph' ? pane : null } as unknown as IViewsService);
		await new CommandService(services).executeCommand('workbench.scm.action.graph.revealCurrentHistoryItem');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(rows[1]), 'The title action uses the latest HEAD without reloading');
		assert.equal(queries, loaded);
		assert.equal(historyTreeRow(rows[1]).getAttribute('aria-selected'), 'true', 'Go to Current selects the current history item');
		rows[0].dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, ctrlKey: true }));
		assert.equal(historyTreeRow(rows[0]).getAttribute('aria-selected'), 'true');
		assert.equal(historyTreeRow(rows[1]).getAttribute('aria-selected'), 'false', 'Modified clicks still use the upstream single-selection policy');
		rows[1].dispatchEvent(new browser.window.MouseEvent('click', { bubbles: true, shiftKey: true }));
		assert.equal(historyTreeRow(rows[1]).getAttribute('aria-selected'), 'true');
		assert.equal(historyTreeRow(rows[0]).getAttribute('aria-selected'), 'false');
		pressHistoryKey(tree, 'Escape');
		assert.equal(historyTreeRow(rows[1]).getAttribute('aria-selected'), 'false');
		assert.equal(historyTreeRow(rows[1]).getAttribute('aria-expanded'), 'true', 'Escape clears selection without collapsing files');
		pane.dispose();
		head.set({ id: 'HEAD', name: 'detached', revision: 'one' });
		assert.equal(rows[1].getAttribute('aria-current'), 'true', 'Disposed panes stop observing the old provider');
	} finally {
		browser.window.close();
		for (const name of globals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCMHistoryViewPane loads another history page only on demand', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	const graphRequests: GraphQuery[] = [];
	let failNextPage = true;
	const [
		{ ContextKeyService },
		{ MenuService },
		{ InstantiationService },
		{ CommandService },
	] = await Promise.all([
		import('../../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../../platform/actions/common/menuService.js'),
		import('../../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../../workbench/services/commands/common/commandService.js'),
	]);
	using contextKeyService = new ContextKeyService();
	const menuService = new MenuService(new CommandService(new InstantiationService()), contextKeyService);
	const hoverService: IHoverService = {
		_serviceBrand: undefined,
		setupDelayedHover: () => testManagedHover(),
		setupHover: () => testManagedHover(),
		showHover: () => testManagedHover(),
		showManagedHover() { },
		showAndFocusLastHover() { },
		hideHover() { },
	};
	const status = {
		repositoryId: 'repo-1',
		streamInstanceId: 'git-graph-stream',
		historyRevision: 1,
		revision: 1,
		workspacePath: '.',
		head: { type: 'branch', name: 'main', objectId: 'commit-1', upstream: undefined },
		changes: [],
	};
	const gitService = {
		onDidBecomeReady: noEvent,
		onDidChangeActiveRepository: noEvent,
		status: async () => status,
		branches: async () => [],
		graph: async (query: GraphQuery) => {
			graphRequests.push(query);
			if (query.cursor === '50' && failNextPage) { failNextPage = false; throw new Error('Temporary page failure'); }
			const start = query.cursor ? Number(query.cursor) : 0;
			const commits = Array.from({ length: Math.min(query.limit, 101 - start) }, (_, index) => ({
				objectId: `commit-${start + index + 1}`,
				parentObjectIds: start + index === 100 ? [] : [`commit-${start + index + 2}`],
				timestampSeconds: 1_753_000_000 - start - index,
				subject: `History item ${start + index + 1}`,
			}));
			return {
				commits,
				references: [],
				remotes: [],
				hasMore: start < 100,
				nextCursor: start < 100 ? String(start + 50) : undefined,
			};
		},
	} satisfies HistoryFixtureData;

	try {
		using history = createHistoryViewFixture(gitService);
		const { SCMHistoryViewPane } = await import('../../../../../workbench/contrib/scm/browser/scmHistoryViewPane.js');
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		await historyConfiguration.updateValue('scm.graph.pageOnScroll', false);
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'ash.gitGraph.pagination.test', title: 'Graph' }, history.viewService, menuService, { _serviceBrand: undefined } as IContextMenuService, contextKeyService, hoverService, testEditorService(), testResourceLabelService(), { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } }, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), history.scmService);
		pane.setVisible(true);
		browser.window.document.body.append(pane.element);
		await waitFor(() => pane.element.querySelector('.ash-scm-graph .ash-list') !== null);
		const list = pane.element.querySelector('.ash-scm-graph .ash-list');
		const graph = pane.element.querySelector<HTMLElement>('.ash-scm-graph')!;
		const viewport = graph.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		await waitFor(() => graph.getAttribute('aria-busy') === 'false');
		const first = historyTreeRow(list!.querySelector('.ash-scm-graph-commit')!);
		const tree = pane.element.querySelector<HTMLElement>('.ash-scm-graph-tree')!;
		assert.equal(first?.getAttribute('aria-setsize'), '51');
		assert.deepEqual(graphRequests, [{ limit: 51, revisions: ['commit-1'] }]);
		assert.equal(pane.element.querySelector('.ash-scm-graph .ash-list'), list);

		await assert.rejects(historyConfiguration.updateValue('scm.graph.pageSize', 0));
		await assert.rejects(historyConfiguration.updateValue('scm.graph.pageSize', 1001));
		await assert.rejects(historyConfiguration.updateValue('scm.graph.pageOnScroll', 'false'));
		await historyConfiguration.updateValue('scm.graph.pageOnScroll', false);
		viewport.scrollTop = 1100;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.equal(graphRequests.length, 1, 'A visible next-page button does not load when automatic paging is disabled');
		const loadMore = graph.querySelector<HTMLButtonElement>('.ash-scm-graph-load-more > button')!;
		assert.ok(loadMore);
		loadMore.focus();
		loadMore.click();
		await waitFor(() => graph.getAttribute('aria-busy') === 'false' && graphRequests.length === 2);
		assert.equal(list!.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize'), '51');
		const retry = graph.querySelector<HTMLButtonElement>('.ash-scm-graph-load-more > button')!;
		assert.equal(retry.getAttribute('aria-label'), 'Retry loading commit history');
		assert.equal(browser.window.document.activeElement, retry, 'A failed page returns keyboard focus to its live retry button');
		await historyConfiguration.updateValue('scm.graph.pageOnScroll', true);
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.equal(graphRequests.length, 2, 'A visible failed page waits for explicit retry instead of looping');
		await historyConfiguration.updateValue('scm.graph.pageOnScroll', false);
		retry.click();
		await waitFor(() => graph.getAttribute('aria-busy') === 'false' && graphRequests.length === 3);
		assert.equal(focusedHistoryRow(tree)?.querySelector('.ash-scm-graph-subject')?.textContent, 'History item 51');
		assert.equal(list!.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize'), '101');
		assert.deepEqual(graphRequests, [{ limit: 51, revisions: ['commit-1'] }, { limit: 51, cursor: '50', revisions: ['commit-1'] }, { limit: 51, cursor: '50', revisions: ['commit-1'] }]);
		assert.equal(list!.querySelectorAll('.ash-scm-graph-commit').length < 100, true);

		viewport.scrollTop = 2178;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.equal(list!.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize'), '101');
		await historyConfiguration.updateValue('scm.graph.pageOnScroll', true);
		await waitFor(() => list!.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize') === '101');
		assert.equal(list!.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize'), '101');
		assert.equal(pane.element.querySelector('.ash-scm-graph-load-more'), null);
		assert.equal(graphRequests.length, 4);
		assert.equal(pane.element.querySelector('.ash-scm-graph .ash-list'), list);
	} finally {
		browser.window.close();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCM history refresh retains loaded identities and folder focus and bounds a rewritten branch', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const globals = installDomGlobals(browser);
	try {
		const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
		const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
		const { MenuService } = await import('../../../../../platform/actions/common/menuService.js');
		using context = new ContextKeyService();
		using services = new InstantiationService();
		using scm = new SCMService();
		using view = new SCMViewService(scm, emptyEditorServiceState);
		using changed = new Emitter<void>();
		const makeItem = (id: string) => ({ id, parentIds: [], subject: id, message: id });
		let items = Array.from({ length: 30 }, (_, index) => makeItem(`original-${index}`));
		const head = observableValue<ISCMHistoryItemRef | undefined>('retainedHead', { id: 'refs/heads/main', name: 'main', revision: items[0].id, category: 'localBranch' });
		const queries: Array<{ skip: number; limit: number; }> = [];
		let reachable = true;
		let pauseNextQuery: DeferredPromise<void> | undefined;
		const provider: ISCMHistoryProvider = {
			onDidChange: changed.event, historyItemRef: head, refresh() { },
			provideHistoryItems: async options => {
				const skip = options.skip ?? 0;
				const limit = options.limit ?? 50;
				queries.push({ skip, limit });
				const result = items.slice(skip, skip + limit);
				const pause = pauseNextQuery;
				pauseNextQuery = undefined;
				await pause?.p;
				return result;
			},
			resolveHistoryItemRefsCommonAncestor: async refs => reachable ? refs[0] : undefined,
			provideHistoryItemChanges: async () => [{ uri: URI.parse('git:/src/history.txt'), path: 'src/history.txt', status: 'modified' }],

			resolveHistoryItemChangeContents: async () => { throw new Error('Unexpected contents'); },
			resolveHistoryItemChatContext: async () => undefined,
			resolveHistoryItemChangeRangeChatContext: async () => undefined,
		};
		using registration = scm.registerSCMProvider(testSCMProvider('retained', 'Repository', provider));
		await import('../../browser/scm.contribution.js');
		using configuration = new InMemoryConfigurationService();
		await configuration.updateValue('scm.graph.pageSize', 5);
		await configuration.updateValue('scm.graph.pageOnScroll', false);
		using uiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using quickInput = new TestQuickInputService({ container: browser.window.document.body });
		const hover: IHoverService = {
			_serviceBrand: undefined,
			setupDelayedHover: () => testManagedHover(),
			setupHover: () => testManagedHover(),
			showHover: () => testManagedHover(),
			showManagedHover() { },
			showAndFocusLastHover() { },
			hideHover() { }
		};
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'retained-state', title: 'Graph' }, view, new MenuService(new CommandService(services), context), testContextMenuProvider as IContextMenuService, context, hover, testEditorService(), testResourceLabelService(), { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } }, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, configuration, quickInput, uiServices.get(IStorageService), scm);
		const initialQuery = pauseNextQuery = new DeferredPromise<void>();
		pane.setVisible(true);
		await waitFor(() => queries.length === 1);
		pane.setVisible(false);
		await initialQuery.complete();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal(pane.element.querySelector('.ash-scm-graph-tree'), null, 'A hidden pane ignores late history results');
		pane.setVisible(true);
		const graph = pane.element.querySelector<HTMLElement>('.ash-scm-graph')!;
		Object.defineProperty(graph, 'clientHeight', { configurable: true, value: 100 });
		browser.window.document.body.append(pane.element);
		await waitFor(() => graph.getAttribute('aria-busy') === 'false');
		graph.querySelector<HTMLButtonElement>('.ash-scm-graph-load-more > button')!.click();
		await waitFor(() => graph.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize') === '11');
		const viewport = graph.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		viewport.scrollTop = 88;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		const current = (): HTMLElement => graph.querySelector('[data-history-item-id="original-4"]')!;
		const tree = graph.querySelector<HTMLElement>('.ash-scm-graph-tree')!;
		current().click();
		await waitFor(() => graph.querySelector('.ash-scm-graph-change') !== null);
		pane.setViewMode('tree');
		const folder = (): HTMLButtonElement => graph.querySelector('.ash-scm-graph-folder')!;
		folder().click();
		assert.equal(historyTreeRow(folder()).getAttribute('aria-expanded'), 'false');
		focusHistoryContent(folder());
		viewport.scrollTop = 88;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		const position = viewport.scrollTop;
		const prefix = Array.from({ length: 100 }, (_, index) => makeItem(`new-${index}`));
		items = [...prefix, ...items];
		head.set({ id: 'refs/heads/main', name: 'main', revision: items[0].id, category: 'localBranch' });
		changed.fire();
		await waitFor(() => graph.getAttribute('aria-busy') === 'false' && graph.querySelector('[role="treeitem"]')?.getAttribute('aria-setsize') === '111');
		assert.equal(viewport.scrollTop, 0, 'Active history updates return to the top');
		viewport.scrollTop = position + 100 * 22;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.equal(historyTreeRow(folder()).getAttribute('aria-selected'), 'true');
		assert.equal(historyTreeRow(current()).getAttribute('aria-expanded'), 'true');
		assert.equal(historyTreeRow(folder()).getAttribute('aria-expanded'), 'false');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(folder()), 'Refresh returns to the same logical folder');
		assert.ok(queries.every(query => query.limit <= 16));
		const beforeRewrite = queries.length;
		reachable = false;
		items = Array.from({ length: 200 }, (_, index) => makeItem(`rewritten-${index}`));
		head.set({ id: 'refs/heads/main', name: 'main', revision: items[0].id, category: 'localBranch' });
		changed.fire();
		await waitFor(() => queries.length > beforeRewrite && graph.getAttribute('aria-busy') === 'false' && graph.querySelector('.ash-scm-graph-commit')?.closest('[role="treeitem"]')?.getAttribute('aria-setsize') === '111');
		assert.equal(queries.length, beforeRewrite + 1, 'Unreachable retained IDs do not trigger an unbounded history search');
		assert.equal(graph.querySelector('[data-history-item-id="original-4"]'), null);
		assert.equal(graph.querySelectorAll('[role="treeitem"][aria-selected="true"]').length, 0);
		assert.equal(focusedHistoryRow(tree)?.querySelector<HTMLElement>('.ash-scm-graph-commit')?.dataset.historyItemId, 'rewritten-0');
		const deferred = new DeferredPromise<void>();
		pauseNextQuery = deferred;
		const beforeDeferred = queries.length;
		changed.fire();
		await waitFor(() => queries.length > beforeDeferred && graph.getAttribute('aria-busy') === 'true');
		const outside = browser.window.document.createElement('input');
		browser.window.document.body.append(outside);
		outside.focus();
		await deferred.complete();
		await waitFor(() => graph.getAttribute('aria-busy') === 'false');
		assert.equal(browser.window.document.activeElement, outside, 'Completing an async refresh preserves another input’s newer focus');
	} finally {
		browser.window.close();
		for (const name of globals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCMHistoryViewPane virtualizes loaded history rows', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	let resizeCallback: ResizeObserverCallback | undefined;
	class TestResizeObserver {
		constructor(callback: ResizeObserverCallback) { resizeCallback = callback; }
		observe(): void { }
		unobserve(): void { }
		disconnect(): void { }
	}
	Object.defineProperty(browser.window, 'ResizeObserver', { configurable: true, value: TestResizeObserver });
	Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: TestResizeObserver });
	const [
		{ ContextKeyService },
		{ MenuService },
		{ InstantiationService },
		{ CommandService },
	] = await Promise.all([
		import('../../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../../platform/actions/common/menuService.js'),
		import('../../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../../workbench/services/commands/common/commandService.js'),
	]);
	using contextKeyService = new ContextKeyService();
	const menuService = new MenuService(new CommandService(new InstantiationService()), contextKeyService);
	const status = {
		repositoryId: 'repo-1',
		streamInstanceId: 'git-graph-stream',
		historyRevision: 1,
		revision: 1,
		workspacePath: '.',
		head: { type: 'branch', name: 'main', objectId: 'commit-0', upstream: undefined },
		changes: [],
	};
	const commits = Array.from({ length: 100 }, (_, index) => ({
		objectId: `commit-${index}`,
		parentObjectIds: index === 99 ? [] : [`commit-${index + 1}`],
		timestampSeconds: 1_753_000_000 - index,
		subject: `Commit ${index}`,
	}));
	Object.assign(status, { head: { type: 'branch', name: 'main', objectId: 'commit-90', upstream: undefined } });
	const gitService = {
		onDidBecomeReady: noEvent,
		onDidChangeActiveRepository: noEvent,
		status: async () => status,
		branches: async () => [],
		graph: async (_query: GraphQuery) => ({ commits, references: [], remotes: [], hasMore: false, nextCursor: undefined }),
	} satisfies HistoryFixtureData;
	const hoverTargets: HTMLElement[] = [];
	const hoverHandles = new Map<HTMLElement, IManagedHover>();
	const disposedHoverTargets = new Set<HTMLElement>();
	const hiddenHoverTargets = new Set<HTMLElement>();
	const hoverService: IHoverService = {
		_serviceBrand: undefined,
		setupDelayedHover: () => testManagedHover(),
		setupHover: options => {
			hoverTargets.push(options.target);
			const handle = Object.assign(toDisposable(() => disposedHoverTargets.add(options.target)), {
				visible: false,
				show() { this.visible = true; },
				hide() { this.visible = false; hiddenHoverTargets.add(options.target); },
				update() { },
			});
			hoverHandles.set(options.target, handle);
			return handle;
		},
		showHover: () => testManagedHover(),
		showManagedHover() { },
		showAndFocusLastHover() { },
		hideHover() { },
	};

	try {
		using history = createHistoryViewFixture(gitService);
		const { SCMHistoryViewPane } = await import('../../../../../workbench/contrib/scm/browser/scmHistoryViewPane.js');
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'ash.gitGraph.virtualized.test', title: 'Graph' }, history.viewService, menuService, { _serviceBrand: undefined } as IContextMenuService, contextKeyService, hoverService, testEditorService(), testResourceLabelService(), { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } }, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), history.scmService);
		pane.setVisible(true);
		const graph = pane.element.querySelector<HTMLElement>('.ash-scm-graph');
		assert.ok(graph);
		Object.defineProperty(graph, 'clientHeight', { configurable: true, value: 100 });
		browser.window.document.body.append(pane.element);
		await waitFor(() => pane.element.querySelectorAll('.ash-scm-graph-commit').length > 0);
		const viewport = graph.querySelector<HTMLElement>('.ash-scrollbar-viewport')!;
		const tree = graph.querySelector<HTMLElement>('.ash-scm-graph-tree')!;
		const reveal = menuService.getMenuActions(MenuId.SCMHistoryTitle, { arg: pane }).flatMap(([, actions]) => actions).find(action => action.id === 'workbench.scm.action.graph.revealCurrentHistoryItem')!;
		await reveal.run();
		assert.equal(focusedHistoryRow(tree)?.querySelector('.ash-scm-graph-subject')?.textContent, 'Commit 90', 'Locating HEAD loads the page containing an initially unloaded commit');
		viewport.scrollTop = 1100;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		await waitFor(() => graph.getAttribute('aria-busy') === 'false' && graph.querySelector<HTMLElement>('.ash-list')?.style.height === `${commits.length * 22}px`);
		viewport.scrollTop = 0;
		viewport.dispatchEvent(new browser.window.Event('scroll'));

		const initialRows = pane.element.querySelectorAll('.ash-scm-graph-commit').length;
		assert.ok(initialRows < commits.length);
		assert.equal(graph.querySelector<HTMLElement>('.ash-list')!.style.height, `${commits.length * 22}px`);

		const firstCommit = pane.element.querySelector<HTMLElement>('.ash-scm-graph-commit')!;
		const firstToolbar = firstCommit.querySelector('.ash-scm-graph-actions')!;
		const hoverCount = hoverTargets.length;
		focusHistoryContent(firstCommit);
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.equal(pane.element.querySelector('.ash-scm-graph-commit'), firstCommit, 'Scrolling within the same range retains the row');
		assert.equal(hoverTargets.length, hoverCount, 'Unchanged rows do not create more hover handles');
		assert.ok(!disposedHoverTargets.has(firstCommit));
		assert.equal(focusedHistoryRow(tree), historyTreeRow(firstCommit));

		Object.defineProperty(graph, 'clientHeight', { configurable: true, value: 320 });
		resizeCallback?.([{ borderBoxSize: [{ inlineSize: 320, blockSize: 320 }], contentRect: { width: 320, height: 320 } } as unknown as ResizeObserverEntry], {} as ResizeObserver);
		assert.ok(pane.element.querySelectorAll('.ash-scm-graph-commit').length > initialRows);
		assert.equal(pane.element.querySelector('.ash-scm-graph-commit'), firstCommit, 'Growing the viewport keeps existing rows');
		assert.equal(firstCommit.querySelector('.ash-scm-graph-actions'), firstToolbar);
		assert.equal(focusedHistoryRow(tree), historyTreeRow(firstCommit));
		hoverHandles.get(firstCommit)!.show();
		viewport.scrollTop = 264;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.ok(!firstCommit.isConnected, 'Leaving the overscan range removes the row');
		assert.ok(hiddenHoverTargets.has(firstCommit), 'Leaving the viewport hides the details card');
		assert.ok(!disposedHoverTargets.has(firstCommit), 'The bounded row cache retains the hover for reuse');
		const overlapping = [...pane.element.querySelectorAll<HTMLElement>('.ash-scm-graph-commit')].find(element => element.textContent?.includes('Commit 12'))!;
		focusHistoryContent(overlapping);
		viewport.scrollTop = 264;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		viewport.scrollTop = 286;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.ok(overlapping.isConnected, 'An overlapping visible row remains connected');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(overlapping));

		const list = graph.querySelector<HTMLElement>('.ash-list');
		assert.ok(list);
		viewport.scrollTop = 1000;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.ok([...pane.element.querySelectorAll('.ash-scm-graph-subject')].some((element) => element.textContent === 'Commit 45'));
		assert.ok(pane.element.querySelectorAll('.ash-scm-graph-commit').length < commits.length);
		viewport.scrollTop = 0;
		viewport.dispatchEvent(new browser.window.Event('scroll'));
		assert.equal(pane.element.querySelector('.ash-scm-graph-commit'), firstCommit, 'Returning reuses the cached commit');
		focusHistoryContent(firstCommit);
		pressHistoryKey(tree, 'End');
		assert.equal(focusedHistoryRow(tree)?.querySelector('.ash-scm-graph-subject')?.textContent, 'Commit 99', 'End reveals and focuses an initially virtualized commit');
		pressHistoryKey(tree, 'Home');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(firstCommit));
		pane.dispose();
		assert.equal(disposedHoverTargets.size, hoverTargets.length, 'Disposal releases visible and cached rows');
	} finally {
		Reflect.deleteProperty(globalThis, 'ResizeObserver');
		browser.window.close();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCMHistoryViewPane expands commit files and opens a selected change in the diff editor', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	const [{ ContextKeyService }, { MenuService }, { InstantiationService }, { CommandService }] = await Promise.all([
		import('../../../../../platform/contextkey/browser/contextKeyService.js'),
		import('../../../../../platform/actions/common/menuService.js'),
		import('../../../../../platform/instantiation/common/instantiationService.js'),
		import('../../../../../workbench/services/commands/common/commandService.js'),
	]);
	using contextKeyService = new ContextKeyService();
	using commandServices = new InstantiationService();
	const menuService = new MenuService(new CommandService(commandServices), contextKeyService);
	const objectId = '1'.repeat(40);
	const parentObjectId = '2'.repeat(40);
	let changeRequests = 0;
	let fileRequests = 0;
	let binary = false;
	const currentObjectId = (): string => binary ? '3'.repeat(40) : objectId;
	const gitService = {
		onDidBecomeReady: noEvent,
		onDidChangeActiveRepository: noEvent,
		status: async (): Promise<{ workspacePath: string; head: { type: string; name: string; objectId: string; upstream: undefined; }; changes: unknown[]; repositoryId: string; streamInstanceId: string; revision: number; historyRevision: number; }> => ({
			repositoryId: 'repo-1',
			streamInstanceId: 'git-graph-stream',
			historyRevision: 1,
			revision: 1,
			workspacePath: '.',
			head: { type: 'branch', name: 'main', objectId: currentObjectId(), upstream: undefined },
			changes: [],
		}),
		branches: async () => [],
		graph: async () => ({
			commits: [{ objectId: currentObjectId(), parentObjectIds: [parentObjectId], timestampSeconds: 1_753_000_000, subject: 'Change editor files' }],
			references: [{ name: 'main', objectId: currentObjectId(), kind: 'localBranch' as const, remoteName: undefined, current: true }, { name: 'history-tag', objectId: currentObjectId(), kind: 'tag' as const, remoteName: undefined, current: false }],
			remotes: [],
			hasMore: false,
			nextCursor: undefined,
		}),
		commitChanges: async () => {
			changeRequests += 1;
			return { parentObjectId, changes: [{ path: 'src/editor.ts', originalPath: undefined, status: 'modified' as const }] };
		},
		commitFile: async () => {
			fileRequests += 1;
			return binary ? { original: { kind: 'binary', bytes: new Uint8Array([0, 1]) }, modified: { kind: 'binary', bytes: new Uint8Array([0, 255]) } } : { original: { kind: 'text' as const, text: 'before\n' }, modified: { kind: 'text' as const, text: 'after\n' } };
		},
	} satisfies HistoryFixtureData;
	const opened: Array<{ readonly input: IResourceEditorInput; readonly options: EditorOpenOptions | undefined; readonly target?: EditorOpenTarget; }> = [];
	const editorService = testEditorService(opened);
	commandServices.registerInstance(IEditorService, editorService);
	const hoverService: IHoverService = {
		_serviceBrand: undefined,
		setupDelayedHover: () => testManagedHover(),
		setupHover: () => testManagedHover(),
		showHover: () => testManagedHover(),
		showManagedHover() { },
		showAndFocusLastHover() { },
		hideHover() { },
	};
	const contextMenus: Array<{
		readonly menuId: MenuId;
		readonly onHide?: (cancelled: boolean) => void;
		readonly contextKeyService?: IContextKeyService;
		readonly menuActionOptions?: { readonly arg?: unknown; readonly args?: readonly unknown[]; };
	}> = [];
	const contextMenuService = {
		showContextMenu: (options: { readonly menuId: MenuId; readonly menuActionOptions?: { readonly arg?: unknown; readonly args?: readonly unknown[]; }; }) => contextMenus.push(options),
	} as unknown as IContextMenuService;

	try {
		using history = createHistoryViewFixture(gitService);
		const { SCMHistoryViewPane } = await import('../../../../../workbench/contrib/scm/browser/scmHistoryViewPane.js');
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'ash.gitGraph.changes.test', title: 'Graph' }, history.viewService, menuService, contextMenuService, contextKeyService, hoverService, editorService, testResourceLabelService(), { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } }, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), history.scmService);
		pane.setVisible(true);
		browser.window.document.body.append(pane.element);
		await waitFor(() => pane.element.querySelector('.ash-scm-graph-commit') !== null);

		const commit = pane.element.querySelector<HTMLElement>('.ash-scm-graph-commit');
		assert.ok(commit);
		const tree = pane.element.querySelector<HTMLElement>('.ash-scm-graph-tree')!;
		commit.dispatchEvent(new browser.window.MouseEvent('contextmenu', { bubbles: true }));
		assert.equal(contextMenus[0]?.menuId, MenuId.SCMHistoryItemContext);
		const outside = browser.window.document.createElement('input');
		browser.window.document.body.append(outside);
		outside.focus();
		contextMenus[0].onHide?.(true);
		assert.equal(browser.window.document.activeElement, outside, 'Closing a history menu preserves focus transferred to another input');
		outside.remove();
		assert.equal((contextMenus[0]?.menuActionOptions?.arg as { readonly historyItemViewModel: { readonly historyItem: { readonly id: string; }; }; }).historyItemViewModel.historyItem.id, objectId);
		focusHistoryContent(commit);
		for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
			const event = pressHistoryKey(tree, 'Enter', modifiers);
			assert.equal(event.defaultPrevented, true, 'Modified Enter follows the shared tree accept policy');
			await waitFor(() => pane.element.querySelector('.ash-scm-graph-change') !== null);
			assert.equal(historyTreeRow(commit).getAttribute('aria-expanded'), 'true');
			pressHistoryKey(tree, 'Enter', modifiers);
			assert.equal(historyTreeRow(commit).getAttribute('aria-expanded'), 'false');
		}
		if (isMacintosh) { pressHistoryKey(tree, 'ArrowDown', { metaKey: true }); }
		else { commit.click(); }
		await waitFor(() => pane.element.querySelector('.ash-scm-graph-change') !== null);
		assert.equal(pane.element.querySelector('.ash-scm-graph-commit'), commit);
		assert.equal(focusedHistoryRow(tree), historyTreeRow(commit));
		assert.equal(changeRequests, 1);
		assert.equal(fileRequests, 0);
		assert.equal(historyTreeRow(commit).getAttribute('aria-expanded'), 'true');
		assert.equal(pane.element.querySelector('.ash-scm-graph-change-label .ash-icon-label-text')?.textContent, 'editor.ts');
		assert.equal(pane.element.querySelector('.ash-icon-label-description')?.textContent, 'src');
		assert.equal(pane.element.querySelector('.ash-scm-graph-change-label .ash-icon-label-icon')?.getAttribute('data-file-icon'), 'editor.ts');
		assert.equal(historyTreeRow(commit).getAttribute('aria-expanded'), 'true');
		const childGraph = pane.element.querySelector('.ash-scm-graph-change-row > .ash-scm-graph-graph')!;
		assert.ok(childGraph);
		assert.equal((childGraph as SVGSVGElement).style.height, '22px');
		assert.equal(childGraph.getAttribute('aria-hidden'), 'true');
		assert.ok([...childGraph.querySelectorAll('path')].every(path => path.getAttribute('d')?.endsWith('V 22')), 'Each flattened child row owns one swimlane segment');
		assert.equal(commit.style.getPropertyValue('--scm-graph-node-x'), '11px');
		assert.equal(commit.style.getPropertyValue('--scm-graph-content-x'), '26px');
		assert.ok(commit.querySelector(':scope > .ash-scm-graph-row > .ash-scm-graph-graph'));

		const change = pane.element.querySelector<HTMLButtonElement>('.ash-scm-graph-change');
		change?.dispatchEvent(new browser.window.MouseEvent('contextmenu', { bubbles: true }));
		assert.equal(contextMenus[1]?.menuId, MenuId.SCMHistoryItemChangeContext);
		assert.deepEqual(contextMenus[1]?.menuActionOptions?.arg && {
			itemId: (contextMenus[1].menuActionOptions.arg as { readonly historyItemViewModel: { readonly historyItem: { readonly id: string; }; }; }).historyItemViewModel.historyItem.id,
			path: (contextMenus[1].menuActionOptions.arg as { readonly historyItemChange: { readonly path: string; }; }).historyItemChange.path,
		}, { itemId: objectId, path: 'src/editor.ts' });
		pressHistoryKey(tree, 'F10', { shiftKey: true });
		assert.equal(contextMenus[2]?.menuId, MenuId.SCMHistoryItemChangeContext);
		assert.equal(focusedHistoryRow(tree), historyTreeRow(change!));
		change?.click();
		await waitFor(() => opened.length === 1);
		assert.equal(fileRequests, 1);
		assert.equal(opened[0].input.contentType, 'application/vnd.stanza.editor-diff');
		assert.equal(opened[0].input.label, 'editor.ts (2222222) ↔ editor.ts (1111111)');
		assert.equal(opened[0].options?.pinned, false);

		change?.dispatchEvent(new browser.window.MouseEvent('dblclick', { bubbles: true, detail: 2 }));
		await waitFor(() => opened.length === 2);
		assert.equal(fileRequests, 2);
		assert.equal(opened[1].options?.pinned, true);
		pressHistoryKey(tree, ' ');
		await waitFor(() => opened.length === 3);
		assert.deepEqual(opened[2].options, { pinned: false, preserveFocus: true });
		pressHistoryKey(tree, 'Enter', { altKey: true });
		assert.equal(opened.length, 3);
		const openFile = menuService.getMenuActions(MenuId.SCMHistoryItemChangeContext, contextMenus[2].menuActionOptions, contextMenus[2].contextKeyService).flatMap(([, actions]) => actions).find(action => action.id === 'workbench.scm.action.graph.openFile')!;
		assert.equal(openFile.enabled, true);
		const inlineOpenFile = change?.parentElement?.querySelector<HTMLButtonElement>('[data-action-id="workbench.scm.action.graph.openFile"] > button');
		assert.ok(inlineOpenFile);
		inlineOpenFile.click();
		await waitFor(() => opened.length === 4);
		assert.equal(historyTreeRow(commit).getAttribute('aria-expanded'), 'true', 'File actions do not toggle their commit');
		assert.equal(opened[3].input.label, 'editor.ts (1111111)');
		assert.equal(opened[3].input.initialText, 'after\n');
		assert.equal(opened[3].input.readOnly, true);
		focusHistoryContent(change!);
		commit.click();
		assert.equal(historyTreeRow(commit).getAttribute('aria-expanded'), 'false');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(commit), 'Collapsing a focused child returns focus to its commit');
		assert.ok(!change?.isConnected);
		change?.click();
		assert.equal(opened.length, 4, 'Collapsing files disposes their action listeners');
		commandServices.registerInstance(IViewsService, { getActiveViewWithId: (id: string) => id === 'ash.gitGraph' ? pane : null } as unknown as IViewsService);
		await new CommandService(commandServices).executeCommand('workbench.scm.action.graph.setTreeViewMode');
		assert.equal(historyUiServices.get(IStorageService).get('scm.graphView.viewMode', StorageScope.WORKSPACE), 'tree');
		commit.click();
		await waitFor(() => pane.element.querySelector('.ash-scm-graph-folder') !== null);
		const folder = (): HTMLElement => pane.element.querySelector('.ash-scm-graph-folder')!;
		assert.equal(folder().textContent?.trim(), 'src');
		assert.equal(historyTreeRow(folder()).getAttribute('aria-level'), '2');
		focusHistoryContent(commit);
		pressHistoryKey(tree, 'ArrowRight');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(folder()), 'Right Arrow enters an expanded commit');
		pressHistoryKey(tree, 'ArrowRight');
		assert.ok(focusedHistoryRow(tree)?.querySelector('.ash-scm-graph-change'));
		await waitFor(() => opened.length === 5);
		assert.deepEqual(opened[4].options, { pinned: false, preserveFocus: true }, 'Keyboard navigation previews the focused file');
		const child = tree;
		const pageKey = new browser.window.KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true });
		child.dispatchEvent(pageKey);
		assert.ok(focusedHistoryRow(tree)?.querySelector('.ash-scm-graph-change'), 'PageDown stops at the last visible file');
		assert.equal(pageKey.defaultPrevented, true);
		focusHistoryContent(folder());
		pressHistoryKey(tree, 'ArrowRight');
		await waitFor(() => opened.length === 6);
		assert.deepEqual(opened[5].options, { pinned: false, preserveFocus: true });
		pressHistoryKey(tree, 'ArrowLeft');
		assert.equal(focusedHistoryRow(tree), historyTreeRow(folder()));
		folder().click();
		assert.equal(historyTreeRow(folder()).getAttribute('aria-expanded'), 'false');
		assert.equal(pane.element.querySelector('.ash-scm-graph-change'), null, 'Collapsed folder children leave the flattened tree');
		pressHistoryKey(tree, 'ArrowRight');
		assert.equal(historyTreeRow(folder()).getAttribute('aria-expanded'), 'true');
		await new CommandService(commandServices).executeCommand('workbench.scm.action.graph.setListViewMode');
		assert.equal(pane.element.querySelector('.ash-scm-graph-folder'), null);
		// History content is immutable; publish a new commit for the binary comparison.
		binary = true;
		await pane.runTitleOperation();
		const binaryCommit = pane.element.querySelector<HTMLElement>(`[data-history-item-id="${currentObjectId()}"]`)!;
		assert.ok(binaryCommit);
		binaryCommit.click();
		await waitFor(() => pane.element.querySelector('.ash-scm-graph-change') !== null);
		const binaryChange = pane.element.querySelector<HTMLButtonElement>('.ash-scm-graph-change')!;
		binaryChange.click();
		await waitFor(() => opened.length === 7);
		assert.equal(opened[6].input.contentType, 'application/vnd.ash.binary-diff');
		const sides = opened[6].input as IResourceEditorInput & { readonly modified: IResourceEditorInput; };
		assert.deepEqual(sides.modified.initialBytes, new Uint8Array([0, 255]));
		pressHistoryKey(tree, 'F10', { shiftKey: true });
		const binaryOpen = menuService.getMenuActions(MenuId.SCMHistoryItemChangeContext, contextMenus[3].menuActionOptions, contextMenus[3].contextKeyService).flatMap(([, actions]) => actions).find(action => action.id === 'workbench.scm.action.graph.openFile')!;
		await binaryOpen.run();
		assert.equal(opened.length, 8);
		assert.deepEqual(opened[7].input.initialBytes, new Uint8Array([0, 255]));
		assert.equal(opened[7].input.readOnly, true);
		assert.equal(pane.element.querySelector('[aria-label="history-tag"]'), null, 'Default badges follow the chosen history references');
		await historyConfiguration.updateValue('scm.graph.badges', 'all');
		assert.equal(pane.element.querySelector('[aria-label="history-tag"]')?.getAttribute('aria-label'), 'history-tag');
		await assert.rejects(historyConfiguration.updateValue('scm.graph.badges', 'invalid'));
		await historyConfiguration.updateValue('scm.graph.badges', 'filter');
		assert.equal(pane.element.querySelector('[aria-label="history-tag"]'), null);
		const choosing = new CommandService(commandServices).executeCommand('workbench.scm.action.graph.pickHistoryItemRefs');
		await waitFor(() => (historyQuickInput.currentQuickInput as IQuickPick<IQuickPickItem> | undefined)?.items.length === 4);
		const referencePicker = historyQuickInput.currentQuickInput as IQuickPick<IQuickPickItem>;
		assert.deepEqual(referencePicker.selectedItems.map(item => item.label), ['Auto (current branch, upstream and base branch)']);
		assert.deepEqual(referencePicker.activeItems, referencePicker.selectedItems, 'A fresh workspace focuses its default Auto choice');
		assert.deepEqual(referencePicker.items.map(item => 'type' in item ? { type: item.type, label: item.label } : { label: item.label, iconClass: item.iconClass }), [
			{ label: 'Auto (current branch, upstream and base branch)', iconClass: undefined },
			{ label: 'All References', iconClass: undefined },
			{ type: 'separator', label: 'Branches' },
			{ label: 'main', iconClass: 'ash-icon ash-icon-git-branch' },
		]);
		const all = referencePicker.items.find((item): item is IQuickPickItem => !('type' in item) && item.label === 'All References');
		assert.ok(all);
		referencePicker.selectedItems = [all];
		await historyQuickInput.accept();
		await choosing;
		assert.match(historyUiServices.get(IStorageService).get('scm.graphView.referencesFilter', StorageScope.WORKSPACE)!, /all/);
		pane.dispose();
		change?.click();
		assert.equal(opened.length, 8);
		commit.dispatchEvent(new browser.window.MouseEvent('contextmenu', { bubbles: true }));
		change?.dispatchEvent(new browser.window.MouseEvent('contextmenu', { bubbles: true }));
		assert.equal(contextMenus.length, 4);
	} finally {
		browser.window.close();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
	}
});

test('SCM history opens a commit multi-diff from its inline action and context menu', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	using services = new InstantiationService();
	using contextKeys = new (await import('../../../../../platform/contextkey/browser/contextKeyService.js')).ContextKeyService();
	using notifications = new TestNotificationService();
	const { MenuService } = await import('../../../../../platform/actions/common/menuService.js');
	const commands = new CommandService(services);
	const menus = new MenuService(commands, contextKeys);
	const objectId = '1'.repeat(40);
	const parentId = '2'.repeat(40);
	const opened: Array<{ readonly input: IResourceEditorInput; readonly options: EditorOpenOptions | undefined; readonly target?: EditorOpenTarget; }> = [];
	services.registerInstance(IEditorService, testEditorService(opened));
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, task) => task({ report() { } }) });
	const requests: Array<{ readonly id: string; readonly path?: string; readonly repository?: string; }> = [];
	const changes = [
		{ path: 'modified.ts', status: 'modified', originalPath: undefined },
		{ path: 'added.ts', status: 'added', originalPath: undefined },
		{ path: 'deleted.ts', status: 'deleted', originalPath: undefined },
		{ path: 'renamed.ts', status: 'renamed', originalPath: 'old.ts' },
		{ path: 'image.png', status: 'modified', originalPath: undefined },
	];
	const git = {
		status: async () => ({ repositoryId: 'repo-1', head: { type: 'branch', name: 'main', objectId } }),
		branches: async () => [],
		graph: async () => ({ commits: [{ objectId, parentObjectIds: [parentId, '3'.repeat(40)], subject: 'Review commit', timestampSeconds: 1 }], references: [], remotes: [], hasMore: false }),
		commitChanges: async (id: string, repository?: string) => {
			requests.push({ id, repository });
			return { parentObjectId: parentId, changes };
		},
		commitFile: async (id: string, path: string, repository?: string) => {
			requests.push({ id, path, repository });
			return {
				original: path === 'added.ts' ? { kind: 'missing' } : path === 'image.png' ? { kind: 'binary' } : { kind: 'text', text: 'before\n' },
				modified: path === 'deleted.ts' ? { kind: 'missing' } : path === 'image.png' ? { kind: 'binary' } : { kind: 'text', text: 'after\n' },
			};
		},
	} satisfies HistoryFixtureData;
	const { SCMHistoryViewPane } = await import('../../browser/scmHistoryViewPane.js');
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using history = createHistoryViewFixture(git);
		services.registerInstance(ISCMService, history.scmService);
		const hover: IHoverService = {
			_serviceBrand: undefined,
			setupDelayedHover: () => testManagedHover(),
			setupHover: () => testManagedHover(),
			showHover: () => testManagedHover(),
			showManagedHover() { },
			showAndFocusLastHover() { },
			hideHover() { }
		};
		await import('../../browser/scm.contribution.js');
		using historyConfiguration = new InMemoryConfigurationService();
		using historyUiServices = createTestComponentServices(undefined, undefined, browser.window.document);
		using historyQuickInput = new TestQuickInputService({ container: browser.window.document.body });
		using pane = createTestSCMHistoryViewPane(SCMHistoryViewPane, browser.window.document.body, { id: 'history-multidiff', title: 'Graph' }, history.viewService, menus, testContextMenuProvider as IContextMenuService, contextKeys, hover, testEditorService(opened), testResourceLabelService(), { _serviceBrand: undefined, show: () => false, getOpenAriaHint: () => undefined, disableHint: async () => { }, showAccessibleViewHelp: () => { }, dispose() { }, [Symbol.dispose]() { } }, { _serviceBrand: undefined, container: browser.window.document.body, show: () => true, hide() { }, layout() { } }, testHistoryClipboard, testHistoryOpener, historyConfiguration, historyQuickInput, historyUiServices.get(IStorageService), history.scmService);
		pane.setVisible(true);
		browser.window.document.body.append(pane.element);
		await waitFor(() => pane.element.querySelector('.ash-scm-graph-actions button') !== null);
		const commit = pane.element.querySelector<HTMLElement>('.ash-scm-graph-commit')!.closest<HTMLElement>('[role="treeitem"]')!;
		const button = commit.querySelector<HTMLButtonElement>('[data-action-id="workbench.scm.action.graph.viewChanges"] > button')!;
		assert.equal(button.getAttribute('aria-label'), '打开更改');
		assert.match(pane.element.querySelector('[role="tree"]')!.getAttribute('aria-description')!, /使用 Tab 移至引用标记、“打开更改”和“打开文件”/);
		button.click();
		await waitFor(() => opened.length === 1);
		assert.equal(commit.getAttribute('aria-expanded'), 'false', 'Opening the multi-diff does not expand the commit');
		const input = opened[0].input;
		assert.ok(isMultiDiffEditorInput(input));
		const serialized = JSON.parse(JSON.stringify(EditorInputSerializers.serialize(input)));
		assert.deepEqual(EditorInputSerializers.serialize(EditorInputSerializers.deserialize(serialized)), serialized);
		assert.deepEqual(input.items.map(item => ({ label: item.label, before: item.original.initialText, after: item.modified.initialText, readOnly: [item.original.readOnly, item.modified.readOnly] })), [
			{ label: 'modified.ts', before: 'before\n', after: 'after\n', readOnly: [true, true] },
			{ label: 'added.ts', before: '', after: 'after\n', readOnly: [true, true] },
			{ label: 'deleted.ts', before: 'before\n', after: '', readOnly: [true, true] },
			{ label: 'old.ts → renamed.ts', before: 'before\n', after: 'after\n', readOnly: [true, true] },
			{ label: 'image.png', before: '', after: '', readOnly: [true, true] },
		]);
		assert.ok(input.items[3].original.resource.path.endsWith('/old.ts'));
		assert.ok(input.items[0].original.resource.path.includes(parentId));
		assert.deepEqual(opened[0].options, { pinned: true });
		assert.equal(input.items[4].binary, true);
		assert.deepEqual(notifications.model.getNotifications(), []);
		assert.equal(requests.length, 6);
		assert.ok(requests.every(request => request.id === objectId && request.repository === 'repo-1'));
		const historyItem = (await history.viewService.activeRepository!.provider.historyProvider!.provideHistoryItems({ limit: 1 }))![0];
		const context = JSON.parse(JSON.stringify({ repository: { provider: { id: 'repo-1', providerId: 'git' } }, historyItemViewModel: { historyItem }, type: 'historyItemViewModel' }));
		const action = menus.getMenuActions(MenuId.SCMHistoryItemContext, { arg: context }).flatMap(([, actions]) => actions).find(action => action.id === 'workbench.scm.action.graph.viewChanges')!;
		await action.run();
		assert.equal(opened.length, 2);
		assert.equal(opened[1].input.resource.toString(), input.resource.toString());
		pane.dispose();
		button.click();
		assert.equal(opened.length, 2);
	} finally {
		resetNlsResolver();
		browser.window.close();
		for (const name of installedGlobals) { Reflect.deleteProperty(globalThis, name); }
	}
});

type ResourceGroupMenuFixture = DisposableStore & {
	readonly services: InstantiationService;
	readonly scm: SCMService;
	readonly openedViews: readonly string[];
	readonly viewHost: { getViewWithId: () => ScmViewPane; openView: (id: string) => Promise<ScmViewPane | undefined>; };
	readonly browser: JSDOM;
	readonly pane: ScmViewPane;
	readonly tree: HTMLElement;
	readonly views: SCMViewService;
	readonly menus: MenuService;
	readonly commands: CommandService;
	readonly group: (label: string) => HTMLElement;
	readonly folder: (label: string, groupLabel?: string) => HTMLElement;
	readonly key: (value: string, shiftKey?: boolean) => void;
	readonly lastMenu: () => IContextMenuDelegate;
	readonly menuCount: () => number;
	readonly hideMenu: () => void;
	readonly layoutMenu: () => void;
	readonly refresh: (label?: string) => void;
	readonly resourceReads: (label: string) => number;
	readonly removeGroup: (label: string) => void;
	readonly resourceCalls: Array<{ path: string; options?: IEditorOptions; sideBySide?: boolean; }>;
	readonly setBusy: (value: boolean) => void;
};

async function createResourceGroupMenuFixture(renderContextMenu = false, groupLabels: readonly string[] = ['Staged Changes', 'Changes']): Promise<ResourceGroupMenuFixture> {
	const resources = new DisposableStore();
	const browser = new JSDOM('<!doctype html><body></body>');
	const globals = installDomGlobals(browser);
	const disposeDom = (): void => {
		browser.window.close();
		for (const name of globals) {
			Reflect.deleteProperty(globalThis, name);
		}
	};
	resources.add(toDisposable(disposeDom));
	try {
		await import('../../browser/scm.contribution.js');
		const { ScmViewPane } = await import('../../browser/scmViewPane.js');
		const dependencies = resources.add(createTestEditorServices(undefined, undefined, browser.window.document));
		const services = resources.add(dependencies.createChild());
		services.registerInstance(ILayoutService, { mainContainer: browser.window.document.body } as unknown as ILayoutService);
		const scm = resources.add(new SCMService());
		const views = resources.add(new SCMViewService(scm, emptyEditorServiceState));
		const changes = resources.add(new Emitter<void>());
		const resourceCalls: ResourceGroupMenuFixture['resourceCalls'] = [];
		let isBusy = false;
		const resource = (path: string) => ({
			sourceUri: URI.file(`/workspace/${path}`), path,
			decorations: { badge: 'M', tooltip: 'Modified', kind: 'modified' },
			openLabel: `Open ${path}`,
			actions: [{ id: `stage:${path}`, label: 'Stage Changes', tooltip: 'Stage Changes', enabled: true, run: () => { resourceCalls.push({ path }); } }],
			open: async (options: IEditorOptions, sideBySide: boolean) => { resourceCalls.push({ path, options, sideBySide }); },
		});
		const resourceReads = new Map<string, number>();
		let groups: readonly ISCMResourceGroup[] = groupLabels.map((label, index) => {
			const entries = [resource('root.ts'), resource('src/one.ts'), resource('src/nested/two.ts'), resource('other/three.ts')];
			return {
				id: String(index), label, actions: [], get resources() {
					resourceReads.set(label, (resourceReads.get(label) ?? 0) + 1);
					return entries;
				}
			};
		});
		resources.add(scm.registerSCMProvider({
			...testSCMProvider('first', 'first'), rootUri: URI.file('/workspace'),
			get groups() { return groups; }, onDidChangeResources: changes.event,
			get isBusy() { return isBusy; },
		}));
		resources.add(scm.registerSCMProvider({
			...testSCMProvider('second', 'second'), rootUri: URI.file('/workspace'),
			// Reusing a group object must not let a captured menu retarget another repository.
			groups,
		}));
		services.registerInstance(ISCMService, scm);
		services.registerInstance(ISCMViewService, views);
		const commands = resources.add(new CommandService(services));
		services.registerInstance(ICommandService, commands);
		const contextKeys = services.get(IContextKeyService);
		const menus = new MenuService(commands, contextKeys);
		services.registerInstance(IMenuService, menus);
		let menu: IContextMenuDelegate | undefined;
		let menuCount = 0;
		let contextView: BrowserContextViewService | undefined;
		let contextMenu: BrowserContextMenuService | undefined;
		if (renderContextMenu) {
			// jsdom has no geometry; focus and menu events still use the production owners.
			Object.defineProperties(browser.window.Element.prototype, {
				getClientRects: { configurable: true, value: () => [{}] },
				scrollTo: { configurable: true, value(): void { } },
			});
			contextView = resources.add(new BrowserContextViewService(browser.window.document.body));
			services.registerInstance(IContextViewService, contextView);
		}
		services.registerInstance(IContextMenuService, {
			_serviceBrand: undefined,
			contextMenuStyle: 'custom' as const,
			onDidShowContextMenu: contextMenu?.onDidShowContextMenu ?? Event.None,
			onDidHideContextMenu: contextMenu?.onDidHideContextMenu ?? Event.None,
			showContextMenu: delegate => {
				menu = transformContextMenuDelegate(delegate, menus, contextKeys);
				menuCount++;
				contextMenu?.showContextMenu(delegate);
			},
			hideContextMenu: () => {
				if (contextMenu) contextMenu.hideContextMenu();
				else menu?.onHide?.(true);
			},
		});
		const { registerCodeEditorServices } = await import('../../../../../editor/test/browser/testCodeEditor.js');
		registerCodeEditorServices(services);
		if (renderContextMenu) contextMenu = resources.add(services.createInstance(BrowserContextMenuService));
		const pane = resources.add(services.createInstance(ScmViewPane, browser.window.document.body, { id: VIEW_PANE_ID, title: 'Changes' }));
		pane.viewMode = 'tree';
		const openedViews: string[] = [];
		const viewHost: ResourceGroupMenuFixture['viewHost'] = {
			getViewWithId: () => pane,
			openView: async (id: string) => { openedViews.push(id); pane.setVisible(true); return pane; },
		};
		services.registerInstance(IViewsService, viewHost as unknown as IViewsService);
		browser.window.document.body.append(pane.element);
		pane.setVisible(true);
		const tree = pane.element.querySelector<HTMLElement>('[role="tree"]')!;
		const group = (label: string): HTMLElement => [...tree.querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="1"]')].find(row => row.querySelector('.ash-scm-section-label')?.textContent === label)!;
		const folder = (label: string, groupLabel = 'Changes'): HTMLElement => {
			const rows = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
			const following = rows.slice(rows.indexOf(group(groupLabel)) + 1);
			const end = following.findIndex(row => row.getAttribute('aria-level') === '1');
			return following.slice(0, end < 0 ? following.length : end).find(row => row.querySelector('.ash-scm-folder .ash-icon-label-text')?.textContent === label)!;
		};
		return Object.assign(resources, {
			browser, pane, tree, views, menus, commands, group, folder, services, scm, openedViews, viewHost,
			key: (value: string, shiftKey = false) => { tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true })); },
			lastMenu: (): IContextMenuDelegate => { assert.ok(menu, 'The real group input must open a context menu'); return menu; },
			menuCount: () => menuCount,
			hideMenu: () => services.get(IContextMenuService).hideContextMenu(),
			layoutMenu: () => contextView?.layout(),
			refresh: (label?: string) => {
				groups = groups.map(group => label !== undefined && group.label !== label ? group : { ...group, resources: [...group.resources, resource('src/added.ts')] });
				changes.fire();
			},
			resourceReads: (label: string) => resourceReads.get(label) ?? 0,
			removeGroup: (label: string) => { groups = groups.filter(group => group.label !== label); changes.fire(); },
			resourceCalls,
			setBusy: (value: boolean) => { isBusy = value; },
		});
	} catch (error) {
		resources.dispose();
		throw error;
	}
}

test('SCM retains the other group projection and focus during a flat list refresh', async () => {
	using fixture = await createResourceGroupMenuFixture();
	fixture.pane.viewMode = 'list';
	const staged = fixture.group('Staged Changes');
	const button = fixture.tree.querySelector<HTMLButtonElement>('[aria-label="Open src/one.ts"]')!;
	button.focus();
	const reads = fixture.resourceReads('Staged Changes');
	fixture.refresh('Changes');
	assert.equal(fixture.resourceReads('Staged Changes'), reads);
	assert.equal(fixture.group('Staged Changes'), staged);
	assert.equal(fixture.browser.window.document.activeElement, button);
	assert.ok(fixture.tree.querySelector('[aria-label="Open src/added.ts"]'));
	assert.equal(fixture.tree.querySelector('.ash-scm-folder'), null);
});

test('SCM pane focus enters the commit input and restores the focused resource instead of the pane root', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { pane, tree, browser, key } = fixture;
	pane.focus();
	assert.equal(browser.window.document.activeElement, pane.element.querySelector('.ash-scm-input .stanza-editor-input'));
	tree.focus();
	key('Home');
	const focusedResource = tree.getAttribute('aria-activedescendant');
	assert.ok(focusedResource);
	const outside = browser.window.document.createElement('button');
	browser.window.document.body.append(outside);
	outside.focus();
	pane.focus();
	assert.equal(browser.window.document.activeElement, tree);
	assert.equal(tree.getAttribute('aria-activedescendant'), focusedResource);
});

for (const mode of ['tree', 'list'] as const) {
	test(`SCM resource group navigation cycles through rendered groups in ${mode} mode without expanding them`, async () => {
		using fixture = await createResourceGroupMenuFixture(false, ['Merge Changes', 'Staged Changes', 'Changes']);
		const { tree, group, commands, key } = fixture;
		fixture.pane.viewMode = mode;
		tree.focus();
		key('Home');
		key('ArrowLeft');
		const first = group('Merge Changes');
		const expansion = first.getAttribute('aria-expanded');
		for (const [command, label] of [
			['focusPreviousResourceGroup', 'Changes'],
			['focusNextResourceGroup', 'Merge Changes'],
			['focusNextResourceGroup', 'Staged Changes'],
			['focusNextResourceGroup', 'Changes'],
			['focusNextResourceGroup', 'Merge Changes'],
		]) {
			await commands.executeCommand(`workbench.scm.action.${command}`);
			assert.equal(tree.getAttribute('aria-activedescendant'), group(label!).id);
			assert.deepEqual([...tree.querySelectorAll('[aria-selected="true"]')].map(row => row.id), [group(label!).id]);
			assert.equal(fixture.browser.window.document.activeElement, tree);
			assert.equal(first.getAttribute('aria-expanded'), expansion);
		}
		assert.deepEqual(fixture.openedViews, Array(5).fill(VIEW_PANE_ID));
		for (const id of ['workbench.scm.action.focusPreviousResourceGroup', 'workbench.scm.action.focusNextResourceGroup']) {
			assert.ok(CommandsRegistry.hasCommand(id));
			assert.equal(KeybindingsRegistry.getKeybindings().some(rule => 'command' in rule && rule.command === id), false);
			assert.equal(fixture.menus.getMenuActions(MenuId.CommandPalette).flatMap(([, actions]) => actions).some(action => action.id === id), false);
		}
	});
}

test('SCM resource group navigation starts at the first group from a file, folder or outside tree focus', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { tree, commands, key, group } = fixture;
	for (const direction of ['focusPreviousResourceGroup', 'focusNextResourceGroup']) {
		for (const steps of [1, 2, 3]) {
			tree.focus();
			key('Home');
			for (let index = 0; index < steps; index++) key('ArrowDown');
			await commands.executeCommand(`workbench.scm.action.${direction}`);
			assert.equal(tree.getAttribute('aria-activedescendant'), group('Staged Changes').id);
		}
		await commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
		const input = fixture.browser.window.document.createElement('input');
		fixture.browser.window.document.body.append(input);
		input.focus();
		await commands.executeCommand(`workbench.scm.action.${direction}`);
		assert.equal(tree.getAttribute('aria-activedescendant'), group('Staged Changes').id);
		input.remove();
	}
});

test('SCM resource group navigation handles zero and one group without changing a focused single group', async () => {
	using fixture = await createResourceGroupMenuFixture(false, ['Changes']);
	const { tree, commands, key, group } = fixture;
	await commands.executeCommand('workbench.scm.action.focusPreviousResourceGroup');
	assert.equal(tree.getAttribute('aria-activedescendant'), group('Changes').id);
	key('ArrowLeft');
	const before = tree.outerHTML;
	await commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
	assert.equal(tree.outerHTML, before);
	fixture.removeGroup('Changes');
	await commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
	await commands.executeCommand('workbench.scm.action.focusPreviousResourceGroup');
	assert.equal(tree.querySelectorAll('[role="treeitem"]').length, 0);
});

test('SCM resource group navigation follows replacement snapshots and the repository selected while the view opens', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { commands, tree, group } = fixture;
	await commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
	fixture.refresh();
	await commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
	assert.equal(tree.getAttribute('aria-activedescendant'), group('Changes').id);
	fixture.removeGroup('Changes');
	await commands.executeCommand('workbench.scm.action.focusPreviousResourceGroup');
	assert.equal(tree.getAttribute('aria-activedescendant'), group('Staged Changes').id);
	const opening = new DeferredPromise<ScmViewPane>();
	fixture.viewHost.openView = () => opening.p;
	const outside = fixture.browser.window.document.createElement('input');
	fixture.browser.window.document.body.append(outside);
	outside.focus();
	const operation = commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
	fixture.views.selectRepository('second');
	await opening.complete(fixture.pane);
	await operation;
	assert.equal(tree.getAttribute('aria-activedescendant'), group('Staged Changes').id);
	assert.deepEqual(JSON.parse(group('Staged Changes').getAttribute('data-tree-id')!), ['second', '0']);
});

test('SCM resource group navigation ignores unavailable views and disposed panes', async () => {
	using fixture = await createResourceGroupMenuFixture();
	fixture.viewHost.openView = async () => undefined;
	await fixture.commands.executeCommand('workbench.scm.action.focusNextResourceGroup');
	fixture.viewHost.openView = async () => fixture.pane;
	fixture.pane.dispose();
	const outside = fixture.browser.window.document.createElement('input');
	fixture.browser.window.document.body.append(outside);
	outside.focus();
	await fixture.commands.executeCommand('workbench.scm.action.focusPreviousResourceGroup');
	assert.equal(fixture.browser.window.document.activeElement, outside);
});

test('SCM resource group navigation help reuses tree instructions and restores only a visible owned focus target', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'scm' && implementation.type === AccessibleViewType.Help)!;
	fixture.tree.focus();
	const provider = help.getProvider(fixture.services)!;
	assert.match(provider.provideContent(), /<keybinding:workbench.scm.action.focusPreviousResourceGroup>/);
	assert.match(provider.provideContent(), /<keybinding:workbench.scm.action.focusNextResourceGroup>/);
	fixture.browser.window.document.body.focus();
	provider.dispose();
	assert.equal(fixture.browser.window.document.activeElement, fixture.tree);
	const hidden = help.getProvider(fixture.services)!;
	fixture.pane.setVisible(false);
	const outside = fixture.browser.window.document.createElement('input');
	fixture.browser.window.document.body.append(outside);
	outside.focus();
	hidden.dispose();
	hidden.dispose();
	assert.equal(fixture.browser.window.document.activeElement, outside);
	assert.equal(help.getProvider(fixture.services), undefined);
	fixture.pane.setVisible(true);
	fixture.tree.focus();
	const removed = help.getProvider(fixture.services)!;
	fixture.pane.dispose();
	outside.focus();
	removed.dispose();
	assert.equal(fixture.browser.window.document.activeElement, outside);
});

test('SCM resource group navigation help preserves welcome content and Chinese instructions', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using fixture = await createResourceGroupMenuFixture(true);
		const help = AccessibleViewRegistry.getImplementations().find(implementation => implementation.name === 'scm' && implementation.type === AccessibleViewType.Help)!;
		fixture.tree.focus();
		using provider = help.getProvider(fixture.services)!;
		assert.match(provider.provideContent(), /上一个资源分组/);
		assert.match(provider.provideContent(), /右键点击文件或按 Shift\+F10/);
		assert.match(provider.provideContent(), /<keybinding:workbench.scm.action.focusNextResourceGroup>/);
		fixture.scm.getRepository('first')!.dispose();
		fixture.scm.getRepository('second')!.dispose();
		using welcome = help.getProvider(fixture.services)!;
		assert.match(welcome.provideContent(), /源代码管理尚无仓库/);
		assert.doesNotMatch(welcome.provideContent(), /focusNextResourceGroup/);
	} finally {
		resetNlsResolver();
	}
});

test('Open Changes retains both selected groups for the same file', async () => {
	using fixture = await createResourceGroupMenuFixture();
	fixture.pane.viewMode = 'list';
	const openedGroups: string[] = [];
	for (const group of fixture.views.activeRepository!.provider.groups) {
		const file = group.resources.find(resource => resource.path === 'root.ts')!;
		const open = file.open.bind(file);
		file.open = (options, sideBySide) => {
			openedGroups.push(group.label);
			return open(options, sideBySide);
		};
	}
	const buttons = fixture.tree.querySelectorAll<HTMLButtonElement>('[aria-label="Open root.ts"]');
	assert.equal(buttons.length, 2);
	for (const button of buttons) button.dispatchEvent(new fixture.browser.window.MouseEvent('click', { bubbles: true, ctrlKey: true, metaKey: true }));
	assert.equal(fixture.tree.querySelectorAll('[aria-selected="true"]').length, 2);
	assert.equal(fixture.resourceCalls.length, 0);
	buttons[1].dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { bubbles: true }));
	await fixture.lastMenu().getActions().find(action => action.id === 'scm.openChange')!.run();
	assert.deepEqual(openedGroups.sort(), ['Changes', 'Staged Changes']);
	assert.deepEqual(fixture.resourceCalls.map(call => call.path), ['root.ts', 'root.ts']);
});

test('SCM file context menus navigate changes, run provider actions and pass the clicked URI to file commands in both layouts', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const commands: Array<{ id: string; uri: unknown; }> = [];
	for (const id of ['copyFilePath', 'copyRelativeFilePath', 'revealInExplorer']) {
		fixture.add(CommandsRegistry.register(id, (_accessor, uri) => { commands.push({ id, uri }); }));
	}
	for (const mode of ['list', 'tree'] as const) {
		fixture.pane.viewMode = mode;
		const file = fixture.tree.querySelector<HTMLElement>('[aria-label="Open root.ts"]')!;
		file.dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { button: 2, clientX: 31, clientY: 47, bubbles: true, cancelable: true }));
		const menu = fixture.lastMenu();
		assert.deepEqual(menu.getAnchor(), { x: 31, y: 47, targetWindow: fixture.browser.window });
		const actions = menu.getActions().filter(action => action.id !== Separator.ID);
		assert.deepEqual(actions.map(action => action.id), ['scm.openChange', 'scm.openChangeToSide', 'stage:root.ts', 'revealInExplorer', 'copyFilePath', 'copyRelativeFilePath']);
		for (const action of actions) await action.run();
	}
	assert.deepEqual(fixture.resourceCalls, Array.from({ length: 2 }, () => [
		{ path: 'root.ts', options: { pinned: true, preserveFocus: false }, sideBySide: false },
		{ path: 'root.ts', options: { pinned: true, preserveFocus: false }, sideBySide: true },
		{ path: 'root.ts' },
	]).flat());
	assert.deepEqual(commands.map(call => ({ id: call.id, path: (call.uri as URI).fsPath })), Array.from({ length: 2 }, () => [
		{ id: 'revealInExplorer', path: URI.file('/workspace/root.ts').fsPath },
		{ id: 'copyFilePath', path: URI.file('/workspace/root.ts').fsPath },
		{ id: 'copyRelativeFilePath', path: URI.file('/workspace/root.ts').fsPath },
	]).flat());
});

test('SCM file menus work from tree and button keyboard focus and restore focus on Escape', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	fixture.tree.querySelector<HTMLButtonElement>('[aria-label="Open root.ts"]')!.click();
	fixture.tree.focus();
	fixture.resourceCalls.length = 0;
	const focused = fixture.tree.getAttribute('aria-activedescendant');
	fixture.key('F10', true);
	assert.equal(fixture.browser.window.document.activeElement?.getAttribute('role'), 'menu');
	fixture.browser.window.document.querySelector<HTMLElement>('[role="menu"]')!.dispatchEvent(new fixture.browser.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(fixture.browser.window.document.activeElement, fixture.tree);
	assert.equal(fixture.tree.getAttribute('aria-activedescendant'), focused);
	assert.deepEqual(fixture.resourceCalls, []);
	const button = fixture.tree.querySelector<HTMLButtonElement>('[aria-label="Open root.ts"]')!;
	button.focus();
	button.dispatchEvent(new fixture.browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
	assert.equal(fixture.menuCount(), 2);
	fixture.hideMenu();
	assert.equal(fixture.browser.window.document.activeElement, button);
});

test('SCM file menus reject busy, replaced, switched and disposed resource contexts', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const openMenu = (): readonly IAction[] => {
		fixture.tree.querySelector('[aria-label="Open root.ts"]')!.dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
		return fixture.lastMenu().getActions().filter(action => action.id !== Separator.ID);
	};
	const busyActions = openMenu();
	fixture.setBusy(true);
	assert.ok(busyActions.every(action => !action.enabled));
	for (const action of busyActions) await action.run();
	fixture.setBusy(false);
	fixture.refresh();
	for (const action of busyActions) await action.run();
	const switchedActions = openMenu();
	fixture.views.selectRepository('second');
	for (const action of switchedActions) await action.run();
	fixture.views.selectRepository('first');
	const disposedActions = openMenu();
	const oldRow = fixture.tree.querySelector('[aria-label="Open root.ts"]')!;
	const count = fixture.menuCount();
	fixture.pane.dispose();
	oldRow.dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { bubbles: true }));
	assert.equal(fixture.menuCount(), count);
	for (const action of disposedActions) await action.run();
	assert.deepEqual(fixture.resourceCalls, []);
});

test('SCM group right-click collapses only its directories recursively and retains tree state on refresh', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { browser, tree, group, folder, key } = fixture;
	tree.focus();
	key('Home');
	const focus = tree.getAttribute('aria-activedescendant');
	const selection = [...tree.querySelectorAll('[aria-selected="true"]')].map(row => row.id);
	group('Changes').querySelector('.ash-scm-section-label')!.dispatchEvent(new browser.window.MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true }));
	const action = fixture.lastMenu().getActions().find(action => action.id === 'workbench.scm.action.collapseAll');
	assert.ok(action, 'The group context menu must contribute Collapse All');
	await action.run();
	assert.equal(group('Changes').getAttribute('aria-expanded'), 'true');
	assert.equal(folder('src').getAttribute('aria-expanded'), 'false');
	assert.equal(folder('other').getAttribute('aria-expanded'), 'false');
	assert.equal(folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'true');
	assert.equal(tree.querySelectorAll('[aria-label="Open root.ts"]').length, 2);
	assert.equal(tree.getAttribute('aria-activedescendant'), focus);
	assert.deepEqual([...tree.querySelectorAll('[aria-selected="true"]')].map(row => row.id), selection);
	assert.equal(browser.window.document.activeElement, tree);
	fixture.refresh();
	assert.equal(folder('src').getAttribute('aria-expanded'), 'false');
	folder('src').querySelector<HTMLElement>('.ash-scm-folder')!.click();
	assert.equal(folder('nested').getAttribute('aria-expanded'), 'false', 'Reopening a parent must leave its descendants folded');
	assert.equal(tree.querySelectorAll('[aria-label="Open src/added.ts"]').length, 2);
});

test('SCM group keyboard menu uses the focused group and Escape retains its expansion', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { browser, tree, group, folder, key } = fixture;
	tree.focus();
	key('Home');
	key('F10', true);
	assert.equal(fixture.lastMenu().getActions().filter(action => action.id === 'workbench.scm.action.collapseAll').length, 1);
	fixture.lastMenu().onHide?.(true);
	assert.equal(browser.window.document.activeElement, tree);
	assert.equal(group('Staged Changes').getAttribute('aria-expanded'), 'true');
	assert.equal(folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'true');
	key('F10', true);
	await fixture.lastMenu().getActions().find(action => action.id === 'workbench.scm.action.collapseAll')!.run();
	assert.equal(group('Staged Changes').getAttribute('aria-expanded'), 'true');
	assert.equal(folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'false');
	assert.equal(folder('src').getAttribute('aria-expanded'), 'true');
	assert.equal(browser.window.document.activeElement, tree);
});

test('SCM group ContextMenu preserves the macOS host path and opens the group on other platforms', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { browser, tree, key } = fixture;
	tree.focus();
	key('Home');
	const focus = tree.getAttribute('aria-activedescendant');
	let hostEvent: KeyboardEvent | undefined;
	const hostListener = (event: KeyboardEvent): void => { hostEvent = event; };
	browser.window.document.body.addEventListener('keydown', hostListener);
	fixture.add(toDisposable(() => browser.window.document.body.removeEventListener('keydown', hostListener)));
	const event = new browser.window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true });
	tree.dispatchEvent(event);
	assert.equal(fixture.menuCount(), isMacintosh ? 0 : 1);
	assert.equal(event.defaultPrevented, !isMacintosh);
	assert.equal(hostEvent, isMacintosh ? event : undefined);
	assert.equal(tree.getAttribute('aria-activedescendant'), focus);
	assert.equal(fixture.folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'true');
	assert.equal(browser.window.document.activeElement, tree);
});

test('SCM group menus reject captured contexts after a repository switch, snapshot replacement or disposal', async () => {
	using fixture = await createResourceGroupMenuFixture();
	fixture.tree.focus();
	fixture.key('Home');
	fixture.key('F10', true);
	const action = fixture.lastMenu().getActions().find(action => action.id === 'workbench.scm.action.collapseAll')!;
	fixture.views.selectRepository('second');
	const newFocus = fixture.tree.querySelector<HTMLButtonElement>('[aria-label="Open root.ts"]')!;
	newFocus.focus();
	fixture.lastMenu().onHide?.(true);
	await action.run();
	assert.equal(fixture.folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'true', 'A same-named group in another repository must remain open');
	assert.equal(fixture.browser.window.document.activeElement, newFocus, 'The old menu must not steal focus in the new repository');
	fixture.views.selectRepository('first');
	const replacedHeading = fixture.group('Staged Changes').querySelector('.ash-scm-section-label')!;
	const beforeRefreshMenuCount = fixture.menuCount();
	fixture.refresh();
	await action.run();
	assert.equal(fixture.folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'true', 'A replaced snapshot must invalidate the old group object');
	replacedHeading.dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	assert.equal(fixture.menuCount(), beforeRefreshMenuCount, 'Replaced rows must release their context-menu listeners');
	fixture.key('Home');
	fixture.key('F10', true);
	const removedGroupAction = fixture.lastMenu().getActions().find(action => action.id === 'workbench.scm.action.collapseAll')!;
	fixture.removeGroup('Staged Changes');
	await removedGroupAction.run();
	assert.equal(fixture.folder('src').getAttribute('aria-expanded'), 'true');
	fixture.key('Home');
	fixture.key('F10', true);
	const disposedAction = fixture.lastMenu().getActions().find(action => action.id === 'workbench.scm.action.collapseAll')!;
	const menuCount = fixture.menuCount();
	const retainedHeading = fixture.group('Changes').querySelector('.ash-scm-section-label')!;
	fixture.pane.dispose();
	await disposedAction.run();
	retainedHeading.dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	assert.equal(fixture.menuCount(), menuCount, 'Released rows must not open further menus');
});

test('SCM group Collapse All is limited to tree group menus and excluded from the title and F1', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const id = 'workbench.scm.action.collapseAll';
	assert.equal(fixture.menus.getMenuActions(MenuId.CommandPalette).flatMap(([, actions]) => actions).some(action => action.id === id), false);
	assert.equal(fixture.menus.getMenuActions(MenuId.SCMTitle).flatMap(([, actions]) => actions).some(action => action.id === id), false);
	fixture.pane.viewMode = 'list';
	fixture.group('Changes').querySelector('.ash-scm-section-label')!.dispatchEvent(new fixture.browser.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
	fixture.tree.focus();
	fixture.key('Home');
	fixture.key('F10', true);
	assert.equal(fixture.menuCount(), 0);
	fixture.pane.viewMode = 'tree';
	fixture.key('Home');
	fixture.key('ArrowDown');
	fixture.key('F10', true);
	assert.equal(fixture.menuCount(), 0, 'Directory focus is not a group context');
	assert.equal(fixture.folder('src').getAttribute('aria-expanded'), 'true');
});

test('SCM group menu closure preserves focus transferred outside the pane in the same repository', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	const { browser, tree, key } = fixture;
	const outside = browser.window.document.createElement('input');
	browser.window.document.body.append(outside);
	tree.focus();
	key('Home');
	key('F10', true);
	assert.equal(browser.window.document.activeElement?.getAttribute('role'), 'menu');
	outside.focus();
	fixture.hideMenu();
	assert.equal(browser.window.document.activeElement, outside);
	assert.equal(browser.window.document.querySelector('[role="menu"]'), null);
});

test('SCM group menu closure does not focus a hidden pane', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	const { browser, pane, tree, key } = fixture;
	const outside = browser.window.document.createElement('input');
	browser.window.document.body.append(outside);
	tree.focus();
	key('Home');
	key('F10', true);
	pane.setVisible(false);
	outside.focus();
	fixture.hideMenu();
	assert.equal(browser.window.document.activeElement, outside);
	assert.equal(pane.isBodyVisible(), false);
});

test('SCM group menu closure after a snapshot removes its anchor does not steal outside focus', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	const { browser, tree, key } = fixture;
	const outside = browser.window.document.createElement('input');
	browser.window.document.body.append(outside);
	tree.focus();
	key('Home');
	key('F10', true);
	const anchor = browser.window.document.getElementById(tree.getAttribute('aria-activedescendant')!)!;
	outside.focus();
	fixture.removeGroup('Staged Changes');
	assert.equal(anchor.isConnected, false);
	fixture.layoutMenu();
	assert.equal(browser.window.document.querySelector('[role="menu"]'), null);
	assert.equal(browser.window.document.activeElement, outside);
});

test('SCM group real menu returns focus on Escape and on action activation', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	const { browser, tree, key } = fixture;
	tree.focus();
	key('Home');
	key('F10', true);
	const menu = browser.window.document.querySelector<HTMLElement>('[role="menu"]')!;
	assert.equal(browser.window.document.activeElement, menu);
	menu.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	assert.equal(browser.window.document.activeElement, tree);
	assert.equal(fixture.folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'true');
	key('F10', true);
	browser.window.document.querySelector<HTMLElement>('[role="menuitem"]')!.click();
	assert.equal(browser.window.document.activeElement, tree);
	assert.equal(fixture.folder('src', 'Staged Changes').getAttribute('aria-expanded'), 'false');
	assert.equal(fixture.folder('src').getAttribute('aria-expanded'), 'true');
});

test('SCM group keyboard menu matches upstream modifiers and leaves other function keys untouched', async () => {
	using fixture = await createResourceGroupMenuFixture();
	const { browser, tree, key } = fixture;
	tree.focus();
	key('Home');
	for (const modifiers of [{}, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
		const event = new browser.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, ...modifiers, bubbles: true, cancelable: true });
		const menuCount = fixture.menuCount();
		tree.dispatchEvent(event);
		assert.equal(fixture.menuCount(), menuCount + 1);
		assert.equal(event.defaultPrevented, true);
		fixture.hideMenu();
	}
	for (const options of [{ key: 'F10' }, { key: 'F10', ctrlKey: true }, { key: 'F9', shiftKey: true }]) {
		const event = new browser.window.KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true });
		const menuCount = fixture.menuCount();
		tree.dispatchEvent(event);
		assert.equal(fixture.menuCount(), menuCount);
		assert.equal(event.defaultPrevented, false);
	}
});

test('ScmViewPane folds groups through the shared tree and keeps state when resources refresh', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	using changes = new Emitter<void>();
	using iconChanges = new Emitter<void>();
	let iconTheme = 'first';
	let hasFileIcons = true;
	let hasFolderIcons = false;
	const icons: IResourceIconRenderer = {
		...testFileIconThemeService(),
		getFileIconTheme: () => ({ ...noFileIconTheme, hasFileIcons, hasFolderIcons }),
		onDidChangeResourceIcons: iconChanges.event,
		renderFileIcon: (_resource, container) => { container.dataset.fileIcon = iconTheme; },
	};
	const opened: Array<{ path: string; pinned: boolean; }> = [];
	const openIntents: Array<{ options: IEditorOptions; sideBySide: boolean; }> = [];
	let groupActions = 0;
	let fileActions = 0;
	const resource = (path: string) => ({
		sourceUri: URI.file(`/workspace/${path}`), path,
		decorations: { badge: 'M', tooltip: 'Modified', kind: 'modified' },
		openLabel: `Open ${path}`,
		actions: [{ id: 'stage', label: 'Stage', tooltip: 'Stage', enabled: true, run: () => { fileActions++; } }],
		open: async (options: IEditorOptions, sideBySide: boolean) => {
			opened.push({ path, pinned: options.pinned === true });
			openIntents.push({ options, sideBySide });
		},
	});
	const groupAction = { id: 'stageAll', label: 'Stage All', tooltip: 'Stage All', enabled: true, run: () => { groupActions++; } };
	let groups = [{ id: 'changes', label: 'Changes', resources: [resource('first.ts')], actions: [groupAction] }];
	const provider: ISCMProvider = {
		...testSCMProvider('repo-1', 'workspace'),
		rootUri: URI.file('/workspace'),
		get groups() { return groups; },
		onDidChangeResources: changes.event,
		refresh: async () => {
			groups = [{ ...groups[0], resources: [resource('first.ts'), resource('second.ts')] }];
			changes.fire();
		},
	};
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback) => chinese.bundles[bundle]?.[key] ?? fallback);
	try {
		const { ScmViewPane } = await import('../../browser/scmViewPane.js');
		using dependencies = createTestEditorServices(undefined, undefined, browser.window.document);
		using services = dependencies.createChild();
		using configuration = new InMemoryConfigurationService();
		using scm = new SCMService();
		using views = new SCMViewService(scm, emptyEditorServiceState);
		using repository = scm.registerSCMProvider(provider);
		services.registerInstance(ISCMService, scm);
		services.registerInstance(ISCMViewService, views);
		services.registerInstance(IResourceLabelService, testResourceLabelService(icons));
		services.registerInstance(IResourceIconRenderer, icons);
		services.registerInstance(IContextMenuService, testContextMenuProvider);
		services.registerInstance(IWorkspaceContextService, testWorkspaceContext());
		services.registerInstance(IConfigurationService, configuration);
		const { registerCodeEditorServices } = await import('../../../../../editor/test/browser/testCodeEditor.js');
		registerCodeEditorServices(services);
		using pane = services.createInstance(ScmViewPane, browser.window.document.body, { id: 'scm-folding', title: 'Changes' });
		pane.viewMode = 'tree';
		assert.match(pane.element.querySelector('.ash-scm-input .stanza-editor-input')!.getAttribute('aria-label')!, /^提交信息/u);
		const tree = pane.element.querySelector<HTMLElement>('[role="tree"]')!;
		const group = (): HTMLElement => tree.querySelector<HTMLElement>('[role="treeitem"][aria-level="1"]')!;
		const key = (value: string): void => { tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: value, bubbles: true })); };
		assert.equal(tree.getAttribute('aria-label'), '源代码管理更改');
		assert.ok(tree.getAttribute('aria-description')?.includes('左方向键折叠分组或目录'));
		assert.ok(tree.getAttribute('aria-description')?.includes('侧边分组'));
		const retainedFile = tree.querySelector<HTMLButtonElement>('[aria-label="Open first.ts"]')!;
		assert.equal(retainedFile.querySelector<HTMLElement>('[data-file-icon]')?.dataset.fileIcon, 'first');
		iconTheme = 'second';
		iconChanges.fire();
		assert.equal(tree.querySelector('[aria-label="Open first.ts"]'), retainedFile, 'Icon theme changes update shared labels without rebuilding tree rows');
		assert.equal(retainedFile.querySelector<HTMLElement>('[data-file-icon]')?.dataset.fileIcon, 'second');
		retainedFile.focus();
		groups = [{ ...groups[0], resources: [...groups[0].resources, resource('unrelated.ts')] }];
		changes.fire();
		assert.equal(tree.querySelector('[aria-label="Open first.ts"]'), retainedFile, 'Unchanged resource identities retain row DOM across another file update');
		assert.equal(browser.window.document.activeElement, retainedFile, 'An unrelated update preserves keyboard focus on the file action');
		groups = [{ ...groups[0], resources: groups[0].resources.filter(resource => resource.path !== 'unrelated.ts') }];
		changes.fire();
		const fileTwistie = retainedFile.closest('.ash-tree-row')!.querySelector('.ash-tree-twistie')!;
		assert.ok(fileTwistie.classList.contains('ash-tree-twistie-hidden'));
		hasFolderIcons = true;
		iconChanges.fire();
		assert.ok(fileTwistie.classList.contains('ash-tree-twistie-hidden'), 'Flat changes lists align file icons with arrows even when folder icons exist');
		hasFileIcons = false;
		iconChanges.fire();
		assert.ok(fileTwistie.classList.contains('ash-tree-twistie-with-icon-gap'));
		hasFileIcons = true;
		iconChanges.fire();
		assert.ok(fileTwistie.classList.contains('ash-tree-twistie-hidden'));
		assert.equal(tree.querySelector('[aria-label="Open first.ts"]'), retainedFile);
		await configuration.updateValue('workbench.tree.indent', 16);
		assert.equal(tree.style.getPropertyValue('--ash-tree-indent'), '16px');
		await configuration.updateValue('workbench.tree.renderIndentGuides', 'none');
		assert.ok(tree.classList.contains('ash-tree-indent-guides-none'));
		assert.equal(group().getAttribute('aria-expanded'), 'true');
		group().querySelector<HTMLElement>('.ash-scm-section-label')!.click();
		assert.equal(group().getAttribute('aria-expanded'), 'false');
		assert.equal(tree.querySelectorAll('.ash-scm-change').length, 0);
		await pane.refresh();
		assert.equal(group().getAttribute('aria-expanded'), 'false');
		assert.equal(group().querySelector('.ash-count-badge')?.textContent, '2');
		assert.equal(group().querySelector('.ash-count-badge')?.getAttribute('aria-label'), '2 个更改');
		key('ArrowRight');
		assert.equal(group().getAttribute('aria-expanded'), 'true');
		assert.equal(tree.querySelectorAll('.ash-scm-change').length, 2);
		const groupButton = group().querySelector<HTMLButtonElement>('[aria-label="Stage All"]')!;
		groupButton.click();
		await waitFor(() => groupActions === 1);
		assert.equal(group().getAttribute('aria-expanded'), 'true');
		assert.deepEqual(opened, []);
		key('ArrowLeft');
		assert.equal(group().getAttribute('aria-expanded'), 'false');
		key('Enter');
		assert.equal(group().getAttribute('aria-expanded'), 'true');
		key('ArrowRight');
		key('Enter');
		assert.deepEqual(opened, [{ path: 'first.ts', pinned: false }, { path: 'first.ts', pinned: true }]);
		assert.deepEqual(openIntents, [
			{ options: { pinned: false, preserveFocus: true }, sideBySide: false },
			{ options: { pinned: true, preserveFocus: false }, sideBySide: false },
		]);
		tree.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }));
		assert.deepEqual(openIntents.at(-1), { options: { pinned: true, preserveFocus: false }, sideBySide: true });
		const fileButton = tree.querySelector<HTMLButtonElement>('.ash-scm-change-actions [aria-label="Stage"]')!;
		fileButton.click();
		await waitFor(() => fileActions === 1);
		assert.equal(opened.length, 3);
		group().querySelector<HTMLElement>('.ash-tree-twistie')!.click();
		assert.equal(group().getAttribute('aria-expanded'), 'false');
		await pane.refresh();
		groupButton.click();
		assert.equal(groupActions, 1, 'Replaced rows release their action listeners');
		group().querySelector<HTMLElement>('.ash-tree-twistie')!.click();
		tree.querySelector<HTMLButtonElement>('[aria-label="Open second.ts"]')!.click();
		assert.deepEqual(opened.at(-1), { path: 'second.ts', pinned: false });
		assert.equal(browser.window.document.activeElement, tree);
		await pane.refresh();
		assert.equal(browser.window.document.activeElement, tree, 'Git row replacement retains preview focus');
		groups = [{ ...groups[0], resources: [resource('src/one.ts'), resource('src/nested/two.ts'), resource('third.ts')] }];
		changes.fire();
		const folder = (): HTMLElement => [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(row => row.querySelector('.ash-scm-folder .ash-icon-label-text')?.textContent === 'src')!;
		assert.deepEqual([...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')].map(row => [row.querySelector('.ash-icon-label-text, .ash-scm-section-label')?.textContent, row.getAttribute('aria-level')]), [
			['Changes', '1'], ['src', '2'], ['nested', '3'], ['two.ts', '4'], ['one.ts', '3'], ['third.ts', '2'],
		]);
		const opensBeforeFolder = opened.length;
		key('Home');
		assert.equal(group().getAttribute('aria-expanded'), 'true');
		key('ArrowDown');
		assert.equal(folder().getAttribute('aria-expanded'), 'true', 'Keyboard navigation does not toggle a directory');
		folder().querySelector<HTMLElement>('.ash-scm-folder')!.click();
		assert.equal(folder().getAttribute('aria-expanded'), 'false');
		groups = [{ ...groups[0], resources: [...groups[0].resources, resource('src/three.ts')] }];
		changes.fire();
		assert.equal(folder().getAttribute('aria-expanded'), 'false', 'Directory identity retains folding across provider snapshots');
		assert.equal(tree.querySelector('[aria-label="Open src/one.ts"]'), null);
		key('ArrowRight');
		assert.equal(folder().getAttribute('aria-expanded'), 'true');
		key('Enter');
		assert.equal(folder().getAttribute('aria-expanded'), 'false');
		key(' ');
		assert.equal(folder().getAttribute('aria-expanded'), 'true');
		assert.equal(opened.length, opensBeforeFolder, 'Directory navigation never opens a file');
		tree.querySelector<HTMLButtonElement>('[aria-label="Open src/nested/two.ts"]')!.click();
		assert.deepEqual(opened.at(-1), { path: 'src/nested/two.ts', pinned: false });
		using otherRepository = scm.registerSCMProvider({ ...provider, id: 'repo-2' });
		group().querySelector<HTMLElement>('.ash-tree-twistie')!.click();
		views.selectRepository(otherRepository.id);
		assert.equal(group().getAttribute('aria-expanded'), 'true', 'Repositories do not share group identities');
	} finally {
		resetNlsResolver();
		for (const name of installedGlobals) Reflect.deleteProperty(globalThis, name);
		browser.window.close();
	}
});

test('SCM input keeps repository drafts, updates help verbosity and releases its editor', async () => {
	const browser = new JSDOM('<!doctype html><body></body>');
	const installedGlobals = installDomGlobals(browser);
	try {
		const { registerCodeEditorServices } = await import('../../../../../editor/test/browser/testCodeEditor.js');
		const { ICodeEditorService } = await import('../../../../../editor/browser/services/codeEditorService.js');
		const { SCMInputWidget } = await import('../../browser/scmInput.js');
		await import('../../../accessibility/browser/accessibilityConfiguration.js');
		using configuration = new InMemoryConfigurationService();
		using services = new InstantiationService();
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IEditorService, emptyEditorServiceState);
		registerCodeEditorServices(services);
		using scm = new SCMService();
		using view = new SCMViewService(scm, emptyEditorServiceState);
		if (!services.has(ISCMViewService)) services.registerInstance(ISCMViewService, view);
		using input = services.createInstance(SCMInputWidget, browser.window.document.body);
		const first = { ...testSCMProvider('first', 'First').input, enabled: true, value: 'First draft' };
		const second = { ...testSCMProvider('second', 'Second').input, enabled: true, value: 'Second draft' };
		const editors = services.get(ICodeEditorService);
		const editor = editors.listCodeEditors()[0];
		input.input = first;
		editor.getModel()!.setValue('Edited first draft');
		input.input = second;
		editor.getModel()!.setValue('Edited second draft');
		input.input = first;
		assert.deepEqual([first.value, second.value, editor.getModel()!.getValue()], ['Edited first draft', 'Edited second draft', 'Edited first draft']);
		const editorInput = input.domNode.querySelector('.stanza-editor-input')!;
		assert.match(editorInput.getAttribute('aria-label')!, /Alt\+F1/u);
		await configuration.updateValue('accessibility.verbosity.scmInput', false);
		assert.equal(editorInput.getAttribute('aria-label'), 'Commit message');
		await assert.rejects(configuration.updateValue('accessibility.verbosity.scmInput', 'false'), /must be a boolean/u);
		input.dispose();
		assert.equal(editors.listCodeEditors().length, 0);
	} finally {
		browser.window.close();
		for (const name of installedGlobals) { Reflect.deleteProperty(globalThis, name); }
	}
});

function testManagedHover(): IManagedHover {
	return {
		visible: false,
		show() { },
		hide() { },
		update() { },
		dispose() { },
		[Symbol.dispose]() { },
	};
}

function testEditorService(opened: Array<{ readonly input: IResourceEditorInput; readonly options: EditorOpenOptions | undefined; readonly target?: EditorOpenTarget; }> = []): IEditorService {
	return {
		...emptyEditorServiceState,
		openEditor: async (input, options, target) => { opened.push({ input, options, target }); },
		focusActiveEditor() { },
	};
}

function testResourceLabelService(resourceIconRenderer = testFileIconThemeService()): IResourceLabelService {
	return { _serviceBrand: undefined, createGroup: () => new ResourceLabels(DEFAULT_LABELS_CONTAINER, { workspaceContextService: testWorkspaceContext(), resourceIconRenderer }) };
}

function testFileIconThemeService(): IResourceIconRenderer {
	return {
		_serviceBrand: undefined,
		onDidChangeResourceIcons: () => ({ dispose(): void { }, [Symbol.dispose](): void { } }),
		getFileIconTheme: () => ({ ...noFileIconTheme, hasFileIcons: true }),
		renderFileIcon: (resource, container) => { container.dataset.fileIcon = decodeURIComponent(resource.toEncodedComponents().path.split('/').at(-1) ?? ''); },
	};
}

const testContextMenuProvider: IContextMenuService = {
	_serviceBrand: undefined,
	contextMenuStyle: 'custom' as const,
	onDidShowContextMenu: Event.None,
	onDidHideContextMenu: Event.None,
	showContextMenu() { },
	hideContextMenu() { },
};

function inactiveCommandService(): ICommandService {
	return {
		executeCommand: async () => undefined,
	} as unknown as ICommandService;
}

function testWorkspaceContext(): IWorkspaceContextService {
	return {
		_serviceBrand: undefined,
		onDidChangeWorkspace: Event.None,
		onDidChangeWorkspaceFolders: Event.None,
		onDidChangeWorkbenchState: Event.None,
		onDidChangeWorkspaceName: Event.None,
		getWorkbenchState: () => WorkbenchState.EMPTY,
		getWorkspace: () => ({ id: 'empty', folders: [] }),
		getWorkspaceFolder: () => null,
	};
}

function testSCMProvider(id: string, label: string, historyProvider?: ISCMHistoryProvider): ISCMProvider {
	return {
		id, providerId: 'git', label, historyProvider,
		groups: [], onDidChangeResources: Event.None,
		input: { value: '', placeholder: '', enabled: false, canAccept: false, buttonLabel: '', buttonTooltip: '', accept: async () => undefined },
		activeRepositoryName: undefined, statusBarCommands: [], statusMessage: '', isBusy: false,
		refresh: async () => { }, activate: async () => { },
	};
}

async function waitFor(condition: () => boolean, timeoutMillis = 1_000): Promise<void> {
	const deadline = Date.now() + timeoutMillis;
	while (!condition()) {
		if (Date.now() >= deadline) throw new Error(`Timed out waiting for ScmViewPane: ${condition.toString()}`);
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
}

function noEvent(): { dispose(): void;[Symbol.dispose](): void; } {
	const dispose = (): void => undefined;
	return { dispose, [Symbol.dispose]: dispose };
}

function installDomGlobals(browser: JSDOM): readonly string[] {
	// jsdom has no layout. Model the shared list's viewport and content dimensions, not the pane's outer scroll.
	Object.defineProperties(browser.window.HTMLElement.prototype, {
		clientHeight: {
			configurable: true,
			get(this: HTMLElement): number {
				if (this.classList.contains('ash-scm-graph')) return 600;
				return this.classList.contains('ash-scrollbar-viewport') ? this.closest<HTMLElement>('.ash-scm-graph')?.clientHeight ?? 0 : 0;
			},
		},
		clientWidth: {
			configurable: true,
			get(this: HTMLElement): number {
				return this.classList.contains('ash-scrollbar-viewport') ? 320 : 0;
			},
		},
		scrollHeight: {
			configurable: true,
			get(this: HTMLElement): number {
				return this.classList.contains('ash-scrollbar-viewport') ? Number.parseFloat(this.querySelector<HTMLElement>('.ash-list')?.style.height ?? '0') : 0;
			},
		},
	});
	class TestResizeObserver {
		public observe(): void { }
		public unobserve(): void { }
		public disconnect(): void { }
	}
	browser.window.HTMLCanvasElement.prototype.getContext = () => null;
	const globals = {
		window: browser.window,
		document: browser.window.document,
		Node: browser.window.Node,
		Element: browser.window.Element,
		HTMLElement: browser.window.HTMLElement,
		HTMLCanvasElement: browser.window.HTMLCanvasElement,
		NodeFilter: browser.window.NodeFilter,
		InputEvent: browser.window.InputEvent,
		ResizeObserver: TestResizeObserver,
		Event: browser.window.Event,
		MouseEvent: browser.window.MouseEvent,
		KeyboardEvent: browser.window.KeyboardEvent,
		navigator: browser.window.navigator,
	};
	for (const [name, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, name, { configurable: true, value });
	}
	return Object.keys(globals);
}

type HistoryViewConstructor = typeof import('../../browser/scmHistoryViewPane.js').SCMHistoryViewPane;
type HistoryViewArguments = ConstructorParameters<HistoryViewConstructor> extends [...infer Args, unknown] ? Args : never;

function createTestSCMHistoryViewPane(ViewPane: HistoryViewConstructor, ...args: HistoryViewArguments): InstanceType<HistoryViewConstructor> {
	class TestHistoryViewPane extends ViewPane {
		constructor() {
			const services = createTestMenuToolbarServices(args[3], args[4]);
			try {
				super(...args, services);
			} catch (error) {
				services.dispose();
				throw error;
			}
			this._register(services);
		}
	}
	return new TestHistoryViewPane();
}

suite('SCM badge and decorations', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
});

// These fixtures describe the generic SCM UI contract. Git policy is exercised by the Rust host tests.
interface GraphQuery { limit: number; cursor?: string; revisions?: readonly string[]; }
interface HistoryFixtureData {
	status(): Promise<{ head: { type: string; name?: string; objectId?: string; }; }>;
	graph(query: GraphQuery): Promise<{ commits: readonly { objectId: string; parentObjectIds: readonly string[]; subject: string; timestampSeconds: number; }[]; references: readonly { name: string; objectId: string; kind: string; }[]; hasMore: boolean; nextCursor?: string; }>;
	commitChanges?(id: string, repository?: string): Promise<{ parentObjectId: string; changes: readonly { path: string; status: string; }[]; }>;
	commitFile?(id: string, path: string, repository?: string): Promise<import('../../common/history.js').ISCMHistoryItemChangeContents | { original: import('../../common/history.js').ISCMHistoryItemContent; modified: import('../../common/history.js').ISCMHistoryItemContent; }>;
	branches(): Promise<readonly unknown[]>;
	onDidBecomeReady?: typeof noEvent; onDidChangeActiveRepository?: typeof noEvent;
}
function historyProviderFixture(overrides: Partial<ISCMHistoryProvider> = {}): ISCMHistoryProvider {
	return {
		onDidChange: Event.None, historyItemRef: observableValue<ISCMHistoryItemRef | undefined>('test.head', undefined), refresh() { },
		provideHistoryItems: async () => [],
		provideHistoryItemChanges: async () => [], resolveHistoryItemChangeContents: async () => { throw new Error('Unexpected contents request'); },
		resolveHistoryItemChatContext: async () => undefined, resolveHistoryItemChangeRangeChatContext: async () => undefined, ...overrides
	};
}
function createHistoryViewFixture(data: HistoryFixtureData) {
	const resources = new DisposableStore();
	const scmService = resources.add(new SCMService());
	const viewService = resources.add(new SCMViewService(scmService, emptyEditorServiceState));
	const head = observableValue<ISCMHistoryItemRef | undefined>('test.head', undefined);
	let references: ISCMHistoryItemRef[] = [];
	const cursors = new Map<number, string>();
	void data.status().then(status => {
		const ref = { id: status.head.name ?? 'HEAD', name: status.head.name ?? 'HEAD', revision: status.head.objectId };
		references = [ref]; head.set(ref);
	});
	const provider = historyProviderFixture({
		historyItemRef: head,
		provideHistoryItemRefs: async () => references.filter(ref => ref.category !== 'tag'),
		provideHistoryItems: async options => {
			const page = await data.graph({ limit: options.limit ?? 50, ...(options.skip ? { cursor: String(options.skip) } : {}), ...(options.historyItemRefs ? { revisions: options.historyItemRefs } : {}) });
			if (page.nextCursor) cursors.set((options.skip ?? 0) + page.commits.length, page.nextCursor);
			if (page.references.length) references = page.references.map(ref => ({ id: ref.name, name: ref.name, revision: ref.objectId, category: ref.kind === 'tag' ? 'tag' : 'localBranch' }));
			const commits = page.commits.length > (options.limit ?? 50) ? page.commits.slice(options.skip ?? 0, (options.skip ?? 0) + (options.limit ?? 50)) : page.commits;
			return commits.map(commit => ({ id: commit.objectId, parentIds: commit.parentObjectIds, subject: commit.subject, message: commit.subject, displayId: commit.objectId.slice(0, 7), timestamp: commit.timestampSeconds * 1000, references: references.filter(ref => ref.revision === commit.objectId) }));
		},
		provideHistoryItemChanges: async id => {
			const result = await data.commitChanges!(id, 'repo-1');
			return result.changes.map(change => ({ ...change, uri: URI.file('/workspace/' + change.path), originalUri: URI.from({ scheme: 'test-history', path: '/' + result.parentObjectId + '/' + ('originalPath' in change && typeof change.originalPath === 'string' ? change.originalPath : change.path) }), modifiedUri: URI.from({ scheme: 'test-history', path: '/' + id + '/' + change.path }), parentId: result.parentObjectId }));
		},
		resolveHistoryItemChangeContents: async (id, change) => ({ ...(await data.commitFile!(id, change.path, 'repo-1')), parentId: change.parentId })
	});
	resources.add(scmService.registerSCMProvider(testSCMProvider('repo-1', 'workspace', provider)));
	return Object.assign(resources, { viewService, scmService });
}

test('SCM publishes its count through view activity and retires it with the controller', async () => {
	const { WorkbenchViewRegistry, WorkbenchViewContainerId } = await import('../../../../common/views.js');
	const { ViewDescriptorService } = await import('../../../../services/views/browser/viewDescriptorService.js');
	const { NumberBadge } = await import('../../../../services/activity/common/activity.js');
	const { registerSCMViews } = await import('../../browser/scm.contribution.js');
	using registry = new WorkbenchViewRegistry();
	registerSCMViews(registry);
	using contexts = new ContextKeyService();
	using descriptors = new TestViewDescriptorService({ registry }, contexts);
	using activity = new ActivityService(descriptors);
	using scm = new SCMService();
	using views = new SCMViewService(scm, emptyEditorServiceState);
	using changes = new Emitter<void>();
	let count = 3;
	using repository = scm.registerSCMProvider({
		...testSCMProvider('badge-repository', 'Badge repository'),
		get count() { return count; },
		onDidChangeResources: changes.event,
	});
	using controller = new SCMActiveRepositoryController(views, activity);
	const badges = () => activity.getViewContainerActivities(WorkbenchViewContainerId.SourceControl).map(entry => {
		assert.ok(entry.badge instanceof NumberBadge);
		return { count: entry.badge.number, description: entry.badge.getDescription() };
	});
	assert.deepEqual(badges(), [{ count: 3, description: '3 changed files' }]);
	count = 0;
	changes.fire();
	assert.deepEqual(badges(), []);
	count = 1;
	changes.fire();
	assert.deepEqual(badges(), [{ count: 1, description: '1 changed file' }]);
	controller.dispose();
	assert.deepEqual(badges(), []);
});

test('SCM compound commit button dispatches provider commands and keeps menu ownership and keyboard focus', async () => {
	using fixture = await createResourceGroupMenuFixture(true);
	const provider = fixture.scm.getRepository('first')!.provider;
	let enabled = true;
	let busy = false;
	let spinning = false;
	const calls: unknown[][] = [];
	fixture.add(CommandsRegistry.register('scm.test.commit', (_accessor, ...args) => { calls.push([...args]); }));
	fixture.add(CommandsRegistry.register('scm.test.amend', (_accessor, ...args) => { calls.push([...args]); }));
	Object.defineProperties(provider, {
		input: { value: { ...provider.input, enabled: true, canAccept: true } },
		actionButton: {
			get: () => ({
				command: { id: 'scm.test.commit', title: spinning ? '$(sync~spin) Sync Changes' : '$(check) Commit', arguments: ['first', 'primary'] }, enabled,
				secondaryCommands: [[{ id: 'scm.test.amend', title: 'Commit (Amend)', arguments: ['first', 'amend'] }]],
			})
		},
		isBusy: { get: () => busy },
	});
	fixture.refresh();
	let main = fixture.pane.element.querySelector<HTMLButtonElement>('.ash-scm-commit')!;
	let dropdown = fixture.pane.element.querySelector<HTMLButtonElement>('.ash-scm-commit-dropdown')!;
	assert.ok(main.closest('.ash-button-dropdown'), 'Provider secondary commands use the shared split button');
	assert.equal(main.textContent, 'Commit');
	assert.ok(main.querySelector('[data-ash-icon-id="check"]'));
	assert.equal(dropdown.hidden, false);
	assert.equal(dropdown.type, 'button', 'Opening the menu cannot submit the commit form');
	main.click();
	await waitFor(() => calls.length === 1);
	assert.deepEqual(calls, [['first', 'primary']]);
	dropdown.focus();
	dropdown.dispatchEvent(new fixture.browser.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
	assert.equal(dropdown.getAttribute('aria-expanded'), 'true');
	const actions = fixture.lastMenu().getActions();
	assert.deepEqual(actions.map(action => action.label), ['Commit (Amend)']);
	fixture.hideMenu();
	assert.equal(dropdown.getAttribute('aria-expanded'), 'false');
	assert.equal(fixture.browser.window.document.activeElement, dropdown);
	dropdown.click();
	const outside = fixture.browser.window.document.createElement('button');
	fixture.browser.window.document.body.append(outside);
	outside.focus();
	fixture.hideMenu();
	assert.equal(fixture.browser.window.document.activeElement, outside, 'Closing a menu preserves focus transferred outside the SCM pane');
	await actions[0].run();
	assert.deepEqual(calls.at(-1), ['first', 'amend']);
	fixture.views.selectRepository('second');
	await actions[0].run();
	assert.equal(calls.length, 2, 'An open menu never follows a later repository selection');
	fixture.views.selectRepository('first');
	// A provider with no secondary commands uses a plain button; returning restores a split button.
	main = fixture.pane.element.querySelector<HTMLButtonElement>('.ash-scm-commit')!;
	dropdown = fixture.pane.element.querySelector<HTMLButtonElement>('.ash-scm-commit-dropdown')!;
	busy = true;
	spinning = true;
	fixture.refresh();
	assert.equal(main.textContent, 'Sync Changes');
	assert.ok(main.querySelector('[data-ash-icon-id="sync"]'));
	assert.ok(main.classList.contains('ash-scm-commit-spinning'));
	assert.equal(main.disabled, true);
	assert.equal(dropdown.disabled, true);
	busy = false;
	spinning = false;
	enabled = false;
	fixture.refresh();
	assert.equal(main.textContent, 'Commit');
	assert.ok(!main.classList.contains('ash-scm-commit-spinning'));
	assert.equal(main.disabled, true);
	assert.equal(dropdown.disabled, true);
});

/** The shared tree retains DOM focus and exposes its logical row through ARIA. */
function historyTreeRow(content: Element): HTMLElement {
	const row = content.closest<HTMLElement>('[role="treeitem"]');
	assert.ok(row, 'History content must be owned by a shared tree row');
	return row;
}

function focusedHistoryRow(tree: HTMLElement): HTMLElement | null {
	assert.equal(tree.ownerDocument.activeElement, tree);
	return tree.ownerDocument.getElementById(tree.getAttribute('aria-activedescendant') ?? '');
}

function pressHistoryKey(tree: HTMLElement, key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
	const event = new tree.ownerDocument.defaultView!.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
	tree.dispatchEvent(event);
	return event;
}

function focusHistoryContent(content: HTMLElement): void {
	const tree = content.closest<HTMLElement>('.ash-scm-graph-tree')!;
	const id = historyTreeRow(content).id;
	tree.focus();
	pressHistoryKey(tree, 'Home');
	for (let index = 0; index < 1000; index++) {
		if (focusedHistoryRow(tree)?.id === id) return;
		pressHistoryKey(tree, 'ArrowDown');
	}
	assert.fail(`History row ${id} was not reachable by keyboard`);
}
