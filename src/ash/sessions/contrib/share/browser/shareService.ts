import type { IAction } from '../../../../base/common/actions.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { IndexedDB } from '../../../../base/browser/indexedDB.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isRecord } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ashCloudServer, cloudOrigin, privateChatOrigin } from '../../../../platform/ashCloud/common/ashCloud.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { buildPrivateShareLink, shareId, shareModeHeader, shareReaderHeader } from '../../../../platform/share/common/shareLink.js';
import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import {
	shareCreationWindow, shareDefaultDays, shareMaxBytes, shareMaxPages, shareVersion, type IShareFile, type IShareLink, type IShareProvider,
} from '../common/share.js';
import { createShareHandle, shareCredential, ShareStorage, type IShareHandle } from './shareStorage.js';

export const IShareService = createServiceIdentifier<IShareService>('shareService');

/** The caller owns resource selection, previews and local export commands. */
export interface IShareSource {
	readonly immutable?: boolean;
	readonly privateOrigin?: string;
	readonly resource: URI;
	readonly title: string;
	readonly description?: string;
	readonly previewText?: string;
	readonly accessDetail?: string;
	readonly icon?: Icon;
	readonly exportActions?: readonly IAction[];
	createPreview?(owner: Document, signal: AbortSignal): Promise<HTMLElement | undefined>;
	isCurrent?(): boolean;
	canRender?(): boolean;
	render(): ShareContent | Promise<ShareContent>;
}

interface Payload {
	readonly contentType: string;
	readonly content: string;
}

type ShareContent = readonly IShareFile[] | Payload;

interface SavedShare {
	readonly resource: URI;
	readonly title: string;
	readonly id: string;
	readonly privateOrigin?: string;
}

export interface IShareService {
	readonly _serviceBrand: undefined;
	getShareProvider(source: IShareSource): IShareProvider;
	getShareLink(resource: URI, privateOrigin?: string, refresh?: boolean): Promise<IShareLink | undefined>;
	stopSharing(resource: URI, current: IShareLink, privateOrigin?: string): Promise<void>;
	listShares(scheme: string): Promise<SavedShare[]>;
	revoke(saved: SavedShare): Promise<void>;
}

export function configuredOrigin(value: unknown): string {
	const origin = cloudOrigin(value);
	if (!origin) throw new TypeError(localize('sessions.share.invalidOrigin', 'Enter an HTTPS service origin or an HTTP loopback origin for local testing.'));
	return origin;
}

const store = 'shares';
const encoder = new TextEncoder();

interface Handle extends IShareHandle {
	readonly resource: string;
	readonly title: string;
	readonly origin: string;
	readonly private: boolean;
	readonly state?: { readonly version: string; readonly expiresAt?: number; };
}

async function render(source: IShareSource): Promise<Payload | undefined> {
	if (source.isCurrent?.() === false) return undefined;
	const value = source.canRender?.() === false ? [] : await source.render();
	if (source.isCurrent?.() === false) return undefined;
	if ('contentType' in value) return value;
	if (!value.length) throw new Error(localize('sessions.share.empty', 'Add visible content before sharing.'));
	return { contentType: 'application/json', content: serializeFiles(value) };
}

function unavailable(): Error {
	return new Error(localize('sessions.share.unavailable', 'The sharing service is unavailable. Check the connection and try again.'));
}

function serializeFiles(files: readonly IShareFile[]): string {
	const body = JSON.stringify(files);
	if (files.length > shareMaxPages || encoder.encode(body).byteLength > shareMaxBytes) {
		throw new Error(localize('sessions.share.size', 'Limit the shared copy to {0} pages and {1} MB.', shareMaxPages, shareMaxBytes / 1024 / 1024));
	}
	return body;
}

function conflict(): Error {
	return new Error(localize('sessions.share.conflict', 'The shared copy changed. Reopen Share to check the public link.'));
}

function checkCurrent(handle: Handle | undefined, current: IShareLink): asserts handle is Handle {
	if (handle?.id !== current.id || !handle.state || handle.state.version !== current.version) throw conflict();
}

function canRetry(handle: Handle): boolean {
	return Date.now() < Number(handle.id.slice(0, 13)) + shareCreationWindow;
}

/** Keep management keys in the local profile, separate from exported files and public links. */
export class ShareService extends Disposable implements IShareService {
	declare readonly _serviceBrand: undefined;
	private readonly storage = this._register(new ShareStorage());

	constructor(@IConfigurationService private readonly configuration: IConfigurationService) { super(); }

	getShareProvider(source: IShareSource): IShareProvider {
		const { resource, privateOrigin } = source;
		const server = this.server;
		return {
			getShareLink: () => this.getShareLink(resource, privateOrigin),
			provideShare: seconds => this.provideShare(source, server, seconds === shareDefaultDays * 86400 ? undefined : seconds),
			update: source.immutable || privateOrigin ? undefined : async link => {
				const body = await render(source);
				if (!body) return;
				return this.change(source, link, 'PUT', body);
			},
			setExpiration: (link, seconds) => this.change(source, link, 'PATCH', undefined, seconds),
			stopSharing: link => this.stopSharing(resource, link, privateOrigin),
		};
	}

	private get server(): string | undefined {
		return cloudOrigin(this.configuration.getValue(ashCloudServer));
	}

	private async run<T>(resource: URI, privateOrigin: string | undefined, operation: (db: IndexedDB, key: string, handle?: Handle) => Promise<T>): Promise<T> {
		const server = this.server;
		if (!server || privateOrigin && privateOrigin !== privateChatOrigin(server)) throw unavailable();
		const origin = privateOrigin ?? server;
		const key = JSON.stringify([privateOrigin, resource.toString(), server]);
		return this.storage.run('ash-share:' + key, async db => {
			let handle: Handle | undefined = await db.runInTransaction(store, 'readonly', entries => entries.get(key));
			if (!handle) {
				// Recover existing links only when this exact server has been selected.
				const legacy = JSON.stringify([privateOrigin, resource.toString()]);
				const previous: Handle | undefined = await db.runInTransaction(store, 'readonly', entries => entries.get(legacy));
				if (previous?.origin === origin) {
					handle = previous;
					await db.runInTransaction(store, 'readwrite', entries => {
						entries.delete(legacy);
						return entries.put(previous, key);
					});
				}
			}
			if (this.server !== server) throw conflict();
			if (handle && (!shareId.test(handle.id) || handle.resource !== resource.toString() || handle.private !== !!privateOrigin
				|| handle.origin !== origin
				|| !(handle.key instanceof CryptoKey) || handle.key.extractable || handle.key.algorithm.name !== 'HMAC' || !handle.key.usages.includes('sign'))) {
				throw new Error(localize('sessions.share.invalidKey', 'The key for managing this link is unavailable in this profile.'));
			}
			return operation(db, key, handle);
		});
	}

	private async request(handle: Handle, method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', body?: Payload, seconds?: number): Promise<Response> {
		const headers = new Headers({ Authorization: `Bearer ${await shareCredential(handle, 'owner')}` });
		if (body) headers.set('Content-Type', body.contentType);
		if ((method === 'PUT' || method === 'PATCH') && handle.state) headers.set('If-Match', handle.state.version);
		const url = new URL('/v1/shares/' + handle.id, handle.origin);
		if (seconds !== undefined) url.searchParams.set('ttl', String(seconds));
		const options: RequestInit = {
			credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000), referrerPolicy: 'no-referrer',
		};
		try {
			if (handle.private && body) headers.set(shareReaderHeader, await shareCredential(handle, 'reader'));
			const response = await fetch(url, { ...options, method, headers, body: body?.content });
			if (response.headers.get('X-Ash-Share-Protocol') !== '1' || (response.headers.get(shareModeHeader) === 'private') !== handle.private) throw unavailable();
			const server = this.server;
			if (!server || handle.origin !== (handle.private ? privateChatOrigin(server) : server)) throw conflict();
			return response;
		} catch { throw unavailable(); }
	}

	private async link(handle: Handle, state: NonNullable<Handle['state']>): Promise<IShareLink> {
		const { id, origin } = handle;
		const url = handle.private
			? buildPrivateShareLink({ origin, id, reader: await shareCredential(handle, 'reader') }).toString()
			: origin + '/s/' + id + '/';
		return { id, url, title: handle.title, ...state };
	}

	private async save(db: IndexedDB, key: string, handle: Handle, response: Response): Promise<IShareLink> {
		if (!response.ok) throw unavailable();
		const value: unknown = await response.json().catch(() => undefined);
		if (!isRecord(value) || typeof value.version !== 'string' || !shareVersion.test(value.version)
			|| (value.expiresAt !== undefined && (typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0 || value.expiresAt >= 8.64e15))) throw unavailable();
		const state = { version: value.version, expiresAt: value.expiresAt };
		await db.runInTransaction(store, 'readwrite', entries => entries.put({ ...handle, state }, key));
		return this.link(handle, state);
	}

	private async read(db: IndexedDB, key: string, handle?: Handle, refresh = false): Promise<IShareLink | undefined> {
		if (!handle) return undefined;
		if (!refresh && handle.state && (!handle.state.expiresAt || handle.state.expiresAt > Date.now())) return this.link(handle, handle.state);
		const response = await this.request(handle, 'GET');
		if (response.status === 404) {
			// Retry a dropped creation response with the original ID while the first request may still arrive.
			if (handle.state || !canRetry(handle)) await db.runInTransaction(store, 'readwrite', entries => entries.delete(key));
			return undefined;
		}
		return this.save(db, key, handle, response);
	}

	getShareLink(resource: URI, privateOrigin?: string, refresh = false): Promise<IShareLink | undefined> {
		if (!this.server) return Promise.resolve(undefined);
		return this.run(resource, privateOrigin, (db, key, handle) => this.read(db, key, handle, refresh));
	}

	private async provideShare(source: IShareSource, server: string | undefined, seconds?: number): Promise<IShareLink | undefined> {
		if (!server || server !== this.server) throw unavailable();
		const { resource, privateOrigin } = source;
		// Resolve and create under one lock. Copying a link must never overwrite an existing snapshot.
		return this.run(resource, privateOrigin, async (db, key, saved) => {
			const existing = await this.read(db, key, saved);
			if (existing) return existing;
			const origin = privateOrigin ?? server;
			if (privateOrigin) {
				const health = await fetch(origin + '/health', {
					credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000), referrerPolicy: 'no-referrer',
				}).catch(() => undefined);
				if (!health?.ok || health.headers.get(shareModeHeader) !== 'private' || health.headers.get('X-Ash-Share-Protocol') !== '1') throw unavailable();
			}
			const body = await render(source);
			if (!body || server !== this.server) return undefined;
			let handle = saved;
			if (!handle || handle.state || !canRetry(handle)) {
				handle = { ...await createShareHandle(), resource: resource.toString(), origin, private: !!privateOrigin, title: source.title };
				await db.runInTransaction(store, 'readwrite', entries => entries.put(handle, key));
			}
			if (handle.origin !== origin) throw conflict();
			if (source.isCurrent?.() === false) return undefined;
			return this.result(db, key, handle, await this.request(handle, 'PUT', body, seconds));
		});
	}

	private change(source: IShareSource, current: IShareLink, method: 'PUT' | 'PATCH', body?: Payload, seconds?: number): Promise<IShareLink> {
		return this.run(source.resource, source.privateOrigin, async (db, key, handle) => {
			checkCurrent(handle, current);
			return this.result(db, key, handle, await this.request(handle, method, body, seconds));
		});
	}

	private async result(db: IndexedDB, key: string, handle: Handle, response: Response): Promise<IShareLink> {
		if (response.status === 429) throw new Error(localize('sessions.share.limit', 'Too many sharing requests. Try again in a minute.'));
		if (response.status === 410) {
			await db.runInTransaction(store, 'readwrite', entries => entries.delete(key));
			throw new Error(localize('sessions.share.expired', 'This link has expired. Share again to create a new link.'));
		}
		if (response.status === 409) {
			await this.save(db, key, handle, await this.request(handle, 'GET'));
			throw conflict();
		}
		return this.save(db, key, handle, response);
	}

	async listShares(scheme: string): Promise<SavedShare[]> {
		const db = await this.storage.open();
		const records: Handle[] = await db.runInTransaction(store, 'readonly', entries => entries.getAll());
		const server = this.server;
		if (!server) return [];
		return records.flatMap(({ id, resource, title, private: restricted, origin }) => {
			if (origin !== (restricted ? privateChatOrigin(server) : server)) return [];
			const uri = URI.parse(resource);
			return uri.scheme === scheme ? [{ id, resource: uri, title, privateOrigin: restricted ? origin : undefined }] : [];
		});
	}

	stopSharing(resource: URI, current: IShareLink, privateOrigin?: string): Promise<void> {
		return this.remove(resource, privateOrigin, current.id, current);
	}

	revoke(saved: SavedShare): Promise<void> {
		return this.remove(saved.resource, saved.privateOrigin, saved.id);
	}

	private remove(resource: URI, privateOrigin: string | undefined, id: string, current?: IShareLink): Promise<void> {
		return this.run(resource, privateOrigin, async (db, key, handle) => {
			if (!handle) return;
			if (handle.id !== id) throw conflict();
			if (current) checkCurrent(handle, current);
			const response = await this.request(handle, 'DELETE');
			if (response.status !== 204) throw unavailable();
			await db.runInTransaction(store, 'readwrite', entries => entries.delete(key));
		});
	}
}
