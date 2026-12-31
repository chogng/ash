import type { AccountLoginMethod } from '../../../../platform/accounts/common/accountService.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';

export type GitHubAccessRequest = Extract<AccountLoginMethod, { type: 'gitHubAccess'; }>;

/** Window-scoped GitHub account connection and authorization presentation. */
export interface IGitHubConnectionService {
	readonly _serviceBrand: undefined;
	readonly isConnecting: boolean;
	/** Access upgrades wait for the exact login to finish so callers can recheck the selected account. */
	connect(target?: string | GitHubAccessRequest): Promise<void>;
	cancel(): Promise<void>;
}

export const IGitHubConnectionService = createServiceIdentifier<IGitHubConnectionService>('gitHubConnectionService');
