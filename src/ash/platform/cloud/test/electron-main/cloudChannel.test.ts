import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { mock } from 'node:test';
import { type IEncryptionMainService, KnownStorageProvider } from '../../../encryption/common/encryptionService.js';
import { StorageTarget } from '../../../storage/common/storage.js';
import type { IStorageEntry, IStorageIdentity } from '../../../storage/common/storageIpc.js';
import type { IApplicationStorageMainService } from '../../../storage/electron-main/storageMainService.js';
import { CloudChannel } from '../../electron-main/cloudChannel.js';
import { CloudMainService } from '../../electron-main/cloudMainService.js';

suite('Ash Cloud desktop credentials', () => {
	test('limits the credential to the selected server and authenticated window, and avoids plaintext fallback', async () => {
		const entries: Record<string, IStorageEntry> = {};
		const snapshot = (identity: IStorageIdentity) => ({ identity, revision: 0, isNew: false, entries });
		const storage = {
			getItems: async (identity: IStorageIdentity) => snapshot(identity),
			updateItems: async (identity: IStorageIdentity, key: string, entry: IStorageEntry | null) => {
				if (entry) entries[key] = entry;
				else delete entries[key];
				return snapshot(identity);
			},
		} as IApplicationStorageMainService;
		let payload = '';
		let provider = KnownStorageProvider.keychainAccess;
		const encryption: IEncryptionMainService = {
			_serviceBrand: undefined,
			getKeyStorageProvider: async () => provider,
			isEncryptionAvailable: async () => true,
			setUsePlainTextEncryption: async () => assert.fail('Plaintext storage must stay disabled'),
			encrypt: async value => { payload = value; return 'encrypted'; },
			decrypt: async value => { assert.equal(value, 'encrypted'); return payload; },
		};
		const origin = 'https://one.example.test';
		const token = 'a'.repeat(64);
		const service = new CloudMainService(false, undefined, encryption, storage);
		const channel = new CloudChannel(service, context => context === 'sessions');
		assert.equal(await channel.call('sessions', 'save', { origin, token }), true);
		assert.deepEqual(Object.keys(entries), ['ashCloud.credential']);
		assert.deepEqual(Object.values(entries), [{ value: 'encrypted', target: StorageTarget.MACHINE }]);
		assert.equal(await channel.call('sessions', 'load', { origin }), token);
		await assert.rejects(channel.call('other', 'load', { origin }));
		await assert.rejects(channel.call('other', 'forget'));
		await assert.rejects(channel.call('sessions', 'save', { origin: origin + '/path', token }));
		await assert.rejects(channel.call('sessions', 'save', { origin, token: 'invalid' }));
		assert.equal(await channel.call('sessions', 'load', { origin: 'https://two.example.test' }), undefined);
		const restored = new CloudMainService(false, undefined, encryption, storage);
		await restored.restore();
		assert.equal(await restored.load(origin), token);
		assert.equal(restored.trusts(origin, 'net::ERR_CERT_AUTHORITY_INVALID', 'invalid'), false);
		await assert.rejects(channel.call('other', 'pair', { origin, code: 'invalid' }), /unavailable/);
		await assert.rejects(channel.call('sessions', 'pair', { origin, code: 'invalid' }), /Pairing failed/);
		assert.equal(await channel.call('sessions', 'load', { origin }), token);
		await channel.call('sessions', 'forget');
		assert.equal(await channel.call('sessions', 'load', { origin }), undefined);
		provider = KnownStorageProvider.basicText;
		assert.equal(await channel.call('sessions', 'save', { origin, token }), false);
		assert.deepEqual(entries, {});
		assert.equal(await channel.call('sessions', 'load', { origin }), token);
		const restarted = new CloudMainService(false, undefined, encryption, storage);
		await restarted.restore();
		assert.equal(await restarted.load(origin), undefined);
	});
});

test('only explicit sign-in creates a session and only the fixed entry receives the encrypted refresh credential', async () => {
	const directory = 'https://entry.example.test';
	const entries: Record<string, IStorageEntry> = {};
	const snapshot = (identity: IStorageIdentity) => ({ identity, revision: 0, isNew: false, entries });
	const storage = {
		getItems: async (identity: IStorageIdentity) => snapshot(identity),
		updateItems: async (identity: IStorageIdentity, key: string, entry: IStorageEntry | null) => {
			if (entry) entries[key] = entry;
			else delete entries[key];
			return snapshot(identity);
		},
	} as IApplicationStorageMainService;
	let credential: string | undefined;
	const encryption: IEncryptionMainService = {
		_serviceBrand: undefined,
		isEncryptionAvailable: async () => true,
		getKeyStorageProvider: async () => KnownStorageProvider.keychainAccess,
		setUsePlainTextEncryption: async () => assert.fail(),
		encrypt: async value => { assert.equal(credential, undefined); credential = value; return 'encrypted'; },
		decrypt: async value => { assert.equal(value, 'encrypted'); return credential!; },
	};
	const email = 'alice@example.test';
	const password = 'not a saved passphrase';
	const accountId = 'a'.repeat(32);
	const refreshToken = '7'.repeat(64);
	const login = { kind: 'login', directory, email, password };
	const requests: string[] = [];
	const network = mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		assert.equal(url.origin, directory);
		assert.equal(init.redirect, 'error');
		requests.push(url.pathname);
		if (url.pathname === '/v1/account/options') return Response.json({ protocol: 2, registrationOpen: true, mailReady: true });
		assert.equal(init.method, 'POST');
		if (url.pathname === '/v1/account/code') {
			assert.deepEqual(JSON.parse(String(init.body)), { email, purpose: 'reset' });
			return new Response(null, { status: 202 });
		}
		if (url.pathname === '/v1/account/reset') {
			assert.deepEqual(JSON.parse(String(init.body)), { email, password, code: '00123456' });
			assert.equal(new Headers(init.headers).has('Authorization'), false);
			return new Response(null, { status: 204 });
		}
		if (url.pathname === '/v1/account/login') {
			assert.equal(new Headers(init.headers).has('Authorization'), false);
			assert.deepEqual(JSON.parse(String(init.body)), { email, password });
		} else {
			assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + refreshToken);
			if (url.pathname === '/v1/account/logout') return new Response(null, { status: 204 });
			assert.equal(url.pathname, '/v1/account/refresh');
		}
		return Response.json({ protocol: 2, email, accountId, refreshToken, expiresIn: 900, origin: 'https://cloud.example.test', token: '9'.repeat(64) });
	});
	try {
		const main = new CloudMainService(false, directory, encryption, storage);
		const channel = new CloudChannel(main, context => context === 'sessions');
		await assert.rejects(channel.call('other', 'personal'));
		await assert.rejects(channel.call('other', 'account', login));
		await assert.rejects(channel.call('sessions', 'account', { ...login, directory: 'https://bad.example.test' }));
		await assert.rejects(channel.call('sessions', 'account', { ...login, directory: 'http://127.0.0.1' }));
		await assert.rejects(new CloudMainService(true, directory, encryption, storage).account({ ...login, kind: 'login' }), /Secure storage/);
		assert.equal(await main.personal(), undefined);
		assert.deepEqual(requests, []);
		assert.deepEqual(await channel.call('sessions', 'account', { kind: 'options', directory }), { status: 200, registrationOpen: true, mailReady: true });
		assert.deepEqual(await channel.call('sessions', 'account', login), { status: 200 });
		assert.equal(entries['ashCloud.account.v2'].value, 'encrypted');
		assert.deepEqual(JSON.parse(credential!), { directory, email, accountId, refreshToken });
		const next = new CloudMainService(false, directory, encryption, storage);
		const [first, second] = await Promise.all([next.personal(), next.personal()]);
		assert.deepEqual(first, second);
		assert.equal(first?.token, '9'.repeat(64));
		assert.ok(!JSON.stringify(first).includes(refreshToken));
		assert.deepEqual(await next.personal(), first);
		assert.deepEqual(requests, ['/v1/account/options', '/v1/account/login', '/v1/account/refresh']);
		await next.account({ kind: 'logout', accountId });
		assert.equal(await next.personal(), undefined);
		assert.equal(requests.at(-1), '/v1/account/logout');
		await assert.rejects(channel.call('sessions', 'account', { ...login, kind: 'register' }));
		await assert.rejects(channel.call('sessions', 'account', { ...login, kind: 'reset', code: 'wrong' }));
		await assert.rejects(channel.call('sessions', 'account', { ...login, kind: 'code', purpose: 'verify' }));
		assert.deepEqual(await channel.call('sessions', 'account', { kind: 'code', directory, email, purpose: 'reset' }), { status: 202 });
		assert.deepEqual(await channel.call('sessions', 'account', { ...login, kind: 'reset', code: '00123456' }), { status: 204 });
		assert.equal(await next.personal(), undefined);
		assert.deepEqual(entries, {});
	} finally { network.mock.restore(); }
});
