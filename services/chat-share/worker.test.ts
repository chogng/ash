import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { ConversationShare } from './worker.js';
import {
	buildPrivateChatShareLink, chatShareDurationHeader, chatShareDurationMs, chatShareModeHeader, chatShareReaderHeader, parsePrivateChatShareLink,
} from '../../src/ash/platform/chat/common/chatShare.js';
import { URI } from '../../src/ash/base/common/uri.js';

const origin = 'https://shares.example.test';
const owner = 'a'.repeat(64);
const outsider = 'b'.repeat(64);
const snapshot = {
	version: 1,
	title: 'A <sample> thread',
	messages: [
		{ role: 'user', text: 'An exact input' },
		{ role: 'assistant', text: '**A reply**\n\n<img src="evil">\n\n![image](https://evil.test/a)\n\n[local](file:///tmp/private)' },
	],
};

class TestStorage {
	readonly records = new Map<string, unknown>();
	alarm: number | undefined;
	async get<T>(key: string): Promise<T | undefined> { return this.records.get(key) as T | undefined; }
	async put(key: string, value: unknown): Promise<void> { this.records.set(key, structuredClone(value)); }
	async setAlarm(time: number): Promise<void> { this.alarm = time; }
	async deleteAlarm(): Promise<void> { this.alarm = undefined; }
	async deleteAll(): Promise<void> { this.records.clear(); this.alarm = undefined; }
	async transaction<T>(run: (storage: TestStorage) => Promise<T>): Promise<T> { return run(this); }
}

function fixture(issuedAt = Date.now(), privateHost = false) {
	const id = `${issuedAt}-${crypto.randomUUID()}`;
	const storage = new TestStorage();
	const object = new ConversationShare({ storage });
	const env = {
		ASH_SHARE_MODE: privateHost ? 'private' as const : undefined,
		SHARES: { getByName: (name: string) => { assert.equal(name, id); return object; } },
		WRITE_LIMIT: { limit: async () => ({ success: true }) },
	};
	return {
		storage, object, id,
		public: () => worker.fetch(new Request(`${origin}/s/${id}`, { headers: { 'Accept-Language': 'zh-CN' } }), env),
		health: () => worker.fetch(new Request(`${origin}/health`), env),
		read: (auth?: string) => worker.fetch(new Request(`${origin}/v1/read/${id}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : undefined }), env),
		manage: (method: string, auth?: string, body?: unknown, duration?: string, reader?: string) => worker.fetch(new Request(`${origin}/v1/shares/${id}`, {
			method, headers: {
				...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
				...(duration === undefined ? {} : { [chatShareDurationHeader]: duration }),
				...(reader === undefined ? {} : { [chatShareReaderHeader]: reader })
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}), env),
	};
}

test('publishes an immutable guest snapshot and authorizes management independently of the public URL', async () => {
	const f = fixture();
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.manage('PUT', owner, { ...snapshot, workspace: '/private' })).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 201);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 200);
	assert.equal((await f.manage('PUT', owner, { ...snapshot, title: 'Replacement' })).status, 409);
	assert.equal((await f.manage('GET')).status, 401);
	assert.equal((await f.manage('GET', owner)).status, 200);
	assert.equal((await f.manage('DELETE', outsider)).status, 404);
	const guest = await f.public();
	assert.equal(guest.status, 200);
	assert.equal(guest.headers.get('cache-control'), 'no-store');
	assert.match(guest.headers.get('content-security-policy')!, /default-src 'none'/u);
	const html = await guest.text();
	assert.match(html, /A &lt;sample&gt; thread/u);
	assert.match(html, /由 Ash 分享的只读对话/u);
	assert.match(html, /<strong>A reply<\/strong>/u);
	assert.doesNotMatch(html, /<img|href="file:|Replacement|Bearer /u);
	assert.equal((await f.manage('DELETE', owner)).status, 204);
	assert.equal((await f.manage('DELETE', owner)).status, 204);
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 410);
});

test('a private share requires the link credential and cannot be read or modified through the public surface', async t => {
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const f = fixture(now, true);
	const reader = 'c'.repeat(64);
	assert.equal((await f.health()).headers.get(chatShareModeHeader), 'private');
	assert.equal((await fixture(now).manage('PUT', owner, snapshot, '24h', reader)).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot, '24h', owner)).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot, '24h', reader)).status, 201);
	assert.equal((await f.manage('PUT', owner, snapshot, '24h', outsider)).status, 409);
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.read()).status, 401);
	assert.equal((await f.read(outsider)).status, 404);
	assert.equal((await f.manage('DELETE', reader)).status, 404);
	const response = await f.read(reader);
	assert.equal(response.headers.get(chatShareModeHeader), 'private');
	assert.deepEqual(await response.json(), snapshot);
	assert.equal((await f.manage('PATCH', owner, undefined, '7d')).status, 200);
	now += chatShareDurationMs['7d'];
	assert.equal((await f.read(reader)).status, 404);
});

test('private link parsing round-trips network coordinates and rejects unrelated or unsafe URLs', () => {
	const { id } = fixture();
	const reader = 'c'.repeat(64);
	const link = buildPrivateChatShareLink({ origin: 'https://share.lan:9443', id, reader });
	assert.deepEqual(parsePrivateChatShareLink(URI.parse(link.toString())), { origin: 'https://share.lan:9443', id, reader });
	assert.equal(parsePrivateChatShareLink(link.with({ fragment: '' })), undefined);
	assert.equal(parsePrivateChatShareLink(link.with({ query: `${link.query}&origin=https://example.test` })), undefined);
	assert.equal(parsePrivateChatShareLink(link.with({ query: 'origin=http://share.lan:9443' })), undefined);
	assert.equal(parsePrivateChatShareLink(link.with({ query: 'origin=https://user:pass@share.lan' })), undefined);
	assert.equal(parsePrivateChatShareLink(link.with({ authority: 'file' })), undefined);
});

test('can revoke a pending publication and blocks a delayed create', async () => {
	const f = fixture();
	assert.equal((await f.manage('DELETE', owner)).status, 204);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 410);
	assert.equal((await f.public()).status, 404);
});

test('expires on the server clock, deletes the snapshot and refuses to reuse the public address', async t => {
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const f = fixture();
	const result = await f.manage('PUT', owner, snapshot);
	assert.equal(result.status, 201);
	assert.deepEqual(await result.json(), { duration: '30d', expiresAt: now + chatShareDurationMs['30d'] });
	assert.equal(f.storage.alarm, now + chatShareDurationMs['30d']);
	now += chatShareDurationMs['30d'];
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.manage('GET', owner)).status, 410);
	await f.object.alarm();
	assert.equal(f.storage.records.size, 0);
	assert.equal((await f.manage('PUT', outsider, snapshot)).status, 410);
});

test('only the publisher can change the duration of the same active URL', async t => {
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const f = fixture();
	assert.equal((await f.manage('PUT', owner, snapshot, 'unknown')).status, 400);
	assert.deepEqual(await (await f.manage('PUT', owner, snapshot, '7d')).json(), {
		duration: '7d', expiresAt: now + chatShareDurationMs['7d'],
	});
	assert.equal((await f.manage('PATCH', outsider, undefined, 'permanent')).status, 404);
	assert.equal((await f.manage('PATCH', owner)).status, 400);
	assert.deepEqual(await (await f.manage('PATCH', owner, undefined, 'permanent')).json(), { duration: 'permanent', expiresAt: null });
	assert.equal(f.storage.alarm, undefined);
	now += chatShareDurationMs['30d'] * 2;
	await f.object.alarm();
	assert.equal((await f.public()).status, 200);
	const expiresAt = now + chatShareDurationMs['24h'];
	assert.deepEqual(await (await f.manage('PATCH', owner, undefined, '24h')).json(), { duration: '24h', expiresAt });
	assert.equal(f.storage.alarm, expiresAt);
	now += 5_000;
	assert.deepEqual(await (await f.manage('PATCH', owner, undefined, '24h')).json(), { duration: '24h', expiresAt });
	assert.deepEqual(await (await f.manage('PUT', owner, snapshot, 'permanent')).json(), { duration: '24h', expiresAt });
	now = expiresAt;
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.manage('PATCH', owner, undefined, 'permanent')).status, 410);
});

test('a 24-hour share expires before cleanup when the publisher clock is ahead', async t => {
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const skew = 120_000;
	const f = fixture(now + skew);
	assert.equal((await f.manage('PUT', owner, snapshot, '24h')).status, 201);
	assert.equal(f.storage.alarm, now + chatShareDurationMs['24h'] + skew);
	now += chatShareDurationMs['24h'];
	assert.equal((await f.public()).status, 404);
	await f.object.alarm();
	assert.equal((await f.manage('PUT', owner, snapshot, 'permanent')).status, 410);
	now += skew;
	await f.object.alarm();
	assert.equal(f.storage.records.size, 0);
	assert.equal((await f.manage('PUT', owner, snapshot, 'permanent')).status, 410);
});
