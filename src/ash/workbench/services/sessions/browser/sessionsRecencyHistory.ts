import { observableSignalFromEvent, type IReader } from '../../../../base/common/observable.js';
import { isRecord } from '../../../../base/common/types.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../../../platform/storage/common/storage.js';
import type { SessionId, ThreadId } from '../common/session.js';

export interface SessionRecencyEntry {
	readonly sessionId: SessionId;
	readonly threadId: ThreadId;
}

export function getRecencyEntryKey(entry: SessionRecencyEntry): string {
	return JSON.stringify([entry.sessionId, entry.threadId]);
}

type CustomViewVisit = { readonly kind: 'customView'; readonly id: string; readonly state?: string; };
type RecentVisit = SessionRecencyEntry | CustomViewVisit;

function visitKey(visit: RecentVisit): string {
	return 'kind' in visit ? JSON.stringify([visit.kind, visit.id, visit.state]) : getRecencyEntryKey(visit);
}

const storageKey = 'sessions.recencyHistory';
const viewedPrefix = 'sessions.lastViewed.';
const limit = 100;

export function createLastViewedReader(storage: IStorageService) {
	const changed = observableSignalFromEvent('lastViewed', listener => storage.onDidChangeValue(event => {
		if (event.scope === StorageScope.WORKSPACE && event.key.startsWith(viewedPrefix)) listener(event);
	}));
	return (entry: SessionRecencyEntry, reader?: IReader): number | undefined => {
		changed.read(reader);
		const timestamp = storage.getNumber(viewedPrefix + getRecencyEntryKey(entry), StorageScope.WORKSPACE);
		return typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0 ? timestamp : undefined;
	};
}

/** Workspace-local MRU for durable conversations and custom views, independent of the window's traversal cursor. */
export class SessionsRecencyHistory {
	private history: readonly RecentVisit[];
	readonly getLastViewedAt;

	constructor(private readonly storage: IStorageService, private readonly stateScope?: string) {
		this.history = this.load();
		this.getLastViewedAt = createLastViewedReader(storage);
	}

	get entries(): readonly RecentVisit[] {
		return this.history;
	}

	markOpened(entry: RecentVisit): void {
		const key = visitKey(entry);
		if (!('kind' in entry)) this.markViewed(entry);
		if (this.history[0] && visitKey(this.history[0]) === key) {
			return;
		}
		this.history = [entry, ...this.history.filter(candidate => visitKey(candidate) !== key)].slice(0, limit);
		this.save();
	}

	remove(sessionId: SessionId, threadId?: ThreadId): void {
		const kept = this.history.filter(entry => 'kind' in entry || entry.sessionId !== sessionId
			|| threadId !== undefined && entry.threadId !== threadId);
		if (kept.length !== this.history.length) {
			this.history = kept;
			this.save();
		}
		// A thread may have been viewed without opening it explicitly, or have aged out of the MRU.
		if (threadId !== undefined) {
			this.storage.remove(viewedPrefix + getRecencyEntryKey({ sessionId, threadId }), StorageScope.WORKSPACE);
		} else {
			const prefix = `${viewedPrefix}[${JSON.stringify(sessionId)},`;
			for (const key of this.storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)) {
				if (key.startsWith(prefix)) this.storage.remove(key, StorageScope.WORKSPACE);
			}
		}
	}

	private save(): void {
		this.storage.store(this.key, JSON.stringify(this.history), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	markViewed(entry: SessionRecencyEntry, timestamp = Date.now()): void {
		if (Number.isFinite(timestamp) && timestamp > (this.getLastViewedAt(entry) ?? 0)) {
			this.storage.store(viewedPrefix + getRecencyEntryKey(entry), timestamp, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}


	private get key(): string { return this.stateScope ? `${storageKey}.${this.stateScope}` : storageKey; }

	private load(): readonly RecentVisit[] {
		try {
			const value: unknown = JSON.parse(this.storage.get(this.key, StorageScope.WORKSPACE) ?? this.storage.get(storageKey, StorageScope.WORKSPACE) ?? '[]');
			if (!Array.isArray(value)) {
				return [];
			}
			const entries = new Map<string, RecentVisit>();
			for (const item of value) {
				if (!isRecord(item)) continue;
				let entry: RecentVisit;
				if (item.kind === 'customView' && typeof item.id === 'string' && item.id
					&& (item.state === undefined || typeof item.state === 'string')) {
					entry = { kind: 'customView', id: item.id, state: item.state };
				} else if (typeof item.sessionId === 'string' && item.sessionId && typeof item.threadId === 'string' && item.threadId) {
					entry = { sessionId: item.sessionId, threadId: item.threadId };
				} else {
					continue;
				}
				entries.set(visitKey(entry), entry);
				if (entries.size === limit) break;
			}
			return [...entries.values()];
		} catch {
			return [];
		}
	}
}
