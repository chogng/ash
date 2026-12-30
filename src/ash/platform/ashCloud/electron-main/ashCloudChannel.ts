import { isRecord } from '../../../base/common/types.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IEncryptionMainService, KnownStorageProvider } from '../../encryption/common/encryptionService.js';
import { shareToken } from '../../share/common/shareLink.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { cloudOrigin } from '../common/ashCloud.js';
import { discoverAshCloud } from '../node/discovery.js';

const identity = { scope: StorageScope.APPLICATION, id: 'application' };
const key = 'ashCloud.credential';

export class AshCloudChannel implements IServerChannel<string> {
	private discovery?: Promise<string[]>;

	constructor(
		private readonly authorized: (context: string) => boolean,
		private readonly memoryOnly: boolean,
		@IEncryptionMainService private readonly encryption: IEncryptionMainService,
		@IApplicationStorageMainService private readonly storage: IApplicationStorageMainService,
	) { }

	listen(): never { throw new Error('Unsupported Ash Cloud event'); }

	async call<T>(context: string, command: string, value?: unknown): Promise<T> {
		if (!this.authorized(context)) throw new Error('Ash Cloud unavailable');
		if (command === 'discover') {
			this.discovery ??= discoverAshCloud().finally(() => this.discovery = undefined);
			return await this.discovery as T;
		}
		if (command === 'forget') {
			if (!this.memoryOnly) await this.storage.updateItems(identity, key, null);
			return undefined as T;
		}
		if (!isRecord(value) || typeof value.origin !== 'string' || cloudOrigin(value.origin) !== value.origin) throw new TypeError('Invalid origin');
		const available = !this.memoryOnly && await this.encryption.isEncryptionAvailable()
			&& await this.encryption.getKeyStorageProvider() !== KnownStorageProvider.basicText;
		if (command === 'load') {
			const saved = available && (await this.storage.getItems(identity)).entries[key];
			if (!saved) return undefined as T;
			const record: unknown = JSON.parse(await this.encryption.decrypt(saved.value));
			return (isRecord(record) && record.origin === value.origin && typeof record.token === 'string' && shareToken.test(record.token)
				? record.token : undefined) as T;
		}
		if (command === 'save' && typeof value.token === 'string' && shareToken.test(value.token)) {
			if (!available) return false as T;
			const encrypted = await this.encryption.encrypt(JSON.stringify({ origin: value.origin, token: value.token }));
			await this.storage.updateItems(identity, key, { value: encrypted, target: StorageTarget.MACHINE });
			return true as T;
		}
		throw new TypeError('Invalid Ash Cloud request');
	}
}
