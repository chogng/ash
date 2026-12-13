import assert from 'node:assert/strict';
import { test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { CustomizeItemsModel } from '../../browser/customizeItemsModel.js';
import type { CustomizeCatalog, CustomizeSection, CustomizeSectionContribution } from '../../browser/customizeSectionRegistry.js';

const item = (id: string, name: string) => ({ id, name, description: '', getInput: () => assert.fail('unexpected open') });

test('catalog pages update by resource ID, preserve sorting and reset cursors when the source changes', () => {
	using model = new CustomizeItemsModel(() => assert.fail('unexpected read'), () => undefined);
	model.resetIfChanged('skills', true, 'one', 'query');
	model.setPage({ items: [item('a', 'Original'), item('b', 'Beta')] }, false);
	model.setPage({ items: [item('a', 'Alpha')], cursor: { token: 'next' } }, true);
	assert.deepEqual(model.getItems('', true).map(entry => entry.name), ['Beta', 'Alpha']);
	assert.deepEqual(model.getItems(' ALP ', false).map(entry => entry.id), ['a']);
	assert.equal(model.resetIfChanged('skills', true, 'one', 'query'), false);
	assert.equal(model.cursor?.token, 'next');
	assert.equal(model.resetIfChanged('skills', true, 'two', 'query'), true);
	assert.equal(model.cursor, undefined);
	assert.equal(model.empty, true);
});

test('a restored page only handles clicks for its own read and never restores a cursor', () => {
	using model = new CustomizeItemsModel(() => assert.fail('unexpected read'), () => undefined);
	const select = () => model.resetIfChanged('plugins', true, undefined, '');
	select();
	model.setPreview({ items: [item('a', 'Previous')], cursor: { token: 'stale' } });
	assert.equal(model.cursor, undefined);
	assert.equal(select(), true);
	assert.equal(model.empty, true);
	model.setPreview({ items: [item('a', 'Previous')] });
	model.setPage({ items: [item('a', 'Updated')] }, false);
	assert.equal(select(), false);
	assert.deepEqual(model.getItems('', false).map(entry => entry.name), ['Updated']);
});

test('the sidebar and catalog share a pending read and ignore late results from another session', async () => {
	const first = promiseWithResolvers<CustomizeCatalog>();
	const current = { items: [item('b', 'Beta')] };
	let session = 'first';
	let reads = 0;
	const section: CustomizeSection = {
		readInstalled: async id => {
			reads++;
			return id === 'first' ? first.promise : current;
		},
		readDiscover: () => assert.fail('unexpected discovery'),
		getAddActions: () => [],
		...Disposable.None,
	};
	const contribution: CustomizeSectionContribution = {
		id: 'skills', label: 'Skills', title: 'Skills', description: '', icon: Lxicon.skill, sidebarOrder: 0,
		showInstalledInSidebar: true, sessionScoped: true, create: () => section,
	};
	using model = new CustomizeItemsModel(() => section, () => session);
	const pending = model.readInstalled(contribution);
	assert.equal(model.readInstalled(contribution), pending);
	session = 'second';
	await model.readInstalled(contribution);
	first.resolve({ items: [item('a', 'Alpha')] });
	await pending;
	assert.equal(reads, 2);
	assert.equal(model.installedCatalogs.get().get('skills'), current);
});

test('Yours retains resources with matching IDs from different sections', async () => {
	const sections = ['plugins', 'skills'].map(id => ({
		id, label: id, title: id, description: '', icon: id === 'skills' ? Lxicon.skill : Lxicon.extensions,
		sidebarOrder: 0, showInstalledInSidebar: true,
		create: () => assert.fail('unexpected section construction'),
	}));
	using model = new CustomizeItemsModel(section => ({
		readInstalled: async () => ({ items: [item('shared', section.label)] }),
		readDiscover: () => assert.fail('unexpected discovery'),
		getAddActions: () => [],
		...Disposable.None,
	}), () => undefined);
	model.setPage(await model.readAllInstalled(sections), false);
	assert.deepEqual(model.getItems('', false).map(entry => [entry.name, entry.icon]), sections.map(section => [section.label, section.icon]));
	assert.equal(model.installedCatalogs.get().get('skills')?.items[0]?.id, 'shared');
});
