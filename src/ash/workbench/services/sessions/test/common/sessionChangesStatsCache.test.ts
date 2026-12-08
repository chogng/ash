import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../storage/browser/storageService.js';
import { SessionChangesStatsCache } from '../../common/sessionChangesStatsCache.js';

test('Changes stats recover the last valid workspace totals without leaking between conversations', () => {
	const dom = new JSDOM('', { url: 'https://changes.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'workspace', flushInterval: 0 });
		const first = { files: 2, additions: 3, deletions: 1 };
		const second = { files: 1, additions: 0, deletions: 1 };
		const key = 'sessions.changes.lastKnownStatistics';
		storage.store(key, JSON.stringify([
			['first', first],
			['invalid', { files: -1, additions: 0, deletions: 0 }],
		]), StorageScope.WORKSPACE, StorageTarget.MACHINE);

		const cache = new SessionChangesStatsCache(storage);
		assert.deepEqual(cache.get('first'), first);
		assert.equal(cache.get('invalid'), undefined);
		cache.set('second', second);

		const reopened = new SessionChangesStatsCache(storage);
		assert.deepEqual(reopened.get('first'), first);
		assert.deepEqual(reopened.get('second'), second);
		assert.equal(reopened.get('unseen'), undefined);
	} finally {
		dom.window.close();
	}
});
