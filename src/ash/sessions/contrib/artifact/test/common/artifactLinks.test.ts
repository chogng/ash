import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ArtifactLinkTargetRegistry } from '../../common/artifactLinkTargets.js';

test('link target registrations are scoped by editor, ordered, lazy and disposable', () => {
	const registry = new ArtifactLinkTargetRegistry<{ name: string; pages: boolean; }>();
	const calls: string[] = [];
	const provider = (id: string, order: number) => ({
		id, label: id, order,
		when: (editor: { pages: boolean; }) => editor.pages,
		provide: (editor: { name: string; }) => {
			calls.push(editor.name);
			return [{ label: editor.name, href: '#' + id, aliases: ['#alias-' + id], open: () => calls.push('open ' + editor.name) }];
		},
	});
	const pages = registry.register(provider('pages', 20));
	const navigation = registry.register(provider('navigation', 10));
	try {
		assert.throws(() => registry.register(provider('navigation', 30)));
		const first = registry.getTargets({ name: 'First', pages: true });
		const second = registry.getTargets({ name: 'Second', pages: true });
		const blank = registry.getTargets({ name: 'Blank', pages: false });
		assert.deepEqual(blank.groups, []);
		assert.equal(first.label('https://example.org/'), 'https://example.org/');
		assert.equal(first.address('javascript:alert(1)'), undefined);
		assert.equal(first.address('https://user:secret@example.org'), undefined);
		assert.equal(first.address('ash://artifact/open'), undefined);
		assert.deepEqual(calls, []);
		assert.deepEqual(first.groups.map(group => group.label), ['navigation', 'pages']);
		assert.equal(second.label('#pages'), 'Second');
		first.find('#alias-pages')!.open();
		assert.deepEqual(calls, ['First', 'First', 'Second', 'Second', 'open First']);
		pages.dispose();
		assert.equal(registry.getTargets({ name: 'Third', pages: true }).find('#pages'), undefined);
	} finally {
		pages.dispose();
		navigation.dispose();
	}
});

test('Address resolution is independent of enumerated groups and asynchronous searches can be cancelled', async () => {
	const registry = new ArtifactLinkTargetRegistry<string>();
	const make = (key: string) => ({ label: key, href: '#' + key, open() { } });
	let listed = 0;
	using cells = registry.register({
		id: 'cells', order: 1, label: 'Cells',
		resolve: (sheet, href) => href === '#' + sheet + '!A1' ? make(sheet + '!A1') : undefined,
		search: async (sheet, query) => [make(sheet + '!' + query)],
	});
	using pages = registry.register({
		id: 'pages', order: 2, label: 'Pages', provide: () => { listed++; return [make('A1')]; },
	});
	const targets = registry.getTargets('Budget');
	assert.equal(targets.find('#Budget!A1')?.label, 'Budget!A1');
	assert.equal(listed, 0);
	assert.deepEqual(targets.groups.map(group => group.label), ['Pages']);
	assert.deepEqual((await targets.search('A1', CancellationToken.None)).map(group => group.targets[0].href), ['#Budget!A1', '#A1']);
	using source = new CancellationTokenSource();
	const obsolete = targets.search('B2', source.token);
	source.cancel();
	assert.deepEqual(await obsolete, []);
	assert.equal(listed, 1);
});
