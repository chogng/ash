import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const IAshCloudHost = createServiceIdentifier<IAshCloudHost>('ashCloudHost');

/** Device capabilities. Pairing and saving report whether secure storage persisted the credential. */
export interface IAshCloudHost {
	readonly _serviceBrand: undefined;
	discover(): Promise<string[]>;
	pair(origin: string, code: string): Promise<boolean>;
	load(origin: string): Promise<string | undefined>;
	save(origin: string, token: string): Promise<boolean>;
	forget(): Promise<void>;
}
