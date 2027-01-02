import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableValue, type IObservable } from '../../../../base/common/observable.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { privateChatOrigin } from '../../../../platform/cloud/common/cloud.js';
import { ICloudService } from '../../../services/cloud/browser/cloud.js';
import { shareCreationWindow, shareDefaultDays, shareMaxBytes, shareMaxPages } from '../../../../platform/share/common/shareProtocol.js';
import type { IShareableItem } from '../../../../workbench/contrib/share/common/share.js';
import type { ISavedShare, IShareSource, IShareLink, ISharePayload, IShareSession, IShareLinkService } from './share.js';
import { ShareClient, unavailable } from './shareClient.js';
import { createShareHandle, type IShareEntry, type IShareHandle, ShareStorage } from './shareStorage.js';

async function render(item: IShareSource): Promise<ISharePayload | undefined> {
	if (item.isCurrent?.() === false) return undefined;
	const value = item.canRender?.() === false ? [] : await item.render();
	if (item.isCurrent?.() === false) return undefined;
	if ('contentType' in value) return value;
	if (!value.length) throw new Error(localize('sessions.share.empty', 'Add visible content before sharing.'));
	const content = JSON.stringify(value);
	if (value.length > shareMaxPages || new TextEncoder().encode(content).byteLength > shareMaxBytes) {
		throw new Error(localize('sessions.share.size', 'Limit the shared copy to {0} pages and {1} MB.', shareMaxPages, shareMaxBytes / 1024 / 1024));
	}
	return { contentType: 'application/json', content };
}

function conflict(): Error {
	return new Error(localize('sessions.share.conflict', 'The shared copy changed. Reopen Share to check the public link.'));
}

function checkCurrent(handle: IShareHandle | undefined, current: IShareLink): asserts handle is IShareHandle {
	if (handle?.id !== current.id || !handle.state || handle.state.version !== current.version) throw conflict();
}

function canRetry(handle: IShareHandle): boolean {
	return Date.now() < Number(handle.id.slice(0, 13)) + shareCreationWindow;
}

export class ShareLinkService extends Disposable implements IShareLinkService {
	declare readonly _serviceBrand: undefined;
	private readonly storage = this._register(new ShareStorage());
	private readonly client = new ShareClient(() => this.server, (origin, id) => this.cloud.shareToken(origin, id));
	private readonly sessions = new WeakMap<IShareableItem, IShareSession>();
	private readonly pending = observableValue<ReadonlySet<string>>(this, new Set());
	readonly sharingResources: IObservable<ReadonlySet<string>> = this.pending;

	constructor(@ICloudService private readonly cloud: ICloudService) { super(); }

	private get server(): string | undefined {
		return this.cloud.origin;
	}

	getShareSession(item: IShareableItem): IShareSession | undefined {
		return this.sessions.get(item);
	}

	async withShareSource(item: IShareSource, run: (request: IShareableItem) => Promise<void>): Promise<void> {
		this.assertNotDisposed();
		const { resource, privateOrigin } = item;
		const key = resource.toString();
		if (this.pending.get().has(key) || item.isCurrent?.() === false) return;
		const server = await this.cloud.resolveOrigin();
		const owner = this.cloud.accountId;
		if (this.isDisposed || this.pending.get().has(key) || item.isCurrent?.() === false) return;
		// Only the built-in provider can resolve this request to a preview or transcript.
		const request: IShareableItem = { resourceUri: resource };
		const isCurrent = () => !this.isDisposed && this.sessions.has(request) && this.server === server && owner === this.cloud.accountId && item.isCurrent?.() !== false;
		const session: IShareSession = {
			source: item,
			configured: !!server,
			isCurrent,
			getShareLink: () => this.getShareLink(resource, privateOrigin, !!owner),
			createLink: seconds => this.createLink(session, seconds === shareDefaultDays * 86400 ? undefined : seconds),
			update: item.immutable || privateOrigin ? undefined : async link => {
				if (!isCurrent()) return;
				const body = await render(item);
				if (body && isCurrent()) return this.change(session, link, body);
			},
			setExpiration: (link, seconds) => this.change(session, link, undefined, seconds),
			stopSharing: link => this.remove(resource, privateOrigin, link.id, link, session),
		};
		this.sessions.set(request, session);
		this.pending.set(new Set(this.pending.get()).add(key), undefined);
		try {
			await run(request);
		} finally {
			this.sessions.delete(request);
			const remaining = new Set(this.pending.get());
			remaining.delete(key);
			this.pending.set(remaining, undefined);
		}
	}

	private async run<T>(resource: URI, privateOrigin: string | undefined, operation: (entry: IShareEntry) => Promise<T>, session?: IShareSession): Promise<T> {
		if (session && !session.isCurrent()) throw conflict();
		const server = this.server;
		if (!server || privateOrigin && privateOrigin !== privateChatOrigin(server)) throw unavailable();
		const owner = this.cloud.accountId;
		if (owner && privateOrigin) throw unavailable();
		return this.storage.run(server, resource, privateOrigin, entry => {
			if (owner !== this.cloud.accountId || this.server !== server || session && !session.isCurrent()) throw conflict();
			return operation(entry);
		}, owner);
	}

	private async read(entry: IShareEntry, refresh = false): Promise<IShareLink | undefined> {
		const { handle } = entry;
		if (!handle) return undefined;
		if (!refresh && handle.state && (!handle.state.expiresAt || handle.state.expiresAt > Date.now())) return this.client.link(handle, handle.state);
		const state = await this.client.read(handle);
		if (!state) {
			// Retry a dropped creation response with the original ID while the first request may still arrive.
			if (handle.state || !canRetry(handle)) await entry.remove();
			return undefined;
		}
		await entry.save({ ...handle, state });
		return this.client.link(handle, state);
	}

	async getShareLink(resource: URI, privateOrigin?: string, refresh = false): Promise<IShareLink | undefined> {
		// Background status checks must not block local editing on a network request.
		if (!this.server) return undefined;
		return this.run(resource, privateOrigin, entry => this.read(entry, refresh));
	}

	private async createLink(session: IShareSession, seconds?: number): Promise<IShareLink | undefined> {
		const server = this.server;
		if (!server || !session.isCurrent()) throw unavailable();
		const item = session.source;
		const { resource, privateOrigin } = item;
		// Resolve and create under one lock. Copying a link must never overwrite an existing snapshot.
		return this.run(resource, privateOrigin, async entry => {
			const existing = await this.read(entry, !!entry.handle?.accountId);
			if (existing) return existing;
			const origin = privateOrigin ?? server;
			if (privateOrigin) await this.client.checkPrivateListener(origin);
			if (!session.isCurrent()) return undefined;
			const body = await render(item);
			if (!body || !session.isCurrent()) return undefined;
			let handle = entry.handle;
			if (!handle || handle.state || !canRetry(handle)) {
				handle = await createShareHandle(resource, item.title, origin, !!privateOrigin, this.cloud.accountId);
				await entry.save(handle);
			}
			if (!session.isCurrent()) return undefined;
			return this.write(entry, handle, body, seconds);
		}, session);
	}

	private async change(session: IShareSession, current: IShareLink, body?: ISharePayload, seconds?: number): Promise<IShareLink> {
		const { resource, privateOrigin } = session.source;
		return this.run(resource, privateOrigin, async entry => {
			checkCurrent(entry.handle, current);
			return this.write(entry, entry.handle, body, seconds);
		}, session);
	}

	private async write(entry: IShareEntry, handle: IShareHandle, body?: ISharePayload, seconds?: number): Promise<IShareLink> {
		const result = await this.client.write(handle, body, seconds);
		if (result === 'expired') {
			await entry.remove();
			throw new Error(localize('sessions.share.expired', 'This link has expired. Share again to create a new link.'));
		}
		if (result === 'conflict') {
			const state = await this.client.read(handle);
			if (state) await entry.save({ ...handle, state });
			throw conflict();
		}
		await entry.save({ ...handle, state: result });
		return this.client.link(handle, result);
	}

	async listShares(scheme: string): Promise<ISavedShare[]> {
		const server = this.server;
		return server ? this.storage.list(server, scheme, this.cloud.accountId) : [];
	}

	stopSharing(resource: URI, current: IShareLink, privateOrigin?: string): Promise<void> {
		return this.remove(resource, privateOrigin, current.id, current);
	}

	revoke(saved: ISavedShare): Promise<void> {
		return this.remove(saved.resource, saved.privateOrigin, saved.id);
	}

	private async remove(resource: URI, privateOrigin: string | undefined, id: string, current?: IShareLink, session?: IShareSession): Promise<void> {
		return this.run(resource, privateOrigin, async entry => {
			const { handle } = entry;
			if (!handle) return;
			if (handle.id !== id) throw conflict();
			if (current) checkCurrent(handle, current);
			await this.client.remove(handle);
			await entry.remove();
		}, session);
	}
}
