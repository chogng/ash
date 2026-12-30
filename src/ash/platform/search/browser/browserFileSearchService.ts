import { match } from '../../../base/common/glob.js';
import { fuzzyScoreValue } from '../../../base/common/fuzzyScorer.js';
import { CancellationError, illegalArgument } from '../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { LRUCache } from '../../../base/common/map.js';
import type { URI } from '../../../base/common/uri.js';
import { IWorkspaceContextService } from '../../workspace/common/workspace.js';
import { FileKind, IFileService } from '../../files/common/files.js';
import type { FileFuzzyQuery, FileSearchDirectory, FileSearchQuery, FileSearchResult, IFileSearchService } from '../common/fileSearch.js';

const inventoryLimit = 100_000;
const inventoryLifetime = 15_000;

/** Discovers only browser-granted resources when this runtime has no App Server. */
export class BrowserFileSearchService extends Disposable implements IFileSearchService {
	declare readonly _serviceBrand: undefined;
	private readonly inventories = new Map<string, {
		readonly resources: DisposableStore;
		readonly paths: { path: string; resource: URI; }[];
		readonly rankings: LRUCache<string, FileSearchResult>;
		readonly created: number;
		complete: boolean;
	}>();

	constructor(
		@IFileService private readonly files: Pick<IFileService, '_serviceBrand' | 'readDirectory' | 'stat' | 'watch' | 'onDidChangeFiles' | 'onDidChangeFileSystemProviderRegistrations'>,
		@IWorkspaceContextService workspace: Pick<IWorkspaceContextService, '_serviceBrand' | 'onDidChangeWorkspace' | 'onDidChangeWorkspaceFolders'>,
	) {
		super();
		this._register(files.onDidChangeFileSystemProviderRegistrations(() => this.clearInventories()));
		this._register(workspace.onDidChangeWorkspace(() => this.clearInventories()));
		this._register(workspace.onDidChangeWorkspaceFolders(() => this.clearInventories()));
	}

	private clearInventories(): void {
		for (const inventory of this.inventories.values()) inventory.resources.dispose();
		this.inventories.clear();
	}

	protected override disposeCore(): void {
		this.clearInventories();
		super.disposeCore();
	}

	public async glob(directory: FileSearchDirectory, query: FileSearchQuery, signal?: AbortSignal): Promise<FileSearchResult> {
		const matches: { path: string; resource: URI; }[] = [];
		let totalMatches = 0;
		const checkCancellation = (): void => { if (signal?.aborted) { throw new CancellationError(); } };
		const matchesPattern = (pattern: string, path: string): boolean => match(pattern, path) || (pattern.startsWith('**/') && match(pattern.slice(3), path));
		const visit = async (directory: URI, prefix: string): Promise<void> => {
			checkCancellation();
			for (const entry of await this.files.readDirectory(directory)) {
				checkCancellation();
				const path = prefix + entry.name;
				if (query.excludePatterns.some(pattern => matchesPattern(pattern, path) || matchesPattern(pattern, path + '/'))) { continue; }
				if (entry.kind === FileKind.Directory) { await visit(entry.resource, path + '/'); }
				else if (entry.kind === FileKind.File && (!query.includePatterns.length || query.includePatterns.some(pattern => matchesPattern(pattern, path))) && (!query.requiredPattern || matchesPattern(query.requiredPattern, path))) {
					totalMatches++;
					if (matches.length < query.maxResults) { matches.push({ path, resource: entry.resource }); }
				}
			}
		};
		await visit(directory.resource, '');
		checkCancellation();
		return { matches, totalMatches };
	}

	public async fuzzy(directory: FileSearchDirectory, query: FileFuzzyQuery, signal?: AbortSignal): Promise<FileSearchResult> {
		if (new TextEncoder().encode(query.query).length > 1024 || query.query.includes('\0') || !Number.isInteger(query.maxResults) || query.maxResults < 1 || query.maxResults > 5000) {
			throw illegalArgument('query');
		}
		const tokens = query.query.toLocaleLowerCase('en-US').split(/\s+/).filter(Boolean);
		const key = JSON.stringify([directory.resource.toString(), directory.target, query.includePatterns, query.excludePatterns]);
		const rankKey = JSON.stringify([tokens, query.maxResults]);
		const checkCancellation = (): void => { if (this.isDisposed || signal?.aborted) throw new CancellationError(); };
		checkCancellation();
		let inventory = this.inventories.get(key);
		if (inventory?.complete && Date.now() - inventory.created < inventoryLifetime) {
			// Recheck the browser grant even on exact ranking hits.
			try { await this.files.stat(directory.resource); }
			catch (error) { inventory.resources.dispose(); throw error; }
			checkCancellation();
			if (!inventory.resources.isDisposed) {
				const hit = inventory.rankings.get(rankKey);
				if (hit) return hit;
				const result = rankPaths(inventory.paths, tokens, query.maxResults);
				if (query.maxResults <= 512) inventory.rankings.set(rankKey, result);
				return result;
			}
		}
		inventory?.resources.dispose();
		if (this.inventories.size >= 4) this.inventories.values().next().value?.resources.dispose();
		const resources = new DisposableStore();
		const paths: { path: string; resource: URI; }[] = [];
		inventory = { resources, paths, rankings: new LRUCache(4), complete: false, created: Date.now() };
		this.inventories.set(key, inventory);
		resources.add(toDisposable(() => this.inventories.delete(key)));
		let oversized: FileSearchResult | undefined;
		const matchesPattern = (pattern: string, path: string): boolean => match(pattern, path) || (pattern.startsWith('**/') && match(pattern.slice(3), path));
		const visit = async (directory: URI, prefix: string): Promise<void> => {
			checkCancellation();
			for (const entry of await this.files.readDirectory(directory)) {
				checkCancellation();
				const path = prefix + entry.name;
				if (query.excludePatterns?.some(pattern => matchesPattern(pattern, path) || matchesPattern(pattern, path + '/'))) { continue; }
				if (entry.kind === FileKind.Directory) {
					if (!['.git', '.ash', 'node_modules', 'target'].includes(entry.name)) { await visit(entry.resource, path + '/'); }
				} else if (entry.kind === FileKind.File) {
					if (query.includePatterns?.length && !query.includePatterns.some(pattern => matchesPattern(pattern, path))) { continue; }
					paths.push({ path, resource: entry.resource });
					// Oversized grants keep only the top K and one bounded batch.
					if (paths.length > (oversized ? 4096 : inventoryLimit)) {
						oversized = rankPaths(paths, tokens, query.maxResults, oversized);
						paths.length = 0;
					}
				}
			}
		};
		try {
			resources.add(this.files.onDidChangeFiles(event => { if (event.affects(directory.resource)) resources.dispose(); }));
			resources.add(this.files.watch(directory.resource, { recursive: true, excludes: query.excludePatterns ?? [] }));
			await visit(directory.resource, '');
			checkCancellation();
			const result = rankPaths(paths, tokens, query.maxResults, oversized);
			if (oversized) resources.dispose();
			else if (!resources.isDisposed) {
				if (query.maxResults <= 512) inventory.rankings.set(rankKey, result);
				resources.add(new RunOnceScheduler(() => resources.dispose(), inventoryLifetime)).schedule();
			}
			inventory.complete = true;
			return result;
		} finally {
			if (!inventory.complete) resources.dispose();
		}
	}
}

function rankPaths(paths: readonly { path: string; resource: URI; }[], tokens: readonly string[], limit: number, previous?: FileSearchResult): FileSearchResult {
	const matches = previous ? previous.matches.map(({ path, resource, score }) => ({ path, resource, score: score! })) : [];
	let totalMatches = previous?.totalMatches ?? 0;
	for (const { path, resource } of paths) {
		const score = scorePath(path, tokens);
		if (score === undefined) continue;
		totalMatches++;
		let lower = 0;
		let upper = matches.length;
		while (lower < upper) {
			const middle = (lower + upper) >>> 1;
			const previous = matches[middle];
			if (previous.score > score || (previous.score === score && previous.path < path)) lower = middle + 1;
			else upper = middle;
		}
		if (lower < limit) matches.splice(lower, 0, { path, resource, score });
		if (matches.length > limit) matches.pop();
	}
	return { matches, totalMatches };
}

// Browser-granted resources have no Rust engine; keep discovery and ranking within that grant.
function scorePath(path: string, tokens: readonly string[]): number | undefined {
	const value = path.toLocaleLowerCase('en-US');
	let score = -value.length / 100;
	for (const token of tokens) {
		const tokenScore = fuzzyScoreValue(value, token, token);
		if (tokenScore === 0) return undefined;
		score += tokenScore;
	}
	return score;
}
