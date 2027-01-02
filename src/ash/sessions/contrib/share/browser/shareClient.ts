import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { privateChatOrigin } from '../../../../platform/cloud/common/cloud.js';
import { buildPrivateShareLink } from '../../../../platform/share/common/shareLink.js';
import { shareModeHeader, shareProtocolHeader, shareReaderHeader, shareVersion } from '../../../../platform/share/common/shareProtocol.js';
import type { IShareLink, ISharePayload } from './share.js';
import type { IShareHandle, IShareState } from './shareStorage.js';

const encoder = new TextEncoder();

async function credential(handle: IShareHandle, purpose: 'owner' | 'reader'): Promise<string> {
	const value = purpose === 'owner' ? handle.id : 'reader:' + handle.id;
	const signature = await crypto.subtle.sign('HMAC', handle.key, encoder.encode(value));
	return encodeHex(VSBuffer.wrap(new Uint8Array(signature)));
}

export function unavailable(): Error {
	return new Error(localize('sessions.share.unavailable', 'The sharing service is unavailable. Check the connection and try again.'));
}

async function request(url: URL, restricted: boolean, options: RequestInit): Promise<Response> {
	const response = await fetch(url, {
		credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000), referrerPolicy: 'no-referrer',
		...options,
	}).catch(() => { throw unavailable(); });
	if (response.headers.get(shareProtocolHeader) !== '1' || (response.headers.get(shareModeHeader) === 'private') !== restricted) throw unavailable();
	return response;
}

async function readState(response: Response): Promise<IShareState> {
	if (!response.ok) throw unavailable();
	const value: unknown = await response.json().catch(() => undefined);
	if (!isRecord(value) || typeof value.version !== 'string' || !shareVersion.test(value.version)
		|| (value.expiresAt !== undefined && (typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= 0 || value.expiresAt >= 8.64e15))) throw unavailable();
	return { version: value.version, expiresAt: value.expiresAt };
}

export class ShareClient {
	constructor(
		private readonly getServer: () => string | undefined,
		private readonly getAccountToken: (origin: string, accountId: string) => Promise<string>,
	) { }

	async checkPrivateListener(origin: string): Promise<void> {
		const response = await request(new URL('/health', origin), true, {});
		if (!response.ok) throw unavailable();
	}

	async link(handle: IShareHandle, state: IShareState): Promise<IShareLink> {
		const { id, origin } = handle;
		const url = handle.private
			? buildPrivateShareLink({ origin, id, reader: await credential(handle, 'reader') }).toString()
			: origin + '/s/' + id + '/';
		return { id, url, title: handle.title, ...state };
	}

	private async send(handle: IShareHandle, method: 'GET' | 'PUT' | 'PATCH' | 'DELETE', body?: ISharePayload, seconds?: number): Promise<Response> {
		const token = handle.accountId ? await this.getAccountToken(handle.origin, handle.accountId) : await credential(handle, 'owner');
		const headers = new Headers({ Authorization: 'Bearer ' + token });
		if (body) headers.set('Content-Type', body.contentType);
		if ((method === 'PUT' || method === 'PATCH') && handle.state) headers.set('If-Match', handle.state.version);
		const url = new URL('/v1/shares/' + handle.id, handle.origin);
		if (seconds !== undefined) url.searchParams.set('ttl', String(seconds));
		if (handle.private && body) headers.set(shareReaderHeader, await credential(handle, 'reader'));
		const server = this.getServer();
		if (!server || handle.origin !== (handle.private ? privateChatOrigin(server) : server)) throw unavailable();
		return request(url, handle.private, { method, headers, body: body?.content });
	}

	async read(handle: IShareHandle): Promise<IShareState | undefined> {
		const response = await this.send(handle, 'GET');
		return response.status === 404 ? undefined : readState(response);
	}

	async write(handle: IShareHandle, body?: ISharePayload, seconds?: number): Promise<IShareState | 'conflict' | 'expired'> {
		const response = await this.send(handle, body ? 'PUT' : 'PATCH', body, seconds);
		if (response.status === 429) throw new Error(localize('sessions.share.limit', 'Too many sharing requests. Try again in a minute.'));
		if (response.status === 410) return 'expired';
		if (response.status === 409) return 'conflict';
		return readState(response);
	}

	async remove(handle: IShareHandle): Promise<void> {
		if ((await this.send(handle, 'DELETE')).status !== 204) throw unavailable();
	}
}
