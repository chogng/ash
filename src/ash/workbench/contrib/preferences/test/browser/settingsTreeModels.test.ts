import assert from 'node:assert/strict';
import { test } from 'mocha';
import { ConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import type { ISetting } from '../../../../services/preferences/common/preferences.js';
import { DefaultSettings } from '../../../../services/preferences/common/preferencesModels.js';
import { createSettingsLayout, settingsRootNodes } from '../../browser/settingsLayout.js';
import { SettingsTreeModel } from '../../browser/settingsTreeModels.js';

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
