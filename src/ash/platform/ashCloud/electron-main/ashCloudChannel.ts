import { isRecord } from '../../../base/common/types.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { IEncryptionMainService, KnownStorageProvider } from '../../encryption/common/encryptionService.js';
import { shareToken } from '../../share/common/shareLink.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { cloudOrigin } from '../common/ashCloud.js';
import { discoverAshCloud } from '../node/discovery.js';
import { type CloudCredential, pairAshCloud, trustsCloudCertificate } from '../node/pairing.js';

const identity = { scope: StorageScope.APPLICATION, id: 'application' };
const key = 'ashCloud.credential';

export class AshCloudChannel implements IServerChannel<string> {
	private discovery?: Promise<string[]>;
	private credential?: CloudCredential;

	constructor(
		private readonly authorized: (context: string) => boolean,
		private readonly memoryOnly: boolean,
		@IEncryptionMainService private readonly encryption: IEncryptionMainService,
		@IApplicationStorageMainService private readonly storage: IApplicationStorageMainService,
	) { }

	listen(): never { throw new Error('Unsupported Ash Cloud event'); }

	private async canPersist(): Promise<boolean> {
		return !this.memoryOnly && await this.encryption.isEncryptionAvailable()
			&& await this.encryption.getKeyStorageProvider() !== KnownStorageProvider.basicText;
	}

	async restore(): Promise<void> {
		if (this.memoryOnly) return;
		const saved = (await this.storage.getItems(identity)).entries[key];
		if (!saved || !await this.canPersist()) return;
		const record: unknown = JSON.parse(await this.encryption.decrypt(saved.value));
		if (isRecord(record) && typeof record.origin === 'string' && cloudOrigin(record.origin) === record.origin
			&& typeof record.token === 'string' && shareToken.test(record.token)) {
			this.credential = { origin: record.origin, token: record.token, ca: typeof record.ca === 'string' ? record.ca : undefined };
		}
	}

	trusts(url: string, error: string, certificate: string): boolean {
		return error === 'net::ERR_CERT_AUTHORITY_INVALID' && !!this.credential && trustsCloudCertificate(this.credential, url, certificate);
	}

	private async save(record: CloudCredential): Promise<boolean> {
		const persist = await this.canPersist();
		if (persist) {
			const encrypted = await this.encryption.encrypt(JSON.stringify(record));
			await this.storage.updateItems(identity, key, { value: encrypted, target: StorageTarget.MACHINE });
		} else if (!this.memoryOnly) {
			await this.storage.updateItems(identity, key, null);
		}
		this.credential = record;
		return persist;
	}

	async call<T>(context: string, command: string, value?: unknown): Promise<T> {
		if (!this.authorized(context)) throw new Error('Ash Cloud unavailable');
		if (command === 'discover') {
			this.discovery ??= discoverAshCloud().finally(() => this.discovery = undefined);
			return await this.discovery as T;
		}
		if (command === 'forget') {
			this.credential = undefined;
			if (!this.memoryOnly) await this.storage.updateItems(identity, key, null);
			return undefined as T;
		}
		if (!isRecord(value) || typeof value.origin !== 'string' || cloudOrigin(value.origin) !== value.origin) throw new TypeError('Invalid origin');
		if (command === 'load') {
			return (this.credential?.origin === value.origin ? this.credential.token : undefined) as T;
		}
		if (command === 'pair' && typeof value.code === 'string') {
			const record = await pairAshCloud(value.origin, value.code).catch(() => { throw new Error('Pairing failed'); });
			return await this.save(record) as T;
		}
		if (command === 'save' && typeof value.token === 'string' && shareToken.test(value.token)) {
			return await this.save({ origin: value.origin, token: value.token }) as T;
		}
		throw new TypeError('Invalid Ash Cloud request');
	}
}
