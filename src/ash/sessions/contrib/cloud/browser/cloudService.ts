import { localize } from '../../../../nls.js';
import { CloudServerSettingId, cloudToken, parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import { ICloudHostService } from '../../../../platform/cloud/common/cloudHost.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ICloudManagement, ICloudService } from '../../../services/cloud/browser/cloud.js';
import { CloudClient, unavailable, verifyCloudAdmin, verifyCloudServer } from './cloudClient.js';

export class CloudService implements ICloudService {
	declare readonly _serviceBrand: undefined;
	private temporaryOrigin?: string;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ICloudHostService private readonly host: ICloudHostService,
	) { }

	get origin(): string | undefined {
		return parseCloudServerOrigin(this.configuration.getValue(CloudServerSettingId));
	}

	get temporary(): boolean {
		return !!this.temporaryOrigin && this.temporaryOrigin === this.origin;
	}

	get supportsPairing(): boolean {
		return this.host.supportsPairing;
	}

	discover(): Promise<string[]> {
		return this.host.discover();
	}

	async pair(origin: string, code: string): Promise<void> {
		if (!this.supportsPairing) throw unavailable();
		const saved = await this.host.pair(origin, code).catch(() => {
			throw new Error(localize('sessions.cloud.pairFailed', 'Pairing failed. Check the server and code, or run ash-cloud pair on the server for a new code.'));
		});
		this.temporaryOrigin = saved ? undefined : origin;
		await this.configuration.updateValue(CloudServerSettingId, origin, ConfigurationTarget.USER_LOCAL);
	}

	async select(origin: string | undefined): Promise<void> {
		if (origin) await verifyCloudServer(origin);
		if (!origin || origin !== this.origin) {
			await this.forget();
			await this.configuration.updateValue(CloudServerSettingId, origin ?? '', ConfigurationTarget.USER_LOCAL);
		}
	}

	private async forget(): Promise<void> {
		await this.host.forget();
		this.temporaryOrigin = undefined;
	}

	async authorize(origin: string, token: string): Promise<void> {
		if (origin !== this.origin) throw unavailable();
		if (!token) return this.forget();
		if (!cloudToken.test(token)) throw new Error(localize('sessions.cloud.keyFormat', 'Enter the 64-character admin key.'));
		await verifyCloudServer(origin);
		if (origin !== this.origin) throw unavailable();
		await verifyCloudAdmin(origin, token);
		if (origin !== this.origin) throw unavailable();
		const saved = await this.host.save(origin, token);
		this.temporaryOrigin = saved ? undefined : origin;
	}

	async getManagement(): Promise<ICloudManagement | undefined> {
		const origin = this.origin;
		if (!origin) return undefined;
		await verifyCloudServer(origin);
		const token = await this.host.load(origin);
		if (!token || this.origin !== origin) return undefined;
		await verifyCloudAdmin(origin, token);
		if (this.origin !== origin) return undefined;
		// A picker can outlive a disconnect or a server change. Recheck before each request.
		return new CloudClient(origin, async () => {
			const current = await this.host.load(origin);
			if (!current || origin !== this.origin) throw unavailable();
			return current;
		});
	}
}
