import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

/** Window-scoped GitHub account connection and authorization presentation. */
export interface IGitHubConnectionService {
	readonly _serviceBrand: undefined;
	readonly isConnecting: boolean;
	connect(host?: string): Promise<void>;
	cancel(): Promise<void>;
}

export const IGitHubConnectionService = createServiceIdentifier<IGitHubConnectionService>('gitHubConnectionService');
