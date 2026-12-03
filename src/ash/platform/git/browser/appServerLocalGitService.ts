import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import { CancellationTokenSource, type CancellationToken } from '../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../base/common/async.js';
import { decodeBase64 } from '../../../base/common/buffer.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { GitRepositoryContext, GitSessionComparison, GitSessionComparisonSnapshot, GitWorktreeChangesSnapshot, GitWorktreeEditSnapshot, GitWorktreeEditStatus, GitWorktreeWatchEvent, ILocalGitService } from '../common/localGitService.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
import { canceled } from '../../../base/common/errors.js';

/** Converts the App contract to typed Rust requests; it owns no Git or installation state. */
export class AppServerLocalGitService implements ILocalGitService {
	declare readonly _serviceBrand: undefined;

	constructor(private readonly connection: AppServerProtocolClient) { }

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
		const generation = this.connection.generation;
		const result = await this.connection.request(APP_SERVER_METHODS['git/sessionComparison'], { sessionDirectory: directory, repositoryId, comparison }, { signal });
		if (signal.aborted || generation !== this.connection.generation || this.connection.state !== 'ready') throw canceled();
		return result.kind === 'branches'
			? { kind: 'branches', references: result.references.map(({ name, objectId }) => ({ name, objectId })) }
			: { kind: 'changes', files: result.files.map(({ path, originalPath, original, modified, omission }) => ({ path, originalPath, original, modified, omission })) };
	}

	async readWorktreeChanges(sourcePath: string, query: 'summary' | 'diff', signal: AbortSignal): Promise<GitWorktreeChangesSnapshot> {
		const result = await this.queryWorktreeChanges(sourcePath, query, signal);
		switch (result.kind) {
			case 'summary': return { kind: 'summary', files: result.files };
			case 'diff': return { kind: 'diff', files: result.files.map(({ path, originalPath, original, modified, omission }) => ({ path, originalPath, original, modified, omission })) };
			case 'snapshot':
			case 'status': throw new Error('Unexpected Git worktree changes response');
		}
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
		const bytes = (content: (typeof result.files)[number]['original']): Uint8Array | null => {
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

	private async queryWorktreeChanges(sourcePath: string, query: 'summary' | 'diff' | 'status' | 'snapshot', signal: AbortSignal) {
		const generation = this.connection.generation;
		const result = await this.connection.request(APP_SERVER_METHODS['git/worktree/changes'], { sourcePath, query }, { signal });
		if (signal.aborted || generation !== this.connection.generation || this.connection.state !== 'ready') throw canceled();
		return result;
	}

	async cancel(operationId: string): Promise<void> {
		await appServerRequest(this.connection, 'git/cloneTo/cancel', { operationId });
	}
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
