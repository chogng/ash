import '../../../editor/test/browser/testEditorDom.js';
import { toolTree, type ToolNode } from '../../browser/parts/editorPart.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../base/common/async.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { Direction, Orientation } from '../../../base/browser/ui/grid/grid.js';
import { GroupDirection } from '../../../workbench/services/editor/common/editorGroupsService.js';
import { URI } from '../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { browserEnvironment } from '../../../editor/test/browser/testEditorDom.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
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
import { EditorInputSerializerRegistry } from '../../../workbench/services/editor/common/editorInputSerializer.js';
import { IAuxiliaryWindowService } from '../../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { createTestEditorServices } from '../../../workbench/test/common/testEditorServices.js';
import { createDesktopEditorTestServices } from './desktopEditorTestServices.js';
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
	return Object.assign(resources, { editor: hosts.editor, files: hosts.files, tools: hosts.tools, area: hosts.area, contextKeys: services.get(IContextKeyService) });
}

suite('Desktop tool EditorParts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('reveals a tabless group and opens Search in its own tool group', async () => {
		using hosts = fixture();
		const { editor, area } = hosts;
		editor.showEmptyGroup();
		const emptyGroup = editor.activeGroup;
		assert.deepEqual(emptyGroup.inputs, []);
		assert.equal(area.isToolVisible('files'), true);
		const search = { resource: URI.parse('untitled:/test.code-search'), editorId: SearchEditorID };
		await editor.openEditor(search, { pinned: true });
		assert.deepEqual(emptyGroup.inputs, []);
		assert.equal(area.isToolVisible('files'), false);
		assert.equal(area.isToolVisible('search'), true);
		assert.deepEqual(editor.activeGroup.inputs, [search]);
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
	test('new drafts and restored conversations reuse idle tool groups without retaining the launcher', async () => {
		using hosts = fixture();
		const { editor, area } = hosts;
		editor.showEmptyGroup();
		const files = editor.activeGroup;
		const groups = editor.documentGroups;
		const saved = editor.saveWorkingSet('chat');
		for (const target of ['empty', saved] as const) {
			await editor.applyWorkingSet(target, { preserveFocus: true });
			assert.equal(editor.documentGroups.length, groups.length);
			for (const [index, group] of groups.entries()) {
				assert.ok(editor.documentGroups[index] === group);
				assert.equal(editor.isGroupVisible(group.id), false);
			}
			assert.equal(area.isToolVisible('files'), false);
		}
		const tool = area.domNode.querySelector('.ash-tool-editor-workspace')!;
		const parent = tool.parentElement;
		assert.ok(parent);
		await editor.applyWorkingSet(editor.saveWorkingSet('idle'), { preserveFocus: true });
		assert.ok(tool.parentElement === parent);
		editor.showEmptyGroup();
		assert.equal(area.isToolVisible('files'), true);
		assert.ok(editor.activeGroup === files);
		await editor.applyWorkingSet(saved, { preserveFocus: true, allocateNewGroupIds: true });
		assert.ok(editor.documentGroups.every(group => !groups.some(previous => previous.id === group.id)));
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
		const { editor, tools } = hosts;
		const browser = tools.get('browser')!;
		browser.toggleActiveGroupLock();
		const locked = editor.saveWorkingSet('locked');
		const search = tools.get('search')!;
		search.createHiddenGroup();
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		assert.equal(browser.activeGroup.isLocked, false);
		assert.equal(search.groups.length, 1);
		await editor.applyWorkingSet(locked, { preserveFocus: true });
		assert.equal(browser.activeGroup.isLocked, true);
	});

	test('Chat and Code restore complete working sets through the same editor groups', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		using scope = editor.setGroupScope(id => editor.documentGroups.some(group => group.id === id));
		const code = { resource: URI.parse('ash-browser:/code') };
		await editor.openEditor(code, { pinned: true });
		const codeGroup = editor.activeGroup;
		const savedCode = editor.saveWorkingSet('code');
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		const chat = { resource: URI.parse('ash-browser:/chat') };
		await editor.openEditor(chat, { pinned: true });
		const browserGroup = editor.activeGroup;
		const file = { resource: URI.file('/chat.txt') };
		await editor.openEditor(file, { pinned: true });
		const filesGroup = editor.activeGroup;
		const savedChat = editor.saveWorkingSet('chat:one');
		const checkpoint = editor.saveWorkingSet('checkpoint');
		assert.ok(!checkpoint.groups.some(group => group.id === codeGroup.id));
		assert.ok(!editor.groups.includes(codeGroup));
		await editor.applyWorkingSet(savedCode, { preserveFocus: true });
		assert.equal(editor.activeGroup.activeInput?.resource.path, code.resource.path);
		assert.ok(!editor.groups.includes(browserGroup));
		await editor.applyWorkingSet(savedChat, { preserveFocus: true });
		assert.ok(!editor.groups.includes(filesGroup));
		assert.equal(editor.activeGroup.activeInput?.resource.path, file.resource.path);
		const restoredBrowser = editor.documentGroups.find(group => group.activeInput?.resource.path === chat.resource.path)!;
		assert.equal(editor.isGroupVisible(restoredBrowser.id), true);
		assert.ok(!editor.groups.includes(codeGroup));
		using cold = fixture();
		await cold.editor.applyWorkingSet(savedChat, { preserveFocus: true });
		assert.equal(cold.editor.activeGroup.activeInput?.resource.path, '/chat.txt');
		assert.ok(cold.editor.documentGroups.some(group => group.activeInput?.resource.path === '/chat'));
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
		await editor.applyWorkingSet(saved, { preserveFocus: true });
		assert.equal(editor.activeGroup.activePane, pane);
		assert.deepEqual(editor.documentGroups.flatMap(group => group.inputs), [terminal]);
		terminal.closeHandler = { showConfirm: async () => false, confirm: async () => assert.fail('Unexpected terminal close') };
		await editor.applyWorkingSet('empty', { preserveFocus: true });
		assert.deepEqual(editor.documentGroups.flatMap(group => group.inputs), []);
	});

	test('merges legacy Chat snapshots without losing the original tool membership', async () => {
		using source = fixture();
		const { editor } = source;
		await editor.openEditor({ resource: URI.file('/legacy.txt') }, { pinned: true });
		const files = editor.activeGroup;
		await editor.openEditor({ resource: URI.parse('ash-browser:/legacy') }, { pinned: true });
		const browser = editor.activeGroup;
		const first = editor.saveWorkingSet('chat:one', editor.groups.filter(group => group !== files).map(group => group.id));
		const second = editor.saveWorkingSet('one', editor.groups.filter(group => group !== browser).map(group => group.id));
		using cold = fixture();
		await cold.editor.applyWorkingSet(cold.editor.mergeWorkingSets(first, second), { preserveFocus: true });
		const restored = cold.editor.documentGroups.filter(group => group.inputs.length);
		assert.deepEqual(restored.map(group => [cold.editor.toolForGroup(group.id), group.activeInput?.resource.path]), [
			['files', '/legacy.txt'], ['browser', '/legacy'],
		]);
	});

	test('EditorService reuses an open resource only within the current working set', async () => {
		using hosts = fixture();
		using editors = new EditorService(hosts.editor);
		const input = { resource: URI.file('/shared.txt') };
		await editors.openEditor(input, { pinned: true });
		const code = hosts.editor.activeGroup;
		const chat = hosts.files.createHiddenGroup();
		{
			using scope = hosts.editor.setGroupScope(id => id === chat.id);
			await editors.openEditor({ resource: input.resource }, { pinned: true });
			assert.equal(hosts.editor.activeGroup, chat);
			assert.equal(chat.inputs.length, 1);
			assert.deepEqual(code.inputs, [input]);
			await editors.openEditor(input, { pinned: true }, { groupId: code.id });
			assert.equal(hosts.editor.activeGroup, code);
			assert.equal(code.inputs.length, 1);
		}
	});

	test('a side open during a working set switch bypasses the still-visible outgoing group', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		const code = { resource: URI.parse('ash-browser:/code') };
		await editor.openEditor(code, { pinned: true });
		const outgoing = editor.activeGroup;
		const incoming = hosts.tools.get('browser')!.createHiddenGroup();
		using scope = editor.setGroupScope(id => id === incoming.id);
		assert.equal(editor.isGroupVisible(outgoing.id), true);
		const chat = { resource: URI.parse('ash-browser:/chat') };
		await editor.openEditor(chat, { pinned: true }, 'sideGroup');
		assert.equal(editor.activeGroup, incoming);
		assert.deepEqual(outgoing.inputs, [code]);
		assert.deepEqual(incoming.inputs, [chat]);
		assert.equal(hosts.tools.get('browser')!.groups.length, 2);
	});

	test('scopes Files and Browser together without redirecting product editors', async () => {
		using hosts = fixture();
		const { editor, files } = hosts;
		const defaultFiles = () => editor.getWindowEditorReturnGroup({ resource: URI.file('/test.txt') });
		const defaultBrowser = () => editor.getWindowEditorReturnGroup({ resource: URI.parse('ash-browser:/test') });
		const originalFiles = defaultFiles();
		const originalBrowser = defaultBrowser();
		const chatFiles = files.createHiddenGroup();
		const chatBrowser = hosts.tools.get('browser')!.createHiddenGroup();
		{
			using scope = editor.setGroupScope(id => id === chatFiles.id || id === chatBrowser.id || id === editor.pageGroupId);
			assert.deepEqual(files.fileGroups, [chatFiles]);
			assert.equal(defaultFiles(), chatFiles);
			assert.equal(defaultBrowser(), chatBrowser);
			const artifact = { resource: URI.parse('ash-artifacts:/design/test') };
			await editor.artifactsPart.openEditor(artifact, { pinned: true });
			assert.deepEqual(editor.artifactsGroup.inputs, [artifact]);
			assert.equal(editor.artifactsPart.groups.length, 1);
		}
		assert.equal(defaultFiles(), originalFiles);
		assert.equal(defaultBrowser(), originalBrowser);
	});

	test('restores a retained Chat Files group with a browser tab moved into it', async () => {
		using hosts = fixture();
		const file = { resource: URI.file('/report.pdf') };
		const browser = { resource: URI.parse('ash-browser:/reference') };
		const filesGroup = hosts.files.createHiddenGroup();
		await hosts.editor.openEditor(file, { pinned: true }, { groupId: filesGroup.id });
		await hosts.editor.openEditor(browser, { pinned: true });
		await hosts.editor.activeGroup.moveEditorTo(browser, filesGroup, 1);
		const saved = hosts.editor.saveWorkingSet('files:chat', hosts.editor.groups.filter(group => group !== filesGroup).map(group => group.id));
		await filesGroup.closeEditor(browser);
		await filesGroup.closeEditor(file);

		await hosts.editor.applyWorkingSet(saved, { preserveFocus: true });
		const restored = hosts.editor.documentGroups.find(group => group.inputs.length)!;
		assert.ok(hosts.files.groups.includes(restored));
		assert.deepEqual(restored.inputs.map(input => input.resource.toString()), [file.resource.toString(), browser.resource.toString()]);
		assert.equal(restored.activeInput?.resource.toString(), browser.resource.toString());
		assert.equal(hosts.editor.isGroupVisible(restored.id), true);
	});

	test('closing the last retained Chat browser tab keeps the PDF pane visible', async () => {
		using hosts = fixture();
		const pdf = { resource: URI.file('/report.pdf') };
		const fileGroup = hosts.files.createHiddenGroup();
		const browserGroup = hosts.tools.get('browser')!.createHiddenGroup();
		using scope = hosts.editor.setGroupScope(id => id === fileGroup.id || id === browserGroup.id);
		for (const group of hosts.editor.groups) hosts.editor.setGroupVisible(group.id, false);
		await hosts.editor.openEditor(pdf, { pinned: true }, { groupId: fileGroup.id });
		const browser = { resource: URI.parse('ash-browser:/reference') };
		await hosts.editor.openEditor(browser, { pinned: true }, { groupId: browserGroup.id });
		assert.equal(await browserGroup.closeEditor(browser), true);
		await new Promise<void>(resolve => queueMicrotask(resolve));
		assert.deepEqual(fileGroup.inputs, [pdf]);
		assert.equal(hosts.editor.isGroupVisible(fileGroup.id), true);
		assert.equal(hosts.area.isToolVisible('files'), true);
		assert.equal(hosts.area.isToolVisible('browser'), false);
	});

	test('requires the window context service before mounting any tool Parts', () => {
		using services = createTestEditorServices(undefined, undefined, browserEnvironment.window.document);
		using hosts = createDesktopEditorTestServices(services, {}, browserEnvironment.window.document);
		using incompleteServices = new InstantiationService();
		incompleteServices.registerInstance(IAuxiliaryWindowService, services.get(IAuxiliaryWindowService));
		incompleteServices.registerInstance(IAccessibilityService, services.get(IAccessibilityService));
		incompleteServices.registerInstance(IConfigurationService, services.get(IConfigurationService));
		incompleteServices.registerInstance(IStorageService, services.get(IStorageService));
		const before = hosts.area.domNode.childElementCount;
		assert.throws(() => incompleteServices.createInstance(EditorParts, hosts.area.domNode, {}), /Unknown service: contextKeyService/);
		assert.equal(hosts.area.domNode.childElementCount, before);
	});

	test('reopens a product editor in its retained group after closing the last tab', async () => {
		using hosts = fixture();
		const editor = hosts.editor;
		const groupId = editor.pageGroupId;
		const pages = editor.groups.find(group => group.id === groupId)!;
		const input = { resource: URI.parse('ash-symphony:/monitor') };
		await editor.openEditor(input, { pinned: true }, { groupId });
		assert.equal(await pages.closeEditor(input), true);
		editor.setGroupVisible(groupId, false);
		assert.equal(await editor.removeGroup(groupId), false);
		await editor.openEditor(input, { pinned: true }, { groupId });
		assert.equal(editor.activeGroup, pages);
		assert.equal(pages.activeInput, input);
		assert.equal(pages.isLocked, true);
		assert.equal(pages.domNode.querySelector('.ash-editor-group-lock-indicator'), null);
	});

	test('keeps Files and product pages flush when switching between them', async () => {
		using hosts = fixture();
		const { editor, files } = hosts;
		const frame = files.domNode.parentElement!;
		const workspace = frame.parentElement!;
		await editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		assert.equal(frame.style.paddingTop, '');

		const pageGroupId = editor.pageGroupId;
		await editor.openEditor({ resource: URI.parse('ash-artifacts:/page') }, { pinned: true }, { groupId: pageGroupId });
		assert.equal(workspace.classList.contains('ash-product-page-host'), true);
		assert.equal(frame.style.paddingTop, '');
		assert.equal(frame.style.paddingLeft, '');

		editor.setGroupVisible(pageGroupId, false);
		assert.equal(workspace.classList.contains('ash-product-page-host'), false);
		assert.equal(frame.style.paddingTop, '');
		assert.equal(frame.style.paddingLeft, '');
	});

	test('only Code can split the shared desktop host and hidden groups do not count as siblings', async () => {
		using hosts = fixture();
		const { editor, contextKeys, files } = hosts;
		IsSessionsWindowContext.bindTo(contextKeys).set(true);
		const code = SessionsCodeEditorContext.bindTo(contextKeys);
		const context = () => contextKeys.getContext(files.domNode);
		await editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const first = editor.activeGroup;
		assert.equal(context().getValue(EditorPartSupportsGroupSplittingContext.key), false);
		assert.equal(editor.addGroup(first, GroupDirection.RIGHT), first);
		await editor.splitEditors(first.id, first.inputs, Direction.Down);
		assert.equal(files.fileGroups.length, 1);
		code.set(true);
		assert.equal(context().getValue(EditorPartSupportsGroupSplittingContext.key), true);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), false);
		await editor.openEditor({ resource: URI.file('/fixture/b.txt') }, { pinned: true }, 'sideGroup');
		assert.equal(files.fileGroups.length, 2);
		assert.equal(context().getValue(EditorPartMultipleEditorGroupsContext.key), true);
		code.set(false);
		assert.equal(context().getValue(EditorPartSupportsGroupSplittingContext.key), false);
		assert.equal(editor.addGroup(first, GroupDirection.DOWN), first);
	});

	test('Files supports explicit group splits without changing other tool hosts', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const files = hosts.editor.activeGroup;
		await hosts.editor.openEditor({ resource: URI.parse('ash-browser:/fixture') }, { pinned: true });
		const browser = hosts.editor.activeGroup;
		const pane = browser.activePane;
		const lower = hosts.editor.addGroup(files.id, GroupDirection.DOWN);
		assert.notEqual(lower, files);
		await hosts.editor.openEditor({ resource: URI.file('/fixture/b.txt') }, { pinned: true }, { groupId: lower.id });
		assert.equal(hosts.editor.parts.length, hosts.tools.size + 1);
		assert.equal(hosts.editor.getEditorState().groups.length, hosts.editor.groups.length);
		assert.deepEqual(hosts.files.fileGroups.map(group => group.id), [files.id, lower.id]);
		assert.equal(files.inputs.length, 1);
		assert.equal(lower.inputs.length, 1);
		assert.equal(hosts.tools.get('browser')!.groups.length, 1);
		assert.equal(browser.activePane, pane);
		hosts.editor.hideTool(files.id);
		assert.ok(hosts.files.fileGroups.every(group => !hosts.editor.isGroupVisible(group.id)));
		assert.equal(hosts.editor.isGroupVisible(browser.id), true);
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
		assert.equal(editor.titlebarTabsGroup?.id, top.id);
		assert.deepEqual(top.inputs, [changes, first]);
		assert.deepEqual(bottom.inputs, [second]);
		assert.equal(editor.area.isToolVisible('terminal'), false);
		const saved = editor.saveWorkingSet('split');
		using restored = fixture();
		await restored.editor.applyWorkingSet(saved);
		const lower = restored.editor.activeGroup;
		const upper = restored.editor.titlebarTabsGroup!;
		assert.equal(restored.files.findGroup({ direction: GroupDirection.UP }, lower)?.id, upper.id);
		assert.deepEqual(upper.inputs.map(input => input.resource.path), [changes.resource.path, first.resource.path]);
		assert.equal(upper.activeInput?.resource.path, first.resource.path);
		assert.equal(lower.activeInput?.resource.path, second.resource.path);
		await lower.closeEditor(lower.activeInput!);
		assert.equal(restored.files.fileGroups.length, 1);
		assert.equal(restored.editor.titlebarTabsGroup?.id, upper.id);
	});

	test('a horizontal split leaves both tab strips inside their terminal groups', async () => {
		using hosts = fixture();
		const { editor } = hosts;
		await editor.openEditor(new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1')), { pinned: true });
		const right = editor.activeGroup;
		await editor.splitEditors(right.id, right.inputs, Direction.Down);
		assert.equal(hosts.tools.get('terminal')!.groups.length, 1);
		const left = editor.addGroup(right, GroupDirection.LEFT);
		await editor.openEditor(new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/2')), { pinned: true }, { groupId: left.id });
		assert.equal(hosts.tools.get('terminal')!.groups.length, 2);
		assert.equal(editor.titlebarTabsGroup?.id, undefined);
		await left.closeEditor(left.activeInput!);
		assert.equal(editor.titlebarTabsGroup?.id, right.id);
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
		assert.equal(source.area.isToolVisible('files'), false);

		using restored = fixture();
		await restored.editor.applyWorkingSet(source.editor.saveWorkingSet('mixed-tools'));
		const restoredGroup = restored.editor.activeGroup;
		const toggleTerminal = () => restored.editor.toggleToolEditors(input => input instanceof TerminalEditorInput);
		assert.equal(restoredGroup.activeInput?.resource.toString(), changes.resource.toString());
		assert.equal(await toggleTerminal(), true);
		assert.ok(restoredGroup.activeInput instanceof TerminalEditorInput);
		assert.equal(await toggleTerminal(), true);
		assert.equal(restoredGroup.activeInput?.resource.toString(), changes.resource.toString());
		assert.equal(restored.area.isToolVisible('terminal'), true);
		assert.equal(restored.area.isToolVisible('files'), false);
	});

	test('round-trips Part and group geometry with globally unique restored identities', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const file = hosts.editor.activeGroup;
		await hosts.editor.openEditor({ resource: URI.file('/fixture/b.txt') }, { pinned: true }, { groupId: file.id });
		await hosts.editor.openEditor({ resource: URI.parse('ash-browser:/fixture') }, { pinned: true });
		const browser = hosts.editor.activeGroup;
		hosts.area.moveTool('browser', 'files', Direction.Right);
		hosts.editor.setGroupVisible(browser.id, false);
		const saved = hosts.editor.saveWorkingSet('session:a');
		assert.equal(saved.groups.flatMap(group => group.editors).length, 3);
		assert.equal(saved.toolParts!.parts.files.groups.length, 1);
		assert.ok(!('editors' in saved.toolParts!.parts.files));
		await hosts.editor.applyWorkingSet(saved);
		const ids = hosts.editor.groups.map(group => group.id);
		assert.equal(new Set(ids).size, ids.length);
		assert.ok(hosts.editor.groups.some(group => group.id === hosts.editor.pageGroupId));
		assert.equal(hosts.files.isGroupVisible(hosts.editor.pageGroupId), false);
		assert.equal(hosts.files.fileGroups.length, 1);
		assert.equal(hosts.tools.get('browser')!.activeInput?.resource.toString(), 'ash-browser:/fixture');
		assert.equal(hosts.tools.get('browser')!.isGroupVisible(hosts.tools.get('browser')!.activeGroup.id), false);
		assert.deepEqual(hosts.area.serializeTools(), saved.toolParts!.layout);
	});

	test('retains Artifacts tabs outside Code working sets and never mixes them with product pages', async () => {
		using hosts = fixture();
		const { editor, area } = hosts;
		const group = editor.artifactsGroup;
		const first = { resource: URI.parse('ash-artifacts:/design/first') };
		const second = { resource: URI.parse('ash-artifacts:/design/second') };
		const target = { groupId: group.id };
		await editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		editor.setDocumentGroupsVisible(false);
		const pane = await editor.openEditor(first, { pinned: true }, target);
		await editor.openEditor(second, { pinned: true }, target);
		assert.equal(await editor.openEditor(first, { pinned: true }, target), pane);
		assert.deepEqual(group.inputs, [first, second]);
		assert.equal(area.isToolVisible('artifacts'), true);
		assert.equal(area.isToolVisible('files'), false);
		assert.equal(editor.titlebarTabsGroup, group);
		assert.equal(editor.documentGroups.includes(group), false);
		assert.equal(editor.isWorkingSetGroup(group.id), false);
		const saved = editor.saveWorkingSet('code');
		assert.deepEqual(saved.toolParts?.parts.artifacts.groups, []);
		assert.equal(saved.groups.some(candidate => candidate.id === group.id), false);
		editor.setGroupVisible(group.id, false);
		editor.setDocumentGroupsVisible(true);
		await editor.applyWorkingSet(saved);
		assert.equal(group.getEditorPane(first), pane);
		assert.deepEqual(group.inputs, [first, second]);
		assert.equal(area.isToolVisible('artifacts'), false);
		assert.equal(editor.activeInput?.resource.path, '/fixture/a.txt');
	});

	test('restores tool layouts saved before Chat, Search and Artifacts were added', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const saved = hosts.editor.saveWorkingSet('before-side-chat');
		const { chat, search, artifacts, ...parts } = saved.toolParts!.parts;
		const layout = toolTree(saved.toolParts!.layout);
		assert.ok(layout.type === 'branch');
		const children = layout.children.filter(node => node.type !== 'leaf' || node.data !== 'chat' && node.data !== 'search' && node.data !== 'artifacts');
		assert.equal(children.length, layout.children.length - 3);
		assert.deepEqual(artifacts.groups, []);
		const legacy = {
			...saved, groups: saved.groups.filter(group => !chat.groups.includes(group.id!) && !search.groups.includes(group.id!)), toolParts: {
				version: 1, parts, layout: children.length === 1 ? children[0] : { ...layout, children },
			}
		};
		await hosts.editor.applyWorkingSet(legacy);
		assert.equal(hosts.editor.activeGroup.activeInput?.resource.toString(), 'file:///fixture/a.txt');
		assert.ok(hosts.tools.get('chat')!.groups.every(group => !hosts.editor.isGroupVisible(group.id)));
		assert.deepEqual(hosts.area.saveLayout(), layout);
	});

	test('opens Search in its default Part when the command supplies no group', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const filesGroup = hosts.editor.activeGroup;
		const input = { resource: URI.parse('untitled:/fixture.code-search'), editorId: SearchEditorID };
		await hosts.editor.openEditor(input, { pinned: true });
		const searchPart = hosts.tools.get('search')!;
		assert.equal(hosts.editor.activeGroup, searchPart.activeGroup);
		assert.deepEqual(filesGroup.inputs.map(entry => entry.resource.path), ['/fixture/a.txt']);
		assert.equal(searchPart.activeInput, input);
		assert.equal(hosts.area.isToolVisible('search'), true);
		assert.equal(hosts.area.isToolVisible('files'), true);
	});

	test('opening results from Search preserves focus for a preview and activates Files in the foreground', async () => {
		using hosts = fixture();
		const { editor, area, files } = hosts;
		await editor.openEditor({ resource: URI.file('/fixture/previous.txt') }, { pinned: true });
		const result = { resource: URI.file('/fixture/result.txt') };
		const search = { resource: URI.parse('untitled:/fixture.code-search'), editorId: SearchEditorID };
		await editor.openEditor(search, { pinned: true });
		const searchGroup = editor.activeGroup;
		assert.equal(area.isToolVisible('search'), true);
		assert.equal(area.isToolVisible('files'), true);
		const searchTab = searchGroup.domNode.querySelector<HTMLElement>('[role="tab"]');
		assert.ok(searchTab);
		searchTab.focus();
		assert.equal(searchTab.ownerDocument.activeElement, searchTab);

		const preview = await editor.openEditor(result, { pinned: true, preserveFocus: true });
		assert.equal(preview.id, 'test.tool');
		assert.equal(files.activeGroup.activePane, preview);
		assert.equal(area.isToolVisible('files'), true);
		assert.equal(editor.activeGroup, searchGroup);
		assert.equal(searchTab.ownerDocument.activeElement, searchTab);

		const pane = await editor.openEditor(result, { pinned: true });
		assert.equal(pane, preview);
		assert.equal(area.isToolVisible('files'), true);
		assert.equal(area.isToolVisible('search'), true);
		assert.equal(editor.activeGroup, files.activeGroup);
		assert.equal(editor.activeGroup.activePane, pane);
		assert.equal(editor.activeInput?.resource.toString(), result.resource.toString());
	});

	test('moves a saved Search tab out of Files while restoring the original active tab', async () => {
		using hosts = fixture();
		const file = URI.file('/fixture/a.txt');
		const search = { resource: URI.parse('untitled:/fixture.code-search'), editorId: SearchEditorID, initialText: 'saved search query' };
		await hosts.editor.openEditor({ resource: file }, { pinned: true });
		const fileGroup = hosts.editor.activeGroup;
		await hosts.files.openEditor(search, { pinned: true }, { groupId: fileGroup.id });
		const saved = hosts.editor.saveWorkingSet('before-search-tool');
		const { search: emptySearch, ...parts } = saved.toolParts!.parts;
		const layout = toolTree(saved.toolParts!.layout);
		assert.ok(layout.type === 'branch');
		const children = layout.children.filter(node => node.type !== 'leaf' || node.data !== 'search');
		const legacy = {
			...saved, groups: saved.groups.filter(group => !emptySearch.groups.includes(group.id!)),
			toolParts: { ...saved.toolParts, version: 1, parts, layout: { ...layout, children } },
		};
		await hosts.editor.applyWorkingSet(legacy);
		const searchPart = hosts.tools.get('search')!;
		assert.equal(hosts.editor.activeGroup.id, searchPart.activeGroup.id);
		assert.equal(searchPart.activeInput?.resource.toString(), search.resource.toString());
		assert.equal(searchPart.activeInput?.initialText, search.initialText);
		assert.equal(hosts.files.fileGroups.flatMap(group => group.inputs).some(input => input.resource.toString() === file.toString()), true);
		assert.equal(hosts.files.fileGroups.flatMap(group => group.inputs).some(input => input.resource.toString() === search.resource.toString()), false);
	});

	test('repairs a misplaced Search tab when the working set already contains a hidden Search group', async () => {
		using hosts = fixture();
		const file = { resource: URI.file('/fixture/a.txt') };
		const misplaced = { resource: URI.file('/fixture/old.code-search') };
		const existing = { resource: URI.parse('untitled:/current.code-search'), editorId: SearchEditorID };
		await hosts.editor.openEditor(existing, { pinned: true });
		const searchPart = hosts.tools.get('search')!;
		hosts.editor.setGroupVisible(searchPart.activeGroup.id, false);
		await hosts.editor.openEditor(file, { pinned: true });
		const filesGroup = hosts.editor.activeGroup;
		await hosts.files.openEditor(misplaced, { pinned: true }, { groupId: filesGroup.id });
		const saved = hosts.editor.saveWorkingSet('mixed-search');
		const legacy = { ...saved, toolParts: { ...saved.toolParts!, version: 1 } };

		await hosts.editor.applyWorkingSet(legacy);

		assert.equal(hosts.editor.activeGroup.id, searchPart.activeGroup.id);
		assert.equal(searchPart.activeInput?.resource.toString(), misplaced.resource.toString());
		assert.deepEqual(searchPart.activeGroup.inputs.map(input => input.resource.toString()), [existing.resource.toString(), misplaced.resource.toString()]);
		assert.deepEqual(hosts.files.fileGroups.flatMap(group => group.inputs.map(input => input.resource.toString())), [file.resource.toString()]);
		assert.equal(hosts.area.isToolVisible('search'), true);
	});

	for (const filesVisible of [true, false]) test(`migrates a legacy Changes split with Files ${filesVisible ? 'visible' : 'hidden'}`, async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.parse('ash-session-changes:/fixture') }, { pinned: true });
		const saved = hosts.editor.saveWorkingSet('files-and-changes');
		const changes = saved.groups.find(group => group.editors.length)!;
		const filesId = Math.max(...saved.groups.map(group => group.id!)) + 1;
		const parts = saved.toolParts!.parts;
		const leaves = (node: ToolNode): ToolNode[] => node.type === 'leaf' ? [node] : node.children.flatMap(leaves);
		const old = {
			...saved, activeGroupIndex: 1,
			groups: [{ id: filesId, size: 1, editors: [], activeEditorIndex: -1 }, changes, ...saved.groups.filter(group => group !== changes)],
			toolParts: {
				...saved.toolParts!, version: 1,
				layout: {
					type: 'branch', orientation: Orientation.HORIZONTAL, size: 1200, priority: 0, children: [
						...leaves(toolTree(saved.toolParts!.layout)).map(leaf => leaf.type === 'leaf' && leaf.data === 'files' ? { ...leaf, visible: filesVisible } : leaf),
						{ type: 'leaf', data: 'changes', size: 300, priority: 0, visible: true },
					]
				},
				positioned: ['files', 'changes'],
				parts: { ...parts, files: { groups: [filesId] }, changes: parts.files },
			},
		};
		await hosts.editor.applyWorkingSet(old);
		assert.equal(hosts.files.fileGroups.length, 1);
		assert.equal(hosts.editor.activeGroup.activeInput?.resource.scheme, 'ash-session-changes');
		assert.equal(hosts.files.activeGroup.inputs.some(input => input.resource.scheme === 'ash-sessions-files'), filesVisible);
		assert.ok(leaves(hosts.area.saveLayout()).every(leaf => leaf.type === 'leaf' && leaf.data !== 'changes'));
		const migrated = hosts.editor.saveWorkingSet('migrated');
		assert.ok(!Object.hasOwn(migrated.toolParts!.parts, 'changes'));
		await hosts.editor.applyWorkingSet(migrated);
		assert.equal(hosts.editor.activeGroup.activeInput?.resource.scheme, 'ash-session-changes');
	});

	test('reopens Preview by a surviving neighbor and falls back after that neighbor closes', async () => {
		using hosts = fixture();
		const preview = { resource: URI.parse('ash-browser:/fixture') };
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		await hosts.editor.openEditor(preview, { pinned: true });
		await hosts.editor.openEditor(new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1')), { pinned: true });
		const visible = (node: ToolNode): unknown => {
			if (node.type === 'leaf') return node.visible ? node.data : undefined;
			const children = node.children.map(visible).filter(child => child !== undefined);
			return children.length > 1 ? [node.orientation, ...children] : children[0];
		};
		const togglePreview = () => hosts.editor.toggleToolEditors(input => input.resource.scheme === 'ash-browser');
		await togglePreview();
		const saved = hosts.editor.saveWorkingSet('closed-preview');
		assert.deepEqual(saved.toolParts?.closedSlots?.browser?.anchors, ['files']);
		await hosts.editor.applyWorkingSet(saved);
		await togglePreview();
		assert.deepEqual(visible(hosts.area.saveLayout()), [Orientation.HORIZONTAL, [Orientation.VERTICAL, 'files', 'browser'], 'terminal']);
		await togglePreview();
		hosts.area.moveTool('terminal', 'files', Direction.Down);
		assert.deepEqual(visible(hosts.area.saveLayout()), [Orientation.VERTICAL, 'files', 'terminal']);
		await togglePreview();
		assert.deepEqual(visible(hosts.area.saveLayout()), [Orientation.VERTICAL, 'files', 'browser', 'terminal']);
		await hosts.editor.applyWorkingSet(saved);
		await hosts.editor.toggleFileEditors();
		await togglePreview();
		assert.deepEqual(visible(hosts.area.saveLayout()), [Orientation.VERTICAL, 'terminal', 'browser']);
	});

	test('restores tool columns independently of the window split in older working sets', async () => {
		using hosts = fixture();
		hosts.area.layout({ width: 1800, height: 900 });
		const terminal = new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1'));
		const toggleTerminal = () => hosts.editor.toggleToolEditors(input => input.resource.scheme === terminal.resource.scheme);
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		await hosts.editor.openEditor({ resource: URI.parse('ash-browser:/fixture') }, { pinned: true });
		await hosts.editor.openEditor(terminal, { pinned: true });
		const columnWidths = () => {
			const layout = hosts.area.saveLayout();
			assert.ok(layout.type === 'branch' && layout.orientation === Orientation.HORIZONTAL);
			return layout.children.filter(column => column.type === 'branch' || column.visible).map(column => column.size);
		};
		assert.deepEqual(columnWidths(), [900, 900]);
		await toggleTerminal();
		const saved = hosts.editor.saveWorkingSet('two-tools');
		assert.equal(saved.toolParts!.closedSlots?.terminal?.ratio, 1);
		const legacy = { ...saved, toolParts: { ...saved.toolParts!, widthWeight: 3 } };
		await hosts.editor.applyWorkingSet(legacy);
		await toggleTerminal();
		assert.deepEqual(columnWidths(), [900, 900]);
		assert.ok(!Object.hasOwn(hosts.editor.saveWorkingSet('restored').toolParts!, 'widthWeight'));
	});

	test('migrates a legacy mixed group to separate hosts while retaining all tabs', async () => {
		using hosts = fixture();
		await hosts.editor.applyWorkingSet({
			id: 'legacy', activeGroupIndex: 0, groups: [{
				id: 1, size: 1, activeEditorIndex: 1, editors: [
					{ input: { typeId: 'workbench.editorInput.resource', value: { resource: 'file:///fixture/a.txt' } }, preview: false },
					{ input: { typeId: 'workbench.editorInput.browser', value: 'ash-browser:/fixture' }, preview: false },
					{ input: { typeId: TerminalEditorInput.ID, value: 'vscode-terminal:/fixture/1' }, preview: false },
				],
			}],
		});
		assert.equal(hosts.files.fileGroups.flatMap(group => group.inputs).length, 1);
		assert.equal(hosts.tools.get('browser')!.activeInput?.resource.scheme, 'ash-browser');
		assert.equal(hosts.editor.activePart, hosts.tools.get('browser'));
		assert.ok(hosts.tools.get('terminal')!.activeInput instanceof TerminalEditorInput);
		assert.equal(new Set(hosts.editor.groups.map(group => group.id)).size, hosts.editor.groups.length);
	});

	test('rejects duplicate Part membership before replacing live panes', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const pane = hosts.editor.activePane;
		const saved = hosts.editor.saveWorkingSet('session:a');
		const invalid = structuredClone(saved);
		(invalid.toolParts!.parts.browser.groups as number[]).push(invalid.toolParts!.parts.files.groups[0]!);
		await assert.rejects(hosts.editor.applyWorkingSet(invalid), /Invalid tool editor group identity/);
		assert.equal(hosts.editor.activePane, pane);
	});

	test('restores a working set with a hidden Files group whose legacy size is zero', async () => {
		using source = fixture();
		const files = source.files.fileGroups[0]!;
		source.editor.setGroupVisible(files.id, false);
		const browserResource = URI.parse('ash-browser:/fixture');
		await source.editor.openEditor({ resource: browserResource }, { pinned: true });
		const saved = source.editor.saveWorkingSet('hidden-files');
		const snapshot = { ...saved, groups: saved.groups.map(group => group.id === files.id ? { ...group, size: 0 } : group) };

		using target = fixture();
		await target.editor.applyWorkingSet(snapshot);

		assert.deepEqual(target.files.fileGroups.map(group => ({ visible: target.files.isGroupVisible(group.id), tabs: group.inputs.length })), [{ visible: false, tabs: 0 }]);
		assert.equal(target.editor.activePart, target.tools.get('browser'));
		assert.equal(target.editor.activeGroup.activeInput?.resource.toString(), browserResource.toString());
	});

	test('migrates legacy group identities and vertical tool geometry together', async () => {
		using hosts = fixture();
		await hosts.editor.applyWorkingSet({
			id: 'legacy-geometry', activeGroupIndex: 1,
			groups: [
				{ id: 'files', size: 2, activeEditorIndex: 0, editors: [{ input: { typeId: 'workbench.editorInput.resource', value: { resource: 'file:///fixture/a.txt' } }, preview: false }] },
				{ id: 'browser', size: 1, activeEditorIndex: 0, editors: [{ input: { typeId: 'workbench.editorInput.browser', value: 'ash-browser:/fixture' }, preview: false }] },
			],
			layout: {
				type: 'branch', orientation: 0, size: 900, priority: 0, children: [
					{ type: 'leaf', data: { groupId: 'files' }, size: 600, priority: 0, visible: true },
					{ type: 'leaf', data: { groupId: 'browser' }, size: 300, priority: 0, visible: true },
				]
			},
		} as unknown as import('../../../workbench/services/editor/common/editorWorkingSet.js').EditorWorkingSet);
		const layout = hosts.area.saveLayout();
		const leaves = new Map<string, number>();
		let vertical = false;
		const visit = (node: typeof layout): void => {
			if (node.type === 'leaf') leaves.set(node.data as string, node.size);
			else {
				if (node.orientation === 0) vertical = true;
				node.children.forEach(visit);
			}
		};
		visit(layout);
		assert.equal(vertical, true);
		assert.ok(leaves.get('files')! > leaves.get('browser')!);
		assert.equal(hosts.editor.activePart, hosts.tools.get('browser'));
	});

	test('validates every saved Part before changing an earlier Part', async () => {
		using hosts = fixture();
		await hosts.editor.openEditor({ resource: URI.file('/fixture/a.txt') }, { pinned: true });
		const pane = hosts.files.activePane;
		await hosts.editor.openEditor({ resource: URI.parse('ash-browser:/fixture') }, { pinned: true });
		const saved = structuredClone(hosts.editor.saveWorkingSet('invalid-later-part'));
		const entry = saved.groups.find(group => group.editors.some(editor => editor.input.typeId === 'workbench.editorInput.browser'))!.editors[0]!;
		(entry as unknown as Record<string, unknown>).preview = 'invalid';
		await assert.rejects(hosts.editor.applyWorkingSet(saved), /Invalid editor working set entry/);
		assert.equal(hosts.files.activePane, pane);
	});
});
