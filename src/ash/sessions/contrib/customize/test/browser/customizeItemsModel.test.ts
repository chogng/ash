import assert from 'node:assert/strict';
import { test } from 'mocha';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { CustomizeItemsModel } from '../../browser/customizeItemsModel.js';
import type { CustomizeCatalog, CustomizeSection, CustomizeSectionContribution } from '../../browser/customizeSectionRegistry.js';

const item = (id: string, name: string) => ({ id, name, description: '', getInput: () => assert.fail('unexpected open') });

test('catalog pages update by resource ID, preserve sorting and reset cursors when the source changes', () => {
	using model = new CustomizeItemsModel(() => assert.fail('unexpected read'), () => undefined);
	model.resetIfChanged('skills', true, 'one', 'query');
	model.setPage({ items: [item('a', 'Original'), { ...item('b', 'Beta'), updatedAt: '2026-12-01' }] }, false);
	model.setPage({ items: [item('a', 'Alpha')], cursor: { token: 'next' } }, true);
	assert.deepEqual(model.getItems('', 'updated').map(entry => entry.name), ['Beta', 'Alpha']);
	assert.deepEqual(model.getItems(' ALP ', 'installed').map(entry => entry.id), ['a']);
	assert.equal(model.resetIfChanged('skills', true, 'one', 'query'), false);
	assert.equal(model.hasMore, true);
	assert.equal(model.resetIfChanged('skills', true, 'two', 'query'), true);
	assert.equal(model.hasMore, false);
	assert.equal(model.empty, true);
});

test('a restored page only handles clicks for its own read and never restores a cursor', () => {
	using model = new CustomizeItemsModel(() => assert.fail('unexpected read'), () => undefined);
	const select = () => model.resetIfChanged('plugins', true, undefined, '');
	select();
	model.setPreview({ items: [item('a', 'Previous')], cursor: { token: 'stale' } });
	assert.equal(model.hasMore, false);
	assert.equal(select(), true);
	assert.equal(model.empty, true);
	model.setPreview({ items: [item('a', 'Previous')] });
	model.setPage({ items: [item('a', 'Updated')] }, false);
	assert.equal(select(), false);
	assert.deepEqual(model.getItems('', 'recommended').map(entry => entry.name), ['Updated']);
});

test('related sections share pending reads only within the same session', async () => {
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
		id: 'skills', label: 'Skills', title: 'Skills', description: '', icon: Lxicon.skill,
		sessionScoped: true, create: () => section,
	};
	using model = new CustomizeItemsModel(() => section, () => session);
	const pending = model.readInstalled(contribution);
	assert.equal(model.readInstalled(contribution), pending);
	session = 'second';
	assert.equal(await model.readInstalled(contribution), current);
	first.resolve({ items: [item('a', 'Alpha')] });
	await pending;
	assert.equal(reads, 2);
});

test('Yours retains resources with matching IDs from different sections', async () => {
	const sections = ['plugins', 'skills'].map(id => ({
		id, label: id, title: id, description: '', icon: id === 'skills' ? Lxicon.skill : Lxicon.extensions,
		create: () => assert.fail('unexpected section construction'),
	}));
	using model = new CustomizeItemsModel(section => ({
		readInstalled: async () => ({ items: [item('shared', section.label)] }),
		readDiscover: () => assert.fail('unexpected discovery'),
		getAddActions: () => [],
		...Disposable.None,
	}), () => undefined);
	model.setPage(await model.readAllInstalled(sections), false);
	assert.deepEqual(model.getItems('', 'installed').map(entry => [entry.name, entry.icon]), sections.map(section => [section.label, section.icon]));
});

test('Discover merges independent cursors by install target and ranks matches ahead of recommendations', async () => {
	const sections = ['plugins', 'skills'].map(id => ({
		id, label: id, title: id, description: '', icon: Lxicon.extensions,
		create: () => assert.fail('unexpected section construction'),
	}));
	const calls: string[] = [];
	const shared = { ...item('a', 'GitHub'), packageId: 'github@one', recommendationRank: 2 };
	using model = new CustomizeItemsModel(section => ({
		readInstalled: () => assert.fail('unexpected installed read'),
		readDiscover: async ({ cursor }) => {
			calls.push(section.id + '/' + (cursor?.token ?? ''));
			if (cursor?.token === 'p') return { items: [{ ...shared, packageId: 'github@two', updatedAt: '2026-12-13' }] };
			if (cursor?.token === 's') return { items: [{ ...shared, name: 'Bundled' }], cursor: { token: 'last' } };
			if (cursor) return { items: [item('c', 'Review')] };
			return {
				items: section.id === 'plugins' ? [shared] : [{ ...shared, name: 'Bundled' }, { ...item('b', 'Commit'), recommendationRank: 1 }],
				cursor: { token: section.id === 'skills' ? 's' : 'p' },
			};
		},
		getAddActions: () => [],
		...Disposable.None,
	}), () => undefined);
	for (const append of [false, true, true]) {
		model.setPage(await model.readDiscovery(sections, { query: '', token: CancellationToken.None }, append), append);
	}
	assert.deepEqual(calls, ['plugins/', 'skills/', 'plugins/p', 'skills/s', 'skills/last']);
	assert.equal(model.hasMore, false);
	assert.deepEqual(model.getItems('', 'recommended').map(row => row.name), ['Commit', 'GitHub', 'GitHub', 'Review']);
	assert.equal(model.getItems('', 'updated')[0]?.packageId, 'github@two');
	assert.equal(model.getItems('review', 'recommended')[0]?.name, 'Review');
});

test('Yours ignores editorial order and release changes, including upgrades of undated installations', () => {
	using model = new CustomizeItemsModel(() => assert.fail('unexpected read'), () => undefined);
	const names = () => model.getItems('', 'installed').map(row => row.name);
	const older = { ...item('plugin-v1', 'Plugin'), firstInstalledAt: 100 };
	const newer = { ...item('skill', 'Skill'), firstInstalledAt: 200 };
	const legacy = { ...item('legacy', 'Legacy'), updatedAt: '2026-12-13' };
	model.setPage({ items: [legacy, older, newer] }, false);
	assert.deepEqual(names(), ['Skill', 'Plugin', 'Legacy']);
	model.setPage({
		items: [
			{ ...older, id: 'plugin-v2', recommendationRank: 1, updatedAt: '2026-12-14' },
			{ ...legacy, id: 'legacy-v2', recommendationRank: 2 }, newer,
		]
	}, false);
	assert.deepEqual(names(), ['Skill', 'Plugin', 'Legacy']);
	assert.deepEqual(model.getItems('', 'recommended').map(row => row.name), ['Plugin', 'Legacy', 'Skill']);
});
