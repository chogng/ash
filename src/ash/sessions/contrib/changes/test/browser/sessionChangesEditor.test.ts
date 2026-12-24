import { IFileService, type IFileChangeEvent } from '../../../../../platform/files/common/files.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import type { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { createChangesFileActions } from '../../../../../workbench/contrib/sessionChanges/browser/changesFileActions.js';
import { createGitComparisonEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/gitComparisonEditorInput.js';
import { createTestEditorServices, registerTestComponentServices } from '../../../../../workbench/test/common/testEditorServices.js';
import '../../../../../editor/test/browser/testEditorDom.js';
import { registerCodeEditorServices } from '../../../../../editor/test/browser/testCodeEditor.js';
import '../../../../../editor/contrib/diffEditorBreadcrumbs/browser/contribution.js';
import assert from 'node:assert/strict';
import { test, suite } from 'mocha';
import { JSDOM } from 'jsdom';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IAccessibleViewService, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { createThreadChangeFileResource, IChatService, type ThreadUpdateEnvelope } from '../../../../../workbench/services/chat/common/chatService.js';
import type { ThreadChangesSummary, TurnChangeSetSummary } from '../../../../../platform/agentHost/common/agentTurnChanges.js';

import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionProviderScopeService } from '../../../../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import type { GitSessionComparisonSnapshot } from '../../../../../platform/git/common/localGitService.js';
import { ChangesCanPreviewCommitContext, SessionChangesEditor } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { URI } from '../../../../../base/common/uri.js';
import '../../browser/changes.contribution.js';
import { ISessionChangesService } from '../../../../../workbench/services/sessions/common/sessionChangesService.js';
import { SessionChangesService } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { emptyEditorServiceState } from '../../../../../workbench/test/common/testEditorService.js';
import { IDecorationsService, type IDecorationsProvider } from '../../../../../workbench/services/decorations/common/decorations.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Event } from '../../../../../base/common/event.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IDiffService } from '../../../../../workbench/services/diff/common/diffService.js';
import { IMultiDiffSourceResolverService, MultiDiffSourceResolverService } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffSourceResolverService.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { createSessionFileChange } from '../../../../../workbench/services/sessions/common/session.js';
import { SessionChangesEditorInput } from '../../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { resetNlsResolver, setNlsMessages, setNlsResolver } from '../../../../../nls.js';
import { productLanguagePackCatalogs } from '../../../../../workbench/services/localization/common/localizationCatalogs.js';

const emptySummary: ThreadChangesSummary = { sequence: 1, revision: 'empty', statistics: { files: 0, additions: 0, deletions: 0 }, repositories: [], warnings: [] };

test('Changes creates its editor without constructing the standalone Changes view', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domOwner = toDisposable(() => dom.window.close());
	using services = registerTestComponentServices(new InstantiationService());
	using context = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(ISessionsService, { onDidChange: Event.None } as unknown as ISessionsService);
	services.registerInstance(ISessionsManagementService, { sessions: [] } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionChangesService, {} as ISessionChangesService);
	services.registerInstance(IChatService, { onDidUpdateThread: Event.None, onDidUpdateTurnChanges: Event.None, onDidBecomeReady: Event.None } as unknown as IChatService);
	// This editor does not need the view-specific services registered for the Auxiliary Bar.
	using pane = services.createInstance(SessionChangesEditor, { showFileList: true });
	pane.create(dom.window.document.body);
	pane.layout({ width: 800, height: 600 });
	assert.ok(dom.window.document.querySelector('.ash-sessions-changes-editor'));
});

suite('Changes editor overlapping opens', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const cancelFirst of [false, true]) test(`a ${cancelFirst ? 'cancelled' : 'replaced'} open finishes without clearing a retry of the same input`, async () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		using domOwner = toDisposable(() => dom.window.close());
		using services = registerTestComponentServices(new InstantiationService());
		using context = new ContextKeyService();
		services.registerInstance(IContextKeyService, context);
		using configuration = new InMemoryConfigurationService();
		services.registerInstance(IConfigurationService, configuration);
		using changes = new Emitter<{ sessionId: string; threadId: string; }>();
		const pending = new DeferredPromise<ThreadChangesSummary>();
		let requests = 0;
		const counts: (number | undefined)[] = [];
		services.registerInstance(ISessionChangesService, { setChangesCount: (_resource: URI, count: number | undefined) => { counts.push(count); } } as unknown as ISessionChangesService);
		services.registerInstance(ISessionsManagementService, { sessions: [{ sessionId: 'a' }] } as unknown as ISessionsManagementService);
		services.registerInstance(IChatService, {
			onDidUpdateThread: Event.None, onDidUpdateTurnChanges: changes.event, onDidBecomeReady: Event.None,
			readThreadChanges: async () => ++requests === 1 ? pending.p : emptySummary,
		} as unknown as IChatService);
		services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
		using pane = services.createInstance(SessionChangesEditor, {});
		pane.create(dom.window.document.body);
		pane.setVisible(true);
		const input = { resource: URI.parse('ash-session-changes:/a?thread=a-thread') };
		const controller = new AbortController();
		const first = pane.setInput(input, controller.signal);
		const rejected = assert.rejects(first, { name: 'CancellationError' });
		if (cancelFirst) { controller.abort(); }
		await pane.setInput(input, new AbortController().signal);
		await rejected;
		controller.abort();
		await pending.error(new Error('Old ledger failed'));
		changes.fire({ sessionId: 'a', threadId: 'a-thread' });
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.equal(requests, 3);
		assert.equal(pane.getAccessibleContent(), 'No changes in this session.');
		assert.deepEqual(counts, [undefined, undefined, 0, undefined, 0]);
		pane.dispose();
		await assert.rejects(pane.setInput(input, new AbortController().signal), { name: 'CancellationError' });
		changes.fire({ sessionId: 'a', threadId: 'a-thread' });
		assert.equal(requests, 3);
	});
});

test('a hidden Changes editor ignores a late ledger result and loads fresh content when shown', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using services = new InstantiationService();
	services.registerSingleton(ISessionChangesService, () => services.createInstance(SessionChangesService));
	let decorations: IDecorationsProvider | undefined;
	services.registerInstance(IEditorService, { ...emptyEditorServiceState, openEditor: async () => { } } as unknown as IEditorService);
	services.registerInstance(IDecorationsService, { registerDecorationsProvider: (provider: IDecorationsProvider) => { decorations = provider; return toDisposable(() => { }); } } as unknown as IDecorationsService);
	services.registerInstance(IQuickInputService, { input: async () => undefined } as unknown as IQuickInputService);
	services.registerInstance(IEditorGroupsService, { groups: [] } as unknown as IEditorGroupsService);
	using configuration = new InMemoryConfigurationService();
	using context = new ContextKeyService();
	using changes = new Emitter<{ sessionId: string; threadId: string; }>();
	using ready = new Emitter<void>();
	const pending = new DeferredPromise<ThreadChangesSummary>();
	let requests = 0;
	let failed = false;
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(ISessionsManagementService, { sessions: [{ sessionId: 'a' }] } as unknown as ISessionsManagementService);
	services.registerInstance(IChatService, {
		onDidUpdateThread: Event.None, onDidUpdateTurnChanges: changes.event,
		onDidBecomeReady: ready.event,
		readThreadChanges: () => ++requests === 1 ? pending.p : failed ? Promise.reject(new Error('Unavailable')) : Promise.resolve(emptySummary),
	} as unknown as IChatService);
	using pane = registerTestComponentServices(services).createInstance(SessionChangesEditor, {});
	pane.create(dom.window.document.body);
	const resource = URI.parse('ash-session-changes:/a?thread=a-thread');
	const changesService = services.get(ISessionChangesService);
	changesService.setChangesCount(resource, 5);
	await pane.setInput({ resource }, new AbortController().signal);
	pane.setVisible(true);
	assert.equal(await decorations!.provideDecorations(resource, CancellationToken.None), undefined);
	pane.setVisible(false);
	await pending.complete({ ...emptySummary, revision: 'late', statistics: { files: 1, additions: 1, deletions: 0 } });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(requests, 1);
	assert.equal(pane.getAccessibleContent(), 'Loading changes…');
	pane.setVisible(true);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(requests, 2);
	assert.equal(pane.getAccessibleContent(), 'No changes in this session.');
	assert.equal((await decorations!.provideDecorations(resource, CancellationToken.None))?.letter, '0');
	services.registerInstance(IEditorPart, { activePane: pane } as unknown as IEditorPart);
	const accessibility = AccessibleViewRegistry.getImplementations().filter(provider => provider.name.startsWith('sessionsChangesEditor.'));
	assert.equal(accessibility.length, 2);
	for (const implementation of accessibility) {
		using provider = implementation.getProvider(services)!;
		if (implementation.type === AccessibleViewType.View) {
			assert.equal(provider.provideContent(), pane.getAccessibleContent());
		} else {
			assert.match(provider.provideContent(), /The file list and comparisons share this editor/u);
			assert.match(provider.provideContent(), /Changes and Files are separate tabs in the same editor group/u);
			assert.match(provider.provideContent(), /open Diff View and choose Inline, Side by Side, or Automatic/u);
			const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN');
			assert.ok(chinese);
			setNlsResolver((bundle, key, fallback) => chinese.bundles[bundle]?.[key] ?? fallback);
			try {
				assert.match(provider.provideContent(), /如果“全部更改”或回合更改中有可提交的文件，可以使用“预览提交”/u);
				assert.match(provider.provideContent(), /“更改”和“文件”是同一编辑器组中的两个标签页/u);
				assert.match(provider.provideContent(), /打开“差异视图”，选择“行内”、“并排”或“自动”/u);
			} finally {
				resetNlsResolver();
			}
		}
		provider.dispose();
		assert.equal(dom.window.document.activeElement, dom.window.document.querySelector('.ash-sessions-changes-editor'));
	}
	failed = true;
	ready.fire();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.match(pane.getAccessibleContent(), /Unavailable/u);
	assert.equal(await decorations!.provideDecorations(resource, CancellationToken.None), undefined);
	pane.clearInput();
	const cancelled = new AbortController();
	cancelled.abort();
	await assert.rejects(pane.setInput({ resource: URI.parse('ash-session-changes:/a?thread=a-thread') }, cancelled.signal), { name: 'CancellationError' });
	changes.fire({ sessionId: 'a', threadId: 'a-thread' });
	assert.equal(requests, 3);
	dom.window.close();
});


function createComparisonServices(configuration: IConfigurationService, document: Document, openEditor: IEditorService['openEditor'] = async () => assert.fail('Unexpected editor open')): InstantiationService {
	document.defaultView!.HTMLCanvasElement.prototype.getContext = () => null;
	const services = createTestEditorServices(configuration, undefined, document);
	services.registerSingleton(ICommandService, () => new CommandService(services));
	services.registerSingleton(IMenuService, () => services.createInstance(MenuService));
	registerCodeEditorServices(services);
	services.registerInstance(IDiffService, {
		createComputationService: () => Object.assign(toDisposable(() => { }), {
			onDidChange: Event.None,
			computeDiff: async () => assert.fail('A comparison without a viewport must not compute diffs'),
		}),
	});
	services.registerSingleton(IMultiDiffSourceResolverService, () => new MultiDiffSourceResolverService());
	services.registerInstance(IDialogService, { error: async (error: string) => assert.fail(error) } as unknown as IDialogService);
	services.registerInstance(IEditorService, {
		...emptyEditorServiceState,
		openEditor,
		focusActiveEditor: () => assert.fail('Unexpected editor focus'),
	});
	return services;
}

test('Git file status uses snapshot presence even for empty and binary files', () => {
	const missing = { kind: 'missing' } as const;
	const empty = { kind: 'text', text: '' } as const;
	const binary = { kind: 'binary' } as const;
	const input = createGitComparisonEditorInput(URI.parse('ash-worktree-git-diff:/project'), URI.file('/project'), [
		{ path: 'new', originalPath: null, original: missing, modified: empty },
		{ path: 'old', originalPath: null, original: binary, modified: missing },
		{ path: 'edit', originalPath: null, original: empty, modified: { kind: 'text', text: 'one' } },
		{ path: 'renamed', originalPath: 'before', original: binary, modified: binary },
		{ path: 'large', originalPath: null, original: missing, modified: missing, omission: 'fileSizeLimit' },
	], 'Changes');
	assert.deepEqual(input.items.map(item => item.fileList?.status), ['added', 'deleted', 'modified', 'renamed', undefined]);
});

test('Changes header shares its menu and tracks viewed files by worktree revision', async () => {
	const dom = new JSDOM('<!doctype html><body><header><div></div></header></body>');
	using domOwner = toDisposable(() => dom.window.close());
	using configuration = new InMemoryConfigurationService();
	const opened: string[] = [];
	using fixture = createComparisonServices(configuration, dom.window.document, async input => { opened.push(input.resource.toString()); });
	using services = fixture.createChild();
	const menus: (readonly IAction[])[] = [];
	services.registerInstance(IContextMenuService, {
		showContextMenu: (delegate: IContextMenuDelegate) => {
			menus.push(delegate.getActions());
			delegate.onHide?.(false);
		},
	} as unknown as IContextMenuService);
	const container = dom.window.document.querySelector('div')!;
	const collapsed: boolean[] = [];
	const mount = (text: string) => {
		const item = createGitComparisonEditorInput(URI.parse('ash-worktree-git-diff:/project'), URI.file('/project'), [{
			path: 'dir/file.ts', originalPath: null, original: { kind: 'missing' }, modified: { kind: 'text', text },
		}], 'Changes').items[0]!;
		return createChangesFileActions(services, container, item, {
			canReview: async () => false, setCollapsed: value => collapsed.push(value), showWholeFile: () => { },
		});
	};
	const first = mount('one');
	const toolbar = container.querySelector('[role="toolbar"]')!;
	assert.equal(toolbar.getAttribute('aria-label'), 'dir/file.ts actions');
	const mark = () => toolbar.querySelector('button')!;
	const [, go, more] = toolbar.querySelectorAll('button');
	assert.equal(more!.getAttribute('aria-label'), 'More Actions');
	assert.ok(more!.closest('.ash-toolbar-more-actions'));
	assert.equal(go!.getAttribute('aria-label'), 'Go to File');
	go!.click();
	assert.deepEqual(opened, [URI.file('/project/dir/file.ts').toString()]);
	assert.ok(mark().querySelector('.ash-icon-circle-large'));
	mark().dispatchEvent(new dom.window.MouseEvent('mouseenter'));
	assert.ok(mark().querySelector('.ash-icon-pass'));
	mark().dispatchEvent(new dom.window.MouseEvent('mouseleave'));
	assert.ok(mark().querySelector('.ash-icon-circle-large'));
	mark().dispatchEvent(new dom.window.MouseEvent('mouseenter'));
	mark().click();
	assert.ok(mark().querySelector('.ash-icon-pass-filled'));
	mark().dispatchEvent(new dom.window.MouseEvent('mouseleave'));
	assert.ok(mark().querySelector('.ash-icon-pass-filled'));
	assert.equal(mark().getAttribute('aria-label'), 'Mark as unviewed');
	more!.click();
	container.parentElement!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
	assert.equal(menus.length, 2);
	for (const menu of menus) {
		assert.deepEqual(menu.map(action => action.label), ['Attach as context', 'Ask in side chat', 'Copy', '', 'Show whole file', 'Mark as unviewed', '', 'Open file', 'Open in', isMacintosh ? 'Show in Finder' : 'Show in Explorer']);
		assert.deepEqual((menu[2] as SubmenuAction).actions.map(action => action.label), ['Absolute path', 'Relative path', 'Filename']);
	}
	await menus[0]![5]!.run();
	assert.ok(mark().querySelector('.ash-icon-circle-large'));
	assert.deepEqual(collapsed, [true, false]);
	mark().click();
	first.dispose();
	container.replaceChildren();
	using second = mount('two');
	assert.equal(container.querySelector('button')!.getAttribute('aria-label'), 'Mark as viewed');
});

test('draft Changes reloads the selected worktree without opening a separate diff editor', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domOwner = toDisposable(() => dom.window.close());
	using configuration = new InMemoryConfigurationService();
	using fixture = createComparisonServices(configuration, dom.window.document);
	using services = fixture.createChild();
	using events = new Emitter<IFileChangeEvent>();
	const watched = new Set<string>();
	services.registerInstance(IFileService, {
		hasProvider: () => true,
		onDidChangeFiles: events.event,
		watch: (resource: URI) => {
			watched.add(resource.fsPath);
			return toDisposable(() => watched.delete(resource.fsPath));
		},
	} as unknown as IFileService);
	let statisticsRequests = 0;
	services.registerInstance(IDiffService, {
		createComputationService: () => Object.assign(toDisposable(() => { }), {
			onDidChange: Event.None,
			computeLineStatistics: async (original: string, modified: string) => {
				assert.equal(original, '');
				assert.equal(modified, 'edit');
				statisticsRequests++;
				return { additions: 1, deletions: 0 };
			},
			computeDiff: async () => assert.fail('Collapsed snapshots must not compute a full diff'),
		}),
	});
	const root = URI.file('/project').fsPath;
	using changed = new Emitter<void>();
	const draft = { untitledSessionId: 'draft', projectId: 'project', workspace: { type: 'local', root } };
	services.registerInstance(ISessionsManagementService, { untitledSessions: [draft] } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, { onDidChange: changed.event } as unknown as ISessionsService);
	services.registerInstance(ISessionChangesService, { setChangesCount() { } } as unknown as ISessionChangesService);
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(IChatService, { onDidUpdateThread: Event.None, onDidUpdateTurnChanges: Event.None, onDidBecomeReady: Event.None } as unknown as IChatService);
	const reads: string[] = [];
	const localGit = {
		async readWorktreeChanges(path: string, query: string) {
			assert.equal(query, 'diff');
			reads.push(path);
			const files = reads.length === 1 ? Array.from({ length: 48 }, (_, index) => ({ path: index ? 'draft' + index + '.ts' : 'draft.ts', original: { kind: 'missing' }, modified: { kind: 'text', text: 'edit' } })) : [];
			return { kind: 'diff', files };
		},
	};
	services.registerInstance(ISessionProviderScopeService, {
		getProviderScope: () => ({ assertCurrent() { }, services: { host: { localGit } } }),
	} as unknown as ISessionProviderScopeService);
	using pane = services.createInstance(SessionChangesEditor, { showFileList: true });
	pane.create(dom.window.document.body);
	pane.setVisible(true);
	await pane.setInput(new SessionChangesEditorInput(URI.parse('ash-session:/draft/draft')), new AbortController().signal);
	assert.match(pane.getAccessibleContent(), /draft\.ts[\s\S]*edit/u);
	pane.collapseAll();
	pane.layout({ width: 460, height: 600 });
	await new Promise<void>(resolve => setImmediate(resolve));
	const sections = dom.window.document.querySelectorAll<HTMLElement>('.stanza-multi-diff-editor-section.collapsed');
	const section = sections[sections.length - 1]!;
	assert.equal(section.style.height, '36px');
	assert.equal(section.querySelector('.ash-changes-stats')?.textContent, '+1');
	assert.equal(section.querySelector('.stanza-multi-diff-editor-incomplete-status')?.textContent, '');
	assert.ok(sections.length > 1 && sections.length < 48);
	assert.equal(statisticsRequests, sections.length);
	assert.equal(dom.window.document.querySelectorAll('.stanza-multi-diff-editor-header .ash-changes-stats').length, sections.length);
	pane.layout({ width: 460, height: 80 });
	assert.equal(section.isConnected, false);
	pane.layout({ width: 460, height: 600 });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(statisticsRequests, sections.length, 'Remounting a header reuses the snapshot statistics');
	assert.equal(section.isConnected, true, 'Completed headers return without rebuilding their toolbars');
	assert.deepEqual([...dom.window.document.querySelectorAll('.stanza-multi-diff-editor-section.collapsed')], [...sections]);
	assert.equal(services.get(IContextKeyService).getValue('sessions.changes.scope'), 'uncommitted');
	changed.fire();
	assert.deepEqual(reads, [root]);
	const other = URI.file('/other').fsPath;
	draft.workspace.root = other;
	changed.fire();
	assert.doesNotMatch(pane.getAccessibleContent(), /draft\.ts/u);
	await pane.reload();
	assert.deepEqual(reads, [root, other, other]);
	assert.deepEqual([...watched], [other]);
	Object.defineProperty(dom.window.document, 'visibilityState', { value: 'visible' });
	events.fire({ resources: [URI.file(root)] });
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	assert.equal(reads.length, 3);
	events.fire({ resources: [URI.joinPath(URI.file(other), 'external.ts')] });
	events.fire({ resources: undefined });
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	assert.deepEqual(reads, [root, other, other, other]);
	pane.setVisible(false);
	assert.equal(watched.size, 0);
	assert.equal(pane.getAccessibleContent(), 'There are no uncommitted changes.');
});

test('Git Changes keeps all files and reads preview omissions in Simplified Chinese', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domOwner = toDisposable(() => dom.window.close());
	using configuration = new InMemoryConfigurationService();
	using fixture = createComparisonServices(configuration, dom.window.document);
	using services = fixture.createChild();
	const root = URI.file('/workspace').fsPath;
	const counts: (number | undefined)[] = [];
	const snapshot: GitSessionComparisonSnapshot = {
		kind: 'changes',
		files: [
			{ path: 'large.ts', originalPath: null, omission: 'fileSizeLimit', original: { kind: 'missing' }, modified: { kind: 'missing' } },
			{ path: 'budget.ts', originalPath: null, omission: 'comparisonSizeLimit', original: { kind: 'missing' }, modified: { kind: 'missing' } },
			{ path: 'small.ts', originalPath: null, original: { kind: 'text', text: 'before' }, modified: { kind: 'text', text: 'after' } },
		],
	};
	services.registerInstance(ISessionsManagementService, { sessions: [{ sessionId: 'session', chats: [], workspace: { root, authorityId: 'local' } }] } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionChangesService, { setChangesCount: (_resource: URI, count: number | undefined) => counts.push(count) } as unknown as ISessionChangesService);
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(IChatService, {
		onDidUpdateThread: Event.None, onDidUpdateTurnChanges: Event.None, onDidBecomeReady: Event.None,
		readThreadChanges: async () => emptySummary,
	} as unknown as IChatService);
	services.registerInstance(ISessionProviderScopeService, {
		getScope: () => ({
			assertCurrent: () => { },
			backendIdentity: () => 'session',
			services: {
				host: {
					localGit: {
						readRepositoryContexts: async () => [{ id: 'repo', label: 'Repo', rootPath: root }],
						readSessionComparison: async () => snapshot,
					}
				}
			},
		}),
	} as unknown as ISessionProviderScopeService);
	using pane = services.createInstance(SessionChangesEditor, {});
	pane.create(dom.window.document.body);
	pane.setVisible(true);
	await pane.setInput({ resource: URI.parse('ash-session-changes:/session?thread=thread') }, new AbortController().signal);

	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN');
	assert.ok(chinese);
	setNlsMessages(chinese.locale, chinese.bundles);
	try {
		await pane.selectScope('uncommitted', 0);
		assert.equal(counts.at(-1), 3);
		const content = pane.getAccessibleContent();
		assert.match(content, /large\.ts\n此文件的一个版本超出了预览大小上限。/u);
		assert.match(content, /budget\.ts\n当前显示部分对比结果。/u);
		assert.match(content, /small\.ts\n.*\nbefore\n.*\nafter/u);
	} finally {
		resetNlsResolver();
	}
});

test('Changes reviews the backend checkpoint, resolves exact file identities and follows undo', () => checkCheckpoint(false));
test('Changes preview defers checkpoint file reads until the accessible view requests them', () => checkCheckpoint(true));

async function checkCheckpoint(preview: boolean): Promise<void> {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domOwner = toDisposable(() => dom.window.close());
	using configuration = new InMemoryConfigurationService();
	using fixture = createComparisonServices(configuration, dom.window.document);
	using services = fixture.createChild();
	using history = new Emitter<ThreadUpdateEnvelope>();
	await configuration.updateValue('diffEditor.experimental.reviewPreview', preview);
	const reads: string[] = [];
	const file = (path: string) => ({ path, kind: 'modified' as const, binary: false, additions: 1, deletions: 0 });
	let summary: ThreadChangesSummary = {
		sequence: 2, revision: 'checkpoint', statistics: { files: 3, additions: 3, deletions: 0 }, repositories: [
			{ repositoryId: 'repo', files: [file('main.ts'), file('repo/main.ts')] },
			{ repositoryId: 'other', files: [file('main.ts')] },
		], warnings: []
	};
	const counts: (number | undefined)[] = [];
	services.registerInstance(ISessionsManagementService, { sessions: [{ sessionId: 'session', chats: [] }] } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionChangesService, { setChangesCount: (_resource: URI, count: number | undefined) => counts.push(count) } as unknown as ISessionChangesService);
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(IChatService, {
		onDidUpdateThread: history.event, onDidUpdateTurnChanges: Event.None, onDidBecomeReady: Event.None,
		readThreadChanges: async () => summary,
		readThreadChangeFile: async (_session: string, _thread: string, revision: string, repository: string, path: string) => {
			assert.equal(revision, summary.revision);
			reads.push(`${repository}/${path}`);
			return { path, before: 'baseline', after: `${repository}/${path}`, binary: false, truncated: false };
		},
		listTurnChanges: async () => { throw new Error('A checkpoint must not be reconstructed from Turn captures'); },
	} as unknown as IChatService);
	using pane = services.createInstance(SessionChangesEditor, {});
	pane.create(dom.window.document.body);
	pane.setVisible(true);
	await pane.setInput({ resource: URI.parse('ash-session-changes:/session?thread=thread') }, new AbortController().signal);
	assert.equal(counts.at(-1), 3, pane.getAccessibleContent());
	const header = dom.window.document.querySelector('.stanza-multi-diff-editor-header')!;
	assert.ok(header.querySelector('.ash-icon-chevron-right-compact'));
	assert.equal(header.querySelector('.ash-changes-stats')?.textContent, '+1');
	assert.deepEqual(Array.from(header.querySelectorAll('.stanza-multi-diff-editor-file-actions button'), button => button.getAttribute('aria-label')), ['Mark as viewed', 'Go to File', 'More Actions']);
	assert.equal(reads.length, preview ? 0 : 3);
	const content = preview ? await pane.readAccessibleContent(new AbortController().signal) : pane.getAccessibleContent();
	assert.deepEqual(reads, ['repo/main.ts', 'repo/repo/main.ts', 'other/main.ts']);
	assert.match(content!, /After:\nrepo\/main\.ts[\s\S]*After:\nrepo\/repo\/main\.ts[\s\S]*After:\nother\/main\.ts/u);
	const nested = createThreadChangeFileResource('session', 'thread', summary.revision, 'repo', 'repo/main.ts');
	const change = await pane.getFileChange(nested.with({ query: `${nested.query}&side=before` }), { review: true });
	assert.equal(change?.file.path, 'repo/main.ts');
	assert.ok(change && !('summary' in change));
	assert.equal(change.repositoryId, 'repo');
	summary = { ...emptySummary, sequence: 3, revision: 'undone' };
	assert.equal(await pane.getFileChange(nested, { review: true }), undefined);
	history.fire({ sessionId: 'session', threadId: 'thread', durableSequence: 3, update: { type: 'committed', event: { type: 'threadHistoryMoved' } } });
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(counts.at(-1), 0);
	assert.equal(pane.getAccessibleContent(), 'No changes in this session.');
}

test('a Turn Changes editor includes every repository capture for that turn and excludes other turns', async () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using domOwner = toDisposable(() => dom.window.close());
	using configuration = new InMemoryConfigurationService();
	using fixture = createComparisonServices(configuration, dom.window.document);
	using services = fixture.createChild();
	const capture = (changeSetId: string, turnId: string, repositoryId: string): TurnChangeSetSummary => ({
		sessionId: 'session', threadId: 'thread', changeSetId, turnId, repositoryId, revision: 1,
		captureState: 'sealed', messageState: 'unconfigured', commitState: 'idle', committedPaths: [],
		statistics: { files: 1, additions: 1, deletions: 0 }, dependencies: [], externalDependencyPaths: [], warnings: [], conflictPaths: [],
	});
	let captures = [capture('first', 'older', 'a'), capture('second', 'selected', 'a'), capture('third', 'selected', 'b')];
	const file = { path: 'main.ts', kind: 'modified' as const, binary: false, additions: 1, deletions: 0 };
	const fileReads: string[] = [];
	using changes = new Emitter<{ sessionId: string; threadId: string; }>();
	services.registerInstance(ISessionsManagementService, { sessions: [{ sessionId: 'session', chats: [{ threadId: 'thread' }] }] } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, { onDidChange: Event.None } as unknown as ISessionsService);
	services.registerInstance(IDecorationsService, { registerDecorationsProvider: () => toDisposable(() => { }) } as unknown as IDecorationsService);
	services.registerInstance(IEditorGroupsService, { groups: [] } as unknown as IEditorGroupsService);
	services.registerInstance(IQuickInputService, {
		createQuickPick: () => assert.fail('Unavailable preview must not open the picker'),
	} as unknown as IQuickInputService);
	services.registerSingleton(ISessionChangesService, () => services.createInstance(SessionChangesService));
	services.registerInstance(IAccessibleViewService, { getOpenAriaHint: () => undefined } as unknown as IAccessibleViewService);
	services.registerInstance(IChatService, {
		onDidUpdateThread: Event.None, onDidUpdateTurnChanges: changes.event, onDidBecomeReady: Event.None,
		listTurnChanges: async () => captures,
		readTurnChange: async (_session: string, _thread: string, id: string) => ({ summary: captures.find(summary => summary.changeSetId === id)!, files: [file] }),
		readTurnChangeFile: async (_session: string, _thread: string, id: string) => {
			fileReads.push(id);
			return { before: 'baseline', after: id, binary: false, truncated: false };
		},
	} as unknown as IChatService);
	using pane = services.createInstance(SessionChangesEditor, { showFileList: true });
	pane.create(dom.window.document.body);
	pane.setVisible(true);
	const canPreview = () => services.get(IContextKeyService).contextMatchesRules(ChangesCanPreviewCommitContext.isEqualTo(true));
	assert.equal(canPreview(), false);
	await pane.setInput(new SessionChangesEditorInput(URI.parse('ash-session-changes:/session?thread=thread'), { kind: 'turn', turnId: 'selected' }), new AbortController().signal);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(canPreview(), true);
	assert.deepEqual(fileReads, ['second', 'third']);
	assert.match(pane.getAccessibleContent(), /After:\nsecond[\s\S]*After:\nthird/u);
	const second = createSessionFileChange(captures[1]!, file);
	const third = createSessionFileChange(captures[2]!, file);
	assert.equal((await pane.getFileChange(second.modifiedUri, { review: true }))?.file.path, file.path);
	assert.equal((await pane.getFileChange(third.modifiedUri, { review: true }))?.file.path, file.path);

	captures = captures.map(summary => summary.turnId === 'selected'
		? { ...summary, committedPaths: [file.path], commitState: 'committed', revision: 2 }
		: summary);
	changes.fire({ sessionId: 'session', threadId: 'thread' });
	assert.equal(canPreview(), false);
	await pane.previewCommit();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(canPreview(), false);
	assert.match(pane.getAccessibleContent(), /After:\nsecond[\s\S]*After:\nthird/u);
});
