import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../storage/browser/storageService.js';
import { readStoredOrder, resolveSectionOrder, storeReorderedIds } from '../../common/sessionsListStorage.js';

test('Reordering the session list preserves the slot of a temporarily unavailable row', () => {
	const dom = new JSDOM('', { url: 'https://sessions.test' });
	try {
		using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'workspace', flushInterval: 0 });
		const key = 'sessions.list.manualOrder.test';
		storage.store(key, '["first","away","last",null,"first"]', StorageScope.PROFILE, StorageTarget.USER);
		storeReorderedIds(storage, key, ['first', 'last'], 'last', 'first');

		const stored = readStoredOrder(storage, key);
		assert.deepEqual(stored, ['last', 'away', 'first']);
		assert.deepEqual(resolveSectionOrder(stored, ['first', 'last']), ['last', 'first']);
		assert.equal(storage.get(key, StorageScope.WORKSPACE), undefined);
	} finally {
		dom.window.close();
	}
});

test('manually ordered sections keep their positions while new sections follow their default neighbors', () => {
	assert.deepEqual(resolveSectionOrder(['last', 'gone', 'first'], ['new', 'first', 'middle', 'last']), ['new', 'last', 'first', 'middle']);
});
