import assert from 'node:assert/strict';
import { test } from 'mocha';
import type { ModelCatalogEntry } from '../../../../services/chat/common/modelCatalog.js';
import { getModelBadge } from '../../browser/widget/input/modelPicker/modelPickerBadges.js';
import { buildModelPickerItems } from '../../browser/widget/input/modelPicker/modelPickerItems.js';

test('The unified catalog shows only model names while preserving order, exact identities and selection', () => {
	const models: ModelCatalogEntry[] = [
		{ model: { provider: 'team-b', model: 'shared' }, displayName: 'Shared model', longContext: null },
		{ model: { provider: 'openai', model: 'unique' }, displayName: 'Unique model', longContext: null },
		{ model: { provider: 'team-a', model: 'shared' }, displayName: 'Shared model', longContext: null },
	];
	const items = buildModelPickerItems(models, models[2]!.model);
	assert.deepEqual(items.map(({ id, label, description, checked, item }) => ({ id, label, description, checked, model: item?.model })), [
		{ id: 'team-b/shared', label: 'Shared model', description: undefined, checked: false, model: models[0]!.model },
		{ id: 'openai/unique', label: 'Unique model', description: undefined, checked: false, model: models[1]!.model },
		{ id: 'team-a/shared', label: 'Shared model', description: undefined, checked: true, model: models[2]!.model },
	]);
});

test('Model menu icons use the catalog provider for built-in and named connections', () => {
	const models: ModelCatalogEntry[] = [
		{ model: { provider: 'openai', model: 'sol' }, displayName: 'Sol', longContext: null },
		{
			model: { provider: 'team-claude', model: 'sonnet' }, displayName: 'Sonnet', longContext: null,
			source: { providerId: 'anthropic', connectionId: 'team-claude', metadata: 'providerSeed' },
		},
		{ model: { provider: 'google', model: 'flash' }, displayName: 'Flash', longContext: null },
		{ model: { provider: 'xai', model: 'grok' }, displayName: 'Grok', longContext: null },
		{ model: { provider: 'deepseek', model: 'pro' }, displayName: 'Pro', longContext: null },
		{ model: { provider: 'kimi', model: 'k3' }, displayName: 'Kimi', longContext: null },
		{ model: { provider: 'kimi-desktop', model: 'k3' }, displayName: 'Kimi Desktop', longContext: null },
		{ model: { provider: 'kimi-cli', model: 'k3' }, displayName: 'Kimi CLI', longContext: null },
		{ model: { provider: 'meta', model: 'llama' }, displayName: 'Llama', longContext: null },
		{ model: { provider: 'custom', model: 'grok' }, displayName: 'Custom', longContext: null },
	];
	const selected = models[1].model;
	assert.deepEqual(buildModelPickerItems(models, selected, true).map(item => item.group?.icon?.id), [
		'openai', 'claude', 'gemini', 'grok', 'deepseek', 'kimi', 'kimi', 'kimi', 'meta', undefined,
	]);
	assert.ok(buildModelPickerItems(models, selected).every(item => item.group?.icon === undefined));
});

test('GLM rows identify the provider and select only the requested route', () => {
	const models = ['bigmodel', 'zai'].map(provider => ({
		model: { provider, model: 'glm-5.3' }, displayName: 'GLM-5.3', longContext: null,
	}));
	const items = buildModelPickerItems(models, models[1].model, true);
	assert.deepEqual(items.map(item => [item.description, item.group?.icon?.id, item.checked]), [['BigModel', 'zhipu', false], ['Z.AI', 'zai', true]]);
});

test('The host supplies the notice without changing model identity or selection', () => {
	const entry: ModelCatalogEntry = { model: { provider: 'team', model: 'sample' }, displayName: 'Sample', longContext: null, retirement: {} };
	const [catalog] = buildModelPickerItems([entry], entry.model, false, model => getModelBadge(model, {})?.text);
	assert.match(catalog.detail!, /Retiring soon/);
	const [custom] = buildModelPickerItems([entry], entry.model, false, () => 'Team notice');
	assert.equal(custom.detail, 'team · sample · Team notice · Current');
	assert.equal(custom.checked, true);
	assert.equal(custom.item, entry);
	assert.equal(buildModelPickerItems([entry], undefined)[0].detail, 'team · sample');
});
