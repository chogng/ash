import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import { CancellationTokenSource, type CancellationToken } from '../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../base/common/async.js';
import { decodeBase64 } from '../../../base/common/buffer.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { hash } from '../../../base/common/hash.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { GitComparisonFile, GitRepositoryContext, GitSessionComparison, GitSessionComparisonSnapshot, GitWorktreeChangesSnapshot, GitWorktreeEditSnapshot, GitWorktreeEditStatus, GitWorktreeWatchEvent, ILocalGitService } from '../common/localGitService.js';
import type { GitSessionComparisonResult } from '../../../../../.build/protocol/typescript/types/GitSessionComparisonResult.js';
import type { GitWorktreeChangesResult } from '../../../../../.build/protocol/typescript/types/GitWorktreeChangesResult.js';
import type { GitSessionComparisonFileDto } from '../../../../../.build/protocol/typescript/types/GitSessionComparisonFileDto.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import { canceled } from '../../../base/common/errors.js';

/** Converts the App contract to typed Rust requests; it owns no Git or installation state. */
export class AppServerLocalGitService implements ILocalGitService {
	declare readonly _serviceBrand: undefined;

	private readonly baselines: GitComparisonBaselines;

	constructor(private readonly connection: AppServerProtocolClient) {
		this.baselines = new GitComparisonBaselines(connection);
	}

	public watchWorktrees(sourcePath: string, listener: (event: GitWorktreeWatchEvent) => void): IDisposable {
		const lifetime = new DisposableStore();
		type Watch = { readonly id: string; readonly generation: number; ready: boolean; };
		let current: Watch | undefined;
		const release = (watch: Watch): void => {
			if (watch.generation !== this.connection.generation || this.connection.state !== 'ready') { return; }
			void appServerRequest(this.connection, 'git/worktree/unwatch', { watchId: watch.id }).catch(() => { });
		};
		const arm = (): void => {
			if (current || this.connection.state !== 'ready' || lifetime.isDisposed) { return; }
			const watch: Watch = { id: generateUuid(), generation: this.connection.generation, ready: false };
			current = watch;
			void appServerRequest(this.connection, 'git/worktree/watch', { watchId: watch.id, sourcePath }).then(() => {
				if (current !== watch) { release(watch); return; }
				watch.ready = true;
				listener('ready');
			}, () => {
				if (current !== watch) { return; }
				current = undefined;
				listener('unavailable');
			});
		};
		lifetime.add(this.connection.onNotification(event => {
			if (event.method === 'config/changed') { arm(); return; }
			const watch = current;
			if (event.method !== 'git/worktree/changed' || !watch || watch.id !== event.params.watchId) { return; }
			if (event.params.watching) {
				if (watch.ready) { listener('changed'); }
				return;
			}
			current = undefined;
			if (watch.ready) { release(watch); }
			listener('unavailable');
		}));
		lifetime.add(this.connection.onStateChange(state => {
			if (state === 'ready') { arm(); }
			else { current = undefined; }
		}));
		lifetime.add(toDisposable(() => {
			const watch = current;
			current = undefined;
			if (watch?.ready) { release(watch); }
		}));
		arm();
		return lifetime;
	}

	public async listWorktrees(token: CancellationToken, sourcePath?: string): ReturnType<ILocalGitService['listWorktrees']> {
		const generation = this.connection.generation;
		using cancellation = new CancellationTokenSource(token);
		using subscription = this.connection.onStateChange(state => { if (state !== 'ready') cancellation.cancel(); });
		const checkCurrent = (): void => {
			if (cancellation.token.isCancellationRequested || generation !== this.connection.generation || this.connection.state !== 'ready') {
				throw canceled();
			}
		};
		checkCurrent();
		if (sourcePath !== undefined) {
			try {
				const result = await raceCancellationError(appServerRequest(this.connection, 'git/worktree/list', { sourcePath }), cancellation.token);
				checkCurrent();
				return result.worktrees.filter(worktree => worktree.state === 'ready').map(worktree => ({
					label: worktree.branch || worktree.path, path: worktree.current ? sourcePath : worktree.path, sourcePath,
				}));
			} catch (error) {
				if (error instanceof AppServerRemoteError && error.errorName === 'PermissionRequired') return [];
				throw error;
			}
		}
		const repositories = await raceCancellationError(appServerRequest(this.connection, 'git/repositories', {}), cancellation.token);
		checkCurrent();
		const checkouts = await Promise.all(repositories.repositories.map(async repository => {
			const result = await raceCancellationError(appServerRequest(this.connection, 'git/worktree/list', { repositoryId: repository.id }), cancellation.token);
			checkCurrent();
			const sourcePath = result.worktrees.find(worktree => worktree.current)?.path;
			return sourcePath ? result.worktrees.filter(worktree => worktree.state === 'ready').map(worktree => ({
				label: worktree.branch || repository.label, path: worktree.path, sourcePath,
			})) : [];
		}));
		return checkouts.flat();
	}

	async readRepositoryContexts(directory: { readonly sessionId: string; readonly path: string; }, token?: CancellationToken): Promise<readonly GitRepositoryContext[]> {
		const generation = this.connection.generation;
		using cancellation = new CancellationTokenSource(token);
		using subscription = this.connection.onStateChange(state => { if (state !== 'ready') cancellation.cancel(); });
		if (cancellation.token.isCancellationRequested || this.connection.state !== 'ready') throw canceled();
		const result = await raceCancellationError(appServerRequest(this.connection, 'git/repositoryContexts', { sessionDirectory: directory }), cancellation.token).catch(error => {
			if (error instanceof AppServerRemoteError && error.errorName === 'PermissionRequired') return { repositories: [] };
			throw error;
		});
		if (cancellation.token.isCancellationRequested || generation !== this.connection.generation) throw canceled();
		return result.repositories.map(repository => ({
			id: repository.id, label: repository.label, path: repository.path, rootPath: repository.rootPath,
			head: { type: repository.head.type, name: 'name' in repository.head ? repository.head.name : '', ...('objectId' in repository.head ? { objectId: repository.head.objectId } : {}), ...('upstream' in repository.head && repository.head.upstream ? { upstream: { ...repository.head.upstream } } : {}) },
			...(repository.targetBranch !== undefined ? { targetBranch: repository.targetBranch } : {}),
			remotes: repository.remotes.map(remote => ({ name: remote.name, ...(remote.identity ? { identity: { ...remote.identity } } : {}) })),
		}));
	}

	async clone(operationId: string, cloneUrl: string, targetPath: string, ref?: string): Promise<void> {
		// Git allows fifteen minutes for cloning, followed by bounded revision fetch and verification.
		try {
			await this.connection.request(APP_SERVER_METHODS['git/cloneTo'], {
				operationId, url: cloneUrl, targetPath, reference: ref ?? null,
			}, { timeoutMs: 20 * 60_000 });
		} catch (error) {
			if (error instanceof AppServerRemoteError && error.errorName === 'RequestCancelled') {
				throw canceled(error);
			}
			throw error;
		}
	}

	async readSessionComparison(directory: { readonly sessionId: string; readonly path: string; }, repositoryId: string, comparison: GitSessionComparison, signal: AbortSignal): Promise<GitSessionComparisonSnapshot> {
		const scope = JSON.stringify(['session', directory.sessionId, directory.path, repositoryId, comparison.kind]);
		return this.readComparison(scope, signal, knownBaselines => this.connection.request(APP_SERVER_METHODS['git/sessionComparison'], {
			sessionDirectory: directory, repositoryId, comparison,
			...(comparison.kind === 'branches' ? {} : { nativeDiff: true, ...knownBaselines }),
		}, { signal }));
	}

	async readWorktreeChanges(sourcePath: string, query: 'summary' | 'diff', signal: AbortSignal): Promise<GitWorktreeChangesSnapshot> {
		if (query === 'summary') {
			const result = await this.queryWorktreeChanges(sourcePath, query, signal);
			if (result.kind !== 'summary') throw new Error('Expected a Git worktree summary');
			return result;
		}
		const result = await this.readComparison(JSON.stringify(['worktree', sourcePath]), signal, knownBaselines =>
			this.connection.request(APP_SERVER_METHODS['git/worktree/changes'], { sourcePath, query, nativeDiff: true, ...knownBaselines }, { signal }));
		if (result.kind !== 'changes') throw new Error('Expected a Git worktree diff');
		return { kind: 'diff', files: result.files };
	}

	private async readComparison(
		scope: string, signal: AbortSignal,
		request: (offer: { knownBaselines?: string[]; }) => Promise<GitSessionComparisonResult | GitWorktreeChangesResult>,
	): Promise<GitSessionComparisonSnapshot> {
		const generation = this.connection.generation;
		const known = this.baselines.offer(scope, generation);
		// Hold only IDs across the await. An overlapping request or the idle timer
		// can evict text. Retry the whole snapshot once, without any references.
		for (const ids of [known, undefined]) {
			if (signal.aborted) throw canceled();
			const result = await request(ids ? { knownBaselines: ids } : {});
			if (signal.aborted || generation !== this.connection.generation || this.connection.state !== 'ready') throw canceled();
			if (result.kind === 'branches') {
				return {
					kind: 'branches',
					defaultRef: result.defaultRef,
					references: result.references.map(({ name, objectId, kind }) => ({ name, objectId, remote: kind === 'remoteBranch' })),
				};
			}
			if (result.kind !== 'changes' && result.kind !== 'diff') throw new Error('Unexpected Git comparison response');
			const files = this.baselines.decode(result.files, scope, ids);
			if (files) return { kind: 'changes', files };
		}
		throw new TypeError('Git comparison omitted an unacknowledged baseline');
	}

	async readWorktreeEditStatus(sourcePath: string, signal: AbortSignal): Promise<GitWorktreeEditStatus | undefined> {
		const result = await this.queryWorktreeChanges(sourcePath, 'status', signal);
		if (result.kind !== 'status') throw new Error('Expected Git worktree status');
		return result.identity ? { ...result.identity, changedPaths: result.changedPaths } : undefined;
	}

	async readWorktreeEditSnapshot(sourcePath: string, signal: AbortSignal): Promise<GitWorktreeEditSnapshot | undefined> {
		const result = await this.queryWorktreeChanges(sourcePath, 'snapshot', signal);
		if (result.kind !== 'snapshot') throw new Error('Expected a Git worktree snapshot');
		if (!result.identity) return undefined;

		const encoder = new TextEncoder();
		const bytes = (content: (typeof result.files)[number]['modified'] | null): Uint8Array | null => {
			if (!content || !('kind' in content)) throw new TypeError('Worktree handoff requires complete Git content');
			switch (content.kind) {
				case 'text': return encoder.encode(content.text);
				case 'missing': return null;
				case 'binary': {
					if (content.data === undefined || content.data === null) throw new Error('Git worktree snapshot is missing binary contents');
					return decodeBase64(content.data).buffer;
				}
			}
		};
		const files = result.files.map(({ path, originalPath, original, modified, omission }) => ({
			path,
			originalPath,
			original: omission ? null : bytes(original),
			modified: omission ? null : bytes(modified),
			omitted: omission !== undefined,
		}));
		return { ...result.identity, unsupportedPaths: result.unsupportedPaths, files };
	}

	private async queryWorktreeChanges(sourcePath: string, query: 'summary' | 'status' | 'snapshot', signal: AbortSignal) {
		const generation = this.connection.generation;
		const result = await this.connection.request(APP_SERVER_METHODS['git/worktree/changes'], { sourcePath, query }, { signal });
		if (signal.aborted || generation !== this.connection.generation || this.connection.state !== 'ready') throw canceled();
		return result;
	}

	async cancel(operationId: string): Promise<void> {
		await appServerRequest(this.connection, 'git/cloneTo/cancel', { operationId });
	}
}

const MAX_BASELINES = 32;
const MAX_TEXT_UNITS = 4 * 1024 * 1024;
const IDLE_MS = 30_000;

/** Originals only. The server independently authorizes each read and verifies the
 * exact bytes. A path, connection or timestamp never identifies a text. */
class GitComparisonBaselines {
	private readonly entries = new Map<string, { scope: string; text: string; expires: number; }>();
	private units = 0;
	private generation: number | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private stateListener: IDisposable | undefined;

	constructor(private readonly connection: AppServerProtocolClient) { }

	offer(scope: string, generation: number): string[] | undefined {
		if (generation !== this.generation) {
			this.clear();
			this.generation = generation;
		}
		const ids: string[] = [];
		const now = performance.now();
		for (const [id, entry] of this.entries) {
			if (entry.scope === scope && entry.expires > now) ids.push(id);
		}
		return ids.length ? ids : undefined;
	}

	decode(files: readonly GitSessionComparisonFileDto[], scope: string, offered: readonly string[] | undefined): GitComparisonFile[] | undefined {
		const decoded: GitComparisonFile[] = [];
		for (const file of files) {
			const id = file.baselineId;
			if (id !== undefined && (!/^[0-9a-f]{64}$/.test(id) || file.omission || 'kind' in file.modified)) {
				throw new TypeError('Invalid Git comparison baseline');
			}
			let original = file.original;
			if (original === null) {
				if (!id || !offered?.includes(id)) throw new TypeError('Unacknowledged Git comparison baseline');
				const cached = this.entries.get(id);
				if (!cached || cached.scope !== scope || cached.expires <= performance.now()) return undefined;
				original = { kind: 'text', text: cached.text };
			}
			decoded.push(readComparisonFile(file, original));
		}
		// Validate all deltas before changing the cache. This also prevents a large
		// first file from evicting a later file needed by the same response.
		for (let i = 0; i < files.length; i++) {
			const id = files[i]!.baselineId;
			const original = decoded[i]!.original;
			if (id && original.kind === 'text') this.retain(id, scope, original.text);
		}
		return decoded;
	}

	private retain(id: string, scope: string, text: string): void {
		if (text.length > MAX_TEXT_UNITS) return;
		this.remove(id);
		while (this.entries.size >= MAX_BASELINES || this.units + text.length > MAX_TEXT_UNITS) {
			this.remove(this.entries.keys().next().value!);
		}
		this.entries.set(id, { scope, text, expires: performance.now() + IDLE_MS });
		this.units += text.length;
		this.stateListener ??= this.connection.onStateChange(() => this.clear());
		this.timer ??= setTimeout(() => this.expire(), IDLE_MS);
	}

	private remove(id: string): void {
		this.units -= this.entries.get(id)?.text.length ?? 0;
		this.entries.delete(id);
	}

	private expire(): void {
		const now = performance.now();
		for (const [id, entry] of this.entries) {
			if (entry.expires > now) {
				this.timer = setTimeout(() => this.expire(), Math.ceil(entry.expires - now));
				return;
			}
			this.remove(id);
		}
		this.clear();
	}

	private clear(): void {
		this.entries.clear();
		this.units = 0;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.stateListener?.dispose();
		this.stateListener = undefined;
	}
}

/** Decode one atomic server snapshot without reading a possibly newer worktree. */
function readComparisonFile({ path, originalPath, modified, omission, baselineId }: GitSessionComparisonFileDto, original: NonNullable<GitSessionComparisonFileDto['original']>): GitComparisonFile {
	if ('kind' in modified) return { path, originalPath, original, modified, omission };
	if (original.kind !== 'text' || omission) throw new TypeError('Git line delta requires an original text');
	const source = original.text.replace(/\r\n?/g, '\n');
	const chunks: string[] = [];
	const spans: [number, number, number, number][] = [];
	let cursor = 0;
	let left = 0;
	let right = 0;
	// Chunks contain complete logical lines, including any final empty line.
	const advance = (to: number) => {
		const offset = cursor;
		while (left < to) {
			if (cursor > source.length) throw new RangeError('Git line delta exceeds original text');
			const newline = source.indexOf('\n', cursor);
			cursor = newline === -1 ? source.length + 1 : newline + 1;
			left++;
		}
		return source.slice(offset, cursor - 1);
	};
	for (const { start, end, replacement } of modified.lineEdits) {
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < left || end < start
			|| start === end && replacement === null || replacement?.includes('\r')) throw new RangeError('Invalid Git line delta');
		if (start > left) {
			right += start - left;
			chunks.push(advance(start));
		}
		if (end > start) advance(end);
		const from = right;
		if (replacement !== null) {
			chunks.push(replacement);
			right++;
			for (let i = replacement.indexOf('\n'); i >= 0; i = replacement.indexOf('\n', i + 1)) right++;
		}
		spans.push([start, end, from, right]);
	}
	if (cursor <= source.length) chunks.push(source.slice(cursor));
	if (chunks.length === 0) throw new RangeError('Git line delta removed all logical lines');
	const lf = chunks.join('\n');
	const text = modified.crlf ? lf.replaceAll('\n', '\r\n') : lf;
	// The immutable original ID and lossless delta describe both sides. Avoid
	// hashing several MiB again just to distinguish read-only editor URIs.
	const revision = baselineId ? hash([baselineId, modified.crlf, modified.lineEdits]) : undefined;
	return { path, originalPath, original, modified: { kind: 'text', text }, revision, alignment: { spans, trimCompatible: modified.trimCompatible } };
}

export function createDisconnectedLocalGitService(unavailable: UnavailableOperation): ILocalGitService {
	return {
		_serviceBrand: undefined,
		listWorktrees: () => unavailable('git/worktree/list'),
		readRepositoryContexts: () => unavailable('git/repositoryContexts'),
		readSessionComparison: () => unavailable('git/sessionComparison'),
		readWorktreeChanges: () => unavailable('git/worktree/changes'),
		readWorktreeEditSnapshot: () => unavailable('git/worktree/changes'),
		readWorktreeEditStatus: () => unavailable('git/worktree/changes'),
		clone: () => unavailable('git/cloneTo'),
		cancel: () => unavailable('git/cloneTo/cancel'),
	};
}
