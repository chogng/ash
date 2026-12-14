import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { FileKind, FileNotFoundError, type IFileService } from '../../../../platform/files/common/files.js';

type Origin = 'published' | 'chat' | 'before' | 'manual' | 'restore';

export interface ArtifactVersion {
	readonly time: number;
	readonly origin: Origin | 'related';
	read(): Promise<string>;
}

export interface ArtifactVersionTarget {
	readonly resource: URI;
	readonly format: 'document' | 'table' | 'canvas';
	capture(): {
		readonly content: string;
		check(): void;
		save(): Promise<void>;
		restore(content: string): Promise<void>;
	};
}

async function digest(value: string): Promise<string> {
	const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function versionConflict(): Error {
	return new Error(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.conflict' }, 'The artifact changed. Reopen version history to see the latest content.'));
}

export function invalidVersion(): Error {
	return new Error(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.invalid' }, 'This version is damaged or unavailable.'));
}

// Each create-only file is a complete entry. Listing the timeline never reads document bodies.
export class ArtifactVersionHistory {
	private readonly folder: Promise<URI>;

	constructor(private readonly files: IFileService, home: URI, resource: URI) {
		this.folder = digest(resource.toString()).then(id => URI.joinPath(home, 'history', id));
	}

	async matches(content: string, entry: ArtifactVersion): Promise<boolean> {
		return 'hash' in entry && entry.hash === await digest(content);
	}

	async list(): Promise<readonly (ArtifactVersion & { readonly hash: string; })[]> {
		const directory = await this.folder;
		const entries = await this.files.readDirectory(directory).catch(error => {
			if (error instanceof FileNotFoundError) return [];
			throw error;
		});
		return entries.flatMap(entry => {
			const match = /^(\d{13})-(published|chat|before|manual|restore)-([a-f0-9]{64})\.txt$/u.exec(entry.name);
			if (!match || entry.kind !== FileKind.File) return [];
			const [, time, origin, hash] = match;
			return [{
				time: Number(time), origin: origin as Origin, hash,
				read: async () => {
					const { content } = await this.files.readFile(entry.resource);
					if (await digest(content) !== hash) throw invalidVersion();
					return content;
				},
			}];
		}).sort((a, b) => b.time - a.time);
	}

	async record(content: string, origin: Origin): Promise<void> {
		const [versions, hash, directory] = await Promise.all([this.list(), digest(content), this.folder]);
		// Publication receipts may be replayed after an interrupted catalog registration.
		if (origin === 'published' && versions.some(version => version.origin === origin)) return;
		const latest = versions[0];
		if (latest?.hash === hash) {
			try {
				await latest.read();
				return;
			} catch {
				// A missing or damaged head must not prevent saving a new recovery point.
			}
		}
		const time = Math.max(Date.now(), (latest?.time ?? 0) + 1);
		await this.files.createDirectory(directory);
		await this.files.writeFile({ resource: directory.joinPathSegment(`${time}-${origin}-${hash}.txt`), content }, { create: true, overwrite: false });
	}

	async remove(): Promise<void> {
		await this.files.delete(await this.folder, 'ignore', 'recursive');
	}

	async checkpoint(current: ReturnType<ArtifactVersionTarget['capture']>, origin: 'manual' | 'before'): Promise<void> {
		current.check();
		await current.save();
		current.check();
		await this.record(current.content, origin);
		current.check();
	}

	async restore(current: ReturnType<ArtifactVersionTarget['capture']>, content: string): Promise<void> {
		if (current.content === content) return;
		await this.checkpoint(current, 'before');
		await current.restore(content);
		try { await this.record(content, 'restore'); }
		catch { throw new Error(localize({ bundle: 'ash.sessions', key: 'sessions.artifacts.versions.archiveFailed' }, 'Changes were saved, but this version could not be added to history.')); }
	}
}
