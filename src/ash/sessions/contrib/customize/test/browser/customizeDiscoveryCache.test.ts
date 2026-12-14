import assert from 'node:assert/strict';
import { test } from 'mocha';
import { CustomizeDiscoveryCache } from '../../browser/customizeDiscoveryCache.js';

test('Discover keeps the last complete page on failure and drops it when pagination changes', () => {
	const cache = new CustomizeDiscoveryCache();
	const page = { items: [{ id: 'example', name: 'Example', description: 'Tools', getInput: () => assert.fail('unexpected open') }] };
	const cursor = { token: 'temporary' };
	cache.remember('plugins', page);
	cache.remember('plugins', { items: [], note: 'offline' });
	assert.equal(cache.get('plugins')?.page, page);
	cache.remember('plugins', { ...page, cursor });
	assert.equal(cache.get('plugins'), undefined);

	cache.remember('all', page);
	cache.remember('all', { ...page, continuations: new Map([['skills', cursor]]) });
	assert.equal(cache.get('all'), undefined);
	cache.remember('skills', page, 'first');
	assert.equal(cache.get('skills', 'first')?.page, page);
	assert.equal(cache.get('skills', 'second'), undefined);
	cache.clear();
	assert.equal(cache.get('skills', 'first'), undefined);
});
