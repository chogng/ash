import { isRecord } from '../../../base/common/types.js';
import { IEncryptionMainService, KnownStorageProvider } from '../../encryption/common/encryptionService.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { cloudToken, parseCloudServerOrigin } from '../common/cloud.js';
import type { ICloudHostService } from '../common/cloudHost.js';
import { discoverCloud } from '../node/discovery.js';
import { type CloudCredential, pairCloud, trustsCloudCertificate } from '../node/pairing.js';

const identity = { scope: StorageScope.APPLICATION, id: 'application' };
const key = 'ashCloud.credential';

export class CloudMainService implements ICloudHostService {
	declare readonly _serviceBrand: undefined;
	readonly supportsPairing = true;
	private discovery?: Promise<string[]>;
	private credential?: CloudCredential;

	constructor(
		private readonly memoryOnly: boolean,
		@IEncryptionMainService private readonly encryption: IEncryptionMainService,
		@IApplicationStorageMainService private readonly storage: IApplicationStorageMainService,
	) { }

	private async canPersist(): Promise<boolean> {
		return !this.memoryOnly && await this.encryption.isEncryptionAvailable()
			&& await this.encryption.getKeyStorageProvider() !== KnownStorageProvider.basicText;
	}

	async restore(): Promise<void> {
		if (this.memoryOnly) return;
		const saved = (await this.storage.getItems(identity)).entries[key];
		if (!saved || !await this.canPersist()) return;
		const record: unknown = JSON.parse(await this.encryption.decrypt(saved.value));
		if (isRecord(record) && typeof record.origin === 'string' && parseCloudServerOrigin(record.origin) === record.origin
			&& typeof record.token === 'string' && cloudToken.test(record.token)) {
			this.credential = { origin: record.origin, token: record.token, ca: typeof record.ca === 'string' ? record.ca : undefined };
		}
	}

	trusts(url: string, error: string, certificate: string): boolean {
		return error === 'net::ERR_CERT_AUTHORITY_INVALID' && !!this.credential && trustsCloudCertificate(this.credential, url, certificate);
	}

	private async store(record: CloudCredential): Promise<boolean> {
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

	discover(): Promise<string[]> {
		return this.discovery ??= discoverCloud().finally(() => this.discovery = undefined);
	}

	async pair(origin: string, code: string): Promise<boolean> {
		const record = await pairCloud(origin, code).catch(() => { throw new Error('Pairing failed'); });
		return this.store(record);
	}

	async load(origin: string): Promise<string | undefined> {
		return this.credential?.origin === origin ? this.credential.token : undefined;
	}

	save(origin: string, token: string): Promise<boolean> {
		return this.store({ origin, token });
	}

	async forget(): Promise<void> {
		this.credential = undefined;
		if (!this.memoryOnly) await this.storage.updateItems(identity, key, null);
	}
}
