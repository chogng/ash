import type { Session } from 'electron/main';
import { createHash } from 'node:crypto';
import { lstat, mkdir, opendir, realpath, statfs } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { RunOnceScheduler } from '../../../base/common/async.js';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import type { Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { isRecord } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { DiskFileSystemProvider } from '../../files/node/diskFileSystemProvider.js';
import type { DesktopStorageMeasureRequest, DesktopStorageUsage, DesktopStorageWatchEvent } from '../common/profileStorageService.js';

/** Owns desktop storage operations. The shared backend accounts for the profile and worktrees. */
export class DesktopStorageChannel extends Disposable implements IServerChannel {
	private clearingCache: Promise<void> | undefined;
	private readonly watches = this._register(new DisposableMap<string, DisposableStore & { setExternalRoots(roots: readonly string[]): void; }>());

	constructor(
		private readonly userDataRoot: string,
		private readonly profileRoot: string,
		private readonly workbenchStatePath: string,
		private readonly getSessions: () => Promise<readonly Pick<Session, 'clearCache' | 'clearCodeCaches'>[]>,
		private readonly canWatch: (context: string) => boolean,
		private readonly onWatchError: (error: string) => void,
		private readonly artifactRoot?: () => string,
		private readonly chatFolders?: { root(): string; choose(): Promise<string | undefined>; },
	) { super(); }

	async call<T>(context: string, command: string, value: unknown, token = CancellationToken.None): Promise<T> {
		if (this.chatFolders && this.canWatch(context)) {
			throwIfCancelled(token);
			if (command === 'chatFolderRoot' && value === undefined) return this.chatFolders.root() as T;
			if (command === 'chooseChatFolder' && value === undefined) return await this.chatFolders.choose() as T;
			if (command === 'ensureChatFolder' && typeof value === 'string' && value.length > 0 && value.length <= 512) {
				// Draft IDs can come from other hosts. Never interpret them as paths.
				const name = 'Chat-' + createHash('sha256').update(value).digest('hex').slice(0, 32);
				const folder = join(this.chatFolders.root(), name);
				await mkdir(folder, { recursive: true });
				if (!(await lstat(folder)).isDirectory()) throw new Error('Invalid chat folder');
				return folder as T;
			}
		}
		if (command === 'measure' && this.canWatch(context) && isRecord(value) && isStorageRoot(value.worktreeRoot)
			&& (value.projectFilesRoot === undefined || isStorageRoot(value.projectFilesRoot))) {
			return await this.measure(context, { worktreeRoot: value.worktreeRoot, projectFilesRoot: value.projectFilesRoot }, token) as T;
		}
		if (command === 'clearCache' && value === undefined) {
			throwIfCancelled(token);
			// A started cleanup outlives its requesting window, and simultaneous clicks share it.
			this.clearingCache ??= this.clearCache().finally(() => { this.clearingCache = undefined; });
			return await this.clearingCache as T;
		}
		throw new TypeError('Invalid desktop storage request');
	}

	listen<T>(context: string, event: string, value: unknown): Event<T> {
		if (event !== 'watchOverview' || value !== undefined || !this.canWatch(context)) {
			throw new TypeError('Invalid desktop storage subscription');
		}
		return (listener, thisArgs, disposables) => {
			if (this.watches.has(context)) throw new Error('Desktop storage is already watched');
			const lifetime = new DisposableStore();
			const send = (message: DesktopStorageWatchEvent) => listener.call(thisArgs, message as T);
			const notify = lifetime.add(new RunOnceScheduler(() => send('changed'), 100));
			const changed = () => { if (!notify.isScheduled()) notify.schedule(); };
			// A missing root should not block explicit measurement while its watch waits for recreation.
			const ready = lifetime.add(new RunOnceScheduler(() => send('ready'), 1_000));
			ready.schedule();
			const roots = isWithin(this.userDataRoot, this.profileRoot)
				? [this.userDataRoot]
				: isWithin(this.profileRoot, this.userDataRoot) ? [this.profileRoot] : [this.userDataRoot, this.profileRoot];
			lifetime.add(this.watchRoots(roots, changed, () => {
				if (ready.isScheduled()) ready.flush();
				else changed();
			}));
			const external = lifetime.add(new DisposableMap<string, DisposableStore>());
			this.watches.set(context, Object.assign(lifetime, {
				setExternalRoots: (paths: readonly string[]) => {
					const externalRoots = new Set(paths.filter(path => !roots.some(root => isWithin(root, path))));
					for (const root of external.keys()) {
						if (!externalRoots.has(root)) external.deleteAndDispose(root);
					}
					for (const root of externalRoots) {
						if (!external.has(root)) external.set(root, this.watchRoots([root], changed));
					}
				},
			}));
			const subscription = toDisposable(() => this.watches.deleteAndDispose(context));
			if (Array.isArray(disposables)) disposables.push(subscription);
			else disposables?.add(subscription);
			return subscription;
		};
	}

	private watchRoots(paths: readonly string[], changed: () => void, ready?: () => void): DisposableStore {
		const lifetime = new DisposableStore();
		const resources = paths.map(path => URI.file(path));
		const provider = lifetime.add(new DiskFileSystemProvider(resources));
		const starting = new Set(ready ? resources.map(resource => resource.toString()) : []);
		const workbenchState = URI.file(this.workbenchStatePath).toString();
		lifetime.add(provider.onDidChangeFiles(event => {
			// Saving a usage estimate rewrites the shared Workbench state file. That bookkeeping
			// alone should not start another measurement, though its bytes count in the estimate.
			if (event.resources?.length && event.resources.every(resource => {
				const value = resource.toString();
				return value === workbenchState || (value.startsWith(`${workbenchState}.`) && value.endsWith('.tmp'));
			})) return;
			// The provider emits the watched resource when each native watch first attaches.
			// The baseline scan covers that registration gap, so only later changes invalidate it.
			if (starting.size && event.resources?.length === 1 && starting.delete(event.resources[0].toString())) {
				if (!starting.size) ready?.();
			} else {
				changed();
			}
		}));
		lifetime.add(provider.onDidWatchError(error => {
			this.onWatchError(error);
			if (starting.size) {
				starting.clear();
				ready?.();
			}
		}));
		for (const resource of resources) lifetime.add(provider.watch(resource, { recursive: true, excludes: [] }));
		return lifetime;
	}

	private async clearCache(): Promise<void> {
		const sessions = await this.getSessions();
		// Cache Storage is site data and may contain offline content. Limit cleanup to these two caches.
		const results = await Promise.allSettled(sessions.flatMap(session => [
			Promise.resolve().then(() => session.clearCache()),
			Promise.resolve().then(() => session.clearCodeCaches({ urls: [] })),
		]));
		const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
		if (failures.length) throw new AggregateError(failures, 'Failed to clear some Chromium caches');
	}

	private async measure(context: string, { worktreeRoot, projectFilesRoot }: DesktopStorageMeasureRequest, token: CancellationToken): Promise<DesktopStorageUsage> {
		throwIfCancelled(token);
		const [root, profile, worktrees, projectFiles] = await Promise.all([
			realpath(this.userDataRoot), realpath(this.profileRoot), realpath(worktreeRoot).catch(() => undefined),
			projectFilesRoot === undefined ? undefined : realpath(projectFilesRoot).catch(() => undefined),
		]);
		throwIfCancelled(token);
		const artifactRoot = this.artifactRoot?.();
		const artifacts = artifactRoot && await realpath(artifactRoot).catch(() => undefined);
		const covered = [profile];
		if (worktrees && !isWithin(worktrees, profile)) covered.push(worktrees);
		if (projectFiles) covered.push(projectFiles);
		// A library inside an already counted project or checkout remains in that bucket.
		const library = artifacts && !covered.slice(1).some(path => isWithin(path, artifacts)) ? artifacts : undefined;
		if (library) covered.push(library);
		const externalRoots = [artifactRoot, worktrees && isWithin(worktrees, profile) ? undefined : worktrees ?? worktreeRoot, projectFiles ?? projectFilesRoot]
			.filter((path): path is string => path !== undefined && !isWithin(root, path) && !isWithin(profile, path));
		this.watches.get(context)?.setExternalRoots(externalRoots);
		const stats = worktrees && await statfs(worktrees).catch(() => undefined);
		let complete = true;
		const measure = async (directory: string, excluded: readonly string[]) => {
			let bytes = 0;
			const pending = [directory];
			while (pending.length) {
				throwIfCancelled(token);
				const path = pending.pop()!;
				if (excluded.some(parent => isWithin(parent, path))) continue;
				try {
					const stat = await lstat(path);
					if (stat.isFile()) bytes += stat.size;
					else if (stat.isDirectory()) {
						for await (const entry of await opendir(path)) {
							throwIfCancelled(token);
							if (!entry.isSymbolicLink()) pending.push(join(path, entry.name));
						}
					}
				} catch (error) {
					throwIfCancelled(token);
					if ((error as NodeJS.ErrnoException).code !== 'ENOENT') complete = false;
				}
			}
			return bytes;
		};
		const bytes = await measure(root, covered);
		const artifactBytes = library ? await measure(library, covered.filter(path => path !== library && path !== profile)) : 0;
		return { root, bytes, complete, ...(library ? { artifactBytes, artifactsInProfile: isWithin(profile, library) } : {}), ...(stats ? { worktreeAvailableBytes: stats.bavail * stats.bsize } : {}) };
	}
}

function isStorageRoot(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 32_768 && !value.includes('\0') && isAbsolute(value);
}

function isWithin(parent: string, path: string): boolean {
	const fromParent = relative(parent, path);
	return fromParent !== '..' && !fromParent.startsWith(`..${sep}`) && !isAbsolute(fromParent);
}
