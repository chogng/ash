import '../../../../../../editor/test/browser/testEditorDom.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { setARIAContainer } from '../../../../../../base/browser/ui/aria/aria.js';
import { scheduleAtNextAnimationFrame } from '../../../../../../base/browser/scheduler.js';
import { TestQuickInputService } from '../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import type { IQuickTree, IQuickTreeItem } from '../../../../../../platform/quickinput/common/quickInput.js';
import { showToolsPicker } from '../../../browser/actions/chatToolPicker.js';
import { groupChatTools } from '../../../browser/tools/chatToolGroups.js';
import { createTestLanguageModelToolsService } from '../../common/tools/testLanguageModelToolsService.js';
import { Emitter } from '../../../../../../base/common/event.js';

// The document's module-owned ARIA root has the isolated test process's lifetime.
setARIAContainer(document.body);

test('per-action extension sources share their capability group while MCP servers stay separate', async () => {
	const actions = ['board_read', 'board_write'];
	const servers = ['first', 'second'];
	using service = createTestLanguageModelToolsService({
		isAvailable: true, read: async () => ({
			tools: [...actions, ...servers].map(name => ({
				name, description: name, category: 'read' as const,
				source: actions.includes(name) ? 'extension' as const : 'mcp' as const,
				sourceDetails: [name], exposure: 'direct' as const, authority: 'providerDefined' as const,
			})),
			sourceGroups: [
				...actions.map(name => ({ id: name, source: 'extension' as const, sourceId: name, tools: [name] })),
				...servers.map(name => ({ id: name, source: 'mcp' as const, sourceId: name, tools: [name] })),
			],
			toolSets: [{ id: 'agent.collaboration', tools: actions }],
		})
	});
	await service.refresh();
	const [extensions, mcp] = groupChatTools(service, false);
	assert.deepEqual(extensions.groups.map(group => [group.label, group.tools.map(tool => tool.id)]), [['Agent collaboration', actions]]);
	assert.deepEqual(mcp.groups.map(group => group.label), servers);
});

test('app groups combine native and MCP tools without claiming a manual server or an issue subset', async () => {
	const providers = [
		['native', 'native'],
		['search', 'builtin:ash.github:mcp:github'],
		['manual', 'github'],
		['notes_read', 'marketplace:marketplace.notes@acme:mcp:read'],
		['notes_write', 'marketplace:marketplace.notes@acme:mcp:write'],
	] as const;
	using service = createTestLanguageModelToolsService({
		isAvailable: true, read: async () => ({
			tools: providers.map(([name, server]) => ({
				name, description: name, source: name === 'native' ? 'extension' as const : 'mcp' as const,
				sourceDetails: [server], exposure: 'deferred' as const, authority: 'providerDefined' as const,
			})),
			sourceGroups: providers.map(([name, server]) => ({
				id: server, source: name === 'native' ? 'extension' as const : 'mcp' as const, sourceId: server, tools: [name],
			})),
			toolSets: [
				{ id: 'core.github.issues', tools: ['native'] },
				{ id: 'core.github', tools: ['native', 'search'] },
				{ id: 'ash_apps.marketplace.notes_acme.hash', tools: ['notes_read', 'notes_write'] },
			],
		}),
	});
	await service.refresh();
	for (const includeHidden of [true, false]) {
		const [extensions, mcp] = groupChatTools(service, includeHidden);
		assert.deepEqual(extensions.groups.map(group => [group.label, group.tools.map(tool => tool.id)]), [
			['GitHub', ['native', 'search']], ['notes@acme', ['notes_read', 'notes_write']],
		]);
		assert.deepEqual(mcp.groups.map(group => group.tools.map(tool => tool.id)), [['manual']]);
		assert.equal(extensions.groups[0].tools[1].source, 'mcp');
	}
});

test('browser group selection uses available built-in names without disabling a similarly named MCP tool', async () => {
	using resources = new DisposableStore();
	const container = document.createElement('div');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const quick = resources.add(new TestQuickInputService({ container }));
	const tools = [
		{ id: 'browser_open', toolReferenceName: 'browser_open', displayName: 'Open', modelDescription: 'Open', canBeReferencedInPrompt: true, source: 'local', sourceDetails: [], exposure: 'direct', authority: 'productService' },
		{ id: 'browser_click', toolReferenceName: 'browser_click', displayName: 'Click', modelDescription: 'Click', canBeReferencedInPrompt: true, source: 'local', sourceDetails: [], exposure: 'direct', authority: 'productService' },
		{ id: 'browser_screenshot', toolReferenceName: 'browser_screenshot', displayName: 'External', modelDescription: 'External', canBeReferencedInPrompt: true, source: 'mcp', sourceDetails: [], exposure: 'direct', authority: 'providerDefined' },
	] as const;
	using service = createTestLanguageModelToolsService({
		isAvailable: true, read: async () => ({
			tools: tools.map(tool => ({ ...tool, name: tool.id, description: tool.modelDescription })),
			sourceGroups: [{ id: 'browser-owner', source: 'local', sourceId: 'browser', tools: ['browser_open', 'browser_click'] }],
			toolSets: [{ id: 'core.browser', tools: ['browser_open', 'browser_click'] }],
		})
	});
	await service.refresh();
	const cancellation = new AbortController();
	resources.add(toDisposable(() => cancellation.abort()));
	const result = showToolsPicker(quick, service, [], cancellation.signal);
	const picker = quick.currentQuickInput as IQuickTree<IQuickTreeItem>;
	const builtIn = picker.itemTree.find(item => item.label === 'Built-in tools')!;
	const browser = builtIn.children!.find(item => item.label === 'Browser tools')!;
	assert.equal(browser.children?.length, 2);
	assert.equal(picker.itemTree.find(item => item.label === 'MCP tools')?.children?.length, 1);
	assert.ok(browser);
	picker.activeItems = [browser];
	quick.toggle();
	await quick.accept();
	assert.deepEqual(await result, ['browser_click', 'browser_open']);
	await new Promise<void>(done => resources.add(scheduleAtNextAnimationFrame(window, done)));
});

test('an open tools picker follows backend changes and retains search, focus and unsent selection', async () => {
	using resources = new DisposableStore();
	using invalidated = new Emitter<void>();
	const container = document.createElement('div');
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const quick = resources.add(new TestQuickInputService({ container }));
	let names = ['read_file', 'removed_tool'];
	using service = createTestLanguageModelToolsService({
		isAvailable: true, onDidChangeTools: invalidated.event, read: async () => ({
			tools: names.map(name => ({ name, description: name, source: 'local', sourceDetails: [], exposure: 'direct', authority: 'directoryRead' })),
			sourceGroups: [{ id: 'directory', source: 'local', sourceId: 'directory', tools: names }],
		})
	});
	await service.refresh();
	const cancellation = new AbortController();
	resources.add(toDisposable(() => cancellation.abort()));
	const result = showToolsPicker(quick, service, [], cancellation.signal);
	const picker = quick.currentQuickInput as IQuickTree<IQuickTreeItem>;
	const all = (items: readonly IQuickTreeItem[]): IQuickTreeItem[] => items.flatMap(item => [item, ...all(item.children ?? [])]);
	const find = (label: string): IQuickTreeItem => all(picker.itemTree).find(item => item.label === label)!;
	picker.value = 'read_file';
	picker.activeItems = [find('read_file')];
	const input = document.activeElement;
	quick.toggle();
	assert.equal(find('read_file').checked, false);
	names = ['read_file', 'added_tool'];
	invalidated.fire();
	await service.refresh();
	assert.equal(picker.value, 'read_file');
	assert.equal(document.activeElement, input);
	assert.equal(picker.activeItems[0]!.label, 'read_file');
	assert.equal(find('read_file').checked, false);
	picker.value = '';
	assert.ok(all(picker.itemTree).some(item => item.label === 'added_tool'));
	assert.ok(!all(picker.itemTree).some(item => item.label === 'removed_tool'));
	input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
	assert.deepEqual(await result, ['read_file']);
	await new Promise<void>(done => resources.add(scheduleAtNextAnimationFrame(window, done)));
});
