import type { DeviceClient } from './cloudDevices.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const cloudChannelName = 'cloud';
export const ICloudHostService = createServiceIdentifier<ICloudHostService>('cloudHostService');

/** Device capabilities. Pairing and saving report whether secure storage persisted the credential. */
export interface ICloudHostService {
	readonly _serviceBrand: undefined;
	readonly device?: DeviceClient;
	readonly supportsPairing: boolean;
	discover(): Promise<string[]>;
	pair(origin: string, code: string): Promise<boolean>;
	load(origin: string): Promise<string | undefined>;
	save(origin: string, token: string): Promise<boolean>;
	forget(): Promise<void>;
}
