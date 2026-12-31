import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { ICloudHostService } from '../common/cloudHost.js';

/** The web host keeps the administrator key only for this window. */
export class BrowserCloudHostService implements ICloudHostService {
	declare readonly _serviceBrand: undefined;
	readonly supportsPairing = false;
	private credential?: { origin: string; token: string; };

	async discover(): Promise<string[]> { return []; }
	async pair(): Promise<boolean> { throw new Error('Pairing requires Ash Desktop'); }

	async load(origin: string): Promise<string | undefined> {
		return this.credential?.origin === origin ? this.credential.token : undefined;
	}

	async save(origin: string, token: string): Promise<boolean> {
		this.credential = { origin, token };
		return false;
	}

	async forget(): Promise<void> {
		this.credential = undefined;
	}
}

registerSingleton(ICloudHostService, BrowserCloudHostService, InstantiationType.Delayed);
