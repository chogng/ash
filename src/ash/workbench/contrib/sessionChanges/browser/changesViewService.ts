import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import type { IChangesViewService } from '../../sessions/common/changesViewService.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';

const stateKey = 'changesView.sessionViewState';

interface StoredChangesState {
	readonly version: 1;
	readonly sections?: unknown;
	readonly reviewed: readonly string[];
}

/** Persists revision-specific review markers for the Changes editor. */
export class ChangesViewService extends Disposable implements IChangesViewService {
	private readonly reviewed = observableValue<ReadonlySet<string>>(this, new Set());
	public readonly reviewedFilesObs = this.reviewed;

	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IContextKeyService context: IContextKeyService,
	) {
		super();
		this.restoreState();
		this._register(storage.onDidChangeValue(event => {
			if (event.external && event.key === stateKey && event.scope === StorageScope.WORKSPACE) { this.restoreState(); }
		}));
		const reviewedResources = context.createKey<readonly string[]>('sessions.changesReviewedFiles', []);
		const updateReviewed = (): void => reviewedResources.set([...this.reviewed.get()].flatMap(resource => [resource, `${resource}&side=before`, `${resource}&side=after`]));
		this._register(this.reviewed.onDidChange(updateReviewed));
		this._register(toDisposable(() => reviewedResources.reset()));
		updateReviewed();
	}

	public setChangesetFilesReviewState(resources: readonly URI[], reviewed: boolean): void {
		if (this.isDisposed) { return; }
		const next = new Set(this.reviewed.get());
		for (const resource of resources) {
			if (reviewed) { next.add(resource.toString()); }
			else { next.delete(resource.toString()); }
		}
		while (next.size > 4096) { next.delete(next.values().next().value!); }
		this.reviewed.set(next);
		this.saveState();
	}

	private saveState(): void {
		// Preserve the legacy Checks field until the GitHub contribution finishes migrating it.
		const sections = parseStoredChangesState(this.storage.get(stateKey, StorageScope.WORKSPACE))?.sections;
		const state: StoredChangesState = {
			version: 1,
			...(sections === undefined ? {} : { sections }), reviewed: [...this.reviewed.get()],
		};
		this.storage.store(stateKey, JSON.stringify(state), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private restoreState(): void {
		const stored = this.storage.get(stateKey, StorageScope.WORKSPACE);
		const state: StoredChangesState | undefined = stored === undefined ? { version: 1, reviewed: [] } : readChangesState(stored);
		// Invalid cache data must not partially replace a valid live snapshot.
		if (!state) { return; }
		this.reviewed.set(new Set(state.reviewed));
	}
}

function readChangesState(stored: string): StoredChangesState | undefined {
	try {
		const value = parseStoredChangesState(stored);
		if (!value) { return undefined; }
		const strings = (candidate: unknown): candidate is string[] => Array.isArray(candidate) && candidate.every(item => typeof item === 'string');
		if (!strings(value.reviewed) || value.reviewed.length > 4096 || new Set(value.reviewed).size !== value.reviewed.length) { return undefined; }
		for (const key of value.reviewed) {
			const resource = URI.parse(key);
			const query = new URLSearchParams(resource.query);
			if ((resource.scheme === 'ash-worktree-git-diff' || resource.scheme === 'ash-session-git-diff')
				&& resource.path.startsWith('/') && /^-?\d+$/u.test(query.get('revision') ?? '') && !query.has('side')) { continue; }
			if (resource.scheme === 'ash-thread-change' && resource.path.startsWith('/') && query.get('session') && query.get('thread') && query.get('revision') && query.get('repository') && !query.has('side')) { continue; }
			const revision = Number(query.get('revision'));
			if (resource.scheme !== 'ash-turn-diff' || !/^\/[^/]+\/.+/u.test(resource.path) || !query.get('session') || !query.get('thread')
				|| !query.get('revision') || !Number.isSafeInteger(revision) || revision < 0 || query.has('side')) { return undefined; }
		}
		return value as unknown as StoredChangesState;
	} catch { return undefined; }
}

function parseStoredChangesState(stored: string | undefined): Record<string, unknown> | undefined {
	if (stored === undefined) return undefined;
	try {
		const value: unknown = JSON.parse(stored);
		return isRecord(value) && value.version === 1 ? value : undefined;
	} catch { return undefined; }
}
