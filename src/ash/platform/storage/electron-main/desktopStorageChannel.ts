import type { Session } from 'electron/main';
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath, statfs } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import type { Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { DesktopSessionFolder, DesktopStorageRoots } from '../common/profileStorageService.js';

/** Supplies Electron paths, cache cleanup and free disk space. */
export class DesktopStorageChannel extends Disposable implements IServerChannel {
	private clearingCache: Promise<void> | undefined;

	constructor(
		private readonly userDataRoot: string,
		private readonly workbenchStatePath: string,
		private readonly getSessions: () => Promise<readonly Pick<Session, 'clearCache' | 'clearCodeCaches'>[]>,
		private readonly canAccess: (context: string) => boolean,
		private readonly artifactRoot?: () => string,
		private readonly chatFolders?: { root(): string; choose(): Promise<string | undefined>; },
	) { super(); }

	async call<T>(context: string, command: string, value: unknown, token = CancellationToken.None): Promise<T> {
		if (this.chatFolders && this.canAccess(context)) {
			throwIfCancelled(token);
			if (command === 'chatFolderRoot' && value === undefined) return this.chatFolders.root() as T;
			if (command === 'chooseChatFolder' && value === undefined) return await this.chatFolders.choose() as T;
			if (command === 'ensureSessionFolder' && typeof value === 'string' && value.length > 0 && value.length <= 512) {
				// Draft IDs can come from other hosts. Never interpret them as paths.
				const name = 'Chat-' + createHash('sha256').update(value).digest('hex').slice(0, 32);
				const root = this.chatFolders.root();
				await mkdir(root, { recursive: true });
				const path = join(root, name);
				// Only the caller that wins the leaf mkdir can authorize a new folder.
				let created = false;
				try {
					await mkdir(path, { mode: 0o700 });
					created = true;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
				}
				if (!(await lstat(path)).isDirectory()) throw new Error('Invalid chat folder');
				const folder: DesktopSessionFolder = { path, created };
				return folder as T;
			}
		}
		if (command === 'storageRoots' && value === undefined && this.canAccess(context)) {
			throwIfCancelled(token);
			const desktopRoot = await realpath(this.userDataRoot);
			const artifactRoot = this.artifactRoot?.();
			const roots: DesktopStorageRoots = { desktopRoot, workbenchStatePath: this.workbenchStatePath, ...(artifactRoot && { artifactRoot }) };
			return roots as T;
		}
		if (command === 'worktreeAvailableBytes' && this.canAccess(context) && isStorageRoot(value)) {
			throwIfCancelled(token);
			const stats = await statfs(value).catch(() => undefined);
			return (stats ? stats.bavail * stats.bsize : undefined) as T;
		}
		if (command === 'clearCache' && value === undefined) {
			throwIfCancelled(token);
			// A started cleanup outlives its requesting window, and simultaneous clicks share it.
			this.clearingCache ??= this.clearCache().finally(() => { this.clearingCache = undefined; });
			return await this.clearingCache as T;
		}
		throw new TypeError('Invalid desktop storage request');
	}

	listen<T>(): Event<T> {
		throw new TypeError('Desktop storage has no events');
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
}

function isStorageRoot(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 32_768 && !value.includes('\0') && isAbsolute(value);
}
