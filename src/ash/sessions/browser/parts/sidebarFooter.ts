import type { IAction } from '../../../base/common/actions.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import { localize } from '../../../nls.js';
import type { IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { ContextKeyExpr } from '../../../platform/contextkey/common/contextkey.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../platform/storage/common/storage.js';

const accountsKey = 'workbench.activity.showAccounts';
const inboxKey = 'workbench.activity.showInbox';
const items = [
	{ key: accountsKey, label: localize('workbench.accounts', 'Accounts') },
	{ key: inboxKey, label: localize({ bundle: 'ash.sessions', key: 'sessions.inbox.title' }, 'Inbox') },
];

export const accountsVisible = ContextKeyExpr.has(accountsKey);
export const inboxVisible = ContextKeyExpr.has(inboxKey);

function visible(storage: IStorageService, key: string): boolean {
	return storage.getBoolean(key, StorageScope.PROFILE, true);
}

export function bindSidebarFooterVisibility(context: IContextKeyService, storage: IStorageService): IDisposable {
	const keys = new Map(items.map(({ key }) => [key, context.createKey(key, visible(storage, key))]));
	return storage.onDidChangeValue(({ scope, key }) => {
		if (scope === StorageScope.PROFILE) keys.get(key)?.set(visible(storage, key));
	});
}

export function isSidebarFooterToggle(action: IAction): boolean {
	return items.some(item => item.key === action.id);
}

export function sidebarFooterActions(storage: IStorageService): IAction[] {
	return items.map(({ key, label }) => ({
		id: key, label, tooltip: '', enabled: true, checked: visible(storage, key),
		run: () => storage.store(key, !visible(storage, key), StorageScope.PROFILE, StorageTarget.USER),
	}));
}
