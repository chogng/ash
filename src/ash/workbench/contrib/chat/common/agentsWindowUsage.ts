import { isWeb } from '../../../../base/common/platform.js';
import { AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY, AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY } from '../../../../platform/chat/common/agentsWindowInvitation.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';

/** Desktop main serializes invitation history across windows. Only web owns these writes here. */
export class AgentsWindowUsage {
	private accepted = 0;

	constructor(private readonly storage: IStorageService, private readonly ownsHistory = isWeb) { }

	get createdSessionCount(): number {
		const shared = this.storage.getNumber(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, StorageScope.APPLICATION, 0);
		return Number.isSafeInteger(shared) ? Math.max(this.accepted, shared) : this.accepted;
	}

	get lastSessionCreated(): number | undefined {
		return this.storage.getNumber(AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY, StorageScope.APPLICATION);
	}

	recordSessionCreated(now = Date.now(), previousCount = 0): number {
		// The accepted request event precedes the desktop main process's asynchronous acknowledgement.
		this.accepted = Math.min(Number.MAX_SAFE_INTEGER, Math.max(this.createdSessionCount, previousCount) + 1);
		if (this.ownsHistory) {
			this.storage.store(AGENTS_WINDOW_LAST_SESSION_CREATED_STORAGE_KEY, now, StorageScope.APPLICATION, StorageTarget.MACHINE);
			this.storage.store(AGENTS_WINDOW_TOTAL_SESSIONS_STORAGE_KEY, this.accepted, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		return this.accepted;
	}
}
