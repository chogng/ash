import type { Event } from '../../../../base/common/event.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { readStoredOrder, resolveSectionOrder, storeReorderedIds } from '../common/sessionsListStorage.js';

export interface ISessionSectionOrderService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	getOrder(scope: string, visibleIds: readonly string[]): readonly string[];
	reorder(scope: string, visibleIds: readonly string[], id: string, targetId: string, position?: 'before' | 'after'): void;
}

export const ISessionSectionOrderService = createServiceIdentifier<ISessionSectionOrderService>('sessionSectionOrderService');

const sectionOrderPrefix = 'sessions.list.sectionOrder.';

export class SessionSectionOrderService implements ISessionSectionOrderService {
	declare readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;

	constructor(@IStorageService private readonly storage: IStorageService) {
		this.onDidChange = (listener, thisArgs, disposables) => storage.onDidChangeValue(event => {
			if (event.scope === StorageScope.PROFILE && event.key.startsWith(sectionOrderPrefix)) {
				listener.call(thisArgs);
			}
		}, undefined, disposables);
	}

	getOrder(scope: string, visibleIds: readonly string[]): readonly string[] {
		return resolveSectionOrder(readStoredOrder(this.storage, sectionOrderPrefix + scope), visibleIds);
	}

	reorder(scope: string, visibleIds: readonly string[], id: string, targetId: string, position?: 'before' | 'after'): void {
		storeReorderedIds(this.storage, sectionOrderPrefix + scope, visibleIds, id, targetId, position);
	}
}
