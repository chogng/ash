import type { DeviceClient } from './cloudDevices.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const cloudChannelName = 'cloud';
export const ICloudHostService = createServiceIdentifier<ICloudHostService>('cloudHostService');

export type AccountRequest =
	| { kind: 'options'; directory: string }
	| { kind: 'code'; directory: string; email: string; purpose: 'reset' }
	| { kind: 'login'; directory: string; email: string; password: string; code?: string }
	| { kind: 'reset'; directory: string; email: string; password: string; code: string }
	| { kind: 'logout'; accountId: string }
	| { kind: 'password'; accountId: string; password: string; newPassword: string };

export interface AccountResult {
	readonly status: number;
	readonly registrationOpen?: boolean;
	readonly mailReady?: boolean;
}

export interface PersonalSession {
	readonly accountId: string;
	readonly email: string;
	readonly origin: string;
	readonly token: string;
}

/** Device capabilities. Pairing and saving report whether secure storage persisted the credential. */
export interface ICloudHostService {
	readonly _serviceBrand: undefined;
	readonly device?: DeviceClient;
	readonly supportsPairing: boolean;
	/** The packaged entry is the default. Unconfigured builds prompt for an explicit HTTPS entry. */
	accountDirectory?(): Promise<string | undefined>;
	account?(request: AccountRequest): Promise<AccountResult>;
	personal?(refresh?: boolean): Promise<PersonalSession | undefined>;
	discover(): Promise<string[]>;
	pair(origin: string, code: string): Promise<boolean>;
	load(origin: string): Promise<string | undefined>;
	save(origin: string, token: string): Promise<boolean>;
	forget(): Promise<void>;
}
