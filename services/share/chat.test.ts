import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { Share } from './worker.js';
import { chatShareMediaType } from '../../src/ash/platform/chat/common/chatShare.js';
import { shareModeHeader, shareReaderHeader } from '../../src/ash/platform/share/common/shareProtocol.js';
import { buildPrivateShareLink, parsePrivateShareLink } from '../../src/ash/platform/share/common/shareLink.js';
import { URI } from '../../src/ash/base/common/uri.js';

const day = 86400;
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
	async delete(key: string): Promise<boolean> { return this.records.delete(key); }
	async setAlarm(time: number): Promise<void> { this.alarm = time; }
	async deleteAlarm(): Promise<void> { this.alarm = undefined; }
	async deleteAll(): Promise<void> { this.records.clear(); this.alarm = undefined; }
	async transaction<T>(run: (storage: TestStorage) => Promise<T>): Promise<T> { return run(this); }
}

function fixture(issuedAt = Date.now(), privateHost = false) {
	const id = `${issuedAt}-${crypto.randomUUID()}`;
	const storage = new TestStorage();
	const object = new Share({ storage });
	const env = {
		ASH_SHARE_MODE: privateHost ? 'private' as const : undefined,
		SHARES: { getByName: (name: string) => { assert.equal(name, id); return object; } },
		WRITE_LIMIT: { limit: async () => ({ success: true }) },
	};
	return {
		storage, object, id,
		public: () => worker.fetch(new Request(`${origin}/s/${id}/`, { headers: { 'Accept-Language': 'zh-CN' } }), env),
		health: () => worker.fetch(new Request(`${origin}/health`), env),
		read: (auth?: string) => worker.fetch(new Request(`${origin}/v1/read/${id}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : undefined }), env),
		manage: (method: string, auth?: string, body?: unknown, ttl?: number, reader?: string, version?: string) => worker.fetch(new Request(`${origin}/v1/shares/${id}` + (ttl === undefined ? `` : `?ttl=${ttl}`), {
			method, headers: {
				...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(body ? { 'Content-Type': chatShareMediaType } : {}),
				...(version ? { 'If-Match': version } : {}),
				...(reader === undefined ? {} : { [shareReaderHeader]: reader })
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		}), env),
	};
}

test('shares an immutable guest snapshot and authorizes management independently of the public URL', async () => {
	const f = fixture();
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.manage('PUT', owner, { ...snapshot, workspace: '/private' })).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 201);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 200);
	assert.equal((await f.manage('PUT', owner, { ...snapshot, title: 'Replacement' })).status, 409);
	assert.equal((await f.manage('GET')).status, 401);
	assert.equal((await f.manage('GET', owner)).status, 200);
	assert.equal((await f.manage('DELETE', outsider)).status, 403);
	const guest = await f.public();
	assert.equal(guest.status, 200);
	assert.equal(guest.headers.get('cache-control'), 'no-store');
	assert.match(guest.headers.get('content-security-policy')!, /default-src 'none'/u);
	const html = await guest.text();
	assert.match(html, /A &lt;sample&gt; thread/u);
	assert.match(html, /由 Ash 分享的只读聊天/u);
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
	assert.equal((await f.health()).headers.get(shareModeHeader), 'private');
	assert.equal((await fixture(now).manage('PUT', owner, snapshot, day, reader)).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot)).status, 400);
	assert.equal((await f.manage('PUT', owner, snapshot, day, owner)).status, 400);
	const created = await f.manage('PUT', owner, snapshot, day, reader);
	assert.equal(created.status, 201);
	const { version } = await created.json();
	assert.equal((await f.manage('PUT', owner, snapshot, day, outsider)).status, 409);
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.read()).status, 401);
	assert.equal((await f.read(outsider)).status, 404);
	assert.equal((await f.manage('DELETE', reader)).status, 403);
	const response = await f.read(reader);
	assert.equal(response.headers.get(shareModeHeader), 'private');
	assert.deepEqual(await response.json(), snapshot);
	assert.equal((await f.manage('PATCH', owner, undefined, 7 * day, undefined, version)).status, 200);
	now += 7 * day * 1000;
	assert.equal((await f.read(reader)).status, 404);
});

test('private link parsing round-trips network coordinates and rejects unrelated or unsafe URLs', () => {
	const { id } = fixture();
	const reader = 'c'.repeat(64);
	const link = buildPrivateShareLink({ origin: 'https://share.lan:9443', id, reader });
	assert.deepEqual(parsePrivateShareLink(URI.parse(link.toString())), { origin: 'https://share.lan:9443', id, reader });
	assert.equal(parsePrivateShareLink(link.with({ fragment: '' })), undefined);
	assert.equal(parsePrivateShareLink(link.with({ query: `${link.query}&origin=https://example.test` })), undefined);
	assert.equal(parsePrivateShareLink(link.with({ query: 'origin=http://share.lan:9443' })), undefined);
	assert.equal(parsePrivateShareLink(link.with({ query: 'origin=https://user:pass@share.lan' })), undefined);
	assert.equal(parsePrivateShareLink(link.with({ authority: 'file' })), undefined);
});

test('can revoke a pending share and blocks a delayed create', async () => {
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
	const metadata = await result.json();
	assert.equal(metadata.expiresAt, now + 7 * day * 1000);
	assert.equal(f.storage.alarm, metadata.expiresAt);
	now = metadata.expiresAt;
	assert.equal((await f.public()).status, 404);
	assert.equal((await f.manage('GET', owner)).status, 404);
	await f.object.alarm();
	assert.equal(f.storage.records.size, 0);
	assert.equal((await f.manage('PUT', outsider, snapshot)).status, 410);
});

test('only the owner can change the lifetime, and even the owner cannot replace a transcript', async t => {
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const f = fixture();
	assert.equal((await f.manage('PUT', owner, snapshot, -1)).status, 400);
	const { version } = await (await f.manage('PUT', owner, snapshot)).json();
	assert.equal((await f.manage('PUT', owner, { ...snapshot, title: 'New' }, undefined, undefined, version)).status, 409);
	const patch = (seconds: number, token = owner) => f.manage('PATCH', token, undefined, seconds, undefined, version);
	assert.equal((await patch(0, outsider)).status, 403);
	assert.equal((await f.manage('PATCH', owner, undefined, 0)).status, 409);
	assert.equal((await (await patch(0)).json()).expiresAt, undefined);
	assert.equal(f.storage.alarm, undefined);
	now += 60 * day * 1000;
	await f.object.alarm();
	assert.equal((await f.public()).status, 200);
	const expiresAt = now + day * 1000;
	assert.equal((await (await patch(day)).json()).expiresAt, expiresAt);
	assert.equal(f.storage.alarm, expiresAt);
	now += 5000;
	assert.equal((await (await f.manage('PUT', owner, snapshot, 0)).json()).expiresAt, expiresAt);
	now = expiresAt;
	assert.equal((await f.public()).status, 404);
	assert.equal((await patch(0)).status, 410);
});

test('short-lived transcripts disappear at expiry even when the owner clock is ahead', async t => {
	let now = Date.now();
	t.mock.method(Date, 'now', () => now);
	const f = fixture(now + 120_000);
	assert.equal((await f.manage('PUT', owner, snapshot, 60)).status, 201);
	now += 60_000;
	assert.equal((await f.public()).status, 404);
	await f.object.alarm();
	assert.equal(f.storage.records.size, 1);
	assert.equal(JSON.stringify([...f.storage.records.values()]).includes(snapshot.title), false);
	assert.equal((await f.manage('PUT', owner, snapshot, 0)).status, 410);
	now += 20 * 60_000;
	await f.object.alarm();
	assert.equal(f.storage.records.size, 0);
	assert.equal((await f.manage('PUT', owner, snapshot, 0)).status, 410);
});
