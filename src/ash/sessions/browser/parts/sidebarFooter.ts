import type { IAction } from '../../../base/common/actions.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import type { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../platform/storage/common/storage.js';

const accountsKey = 'workbench.activity.showAccounts';

export const accountsVisible = ContextKeyExpr.has(accountsKey);

function visible(storage: IStorageService): boolean {
	return storage.getBoolean(accountsKey, StorageScope.PROFILE, true);
}

export function bindSidebarFooterVisibility(context: IContextKeyService, storage: IStorageService): IDisposable {
	const accounts = context.createKey(accountsKey, visible(storage));
	return storage.onDidChangeValue(({ scope, key }) => {
		if (scope === StorageScope.PROFILE && key === accountsKey) accounts.set(visible(storage));
	});
}

export function isSidebarFooterToggle(action: IAction): boolean {
	return action.id === accountsKey;
}

export function sidebarFooterActions(storage: IStorageService): IAction[] {
	return [{
		id: accountsKey, label: localize('workbench.accounts', 'Accounts'), tooltip: '', enabled: true, checked: visible(storage),
		run: () => storage.store(accountsKey, !visible(storage), StorageScope.PROFILE, StorageTarget.USER),
	}];
}
