import { isRecord } from '../../../../base/common/types.js';
import { isUUID } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import { shareId, shareModeHeader, shareProtocolHeader } from '../../../../platform/share/common/shareProtocol.js';
import type { ICloudFile, ICloudManagement, ICloudSite } from '../../../services/cloud/browser/cloud.js';
import { siteName } from './cloudUploads.js';

export function unavailable(): Error {
	return new Error(localize('sessions.cloud.unavailable', 'Cannot reach Ash Cloud. Check the server address and network, or pair again in Settings.'));
}

export class CloudAccessDenied extends Error { }

type CloudMethod = 'GET' | 'PUT' | 'POST' | 'DELETE';

async function request(origin: string, path: string, token?: string, method: CloudMethod = 'GET', body?: FormData, version?: number): Promise<Response> {
	const url = new URL(path, origin);
	if (url.origin !== origin || !parseCloudServerOrigin(origin) || token && !url.pathname.startsWith('/v1/')) throw unavailable();
	const headers = new Headers();
	if (token) headers.set('Authorization', 'Bearer ' + token);
	if (version !== undefined) headers.set('If-Match', String(version));
	const response = await fetch(url, {
		method, headers, body, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
		signal: AbortSignal.timeout(body ? 120_000 : path === '/health' ? 5000 : 30_000),
	}).catch(() => { throw unavailable(); });
	if (response.status === 401) throw new CloudAccessDenied(localize('sessions.cloud.denied', 'Ash Cloud rejected this credential. Reconnect in Settings.'));
	if (response.status === 409 || response.status === 412) throw new Error(localize('sessions.cloud.conflict', 'The site changed on the server. Reopen Sites and try again.'));
	if (!response.ok) throw new Error(localize('sessions.cloud.error', 'Ash Cloud could not complete the request (HTTP {0}).', response.status));
	return response;
}

function checkedLink(origin: string, href: unknown, site: boolean): string {
	if (typeof href !== 'string' || !URL.canParse(href)) throw unavailable();
	const url = new URL(href);
	const server = new URL(origin);
	if (!url.username && !url.password && !url.hash && !url.search && url.protocol === server.protocol && url.hostname === server.hostname
		&& (site ? url.pathname === '/' && !!url.port : url.origin === origin && /^\/f\/[a-f0-9]{32}$/u.test(url.pathname))) return url.href;
	throw new Error(localize('sessions.cloud.invalidLink', 'The server returned an unexpected link.'));
}

export async function verifyCloudServer(origin: string): Promise<void> {
	const response = await request(origin, '/health');
	if (response.headers.get('X-Ash-Cloud-Protocol') !== '1' || response.headers.get(shareProtocolHeader) !== '1'
		|| response.headers.get(shareModeHeader) === 'private') throw unavailable();
}

export async function verifyCloudAccess(origin: string, token: string, personal = false): Promise<void> {
	const info: unknown = await (await request(origin, '/v1/info', token)).json();
	if (!isRecord(info) || info.protocol !== 1 || !Array.isArray(info.capabilities)
		|| !info.capabilities.includes('files') || (personal ? info.personal !== true : !info.capabilities.includes('sites'))) throw unavailable();
}

function sitePath(name: string): string {
	if (!siteName.test(name)) throw unavailable();
	return '/v1/sites/' + name;
}

function filePath(id: string): string {
	if (!isUUID(id)) throw unavailable();
	return '/v1/files/' + id;
}

function integer(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

async function readList(response: Response): Promise<unknown[]> {
	const items: unknown = await response.json();
	if (!Array.isArray(items)) throw unavailable();
	return items;
}

async function readLink(response: Response, site: boolean, origin: string): Promise<string> {
	const value: unknown = await response.json();
	if (!isRecord(value)) throw unavailable();
	return checkedLink(origin, value.url, site);
}

export class CloudClient implements ICloudManagement {
	constructor(
		readonly origin: string,
		private readonly getCredential: () => Promise<string>,
		private readonly onDenied?: (token: string) => Promise<void>,
	) { }

	private async send(path: string, method: CloudMethod = 'GET', body?: FormData, version?: number): Promise<Response> {
		const token = await this.getCredential();
		try {
			return await request(this.origin, path, token, method, body, version);
		} catch (error) {
			if (error instanceof CloudAccessDenied) await this.onDenied?.(token);
			throw error;
		}
	}

	async listSites(): Promise<ICloudSite[]> {
		return (await readList(await this.send('/v1/sites'))).map(site => {
			if (!isRecord(site) || typeof site.name !== 'string' || !siteName.test(site.name)
				|| site.active !== null && !integer(site.active) || !Array.isArray(site.versions)) throw unavailable();
			const versions = site.versions.map((item: unknown) => {
				if (!isRecord(item) || !integer(item.version) || !integer(item.createdAt)) throw unavailable();
				return { version: item.version, createdAt: item.createdAt };
			});
			return { name: site.name, active: site.active, url: checkedLink(this.origin, site.url, true), versions };
		});
	}

	async publishSite(name: string, files: ReadonlyMap<string, File>, spa: boolean, active: number): Promise<string> {
		const body = new FormData();
		for (const [path, file] of files) body.append(path, file);
		return readLink(await this.send(sitePath(name) + '?spa=' + spa, 'PUT', body, active), true, this.origin);
	}

	async rollbackSite(name: string, version: number): Promise<void> {
		if (!integer(version)) throw unavailable();
		await this.send(sitePath(name) + '/rollback/' + version, 'POST');
	}

	async unpublishSite(name: string): Promise<void> {
		await this.send(sitePath(name) + '/unpublish', 'POST');
	}

	async deleteSite(name: string): Promise<void> {
		await this.send(sitePath(name), 'DELETE');
	}

	async listShares(): Promise<{ id: string; title: string; url: string }[]> {
		return (await readList(await this.send('/v1/shares'))).map(share => {
			if (!isRecord(share) || typeof share.id !== 'string' || !shareId.test(share.id) || typeof share.title !== 'string'
				|| share.url !== this.origin + '/s/' + share.id + '/') throw unavailable();
			return { id: share.id, title: share.title, url: share.url };
		});
	}

	async revokeShare(id: string): Promise<void> {
		if (!shareId.test(id)) throw unavailable();
		await this.send('/v1/shares/' + id, 'DELETE');
	}

	async listFiles(): Promise<ICloudFile[]> {
		return (await readList(await this.send('/v1/files'))).map(file => {
			if (!isRecord(file) || typeof file.id !== 'string' || !isUUID(file.id) || typeof file.name !== 'string'
				|| !integer(file.bytes) || file.expiresAt !== null && !integer(file.expiresAt)) throw unavailable();
			const url = file.url === null ? null : checkedLink(this.origin, file.url, false);
			return { id: file.id, name: file.name, bytes: file.bytes, expiresAt: file.expiresAt, url };
		});
	}

	async uploadFile(file: File): Promise<void> {
		const body = new FormData();
		body.append('file', file);
		await this.send('/v1/files', 'POST', body);
	}

	async downloadFile(id: string): Promise<Blob> {
		return (await this.send(filePath(id))).blob();
	}

	async createFileLink(id: string, seconds: number): Promise<string> {
		if (!integer(seconds)) throw unavailable();
		return readLink(await this.send(filePath(id) + '/link?ttl=' + seconds, 'POST'), false, this.origin);
	}

	async revokeFileLink(id: string): Promise<void> {
		await this.send(filePath(id) + '/link', 'DELETE');
	}

	async deleteFile(id: string): Promise<void> {
		await this.send(filePath(id), 'DELETE');
	}
}
