import { PassThrough } from 'node:stream';
import { URI } from '../../../base/common/uri.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { canceled } from '../../../base/common/errors.js';
import type { Event } from '../../../base/common/event.js';
import { DisposableMap, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { dirname } from '../../../base/common/resources.js';
import { isRecord } from '../../../base/common/types.js';
import { isUUID } from '../../../base/common/uuid.js';
import { AbstractDiskFileSystemProviderChannel } from '../node/diskFileSystemProviderServer.js';
import { DiskFileSystemProvider } from '../node/diskFileSystemProvider.js';

interface Download {
	readonly input: PassThrough;
	readonly cancellation: CancellationTokenSource;
	completion?: Promise<void>;
	writing: boolean;
}

export interface IDownloadTargetFilter {
	readonly name: string;
	readonly extensions: readonly string[];
}

export interface IDownloadTargetOptions {
	readonly title?: string;
	readonly filters?: readonly IDownloadTargetFilter[];
}

/** Adds the desktop profile and OS home locations to the validated storage channel. */
export class DiskFileSystemProviderChannel extends AbstractDiskFileSystemProviderChannel<string> {
	private readonly downloads = this._register(new DisposableMap<string, DisposableStore & { readonly download: Download; }>());

	constructor(provider: DiskFileSystemProvider, private readonly userDataHome: URI, private readonly userHome: URI,
		private readonly chooseDownloadTarget?: (context: string, name: string, options?: IDownloadTargetOptions) => Promise<URI | undefined>,
	) {
		super(provider);
	}

	public override listen<T>(context: string, event: string, value?: unknown): Event<T> {
		if (event !== 'download') return super.listen(context, event, value);
		this.assertNotDisposed();
		const chooseTarget = this.chooseDownloadTarget;
		if (!chooseTarget || !isRecord(value) || typeof value.id !== 'string' || !isUUID(value.id)
			|| typeof value.name !== 'string' || value.name.length > 255) {
			throw new TypeError('Invalid file download request');
		}
		const targetOptions = parseDownloadTargetOptions(value);
		const key = `${context}:${value.id}`;
		const name = value.name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_');
		return (listener, thisArgs, disposables) => {
			this.assertNotDisposed();
			if (this.downloads.has(key)) throw new Error('File download already exists');
			const download: Download = { input: new PassThrough({ highWaterMark: 64 * 1024 }), cancellation: new CancellationTokenSource(), writing: false };
			const lifetime = Object.assign(new DisposableStore(), { download });
			this.downloads.set(key, lifetime);
			lifetime.add(toDisposable(() => {
				download.cancellation.dispose(true);
				download.input.destroy();
				this.downloads.deleteAndDispose(key);
			}));
			// The IPC subscription owns the writer even if the renderer window closes mid-transfer.
			queueMicrotask(async () => {
				const send = (message: unknown): void => {
					if (!lifetime.isDisposed) listener.call(thisArgs, message as T);
				};
				try {
					if (lifetime.isDisposed) return;
					const destination = await chooseTarget(context, name && name !== '.' && name !== '..' ? name : 'download', targetOptions);
					if (lifetime.isDisposed) return;
					if (!destination) { send({ kind: 'dismissed' }); return; }
					using provider = new DiskFileSystemProvider([dirname(destination)]);
					download.completion = provider.writeFileStream(destination, download.input, download.cancellation.token);
					send({ kind: 'ready', resource: destination.toString() });
					await download.completion;
				} catch (error) {
					send({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
				} finally {
					lifetime.dispose();
				}
			});
			if (Array.isArray(disposables)) disposables.push(lifetime);
			else disposables?.add(lifetime);
			return lifetime;
		};
	}

	public override async call<T>(context: string, command: string, value?: unknown, token: CancellationToken = CancellationToken.None): Promise<T> {
		this.assertNotDisposed();
		if (command === 'downloadChunk' || command === 'finishDownload' || command === 'cancelDownload') {
			if (token.isCancellationRequested) throw canceled();
			if (!isRecord(value) || typeof value.id !== 'string' || !isUUID(value.id)) throw new TypeError('Invalid download operation');
			const lifetime = this.downloads.get(`${context}:${value.id}`);
			const download = lifetime?.download;
			if (command === 'cancelDownload') {
				lifetime?.dispose();
				await download?.completion?.catch(() => undefined);
				return undefined as T;
			}
			if (!download?.completion || download.writing || download.input.writableEnded) throw new Error('File download is unavailable');
			if (command === 'finishDownload') {
				download.input.end();
				await download.completion;
				return undefined as T;
			}
			download.writing = true;
			try {
				await this.writeChunk(download.input, value.bytes);
			} finally {
				download.writing = false;
			}
			return undefined as T;
		}
		if (command === 'userDataHome' || command === 'userHome') {
			if (token.isCancellationRequested) { throw canceled(); }
			if (value !== undefined) { throw new TypeError('No arguments expected'); }
			return (command === 'userDataHome' ? this.userDataHome : this.userHome).toString() as T;
		}
		return super.call(context, command, value, token);
	}
}

function parseDownloadTargetOptions(value: Record<string, unknown>): IDownloadTargetOptions | undefined {
	let title: string | undefined;
	if (value.title !== undefined) {
		if (typeof value.title !== 'string' || value.title.length > 200) throw new TypeError('Invalid file download title');
		title = value.title;
	}
	let filters: IDownloadTargetFilter[] | undefined;
	if (value.filters !== undefined) {
		if (!Array.isArray(value.filters) || value.filters.length > 32) throw new TypeError('Invalid file download filters');
		filters = value.filters.map(entry => {
			if (!isRecord(entry) || typeof entry.name !== 'string' || entry.name.length > 128
				|| !Array.isArray(entry.extensions) || entry.extensions.length === 0 || entry.extensions.length > 32) {
				throw new TypeError('Invalid file download filter');
			}
			const extensions = entry.extensions.map(extension => {
				if (typeof extension !== 'string' || !/^(\*|[a-zA-Z0-9._-]{1,32})$/u.test(extension)) {
					throw new TypeError('Invalid file download filter extension');
				}
				return extension;
			});
			return { name: entry.name, extensions };
		});
	}
	return title !== undefined || filters !== undefined ? { title, filters } : undefined;
}
