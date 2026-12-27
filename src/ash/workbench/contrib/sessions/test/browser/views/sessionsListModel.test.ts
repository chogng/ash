import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { recentRowKey, sessionKey, threadKey } from '../../../browser/views/sessionsListCommon.js';
import { sortSessions } from '../../../browser/views/sessionsListHelpers.js';
import { buildSessionsListModel, createSessionListRows } from '../../../browser/views/sessionsListModel.js';

suite('Sessions list model', () => {
	for (const id of ['opaque-id', sessionKey('s')]) {
		test(`pinning shows ${id} only in Pinned and unpinning restores its placement`, () => {
			const input = {
				projects: [['first', [id]], ['stale', [id]]],
				groups: [['group', [id]]],
				showProjects: true,
				includeShortcutsInRecents: true,
				attention: new Map([['s', true]]),
			} as const;
			const entry = { id, sessionId: 's', pinned: true };
			const placements = buildSessionsListModel({ ...input, entries: [entry, entry] });
			const rows = createSessionListRows<string>(placements);
			for (const key of placements.keys()) rows.place(key, undefined, row => row);
			assert.deepEqual(rows.pinned, [id]);
			assert.equal(rows.sectionRows.size, 0);
			assert.deepEqual(rows.contributedRecent, []);
			const entries = [{ ...entry, pinned: false }];
			assert.equal(buildSessionsListModel({ ...input, entries }).get(id)?.section, 'attention');
			input.attention.clear();
			assert.deepEqual(buildSessionsListModel({ ...input, entries }).get(id),
				{ id, section: 'project:first', recentId: recentRowKey(id) });
			assert.equal(buildSessionsListModel({ ...input, entries, showProjects: false }).get(id)?.section, 'group:group');
			assert.deepEqual(buildSessionsListModel({ ...input, entries, projects: [], groups: [] }).get(id),
				{ id, section: 'recent', recentId: undefined });
		});
	}

	test('thread identity and activity ordering survive repeated titles and project shortcuts', () => {
		assert.notEqual(threadKey('a:b', 'c'), threadKey('a', 'b:c'));
		const shortcut = recentRowKey('project-member');
		const times = new Map([['older', 1], [shortcut, 3], ['other', 2]]);
		assert.deepEqual(sortSessions(['older', 'fixed', 'other', shortcut], times, 'descending'),
			[shortcut, 'fixed', 'other', 'older']);
	});
});
