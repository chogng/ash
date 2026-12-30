import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import type { SettingsSearchDocument } from '../../../../services/aiSettingsSearch/common/aiSettingsSearch.js';
import { ConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import type { ISetting } from '../../../../services/preferences/common/preferences.js';
import { DefaultSettings } from '../../../../services/preferences/common/preferencesModels.js';
import { createSettingsLayout, settingsRootNodes } from '../../browser/settingsLayout.js';
import { SettingsTreeModel } from '../../browser/settingsTreeModels.js';

test('Settings publishes newly loaded rows in the selected category in one change', () => {
	using tree = new SettingsTreeModel<string>();
	const group = (id: string) => ({ kind: 'group' as const, id, title: id, description: '' });
	const item = (id: string) => ({ element: { kind: 'item' as const, id, title: id, description: '', value: id } });
	tree.setChildren([{
		element: group('root'),
		children: [{ element: group('profile') }, item('sibling')],
	}, { element: group('other') }]);
	tree.setNavigationTarget('profile');
	const changes: string[][] = [];
	using listener = tree.onDidChange(() => changes.push(tree.visibleNodes.map(node => node.element.id)));
	tree.setNodeChildren('profile', [item('name')]);
	assert.deepEqual(changes, [['root', 'profile', 'name']]);
	tree.setChildren([{ element: group('other') }, { element: group('profile'), children: [item('photo')] }]);
	assert.deepEqual(changes.slice(1), [['profile', 'photo']]);
});

test('Settings search filters by the registered extension owner', () => {
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'workbench.colorTheme',
		defaultValue: 'Default',
		parse: String,
		setting: { title: 'Theme', description: 'Works with test.sample', valueType: 'text', placeholder: '' },
	});
	registry.updateConfigurations({
		add: [
			{
				extensionInfo: { id: 'test.sample' },
				properties: {
					'editor.sample.enabled': { type: 'boolean', default: true, description: 'Enable sample' },
					'sample.formatting': { type: 'boolean', default: false, description: 'Format sample' },
				},
			},
			{
				extensionInfo: { id: 'test.sample-extra' },
				properties: { 'test.sample.extra': { type: 'boolean', default: true } },
			},
		],
		remove: [],
	});
	using tree = new SettingsTreeModel<ISetting>(id => id === 'sample.formatting');
	tree.setChildren(settingsRootNodes(createSettingsLayout(new DefaultSettings(registry).all)));
	const results = (query: string): string[] => {
		tree.setQuery(query);
		return tree.visibleItems.map(item => item.id).sort();
	};

	assert.deepEqual(results('@EXT:TEST.SAMPLE'), ['editor.sample.enabled', 'sample.formatting']);
	assert.equal(tree.isSearching, true);
	assert.deepEqual(results('enable @ext:test.sample @id:editor.*'), ['editor.sample.enabled']);
	assert.deepEqual(results('@modified @ext:test.sample'), ['sample.formatting']);
	assert.deepEqual(results('@ext:test.sample @ext:test.sample-extra'), ['editor.sample.enabled', 'sample.formatting', 'test.sample.extra']);
	assert.deepEqual(results('@ext:"test.sample-extra, test.sample"'), ['editor.sample.enabled', 'sample.formatting', 'test.sample.extra']);
	assert.deepEqual(results('@ext:test'), []);
	assert.deepEqual(results('works with test.sample'), ['workbench.colorTheme']);
	assert.deepEqual(results('@ext:'), ['editor.sample.enabled', 'sample.formatting', 'test.sample.extra', 'workbench.colorTheme']);
	assert.equal(tree.isSearching, false);
});

function searchCatalog() {
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({
		key: 'editor.formatOnSave', defaultValue: 'private-default', parse: String,
		setting: { valueType: 'text', placeholder: '', title: 'Format on save', description: 'Format the editor', keywords: ['formatting'] },
	});
	registry.registerConfiguration({
		key: 'editor.tabSize', defaultValue: 'private-value', parse: String,
		setting: { valueType: 'text', placeholder: '', title: 'Indentation', description: 'Indent width' },
	});
	return settingsRootNodes(createSettingsLayout(new DefaultSettings(registry).all));
}

test('Settings supplements local matches with registered IDs and excludes private values and service rows', async () => {
	const completed = new DeferredPromise<void>();
	let documents: SettingsSearchDocument[] = [];
	using tree = new SettingsTreeModel<unknown>(undefined, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		isEnabled: async () => true,
		search: async (_query, inputs) => {
			documents = inputs;
			return ['editor.tabSize', 'editor.formatOnSave', 'personal', 'withdrawn'];
		},
	});
	const catalog = searchCatalog();
	tree.setChildren([...catalog, {
		element: { kind: 'item', id: 'personal', title: 'Private workspace', description: 'Secret', value: undefined },
	}]);
	tree.setQuery('format');
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['editor.formatOnSave']);
	using listener = tree.onDidChange(() => { if (tree.visibleItems.length === 2) void completed.complete(); });
	await completed.p;
	assert.deepEqual(tree.visibleItems.map(item => item.id).sort(), ['editor.formatOnSave', 'editor.tabSize']);
	assert.deepEqual(documents.map(doc => doc.id).sort(), ['editor.formatOnSave', 'editor.tabSize']);
	assert.match(documents.find(doc => doc.id === 'editor.formatOnSave')!.text, /Format on save\nFormat the editor\nformatting/);
	assert.doesNotMatch(JSON.stringify(documents), /private|secret/i);
	tree.setQuery('@modified format');
	assert.equal(tree.visibleItems.length, 0);
});

test('Settings ignores late semantic results after a query change and cancels requests on disposal', async () => {
	const started = new DeferredPromise<AbortSignal>();
	const pending = new DeferredPromise<string[]>();
	const second = new DeferredPromise<AbortSignal>();
	using tree = new SettingsTreeModel<ISetting>(undefined, {
		_serviceBrand: undefined,
		onDidChange: Event.None,
		isEnabled: async () => true,
		search(query, _inputs, signal) {
			void (query === 'clean up' ? started : second).complete(signal);
			return pending.p;
		},
	});
	tree.setChildren(searchCatalog());
	tree.setQuery('clean up');
	const first = await started.p;
	assert.equal(first.aborted, false);
	tree.setQuery('@id:editor.tabSize');
	assert.equal(first.aborted, true);
	await pending.complete(['editor.formatOnSave']);
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['editor.tabSize']);
	tree.setQuery('indent text');
	const last = await second.p;
	tree.dispose();
	assert.equal(last.aborted, true);
});

test('Settings keeps local results when semantic search is disabled or unavailable and retries on model change', async () => {
	using changed = new Emitter<void>();
	const checked = new DeferredPromise<void>();
	const failed = new DeferredPromise<void>();
	let enabled = false;
	let calls = 0;
	using tree = new SettingsTreeModel<ISetting>(undefined, {
		_serviceBrand: undefined,
		onDidChange: changed.event,
		isEnabled: async () => {
			void checked.complete();
			return enabled;
		},
		search: async () => {
			calls++;
			void failed.complete();
			throw new Error('offline');
		},
	});
	tree.setChildren(searchCatalog());
	tree.setQuery('indent');
	await checked.p;
	assert.equal(calls, 0);
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['editor.tabSize']);
	enabled = true;
	changed.fire();
	await failed.p;
	assert.equal(calls, 1);
	assert.deepEqual(tree.visibleItems.map(item => item.id), ['editor.tabSize']);
});
