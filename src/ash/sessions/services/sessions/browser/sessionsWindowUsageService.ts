import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

const windowOpenCountKey = 'sessions.diagnostics.windowOpenCount';

export const ISessionsWindowUsageService = createServiceIdentifier<ISessionsWindowUsageService>('sessionsWindowUsageService');

export interface ISessionsWindowUsageService {
	readonly _serviceBrand: undefined;
	readonly windowOpenCount: number;
	readonly hadPriorWindowOpen: boolean;
}

/** Shares one machine-local start count across the window's diagnostics and usage consumers. */
export class SessionsWindowUsageService implements ISessionsWindowUsageService {
	declare readonly _serviceBrand: undefined;
	readonly windowOpenCount: number;

	constructor(@IStorageService storage: IStorageService) {
		const previous = storage.getNumber(windowOpenCountKey, StorageScope.APPLICATION, 0);
		this.windowOpenCount = Number.isSafeInteger(previous) && previous >= 0 && previous < Number.MAX_SAFE_INTEGER ? previous + 1 : 1;
		storage.store(windowOpenCountKey, this.windowOpenCount, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	get hadPriorWindowOpen(): boolean { return this.windowOpenCount > 1; }
}
