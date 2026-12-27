import { shareId, shareModeHeader, shareReaderHeader, shareToken } from '../../src/ash/platform/share/common/shareLink.ts';
import { chatShareMediaType, readChatShareSnapshot, type ChatShareSnapshot } from '../../src/ash/platform/chat/common/chatShare.ts';
import { serveChat } from './chat.ts';
import {
	shareCreationWindow, shareDefaultDays, shareMaxBytes, shareMaxPages, sharePagePath, type IShareFile,
} from '../../src/ash/sessions/contrib/share/common/share.ts';

interface Environment {
	readonly ASH_SHARE_MODE?: 'private';
	readonly SHARES: { getByName(id: string): { fetch(request: Request): Promise<Response>; }; };
	readonly WRITE_LIMIT?: { limit(options: { key: string; }): Promise<{ success: boolean; }>; };
}

interface Transaction {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	delete(key: string): Promise<boolean>;
	setAlarm(time: number): Promise<void>;
	deleteAlarm(): Promise<void>;
}

interface Storage extends Transaction {
	transaction<T>(operation: (tx: Transaction) => Promise<T>): Promise<T>;
	deleteAll(): Promise<void>;
}

interface Snapshot {
	readonly owner: string;
	readonly version: string;
	readonly sharedAt: number;
	readonly readerDigest?: string;
	readonly transcript?: ChatShareSnapshot;
	readonly expiresAt?: number;
	readonly creationDeadline: number;
	readonly pages: Record<string, number>;
}
interface Tombstone {
	readonly owner: string;
	readonly version?: undefined;
	readonly purgeAt: number;
}

const headers = {
	'Cache-Control': 'no-store',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
	'X-Robots-Tag': 'noindex, nofollow',
};
const apiHeaders = {
	...headers, 'Access-Control-Allow-Origin': '*', 'X-Ash-Share-Protocol': '1',
	'Access-Control-Expose-Headers': 'X-Ash-Share-Protocol, ' + shareModeHeader,
};
const pageHeaders = {
	...headers,
	'Content-Type': 'text/html; charset=utf-8',
	'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
	'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const encoder = new TextEncoder();
const chunkSize = 512 * 1024;
const key = 'share';

function api(status: number, snapshot?: Snapshot): Response {
	return snapshot
		? Response.json({ version: snapshot.version, sharedAt: snapshot.sharedAt, expiresAt: snapshot.expiresAt }, { status, headers: apiHeaders })
		: new Response(null, { status, headers: apiHeaders });
}

function missing(): Response {
	return new Response('Page not found', { status: 404, headers });
}

async function digest(input: string): Promise<string> {
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(input)));
	return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

/** Keep the static format narrow even for clients other than Ash. Active content is also disabled by CSP. */
function validFile(file: IShareFile): boolean {
	return !!file && file.contentType === 'text/html' && typeof file.path === 'string' && sharePagePath.test(file.path)
		&& typeof file.content === 'string' && file.content.startsWith('<!doctype html>') && file.content.includes('<svg')
		&& !/<(?:script|iframe|frame|object|embed|base|link|form|input|button|audio|video|applet|portal|noscript)\b|<meta\b(?! charset="utf-8">| name="viewport" content="width=device-width, initial-scale=1">)/iu.test(file.content);
}

async function readFiles(request: Request): Promise<IShareFile[] | Response> {
	if (request.headers.get('Content-Type')?.split(';', 1)[0] !== 'application/json') return api(415);
	const reader = request.body?.getReader();
	if (!reader) return api(400);
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let size = 0;
	let body = '';
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > shareMaxBytes) { await reader.cancel(); return api(413); }
			body += decoder.decode(value, { stream: true });
		}
		const files = JSON.parse(body + decoder.decode());
		if (!Array.isArray(files) || !files.length || files.length > shareMaxPages || !files.every(validFile)) return api(400);
		const paths = new Set(files.map(file => file.path));
		if (paths.size !== files.length || !paths.has('index.html')) return api(400);
		return files;
	} catch { return api(400); }
}

async function removeFiles(tx: Transaction, snapshot: Snapshot): Promise<void> {
	for (const [path, count] of Object.entries(snapshot.pages)) {
		for (let i = 0; i < count; i++) await tx.delete(path + ':' + i);
	}
}

function expired(snapshot: Snapshot): boolean {
	return snapshot.expiresAt !== undefined && snapshot.expiresAt <= Date.now();
}

// Keep only a short-lived marker until a delayed initial PUT can no longer claim the address.
async function revoke(tx: Transaction, owner: string, deadline: number, snapshot?: Snapshot): Promise<void> {
	if (snapshot) await removeFiles(tx, snapshot);
	const purgeAt = Math.max(deadline, Date.now() + 1000);
	await tx.put(key, { owner, purgeAt } satisfies Tombstone);
	await tx.setAlarm(purgeAt);
}

/** Each public address maps to one object. The manifest and all its pages change in one transaction. */
export class Share {
	private readonly storage: Storage;
	constructor(state: { storage: Storage; }) { this.storage = state.storage; }

	async fetch(request: Request): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname.startsWith('/s/')) {
			const path = pathname.split('/').slice(3).join('/') + 'index.html';
			return this.storage.transaction(async tx => {
				const current = await tx.get<Snapshot | Tombstone>(key);
				if (!current?.version || current.readerDigest || expired(current)) return missing();
				if (current.transcript) return path === 'index.html' ? serveChat(request, current.transcript, headers) : missing();
				if (!current.pages[path]) return missing();
				const chunks: Uint8Array<ArrayBuffer>[] = [];
				if (request.method === 'GET') {
					for (let i = 0; i < current.pages[path]; i++) {
						const bytes = await tx.get<Uint8Array<ArrayBuffer>>(path + ':' + i);
						if (!bytes) return missing();
						chunks.push(bytes);
					}
				}
				return new Response(request.method === 'HEAD' ? null : new Blob(chunks), { headers: pageHeaders });
			});
		}

		const id = pathname.split('/').at(-1)!;
		const owner = await digest(request.headers.get('Authorization')!);
		if (pathname.startsWith('/v1/read/')) {
			const current = await this.storage.get<Snapshot | Tombstone>(key);
			return current?.version && current.transcript && !expired(current) && current.readerDigest === owner
				? Response.json(current.transcript, { headers: apiHeaders }) : api(404);
		}
		const issued = Number(id.slice(0, 13));
		const deadline = issued + shareCreationWindow;
		let files: IShareFile[] = [];
		let transcript: ChatShareSnapshot | undefined;
		let version: string | undefined;
		const reader = request.headers.get(shareReaderHeader);
		const readerDigest = reader ? await digest('Bearer ' + reader) : undefined;
		if (request.method === 'PUT') {
			if (request.headers.get('Content-Type') === chatShareMediaType) {
				try { transcript = await readChatShareSnapshot(request.body); }
				catch (error) { return api(error instanceof RangeError ? 413 : 400); }
			} else {
				if (reader) return api(415);
				const pages = await readFiles(request);
				if (pages instanceof Response) return pages;
				files = pages;
			}
			version = await digest(JSON.stringify(transcript ?? files));
		}
		return this.storage.transaction(async tx => {
			const current = await tx.get<Snapshot | Tombstone>(key);
			if (current && current.owner !== owner) return api(403);
			if (request.method === 'GET') return current?.version && !expired(current) ? api(200, current) : api(404);
			const now = Date.now();
			if (issued > now + 5 * 60_000 || (!current && now >= deadline)) return api(request.method === 'DELETE' ? 204 : 410);
			if (request.method === 'DELETE') {
				if (!current || current.version) await revoke(tx, owner, deadline, current);
				return api(204);
			}
			if (current && (!current.version || expired(current))) return api(410);
			const ttl = new URL(request.url).searchParams.get('ttl');
			if (ttl !== null && (!/^\d{1,8}$/u.test(ttl) || Number(ttl) > 365 * 86400)) return api(400);
			if (request.method === 'PATCH') {
				if (!current) return api(410);
				if (request.headers.get('If-Match') !== current.version) return api(409);
				if (ttl === null) return api(400);
				const expiresAt = Number(ttl) ? now + Number(ttl) * 1000 : undefined;
				if (expiresAt) await tx.setAlarm(expiresAt);
				else await tx.deleteAlarm();
				const next: Snapshot = { ...current, expiresAt, creationDeadline: deadline };
				await tx.put(key, next);
				return api(200, next);
			}
			if (!version) return api(405);
			if (current?.version === version && current.readerDigest === readerDigest) return api(200, current);
			if (current && (current.transcript || transcript)) return api(409);
			if (request.headers.get('If-Match') !== (current?.version ?? null)) return api(409);
			if (current?.version) await removeFiles(tx, current);
			const pages: Record<string, number> = {};
			for (const file of files) {
				const bytes = encoder.encode(file.content);
				pages[file.path] = Math.ceil(bytes.length / chunkSize);
				for (let i = 0; i < pages[file.path]; i++) {
					await tx.put(file.path + ':' + i, bytes.slice(i * chunkSize, (i + 1) * chunkSize));
				}
			}
			let expiresAt = current?.expiresAt;
			// An existing site without a deadline is permanent, including after updates.
			if (!current) {
				const seconds = ttl === null ? shareDefaultDays * 86400 : Number(ttl);
				expiresAt = seconds ? now + seconds * 1000 : undefined;
				if (expiresAt) await tx.setAlarm(expiresAt);
			}
			const record: Snapshot = { owner, version, sharedAt: now, pages, transcript, readerDigest, expiresAt, creationDeadline: deadline };
			await tx.put(key, record);
			return api(current ? 200 : 201, record);
		});
	}

	async alarm(): Promise<void> {
		const current = await this.storage.get<Snapshot | Tombstone>(key);
		if (!current) return;
		if (current.version === undefined) {
			if (current.purgeAt <= Date.now()) await this.storage.deleteAll();
			else await this.storage.setAlarm(current.purgeAt);
			return;
		}
		if (!expired(current)) {
			if (current.expiresAt) await this.storage.setAlarm(current.expiresAt);
			return;
		}
		const deadline = current.creationDeadline;
		if (deadline > Date.now()) await revoke(this.storage, current.owner, deadline, current);
		else await this.storage.deleteAll();
	}
}

// The standalone service has no Cloudflare rate-limit binding. Bound writes per process.
let writeMinute: number | undefined;
let writes = 0;
async function permitWrite(request: Request, env: Environment): Promise<boolean> {
	if (env.WRITE_LIMIT) return (await env.WRITE_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success;
	const minute = Math.floor(Date.now() / 60_000);
	if (minute !== writeMinute) { writeMinute = minute; writes = 0; }
	return ++writes <= 60;
}

function privateResponse(response: Response): Response {
	const headers = new Headers(response.headers);
	headers.set(shareModeHeader, 'private');
	return new Response(response.body, { status: response.status, headers });
}

export default {
	async fetch(request: Request, env: Environment): Promise<Response> {
		const { pathname } = new URL(request.url);
		const privateHost = env.ASH_SHARE_MODE === 'private';
		if (pathname === '/health' && request.method === 'GET') return privateHost ? privateResponse(api(204)) : api(204);
		const page = /^\/s\/([^/]+)\/(?:([a-z0-9][a-z0-9-]{0,63})\/)?$/u.exec(pathname);
		if (page && shareId.test(page[1])) {
			if (privateHost) return missing();
			if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers });
			return env.SHARES.getByName(page[1]).fetch(request);
		}
		const route = /^\/v1\/(shares|read)\/([^/]+)$/u.exec(pathname);
		if (!route || !shareId.test(route[2])) return missing();
		const read = route[1] === 'read';
		if (read && !privateHost) return api(404);
		if (request.method === 'OPTIONS') return new Response(null, {
			status: 204, headers: {
				...apiHeaders, 'Access-Control-Allow-Methods': read ? 'GET' : 'GET, PUT, PATCH, DELETE',
				'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, ' + shareReaderHeader,
			}
		});
		if (read ? request.method !== 'GET' : !['GET', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return api(405);
		const auth = request.headers.get('Authorization');
		if (!auth?.startsWith('Bearer ') || !shareToken.test(auth.slice(7))) return api(401);
		if (request.method === 'PUT') {
			const reader = request.headers.get(shareReaderHeader);
			if (privateHost ? !reader || !shareToken.test(reader) || reader === auth.slice(7) : reader !== null) return api(400);
		}
		if (request.method !== 'GET' && !await permitWrite(request, env)) return api(429);
		try {
			const response = await env.SHARES.getByName(route[2]).fetch(request);
			return privateHost ? privateResponse(response) : response;
		} catch { return api(503); }
	},
};
