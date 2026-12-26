import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import type { SessionsListMode } from '../sessionsListModelService.js';

/** One profile record per sidebar. Read the latest snapshot before writing to preserve other windows' changes. */
export class SessionsListStateStorage {
	private readonly key: string;
	private snapshot: string | undefined;
	private readonly states = new Map<string, boolean>();

	constructor(mode: SessionsListMode, private readonly storage: IStorageService) {
		this.key = 'sessionsListControl.sectionCollapseState.' + mode;
	}

	affects(scope: StorageScope, key: string): boolean {
		return scope === StorageScope.PROFILE && key === this.key;
	}

	private load(): void {
		const raw = this.storage.get(this.key, StorageScope.PROFILE);
		if (this.snapshot === raw) return;
		this.snapshot = raw;
		this.states.clear();
		if (!raw) return;
		try {
			const stored: unknown = JSON.parse(raw);
			if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return;
			for (const [id, collapsed] of Object.entries(stored)) {
				if (typeof collapsed === 'boolean') this.states.set(id, collapsed);
			}
		} catch {
			// An unreadable preference leaves the tree at its default expansion.
		}
	}

	getSavedCollapseState(id: string, fallback = false): boolean {
		this.load();
		return this.states.get(id) ?? fallback;
	}

	saveSectionCollapseState(id: string, collapsed: boolean): void {
		this.saveBulkCollapseState([id], collapsed);
	}

	saveBulkCollapseState(ids: Iterable<string>, collapsed: boolean): void {
		this.load();
		const next = new Map(this.states);
		let changed = false;
		for (const id of ids) {
			if (next.get(id) === collapsed) continue;
			next.set(id, collapsed);
			changed = true;
		}
		if (changed) this.storage.store(this.key, JSON.stringify(Object.fromEntries(next)), StorageScope.PROFILE, StorageTarget.USER);
	}
}
