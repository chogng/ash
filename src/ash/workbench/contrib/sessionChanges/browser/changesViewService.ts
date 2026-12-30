import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { localize } from '../../../../nls.js';
import type { ChangesSelection, IChangesPickerState, IChangesRepository, IChangesViewService } from '../../sessions/common/changesViewService.js';
import type { MultiDiffEditorInputItem } from '../../multiDiffEditor/browser/multiDiffEditorInput.js';
import type { ISessionChangesEditorOptions } from '../../../services/sessions/common/sessionChangesService.js';

export const ChangesHasRepositoriesContext = 'sessions.changesHasRepositories';

export function changesScopeLabel(scope: ChangesSelection['scope']): string {
	switch (scope) {
		case 'all': return localize('sessions.changes.allChanges', 'All Changes');
		case 'turn': return localize('sessions.changes.chooseTurn', 'Changes from Turn');
		case 'uncommitted': return localize('sessions.changes.uncommittedChanges', 'Uncommitted Changes');
		case 'branch': return localize('sessions.changes.compareAgainst', 'Compare Against…');
	}
}

/** Header state is scoped to the pane, even when two panes follow the same conversation. */
export class ChangesViewModel {
	private readonly header = observableValue<IChangesPickerState>(this, {
		scope: 'all', label: changesScopeLabel('all'), repositories: [], draft: false, pending: false,
	});
	readonly state = this.header;
	private resource?: URI;
	private selected: ChangesSelection = { scope: 'all' };
	get selection(): ChangesSelection { return this.selected; }
	get isGit(): boolean { return this.selected.scope === 'branch' || this.selected.scope === 'uncommitted'; }

	constructor(private readonly service: IChangesViewService) { }

	bind(resource: URI, explicit: ISessionChangesEditorOptions['changesetSelection']): void {
		this.resource = resource;
		const draft = resource.path.startsWith('/draft/');
		this.selected = draft ? { scope: 'all' } : !explicit ? this.service.getSelection(resource)
			: explicit.kind === 'turn' ? { scope: 'turn', turnId: explicit.turnId }
				: { scope: 'all', repositoryId: explicit.kind === 'id' ? explicit.repositoryId : undefined };
		const scope = draft ? 'uncommitted' : explicit?.kind === 'transient' || (explicit?.kind === 'id' && explicit.id) ? 'turn' : this.selected.scope;
		const label = explicit?.kind === 'transient' ? explicit.changeset.label : this.label(scope);
		this.header.set({ scope, label, draft, repositoryId: this.selected.repositoryId, repositories: [], pending: true });
	}

	select(selection: ChangesSelection): void {
		if (!this.resource) return;
		this.service.setSelection(this.resource, selection);
		this.selected = selection;
		this.header.set({ scope: selection.scope, label: this.label(selection.scope), repositoryId: selection.repositoryId, repositories: [], draft: false, pending: true });
	}

	private label(scope: ChangesSelection['scope']): string {
		return this.selected.scope === 'branch'
			? localize('sessions.changes.branchComparison', '{0} → working tree', this.selected.baseRef.replace(/^refs\/(heads|remotes)\//, ''))
			: changesScopeLabel(scope);
	}

	begin(): void {
		this.header.set({ ...this.header.get(), pending: true, summary: undefined });
	}

	finish(items: readonly MultiDiffEditorInputItem[] | undefined, repositories: readonly IChangesRepository[], label?: string): void {
		const previous = this.header.get();
		let additions = 0, deletions = 0;
		const complete = items?.every(item => {
			const stats = item.fileList?.statistics;
			if (stats) { additions += stats.additions; deletions += stats.deletions; return true; }
			if (item.binary) return true;
			if (!item.alignment || item.unavailableMessage) return false;
			for (const [a, b, c, d] of item.alignment.spans) {
				if (item.modified.initialText) additions += d - c;
				if (item.original.initialText) deletions += b - a;
			}
			return true;
		});
		const summary = items && { files: items.length, ...(complete && { additions, deletions }) };
		this.header.set({ ...previous, label: label ?? previous.label, pending: false, repositories, summary });
	}
}

const stateKey = 'changesView.sessionViewState';

interface StoredChangesState {
	readonly version: 1;
	readonly sections?: unknown;
	readonly reviewed: readonly string[];
}

/** A conversation owns its comparison selection. Each repository keeps its own base. */
export class ChangesViewService extends Disposable implements IChangesViewService {
	declare readonly _serviceBrand: undefined;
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

	private selectionKey(resource: URI): string {
		return 'changesView.selection.' + JSON.stringify([resource.authority, resource.path, new URLSearchParams(resource.query).get('thread')]);
	}

	getSelection(resource: URI): ChangesSelection {
		const raw = this.storage.get(this.selectionKey(resource), StorageScope.WORKSPACE);
		const value = raw && parseStoredChangesState(raw);
		if (value) {
			const repositoryId = typeof value.repositoryId === 'string' ? value.repositoryId : undefined;
			if (value.scope === 'all') return { scope: 'all', repositoryId };
			if (value.scope === 'turn' && typeof value.turnId === 'string') return { scope: 'turn', turnId: value.turnId, repositoryId };
			if (value.scope === 'uncommitted' && repositoryId) return { scope: 'uncommitted', repositoryId };
			if (value.scope === 'branch' && repositoryId && typeof value.baseRef === 'string') return { scope: 'branch', repositoryId, baseRef: value.baseRef };
		}
		return { scope: 'all' };
	}

	setSelection(resource: URI, selection: ChangesSelection): void {
		const key = this.selectionKey(resource);
		if (selection.scope === 'branch') {
			this.storage.store(key + '.' + selection.repositoryId, selection.baseRef, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		this.storage.store(key, JSON.stringify({ version: 1, ...selection }), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	getBaseBranch(resource: URI, repositoryId: string): string | undefined {
		return this.storage.get(this.selectionKey(resource) + '.' + repositoryId, StorageScope.WORKSPACE);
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
