import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';

const prefix = 'chat.editorUsage.';
const providers = ['local', 'remote', 'other'] as const;

/** Machine-local editor aggregates shared with the Agents window. Never store conversation identities. */
export class EditorChatUsage {
	constructor(private readonly storage: IStorageService) { }

	private read(key: string): number {
		const value = this.storage.getNumber(prefix + key, StorageScope.APPLICATION, 0);
		return Number.isSafeInteger(value) && value > 0 ? value : 0;
	}

	private increment(key: string): void {
		this.storage.store(prefix + key, Math.min(Number.MAX_SAFE_INTEGER, this.read(key) + 1), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	recordSubmission(provider: typeof providers[number], isNewSession: boolean, sameWindow: boolean, acrossWindows: boolean, now = Date.now()): void {
		if (isNewSession) this.increment('sessions.' + provider);
		this.increment('messages');
		if (sameWindow) this.increment('messagesWithOtherSessionInProgress');
		if (sameWindow || acrossWindows) this.increment('messagesWithOtherSessionInProgressAcrossWindows');
		this.storage.store(prefix + 'lastMessageDate', Math.max(now, this.read('lastMessageDate')), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	getTelemetry(now = Date.now()) {
		const counts: Record<string, number> = {};
		for (const provider of providers) {
			const count = this.read('sessions.' + provider);
			if (count) counts[provider] = count;
		}
		const editorMessages = this.read('messages');
		const last = this.read('lastMessageDate');
		return {
			editorSessionsByProvider: JSON.stringify(counts),
			editorMessages,
			editorMessagesWithOtherSessionInProgress: this.read('messagesWithOtherSessionInProgress'),
			editorMessagesWithOtherSessionInProgressAcrossWindows: this.read('messagesWithOtherSessionInProgressAcrossWindows'),
			editorLastMessageSecondsAgo: editorMessages && last ? Math.max(0, Math.floor((now - last) / 1000)) : undefined,
		};
	}
}
