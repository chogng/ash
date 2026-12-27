import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Share } from './worker.ts';

// Exercise the actual Worker runtime. An explicit origin opts into a temporary public link.
const origin = process.env.ASH_SHARE_TEST_ORIGIN ?? 'http://127.0.0.1:8876';
const owner = randomBytes(32).toString('hex');
const id = Date.now() + '-' + randomUUID();
const manage = origin + '/v1/shares/' + id;
const url = origin + '/s/' + id + '/';

function page(text: string, path = 'index.html') {
	return { path, contentType: 'text/html', content: '<!doctype html><html><body><svg><text>' + text + '</text></svg></body></html>' };
}

function request(method: string, files?: ReturnType<typeof page>[], version?: string, token = owner) {
	const headers = new Headers({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });
	if (version) headers.set('If-Match', version);
	return fetch(manage, { method, headers, body: files && JSON.stringify(files), signal: AbortSignal.timeout(25000) });
}

test('a website keeps its address across revisions and cannot be revived after revocation', async () => {
	assert.equal((await fetch(origin + '/health')).status, 204);
	assert.equal((await fetch(manage)).status, 401);
	assert.equal((await fetch(url)).status, 404);
	const first = [page('Home'), page('About', 'about/index.html')];
	try {
		const created = await request('PUT', first);
		assert.equal(created.status, 201);
		const { version, sharedAt, expiresAt } = await created.json();
		assert.equal(expiresAt - sharedAt, 7 * 24 * 60 * 60 * 1000);
		const retry = await (await request('PUT', first)).json();
		assert.equal(retry.version, version);
		assert.equal(retry.expiresAt, expiresAt);
		const pageResponse = await fetch(url);
		assert.equal(pageResponse.status, 200);
		assert.equal(await pageResponse.text(), first[0].content);
		assert.equal(pageResponse.headers.get('cache-control'), 'no-store');
		assert.match(pageResponse.headers.get('content-security-policy')!, /sandbox; default-src 'none'/u);
		assert.equal((await fetch(url + 'about/')).status, 200);
		assert.equal((await request('DELETE', undefined, undefined, randomBytes(32).toString('hex'))).status, 403);
		assert.equal((await request('PUT', [page('<script>bad</script>')], version)).status, 400);
		assert.equal((await request('PUT', [page('invalid', '../index.html')], version)).status, 400);
		assert.equal((await request('PUT', [page('stale')], '0'.repeat(64))).status, 409);
		assert.equal(await (await fetch(url)).text(), first[0].content);
		const updated = [page('Updated')];
		const update = await request('PUT', updated, version);
		assert.equal(update.status, 200);
		const revision = await update.json();
		assert.notEqual(revision.version, version);
		assert.equal(revision.expiresAt, expiresAt);
		assert.equal(await (await fetch(url)).text(), updated[0].content);
		assert.equal((await fetch(url + 'about/')).status, 404);
	} finally {
		assert.equal((await request('DELETE')).status, 204);
	}
	assert.equal((await fetch(url)).status, 404);
	assert.equal((await request('PUT', first)).status, 410);
	assert.equal((await fetch(url)).status, 404);
});

test('the live service expires pages even while the owner’s device is offline', async () => {
	const address = Date.now() + '-' + randomUUID();
	const endpoint = origin + '/v1/shares/' + address;
	const read = origin + '/s/' + address + '/';
	const headers = new Headers({ Authorization: 'Bearer ' + owner, 'Content-Type': 'application/json' });
	try {
		const created = await fetch(endpoint, { method: 'PUT', headers, body: JSON.stringify([page('Short-lived')]) });
		assert.equal(created.status, 201);
		headers.set('If-Match', (await created.json()).version);
		const scheduled = await fetch(endpoint + '?ttl=3', { method: 'PATCH', headers });
		assert.equal(scheduled.status, 200);
		const { expiresAt } = await scheduled.json();
		assert.equal(typeof expiresAt, 'number');
		assert.equal((await fetch(read)).status, 200);
		await new Promise(resolve => setTimeout(resolve, 3500));
		assert.equal((await fetch(read)).status, 404);
		assert.equal((await fetch(endpoint, { headers })).status, 404);
	} catch (error) {
		await fetch(endpoint, { method: 'DELETE', headers });
		throw error;
	}
});

function createTestSite() {
	type Storage = ConstructorParameters<typeof Share>[0]['storage'];
	const records = new Map<string, unknown>();
	let alarm: number | undefined;
	const storage: Storage = {
		get: async <T>(key: string) => records.get(key) as T | undefined,
		put: async (key, value) => { records.set(key, value); },
		delete: async key => records.delete(key),
		deleteAll: async () => { records.clear(); },
		transaction: operation => operation(storage),
		setAlarm: async time => { alarm = time; },
		deleteAlarm: async () => { alarm = undefined; },
	};
	const site = new Share({ storage });
	const headers = new Headers({ Authorization: 'Bearer ' + owner, 'Content-Type': 'application/json' });
	const put = (text: string, ttl?: number) => site.fetch(new Request(ttl === undefined ? manage : manage + '?ttl=' + ttl, { method: 'PUT', headers, body: JSON.stringify([page(text)]) }));
	const set = (ttl: number) => site.fetch(new Request(manage + '?ttl=' + ttl, { method: 'PATCH', headers }));
	return { site, records, headers, put, set, alarmTime: () => alarm };
}

test('the first upload applies the chosen lifetime atomically and retries preserve the original deadline', async t => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const { put, headers, records, alarmTime } = createTestSite();
	assert.equal((await put('Invalid', -1)).status, 400);
	assert.equal(records.size, 0);
	const first = await (await put('First', 3600)).json();
	assert.equal(first.expiresAt, Date.now() + 3600000);
	assert.equal(alarmTime(), first.expiresAt);
	t.mock.timers.tick(1000);
	assert.equal((await (await put('First', 0)).json()).expiresAt, first.expiresAt);
	headers.set('If-Match', first.version);
	assert.equal((await (await put('Changed', 0)).json()).expiresAt, first.expiresAt);
	const permanent = createTestSite();
	assert.equal((await (await permanent.put('Permanent', 0)).json()).expiresAt, undefined);
	assert.equal(permanent.alarmTime(), undefined);
});

test('a new site expires seven days after creation even if updated just before the deadline', async t => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const { site, records, headers, put, alarmTime } = createTestSite();
	const first = await (await put('First')).json();
	const week = 7 * 86_400_000;
	assert.equal(alarmTime(), Date.now() + week);
	t.mock.timers.tick(week - 1);
	headers.set('If-Match', first.version);
	assert.equal((await put('Last edit')).status, 200);
	assert.equal(alarmTime(), first.expiresAt);
	assert.equal((await site.fetch(new Request(url))).status, 200);
	t.mock.timers.tick(1);
	assert.equal((await site.fetch(new Request(url))).status, 404);
	await site.alarm();
	assert.equal(records.size, 0);
});

test('an explicit permanent link survives updates and can later be set to expire', async t => {
	t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const { site, records, headers, put, set, alarmTime } = createTestSite();
	const first = await put('First');
	headers.set('If-Match', (await first.json()).version);
	assert.equal((await set(-1)).status, 400);
	assert.equal((await set(3600)).status, 200);
	assert.equal(alarmTime(), Date.now() + 3600000);
	assert.equal((await set(0)).status, 200);
	const permanent = await (await put('Permanent')).json();
	assert.equal(permanent.expiresAt, undefined);
	headers.set('If-Match', permanent.version);
	assert.equal(alarmTime(), undefined);
	t.mock.timers.tick(7 * 86_400_000);
	await site.alarm();
	assert.ok(records.has('index.html:0'));
	const deadline = (await (await set(7200)).json()).expiresAt;
	t.mock.timers.tick(3600000);
	await site.alarm();
	assert.equal(alarmTime(), deadline);
	const update = await (await put('Second')).json();
	assert.equal(update.expiresAt, deadline);
	t.mock.timers.tick(3600000);
	assert.equal((await site.fetch(new Request(url))).status, 404);
	assert.equal((await put('Delayed')).status, 410);
	assert.ok(records.has('index.html:0'));
	await site.alarm();
	assert.equal(records.size, 0);
	assert.equal((await put('Delayed')).status, 410);
});
