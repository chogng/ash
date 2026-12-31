import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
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
		const service = new CloudMainService(false, encryption, storage);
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
		const restored = new CloudMainService(false, encryption, storage);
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
		const restarted = new CloudMainService(false, encryption, storage);
		await restarted.restore();
		assert.equal(await restarted.load(origin), undefined);
	});
});
