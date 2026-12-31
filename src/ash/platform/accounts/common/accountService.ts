import type { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

interface AccountProviderPresentation {
	readonly label: () => string;
	readonly loginMethod?: AccountLoginMethod;
}

const accountProviders = new Map<string, AccountProviderPresentation>();

export function registerAccountProviderPresentation(provider: string, presentation: AccountProviderPresentation): void {
	if (accountProviders.has(provider)) throw new Error(`Account provider label already registered: ${provider}`);
	accountProviders.set(provider, presentation);
}

export function getAccountProviderLabel(provider: string): string | undefined {
	return accountProviders.get(provider)?.label();
}

export function getAccountProviderPresentations(): ReadonlyMap<string, AccountProviderPresentation> {
	return accountProviders;
}

export type AccountStatus = 'ready' | 'reauthenticationRequired' | 'unavailable';

export interface Account {
	readonly provider: string;
	readonly accountId: string;
	readonly email?: string;
	readonly displayName?: string;
	readonly organization?: string;
	readonly plan?: string;
	readonly status: AccountStatus;
	readonly credentialRevision: bigint;
}

export interface AccountState {
	readonly revision: bigint;
	readonly accounts: readonly Account[];
}

/** A provider-reported quota window. Reset timestamps are Unix seconds. */
interface AccountRateLimitWindow {
	readonly usedPercent: number;
	readonly windowSeconds: number;
	readonly resetsAt: number | null;
}

export interface SubscriptionQuotaLimit {
	readonly id: string;
	readonly name: string | null;
	readonly model: string | null;
	readonly allowed: boolean | null;
	readonly limitReached: boolean | null;
	readonly primary: AccountRateLimitWindow | null;
	readonly secondary: AccountRateLimitWindow | null;
}

export interface ProviderSubscriptionRenewal {
	readonly scope: string;
	readonly enabled: boolean;
}

/** Subscription data from a connection managed by an external client. */
export interface ProviderSubscriptionQuota {
	readonly plan: string | null;
	readonly membershipStatus: AccountStatus | null;
	readonly monthly: {
		readonly usedPercent: number;
		readonly codeUsedPercent: number | null;
		readonly expiresAt: number | null;
	} | null;
	readonly limits: readonly SubscriptionQuotaLimit[];
	readonly renewal: ProviderSubscriptionRenewal | null;
}

/** Subscription limits are independent of conversation token accounting. Null means not reported. */
export interface AccountRateLimits {
	readonly provider: string;
	readonly accountId: string;
	readonly plan: string | null;
	readonly limits: readonly SubscriptionQuotaLimit[];
	readonly credits: {
		readonly hasCredits: boolean;
		readonly unlimited: boolean;
		readonly balance: string | null;
	} | null;
	readonly xai: {
		readonly allowed: boolean | null;
		readonly message: string | null;
		readonly usedPercent: number | null;
		readonly periodType: string | null;
		readonly periodStart: string | null;
		readonly periodEnd: string | null;
		readonly prepaidCents: string | null;
		readonly onDemandEnabled: boolean | null;
		readonly onDemandUsedCents: string | null;
		readonly onDemandCapCents: string | null;
		readonly unifiedBilling: boolean | null;
	} | null;
}

export type AccountLoginMethod =
	| { readonly type: 'openAiChatGptBrowser'; }
	| { readonly type: 'openAiChatGptDeviceCode'; }
	| { readonly type: 'provider'; readonly provider: string; readonly method: string; }
	| { readonly type: 'kimiDeviceCode'; }
	| { readonly type: 'xaiDeviceCode'; }
	| { readonly type: 'bigModelBrowser'; }
	| { readonly type: 'zaiBrowser'; }
	| { readonly type: 'bigModelStartPlanBrowser'; }
	| { readonly type: 'zaiStartPlanBrowser'; }
	| { readonly type: 'gitHubBrowser'; }
	| { readonly type: 'gitHubAccess'; readonly accountId: string; readonly access: 'repository' | 'notifications'; }
	| { readonly type: 'gitHubEnterpriseBrowser'; readonly host: string; };

export type AccountLoginChallenge =
	| { readonly type: 'connected'; readonly loginId: string; }
	| { readonly type: 'browser'; readonly loginId: string; readonly authorizationUrl: string; }
	| { readonly type: 'deviceCode'; readonly loginId: string; readonly verificationUrl: string; readonly userCode: string; };

export type AccountLoginCompletionStatus =
	| { readonly type: 'succeeded'; }
	| { readonly type: 'cancelled'; }
	| { readonly type: 'failed'; readonly failure: { readonly code: string; readonly message: string; }; };

export interface AccountLoginCompletion {
	readonly loginId: string;
	readonly status: AccountLoginCompletionStatus;
	readonly account: AccountState;
}

/** Frontend account state and provider-scoped authentication commands. */
export interface IAccountService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeAccounts: Event<AccountState>;
	readonly onDidCompleteLogin: Event<AccountLoginCompletion>;
	read(): Promise<AccountState>;
	readRateLimits(provider: string, accountId: string, signal?: AbortSignal): Promise<AccountRateLimits>;
	startLogin(method: AccountLoginMethod): Promise<AccountLoginChallenge>;
	cancelLogin(loginId: string): Promise<void>;
	logout(provider: string, accountId?: string): Promise<void>;
}

export const IAccountService = createServiceIdentifier<IAccountService>('accountService');
