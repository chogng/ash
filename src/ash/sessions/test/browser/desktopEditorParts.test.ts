import '../../../editor/test/browser/testEditorDom.js';
import { IEditorPartsService } from '../../../workbench/browser/parts/editor/editorParts.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { registerWindow } from '../../../base/browser/window.js';
import { Event } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { IContextMenuService, IContextViewService } from '../../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../../platform/contextview/browser/contextViewService.js';
import { IFileService, type IFileBytes } from '../../../platform/files/common/files.js';
import { IClipboardService } from '../../../platform/clipboard/common/clipboardService.js';
import { BrowserClipboardService } from '../../../platform/clipboard/browser/clipboardService.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { IHostService } from '../../../workbench/services/host/browser/host.js';
import { TestHostService } from '../../../workbench/services/host/test/browser/testHostService.js';
import { TestNotificationService } from '../../../workbench/services/notification/test/common/testNotificationService.js';
import { SessionsEditorService } from '../../browser/sessionsEditorService.js';
import { Direction } from '../../../base/browser/ui/grid/grid.js';
import { GroupDirection } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { URI } from '../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { browserEnvironment } from '../../../editor/test/browser/testEditorDom.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../platform/storage/common/storage.js';
import { IAccessibilityService } from '../../../platform/accessibility/common/accessibility.js';
import { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { EditorPartMultipleEditorGroupsContext, EditorPartSupportsGroupSplittingContext, IsSessionsWindowContext, SessionsCodeEditorContext } from '../../../workbench/common/contextkeys.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { EditorPaneRegistry } from '../../../workbench/browser/editor.js';
import { EditorPane, EditorPaneMatch } from '../../../workbench/browser/parts/editor/editorPane.js';
import { TerminalEditorInput } from '../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { SearchEditorID } from '../../../workbench/contrib/searchEditor/browser/constants.js';
import { EmptyFileEditorInput, EmptyFileEditorSerializer } from '../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { EditorInputSerializerRegistry, EditorInputSerializers } from '../../../workbench/services/editor/common/editorInputSerializer.js';
import { IAuxiliaryWindowService } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { createTestEditorServices } from '../../../workbench/test/common/testEditorServices.js';
import { createDesktopEditorTestServices } from './desktopEditorTestServices.js';
import { restoreLegacyCodeBrowserEditors } from '../../contrib/browserView/browser/sessionBrowserView.js';
import { LEGACY_CODE_BROWSER_STATE_KEY } from '../../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { EditorParts } from '../../browser/parts/editorParts.js';
import { EditorService } from '../../../workbench/services/editor/browser/editorService.js';

function fixture(onSetInput?: () => Promise<void>) {
	const resources = new DisposableStore();
	const services = resources.add(createTestEditorServices(undefined, undefined, browserEnvironment.window.document));
	const registry = resources.add(new EditorPaneRegistry());
	for (const id of ['test.tool', TerminalEditorInput.ID, SearchEditorID, EmptyFileEditorInput.EDITOR_ID]) {
		resources.add(registry.registerEditorPane({
			id, name: 'Tool fixture', canOpen: () => EditorPaneMatch.Optional,
			create: () => new class extends EditorPane {
				readonly id = id;
				async setInput(): Promise<void> { return onSetInput?.(); }
				clearInput(): void { }
				layout(): void { }
				focus(): void { }
			}(id, services.get(IThemeService), services.get(IStorageService)),
		}));
	}
	const inputSerializers = new EditorInputSerializerRegistry();
	for (const [scheme, typeId] of [
		['ash-browser', 'workbench.editorInput.browser'],
		['ash-session-changes', 'sessions.editorInput.changes'],
		['vscode-terminal', TerminalEditorInput.ID],
	]) {
		resources.add(inputSerializers.register({
			typeId: typeId!, canSerialize: input => input.resource.scheme === scheme,
			serialize: input => input.resource.toString(),
			deserialize: value => scheme === 'vscode-terminal' ? new TerminalEditorInput(URI.parse(value as string)) : { resource: URI.parse(value as string) },
		}));
	}
	resources.add(inputSerializers.register(new EmptyFileEditorSerializer()));
	const hosts = resources.add(createDesktopEditorTestServices(services, { registry, inputSerializers }, browserEnvironment.window.document));
	return Object.assign(resources, { services, storage: services.get(IStorageService), editor: hosts.editor, mainPart: hosts.mainPart, contextKeys: services.get(IContextKeyService) });
}

suite('Desktop editor groups', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('image previews keep their destination through slow reads and release the URL with its window', async () => {
		using hosts = fixture();
		const popup = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
		using close = toDisposable(() => popup.window.close());
		popup.window.HTMLElement.prototype.scrollTo = () => { };
		Object.defineProperty(popup.window, 'ResizeObserver', { value: class { observe() { } disconnect() { } } });
		const urls: string[] = [];
		popup.window.URL.createObjectURL = () => { urls.push('created'); return 'blob:picture'; };
		popup.window.URL.revokeObjectURL = url => urls.push(url);
		using registration = registerWindow(popup.window as unknown as Window, 251);
		using part = hosts.editor.createEditorPart(popup.window.document.body, {});
		using attached = hosts.editor.registerWindowEditorPart(part, () => part);
		using services = hosts.services.createChild();
		using views = new BrowserContextViewService(document.body);
		using clipboard = new BrowserClipboardService(undefined);
		using notifications = new TestNotificationService();
		services.registerInstance(IContextViewService, views);
		services.registerInstance(IContextMenuService, {
			_serviceBrand: undefined,
			contextMenuStyle: 'custom', onDidShowContextMenu: Event.None, onDidHideContextMenu: Event.None,
			showContextMenu() { }, hideContextMenu() { },
		});
		services.registerInstance(IHostService, new TestHostService());
		services.registerInstance(IClipboardService, clipboard);
		services.registerInstance(INotificationService, notifications);
		let read = new DeferredPromise<IFileBytes>();
		services.get(IFileService).readFileBytes = () => read.p;
		services.registerInstance(IEditorPartsService, hosts.editor);
		using editors = services.createInstance(SessionsEditorService);
		const resource = URI.file('/project/preview.png');
		const image = { resource, label: 'Selected screenshot' };
		const data = { bytes: new Uint8Array([1]), resource, revision: '1' };
		const preview = editors.openEditor(image, { ignoreError: true }, { groupId: part.activeGroup.id });
		await read.complete(data);
		await preview;
		assert.equal(document.querySelector('.ash-image-preview-popup'), null);
		assert.equal(popup.window.document.querySelector('.ash-image-preview-popup')?.getAttribute('aria-label'), 'Preview Selected screenshot');
		views.hide();
		assert.deepEqual(urls, ['created', 'blob:picture']);

		read = new DeferredPromise<IFileBytes>();
		const late = editors.openEditor(image, { ignoreError: true, modal: { windowId: 251 } }, 'modalGroup');
		registration.dispose();
		await read.complete(data);
		await late;
		assert.deepEqual(urls, ['created', 'blob:picture']);
		assert.equal(popup.window.document.querySelector('.ash-image-preview-popup'), null);
	});

	test('Files, Search, Browser, Changes and Terminal use the same initial group', async () => {
		using hosts = fixture();
		const { editor, mainPart } = hosts;
		using editors = new EditorService(editor);
		const group = editor.activeGroup;
		assert.deepEqual(editor.groups, [group]);
		editor.showEmptyGroup();
		assert.equal(editor.isGroupVisible(group.id), true);
		const inputs = [
			{ resource: URI.file('/project/a.txt') },
			{ resource: URI.parse('untitled:/test.code-search'), editorId: SearchEditorID },
			{ resource: URI.parse('ash-browser:/fixture') },
			{ resource: URI.parse('ash-session-changes:/fixture') },
			new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1')),
		];
		for (const input of inputs) {
			await editors.openEditor(input, { pinned: true });
			assert.equal(editor.activeGroup, group);
			assert.equal(editor.groups.length, 1);
			assert.equal(group.activeInput?.resource.toString(), input.resource.toString());
		}
		assert.equal(mainPart.isToolVisible('terminal'), true);
		await editors.openEditor(inputs[1]!, { pinned: true });
		assert.equal(mainPart.isToolVisible('search'), true);
		assert.equal(group.inputs.length, inputs.length);
		assert.deepEqual(editor.mainPart.topGroups, [group]);
	});

	test('skips saved launcher tabs while retaining their neighboring editors', async () => {
		using hosts = fixture();
		const input = { resource: URI.file('/first.txt') };
		await hosts.editor.openEditor(input, { pinned: true });
		const saved = hosts.editor.saveWorkingSet('legacy-launcher');
		const groups = saved.groups.map(group => group.id === hosts.editor.activeGroup.id ? {
			...group,
			editors: [...group.editors, {
				input: { typeId: 'ash.sessions.editorInput.newTab', value: 'ash-sessions-new-tab:/legacy' },
				paneId: 'ash.sessions.editor.newTab', preview: false, sticky: false,
			}],
			activeEditorIndex: 1,
		} : group);
		using restored = fixture();
		await restored.editor.applyWorkingSet({ ...saved, groups });
		assert.deepEqual(restored.editor.activeGroup.inputs.map(editor => editor.resource.toString()), [input.resource.toString()]);
	});
	test('an editor still opening in the outgoing session cannot appear in a new draft', async () => {
		const started = new DeferredPromise<void>();
		const finish = new DeferredPromise<void>();
		using hosts = fixture(() => {
			void started.complete();
			return finish.p;
		});
		const { editor } = hosts;
		const opening = editor.openEditor({ resource: URI.file('/pending.txt') }, { pinned: true });
		await started.p;
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		await finish.complete();
		await assert.rejects(opening, { name: 'EditorOpenSupersededError' });
		assert.deepEqual(editor.documentGroups.flatMap(group => group.inputs), []);
	});

	test('restoring an empty working set resets locks and removes extra groups', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		const browser = () => editor.activeGroup;
		browser().setLocked(true);
		const locked = editor.saveWorkingSet('locked');
		editor.addGroup(editor.activeGroup, GroupDirection.RIGHT);
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		assert.equal(browser().isLocked, false);
		assert.equal(editor.groups.length, 1);
		await editor.applyWorkingSet(locked, { preserveFocus: true });
		assert.equal(browser().isLocked, true);
	});

	test('a working set keeps the running terminal panel and restores its saved tab only once', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		const terminal = new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1'));
		await editor.openEditor(terminal, { pinned: true });
		terminal.closeHandler = { showConfirm: async () => true, confirm: async () => assert.fail('Unexpected terminal close') };
		const saved = editor.saveWorkingSet('code');
		const pane = editor.activeGroup.activePane;
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		assert.equal(editor.activeGroup.activePane, undefined);
		assert.equal(editor.activeGroup.getEditorPane(terminal), pane);
		assert.deepEqual(editor.documentInputs, []);
		assert.equal(editor.getToolGroups(input => input instanceof TerminalEditorInput).length, 0);
		await editor.openEditor({ resource: URI.file('/other.txt') }, { pinned: true });
		assert.equal(editor.saveWorkingSet('other').groups[0]!.editors.length, 1);
		await editor.applyWorkingSet(saved, { preserveFocus: true });
		assert.equal(editor.activeGroup.activePane, pane);
		assert.deepEqual(editor.documentGroups.flatMap(group => group.inputs), [terminal]);
		terminal.closeHandler = { showConfirm: async () => false, confirm: async () => assert.fail('Unexpected terminal close') };
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		assert.deepEqual(editor.documentGroups.flatMap(group => group.inputs), []);
	});


	test('merges legacy Chat working sets into one tab strip, preserving selection', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		await editor.openEditor({ resource: URI.file('/legacy.txt') }, { pinned: true });
		const first = editor.saveWorkingSet('chat:one');
		await editor.applyWorkingSet('empty');
		await editor.openEditor({ resource: URI.parse('ash-browser:/legacy') }, { pinned: true });
		const second = editor.saveWorkingSet('one');
		await editor.applyWorkingSet(editor.mergeWorkingSets(first, second), { preserveFocus: true });
		assert.equal(editor.groups.length, 1);
		assert.deepEqual(editor.activeGroup.inputs.map(input => input.resource.path), ['/legacy.txt', '/legacy']);
		assert.equal(editor.activeGroup.activeInput?.resource.path, '/legacy.txt');
	});

	test('legacy browser tabs join the active group without replacing an open file', async () => {
		using hosts = fixture();
		const { editor, storage } = hosts;
		const file = { resource: URI.file('/notes.txt') };
		await editor.openEditor(file, { pinned: true });
		const group = editor.activeGroup;
		const pane = group.activePane;
		const groups = [1, 2].map(id => ({
			id, size: 0.5, activeEditorIndex: 0,
			editors: [{ input: EditorInputSerializers.serialize({ resource: URI.parse('ash-browser:/' + id) }), preview: false }],
		}));
		storage.store(LEGACY_CODE_BROWSER_STATE_KEY, JSON.stringify({ id: 'browser', activeGroupIndex: 1, groups }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await restoreLegacyCodeBrowserEditors(editor, storage);
		assert.equal(editor.groups.length, 1);
		assert.equal(editor.activeGroup, group);
		assert.equal(group.activePane, pane);
		assert.deepEqual(group.inputs.map(input => input.resource.path), ['/notes.txt', '/1', '/2']);
	});

	test('an old tool grid restores populated groups without allocating idle groups', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		await editor.openEditor({ resource: URI.file('/legacy.txt') }, { pinned: true });
		const saved = editor.saveWorkingSet('code');
		const legacy = {
			id: saved.id, activeGroupIndex: 1, toolParts: {},
			groups: [
				{ id: 42, size: 0.5, editors: [], activeEditorIndex: -1 },
				{ ...saved.groups[0]!, id: 43, size: 0.5 },
			],
		};
		await editor.applyWorkingSet(legacy);
		assert.equal(editor.groups.length, 1);
		assert.equal(editor.activeGroup.activeInput?.resource.path, '/legacy.txt');
	});

	test('requires the window context service before mounting the main editor', () => {
		using services = createTestEditorServices(undefined, undefined, browserEnvironment.window.document);
		using hosts = createDesktopEditorTestServices(services, {}, browserEnvironment.window.document);
		using incompleteServices = new InstantiationService();
		incompleteServices.registerInstance(IAuxiliaryWindowService, services.get(IAuxiliaryWindowService));
		incompleteServices.registerInstance(IAccessibilityService, services.get(IAccessibilityService));
		incompleteServices.registerInstance(IConfigurationService, services.get(IConfigurationService));
		incompleteServices.registerInstance(IStorageService, services.get(IStorageService));
		const before = hosts.mainPart.domNode.childElementCount;
		assert.throws(() => incompleteServices.createInstance(EditorParts, hosts.mainPart.domNode, {}), /Unknown service: contextKeyService/);
		assert.equal(hosts.mainPart.domNode.childElementCount, before);
	});

	test('only Code can split the shared desktop host', async () => {
		using hosts = fixture();
		const { editor, contextKeys, mainPart } = hosts;
		IsSessionsWindowContext.bindTo(contextKeys).set(true);
		const code = SessionsCodeEditorContext.bindTo(contextKeys);
		const context = () => contextKeys.getContext(mainPart.domNode);
		await editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const first = editor.activeGroup;
		assert.equal(context().getValue(EditorPartSupportsGroupSplittingContext.key), false);
		assert.equal(editor.addGroup(first, GroupDirection.RIGHT), first);
		await editor.splitEditors(first.id, first.inputs, Direction.Down);
		assert.equal(mainPart.fileGroups.length, 1);
		code.set(true);
		assert.equal(context().getValue(EditorPartSupportsGroupSplittingContext.key), true);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), false);
		await editor.openEditor({ resource: URI.file('/fixture/b.txt') }, { pinned: true }, 'sideGroup');
		assert.equal(mainPart.fileGroups.length, 2);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), true);
		mainPart.toggleMaximizeGroup(first);
		assert.equal(mainPart.hasMaximizedGroup(), true);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), true);
		mainPart.toggleMaximizeGroup(first);
		code.set(false);
		assert.equal(context().getValue(EditorPartSupportsGroupSplittingContext.key), false);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), true);
		assert.equal(editor.addGroup(first, GroupDirection.DOWN), first);
		mainPart.setGroupVisible(first.id, false);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), false);
	});


	test('Code splits only on request and keeps Changes/Browser above Files/Terminal across restore', async () => {
		using hosts = fixture();
		const { editor, mainPart } = hosts;
		const changes = { resource: URI.parse('ash-session-changes:/changes') };
		const browser = { resource: URI.parse('ash-browser:/browser') };
		const files = { resource: URI.file('/file.txt') };
		const terminal = new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1'));
		await editor.openEditor(changes, { pinned: true });
		await editor.openEditor(browser, { pinned: true });
		const top = editor.activeGroup;
		assert.equal(editor.groups.length, 1);
		const bottom = editor.addGroup(top, GroupDirection.DOWN);
		await editor.openEditor(files, { pinned: true }, { groupId: bottom.id });
		await editor.openEditor(terminal, { pinned: true });
		assert.equal(editor.parts.length, 1);
		assert.equal(editor.groups.length, 2);
		assert.deepEqual(editor.mainPart.topGroups, [top]);
		assert.deepEqual(top.inputs, [changes, browser]);
		assert.deepEqual(bottom.inputs, [files, terminal]);
		mainPart.setSize(top, { width: 1200, height: 520 });
		const height = mainPart.getSize(top).height;
		const saved = editor.saveWorkingSet('code');
		await editor.applyWorkingSet('empty');
		assert.equal(editor.groups.length, 1);
		await editor.applyWorkingSet(saved);
		assert.equal(editor.groups.length, 2);
		const lower = editor.activeGroup;
		const upper = editor.mainPart.topGroups[0]!;
		assert.equal(mainPart.findGroup({ direction: GroupDirection.UP }, lower)?.id, upper.id);
		assert.equal(mainPart.getSize(upper).height, height);
		assert.deepEqual(upper.inputs.map(input => input.resource.path), ['/changes', '/browser']);
		assert.equal(upper.activeInput?.resource.path, '/browser');
		assert.deepEqual(lower.inputs.map(input => input.resource.path), ['/file.txt', '/fixture/1']);
		assert.equal(lower.activeInput?.resource.path, '/fixture/1');
		await lower.closeEditor(lower.activeInput!);
		assert.equal(editor.groups.length, 2);
		await lower.closeEditor(lower.activeInput!);
		await Promise.resolve();
		assert.equal(editor.groups.length, 1);
		assert.deepEqual(editor.mainPart.topGroups, [upper]);
	});

	test('Library uses the active group without entering the Code working set', async () => {
		using hosts = fixture();
		const { editor, mainPart } = hosts;
		const file = { resource: URI.file('/a.txt') };
		const library = { resource: URI.parse('ash-library:/library') };
		await editor.openEditor(file, { pinned: true });
		const group = editor.activeGroup;
		const pane = group.activePane;
		const saved = editor.saveWorkingSet('code');
		mainPart.retainPage(library);
		editor.setDocumentGroupsVisible(false);
		await editor.openEditor(library, { pinned: true });
		assert.equal(editor.activeGroup, group);
		assert.equal(group.activeInput, library);
		assert.deepEqual(editor.saveWorkingSet('code'), saved);
		editor.setDocumentGroupsVisible(true);
		assert.equal(group.activePane, pane);
		assert.deepEqual(editor.documentInputs, [file]);
		assert.equal(editor.groups.length, 1);
		await editor.applyWorkingSet('empty');
		assert.equal(editor.groups.length, 1);
		assert.deepEqual(editor.documentInputs, []);
		assert.deepEqual(group.inputs, [library]);
	});

	test('a retained Library page covers a split temporarily and restores the selected group', async () => {
		using hosts = fixture();
		const { editor, mainPart } = hosts;
		const library = { resource: URI.parse('ash-library:/library') };
		mainPart.retainPage(library);
		editor.setDocumentGroupsVisible(false);
		await editor.openEditor(library, { pinned: true });
		const upper = editor.activeGroup;
		const page = upper.activePane;
		editor.setDocumentGroupsVisible(true);
		await editor.openEditor({ resource: URI.file('/upper.txt') }, { pinned: true });
		const lower = editor.addGroup(upper, GroupDirection.DOWN);
		await editor.openEditor({ resource: URI.file('/lower.txt') }, { pinned: true }, { groupId: lower.id });
		mainPart.setSize(upper, { width: 1200, height: 540 });
		const before = mainPart.getSize(upper);
		editor.setDocumentGroupsVisible(false);
		assert.equal(editor.activeGroup.activePane, page);
		assert.equal(editor.groups.length, 2);
		assert.equal(editor.isGroupVisible(lower.id), false);
		editor.setDocumentGroupsVisible(true);
		assert.equal(editor.activeGroup, lower);
		assert.equal(editor.isGroupVisible(lower.id), true);
		assert.equal(upper.activeInput?.resource.path, '/upper.txt');
		assert.deepEqual(mainPart.getSize(upper), before);

		const removed = new DeferredPromise<void>();
		using listener = editor.onDidRemoveGroup(() => { void removed.complete(); });
		await upper.closeEditor(upper.activeInput!);
		await removed.p;
		assert.equal(editor.groups.length, 1);
		assert.equal(editor.activeGroup, lower);
		assert.equal(lower.activeInput?.resource.path, '/lower.txt');
		editor.setDocumentGroupsVisible(false);
		assert.equal(lower.activeInput, library);
	});

	test('a vertical terminal split keeps independent tabs, top titlebar and active group across restore', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		const first = new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1'));
		const second = new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/2'));
		const changes = { resource: URI.parse('ash-session-changes:/fixture') };
		await editor.openEditor(changes, { pinned: true });
		const top = editor.activeGroup;
		await editor.openEditor(first, { pinned: true }, { groupId: top.id });
		const bottom = editor.addGroup(top, GroupDirection.DOWN);
		await editor.openEditor(second, { pinned: true }, { groupId: bottom.id });
		assert.deepEqual(editor.mainPart.topGroups, [top]);
		assert.deepEqual(top.inputs, [changes, first]);
		assert.deepEqual(bottom.inputs, [second]);
		assert.equal(editor.mainPart.isToolVisible('terminal'), true);
		const saved = editor.saveWorkingSet('split');
		using restored = fixture();
		await restored.editor.applyWorkingSet(saved);
		const lower = restored.editor.activeGroup;
		const upper = restored.editor.mainPart.topGroups[0]!;
		assert.equal(restored.mainPart.findGroup({ direction: GroupDirection.UP }, lower)?.id, upper.id);
		assert.deepEqual(upper.inputs.map(input => input.resource.path), [changes.resource.path, first.resource.path]);
		assert.equal(upper.activeInput?.resource.path, first.resource.path);
		assert.equal(lower.activeInput?.resource.path, second.resource.path);
		await lower.closeEditor(lower.activeInput!);
		assert.equal(restored.editor.groups.length, 1);
		assert.deepEqual(restored.editor.mainPart.topGroups, [upper]);
	});

	test('a horizontal split offers both top groups to the titlebar until one closes', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		await editor.openEditor(new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1')), { pinned: true });
		const right = editor.activeGroup;
		await editor.splitEditors(right.id, right.inputs, Direction.Down);
		assert.equal(hosts.editor.groups.length, 1);
		const left = editor.addGroup(right, GroupDirection.LEFT);
		await editor.openEditor(new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/2')), { pinned: true }, { groupId: left.id });
		assert.equal(hosts.editor.groups.length, 2);
		assert.deepEqual(new Set(editor.mainPart.topGroups), new Set([left, right]));
		await left.closeEditor(left.activeInput!);
		assert.deepEqual(editor.mainPart.topGroups, [right]);
	});

	test('restores tool tabs in the group that opened them and toggles the terminal within it', async () => {
		using source = fixture();
		const terminal = new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1'));
		await source.editor.openEditor(terminal, { pinned: true });
		const group = source.editor.activeGroup;
		const changes = { resource: URI.parse('ash-session-changes:/fixture') };
		const target = source.editor.resolveAddTabTarget({ groupId: group.id });
		assert.deepEqual(target, { groupId: group.id });
		await source.editor.openEditor(changes, { pinned: true }, target);
		assert.deepEqual(group.inputs, [terminal, changes]);
		assert.equal(source.mainPart.isToolVisible('terminal'), false);

		using restored = fixture();
		await restored.editor.applyWorkingSet(source.editor.saveWorkingSet('mixed-tools'));
		const restoredGroup = restored.editor.activeGroup;
		const toggleTerminal = () => restored.editor.toggleToolEditors(input => input instanceof TerminalEditorInput);
		assert.equal(restoredGroup.activeInput?.resource.toString(), changes.resource.toString());
		assert.equal(await toggleTerminal(), true);
		assert.ok(restoredGroup.activeInput instanceof TerminalEditorInput);
		assert.equal(await toggleTerminal(), true);
		assert.equal(restoredGroup.activeInput?.resource.toString(), changes.resource.toString());
		assert.equal(restored.mainPart.isToolVisible('terminal'), false);
		assert.equal(restored.mainPart.isToolVisible('files'), true);
	});

	test('validates all saved groups before replacing any editor', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const group = hosts.editor.activeGroup;
		await hosts.editor.openEditor({ resource: URI.parse('ash-browser:/fixture') }, { pinned: true });
		const saved = structuredClone(hosts.editor.saveWorkingSet('invalid-later-part'));
		const entry = saved.groups.find(group => group.editors.some(editor => editor.input.typeId === 'workbench.editorInput.browser'))!.editors[0]!;
		(entry as unknown as Record<string, unknown>).preview = 'invalid';
		await assert.rejects(hosts.editor.applyWorkingSet(saved), /Invalid editor working set entry/);
		assert.equal(hosts.editor.activeGroup, group);
		assert.equal(group.inputs.length, 2);
	});
});
