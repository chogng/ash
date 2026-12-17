import { getAccountProviderPresentations, type Account, type AccountLoginMethod, type IAccountService } from '../../../../platform/accounts/common/accountService.js';
import type { ModelProviderCredentialStatus } from '../../../../platform/models/common/agentModels.js';
import type { ILanguageModelsService } from '../../../../workbench/contrib/chat/common/languageModels.js';

const loginMethods = new Map<string, AccountLoginMethod>([
	['chatgpt-subscription', { type: 'openAiChatGptBrowser' }],
	['kimi-subscription', { type: 'kimiDeviceCode' }],
	['xai-subscription', { type: 'xaiDeviceCode' }],
	['bigmodel-coding-plan', { type: 'bigModelBrowser' }],
	['zai-coding-plan', { type: 'zaiBrowser' }],
	['bigmodel-start-plan', { type: 'bigModelStartPlanBrowser' }],
	['zai-start-plan', { type: 'zaiStartPlanBrowser' }],
	['github', { type: 'gitHubBrowser' }],
]);

export function accountLoginMethod(provider: string): AccountLoginMethod | undefined {
	return loginMethods.get(provider) ?? getAccountProviderPresentations().get(provider)?.loginMethod;
}

export function isSubscriptionConnection(provider: ModelProviderCredentialStatus): boolean {
	return provider.access === 'subscription' && (!!accountLoginMethod(provider.connection) || provider.connection === 'kimi-desktop');
}

/** Desktop reuse belongs to Ash. Only Ash-managed credentials support account/logout. */
export function disconnectAccount(account: Account | 'kimi-desktop', accounts: IAccountService, models: ILanguageModelsService): Promise<void> {
	return account === 'kimi-desktop'
		? models.setProviderSubscriptionReuse(account, false)
		: accounts.logout(account.provider, account.accountId);
}
