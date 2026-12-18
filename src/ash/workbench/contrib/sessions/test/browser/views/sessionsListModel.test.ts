import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { recentRowKey, sessionKey, threadKey } from '../../../browser/views/sessionsListCommon.js';
import { sortSessions } from '../../../browser/views/sessionsListHelpers.js';
import { buildSessionsListModel, createSessionListRows } from '../../../browser/views/sessionsListModel.js';

suite('Sessions list model', () => {
	for (const id of ['opaque-id', sessionKey('s')]) {
		test(`pinning preserves one owner and one recent entry for ${id}`, () => {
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
			assert.deepEqual(rows.contributedRecent, [[recentRowKey(id), undefined]]);
			const entries = [{ ...entry, pinned: false }];
			assert.equal(buildSessionsListModel({ ...input, entries }).get(id)?.section, 'attention');
			input.attention.clear();
			assert.equal(buildSessionsListModel({ ...input, entries }).get(id)?.section, 'project:first');
			assert.equal(buildSessionsListModel({ ...input, entries, showProjects: false }).get(id)?.section, 'group:group');
			assert.deepEqual(buildSessionsListModel({ ...input, entries, projects: [], groups: [] }).get(id),
				{ id, section: 'recent', recentId: undefined });
		});
	}

	test('thread identity and activity ordering survive repeated titles and pinned shortcuts', () => {
		assert.notEqual(threadKey('a:b', 'c'), threadKey('a', 'b:c'));
		const times = new Map([['older', 1], [recentRowKey('pinned'), 3], ['other', 2]]);
		assert.deepEqual(sortSessions(['older', 'fixed', 'other', recentRowKey('pinned')], times, 'descending'),
			[recentRowKey('pinned'), 'fixed', 'other', 'older']);
	});
});
