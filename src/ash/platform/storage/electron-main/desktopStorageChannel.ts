import type { Session } from 'electron/main';
import { lstat, mkdir, realpath, statfs } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CancellationToken, throwIfCancelled } from '../../../base/common/cancellation.js';
import type { Event } from '../../../base/common/event.js';
import { LRUCache } from '../../../base/common/map.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { DesktopSessionFolder, DesktopStorageRoots } from '../common/profileStorageService.js';

/** Supplies Electron paths, cache cleanup and free disk space. */
export class DesktopStorageChannel extends Disposable implements IServerChannel {
	private clearingCache: Promise<void> | undefined;

	// Retries of a draft share one allocation. Saved sessions persist their path in profile storage.
	private readonly allocations = new LRUCache<string, Promise<string>>(256);

	private async ensureFolder(id: string, create: () => Promise<string>): Promise<DesktopSessionFolder> {
		const existing = this.allocations.get(id);
		if (existing) {
			const path = await existing;
			if (!(await lstat(path)).isDirectory()) throw new Error('Invalid chat folder');
			return { path, created: false };
		}
		const allocation = create();
		this.allocations.set(id, allocation);
		try {
			return { path: await allocation, created: true };
		} catch (error) {
			this.allocations.delete(id);
			throw error;
		}
	}

	constructor(
		private readonly userDataRoot: string,
		private readonly workbenchStatePath: string,
		private readonly getSessions: () => Promise<readonly Pick<Session, 'clearCache' | 'clearCodeCaches'>[]>,
		private readonly canAccess: (context: string) => boolean,
		private readonly artifactRoot?: () => string,
		private readonly chatFolders?: { root(): string; choose(): Promise<string | undefined>; },
		private readonly openDirectory?: (path: string) => Promise<string>,
	) { super(); }

	async call<T>(context: string, command: string, value: unknown, token = CancellationToken.None): Promise<T> {
		if (this.chatFolders && this.canAccess(context)) {
			throwIfCancelled(token);
			if (command === 'chatFolderRoot' && value === undefined) return this.chatFolders.root() as T;
			if (command === 'chooseChatFolder' && value === undefined) return await this.chatFolders.choose() as T;
			if (command === 'ensureSessionFolder' && value && typeof value === 'object'
				&& 'id' in value && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 512) {
				const title = 'title' in value && typeof value.title === 'string' ? value.title : '';
				const root = this.chatFolders.root();
				return await this.ensureFolder('session:' + value.id, () => createChatFolder(root, title)) as T;
			}
			if ((command === 'previewProjectFolder' || command === 'ensureProjectFolder') && value && typeof value === 'object'
				&& 'name' in value && typeof value.name === 'string' && value.name.length <= 512
				&& 'start' in value && typeof value.start === 'number' && Number.isSafeInteger(value.start) && value.start >= 1 && value.start <= 1e9) {
				const { name, start } = value;
				const root = this.chatFolders.root();
				if (command === 'previewProjectFolder') return await projectFolder(root, name, start, false) as T;
				if ('id' in value && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 512) {
					return await this.ensureFolder('project:' + value.id, () => projectFolder(root, name, start, true)) as T;
				}
			}
		}
		if (command === 'storageRoots' && value === undefined && this.canAccess(context)) {
			throwIfCancelled(token);
			const desktopRoot = await realpath(this.userDataRoot);
			const artifactRoot = this.artifactRoot?.();
			const roots: DesktopStorageRoots = { desktopRoot, workbenchStatePath: this.workbenchStatePath, ...(artifactRoot && { artifactRoot }) };
			return roots as T;
		}
		if (command === 'openWorktreeDirectory' && this.openDirectory && this.canAccess(context) && isStorageRoot(value)) {
			throwIfCancelled(token);
			if (!(await lstat(value)).isDirectory()) throw new TypeError('Expected a directory');
			const error = await this.openDirectory(value);
			if (error) throw new Error(error);
			return undefined as T;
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

async function createChatFolder(root: string, title: string): Promise<string> {
	const date = new Date();
	const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
	const parent = join(root, day);
	await mkdir(parent, { recursive: true });
	if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid chat folder');
	// Keep Unicode letters and numbers, never path syntax or Windows device names.
	const words = title.slice(0, 512).normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu);
	const slug = Array.from(words?.slice(0, 6).join('-') ?? '').slice(0, 48).join('').replace(/-$/, '');
	const name = !slug || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/u.test(slug) ? 'new-chat' : slug;
	for (let index = 1; ; index++) {
		const path = join(parent, index === 1 ? name : `${name}-${index}`);
		try {
			await mkdir(path, { mode: 0o700 });
			return path;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		}
	}
}

async function projectFolder(root: string, title: string, start: number, create: boolean): Promise<string> {
	// Preserve display names and spaces, but never allow a path component or device name.
	const clean = title.normalize('NFC').replace(/[\p{Cc}<>:"/\\|?*]/gu, '-').trim().replace(/^[. ]+|[. ]+$/gu, '');
	let name = '';
	for (const character of clean) {
		if (Buffer.byteLength(name + character) > 220) break;
		name += character;
	}
	name = name.replace(/[. ]+$/u, '');
	if (!name || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(name)) name = 'New project';
	if (create) await mkdir(root, { recursive: true });
	for (let index = start; ; index++) {
		const path = join(root, index === 1 ? name : `${name} ${index}`);
		try {
			if (create) {
				// mkdir is exclusive. Never reuse or grant access to a pre-existing directory.
				await mkdir(path, { mode: 0o700 });
				return path;
			}
			await lstat(path);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (!create && code === 'ENOENT') return path;
			if (!create || code !== 'EEXIST') throw error;
		}
	}
}
