import zhCN from '../../extensions/language-pack-zh-cn/translations/sessions-share.json';
import { Marked } from '../../src/ash/base/common/marked/marked.js';
import {
	chatShareCreationWindowMs, chatShareDurationHeader, chatShareDurationMs, chatShareId, chatShareModeHeader,
	chatSharePageLabels, chatShareReaderHeader, chatShareToken, defaultChatShareDuration, isChatShareDuration,
	readChatShareSnapshot, type ChatShareDuration, type ChatShareSnapshot,
} from '../../src/ash/platform/chat/common/chatShare.ts';

interface Environment {
	readonly SHARES: { getByName(name: string): { fetch(request: Request): Promise<Response>; }; };
	readonly WRITE_LIMIT?: { limit(options: { key: string; }): Promise<{ success: boolean; }>; };
	readonly ASH_SHARE_MODE?: 'private';
}

interface ShareTransaction {
	get<T>(key: string): Promise<T | undefined>;
	put(key: string, value: unknown): Promise<void>;
	setAlarm(time: number): Promise<void>;
	deleteAlarm(): Promise<void>;
}

interface ShareStorage extends ShareTransaction {
	transaction<T>(operation: (transaction: ShareTransaction) => Promise<T>): Promise<T>;
	deleteAll(): Promise<void>;
}

interface PublishedShare {
	readonly owner: string;
	readonly snapshot: ChatShareSnapshot;
	readonly digest: string;
	readonly readerDigest?: string;
	readonly expiresAt: number | null;
	readonly duration?: ChatShareDuration;
	readonly cleanupAt?: number;
}

type ShareRecord = PublishedShare | { readonly owner: string; readonly snapshot?: undefined; readonly expiresAt: number; };

const bodyEncoder = new TextEncoder();
const safeHeaders = {
	'Cache-Control': 'no-store',
	'Referrer-Policy': 'no-referrer',
	'X-Content-Type-Options': 'nosniff',
	'X-Robots-Tag': 'noindex, nofollow',
};
const apiHeaders = {
	...safeHeaders, 'Access-Control-Allow-Origin': '*', 'X-Ash-Share-Protocol': '1',
	'Access-Control-Expose-Headers': `X-Ash-Share-Protocol, ${chatShareModeHeader}`,
};
const publicPath = '/s/';
const managementPath = '/v1/shares/';
const privateReadPath = '/v1/read/';
const recordKey = 'snapshot';

function api(status: number, record?: ShareRecord): Response {
	return !record?.snapshot ? new Response(null, { status, headers: apiHeaders })
		: Response.json({ expiresAt: record.expiresAt, duration: record.duration ?? defaultChatShareDuration }, { status, headers: apiHeaders });
}

function isActive(record: ShareRecord, now: number): record is PublishedShare {
	return !!record.snapshot && (record.expiresAt === null || record.expiresAt > now);
}

function creationDeadline(id: string): number {
	return Number(id.slice(0, 13)) + chatShareCreationWindowMs;
}

function writeWindow(id: string, now: number): boolean {
	const issuedAt = Number(id.slice(0, 13));
	return issuedAt <= now + 5 * 60_000 && now < creationDeadline(id);
}

async function saveLifetime(
	tx: ShareTransaction, id: string, { owner, snapshot, digest, readerDigest }: Pick<PublishedShare, 'owner' | 'snapshot' | 'digest' | 'readerDigest'>,
	duration: ChatShareDuration, now: number, status: number,
): Promise<Response> {
	const durationMs = chatShareDurationMs[duration];
	const expiresAt = durationMs === null ? null : now + durationMs;
	// Retain the record until its ID can no longer be submitted for creation, even with clock skew.
	const cleanupAt = expiresAt === null ? undefined : Math.max(expiresAt, creationDeadline(id));
	const record = { owner, snapshot, digest, readerDigest, expiresAt, duration, cleanupAt } satisfies PublishedShare;
	await tx.put(recordKey, record);
	if (cleanupAt === undefined) await tx.deleteAlarm();
	else await tx.setAlarm(cleanupAt);
	return api(status, record);
}

async function digest(value: string): Promise<string> {
	const bytes = await crypto.subtle.digest('SHA-256', bodyEncoder.encode(value));
	return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function bearerToken(request: Request): string | undefined {
	const authorization = request.headers.get('Authorization');
	const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
	return token && chatShareToken.test(token) ? token : undefined;
}

async function readSnapshot(request: Request): Promise<ChatShareSnapshot | Response> {
	if (request.headers.get('Content-Type')?.split(';', 1)[0] !== 'application/json') return api(415);
	try {
		return await readChatShareSnapshot(request.body);
	} catch (error) {
		return api(error instanceof RangeError ? 413 : 400);
	}
}

function escapeHtml(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const markdown = new Marked({
	renderer: {
		html: ({ text }) => escapeHtml(text),
		image: ({ text }) => escapeHtml(text),
		link({ href, text, tokens, autolink }) {
			const label = autolink ? escapeHtml(text) : this.parser.parseInline(tokens);
			const url = URL.parse(href);
			if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return label;
			return `<a href="${escapeHtml(url.href)}" rel="noreferrer noopener">${label}</a>`;
		},
	}
});

function serve(request: Request, snapshot?: ChatShareSnapshot): Response {
	const chinese = /^zh(?:-|\b)/iu.test(request.headers.get('Accept-Language') ?? '');
	const labels = chatSharePageLabels(chinese ? zhCN.ash : undefined);
	if (!snapshot) return new Response(labels.unavailable, { status: 404, headers: { ...safeHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
	const title = escapeHtml(snapshot.title);
	const messages = snapshot.messages.map(message => {
		const speaker = message.role === 'user' ? labels.user : labels.assistant;
		let content: string;
		try { content = markdown.parse(message.text, { async: false, breaks: true }); }
		catch { content = `<pre>${escapeHtml(message.text)}</pre>`; }
		return `<article><header><strong>${speaker}</strong></header>${content}</article>`;
	}).join('');
	return new Response(`<!doctype html><html lang="${chinese ? 'zh-CN' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Ash</title>
<style>
:root{color-scheme:light dark;font:16px/1.6 system-ui,sans-serif}
main{max-width:48rem;margin:auto;padding:2.5rem 1rem;overflow-wrap:anywhere}
h1{font-size:1.75rem;line-height:1.25;margin:0 0 .5rem}
small{color:GrayText}
article{border-top:1px solid color-mix(in srgb,CanvasText 22%,Canvas);margin-top:1.5rem;padding-top:1rem}
pre{overflow:auto;padding:1rem;background:color-mix(in srgb,CanvasText 7%,Canvas)}
blockquote{border-inline-start:3px solid GrayText;padding-inline-start:1rem;margin-inline:0}
table{display:block;overflow:auto;border-collapse:collapse}
td,th{border:1px solid GrayText;padding:.35rem .6rem}
</style></head><body><main><h1>${title}</h1><small>${labels.snapshot}</small>${messages}</main></body></html>`, {
		headers: {
			...safeHeaders, 'Content-Type': 'text/html; charset=utf-8',
			'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
		}
	});
}

/** One durable object owns publication and revocation of a single immutable link. */
export class ConversationShare {
	private readonly storage: ShareStorage;
	constructor(state: { readonly storage: ShareStorage; }) { this.storage = state.storage; }

	async fetch(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
		if (path.startsWith(publicPath)) {
			const record = await this.storage.get<ShareRecord>(recordKey);
			return serve(request, record && isActive(record, Date.now()) && !record.readerDigest ? record.snapshot : undefined);
		}
		const token = bearerToken(request);
		if (!token) return api(401);
		const owner = await digest(token);
		if (path.startsWith(privateReadPath)) {
			const record = await this.storage.get<ShareRecord>(recordKey);
			return record && isActive(record, Date.now()) && record.readerDigest === owner
				? Response.json(record.snapshot, { headers: apiHeaders }) : api(404);
		}
		const id = path.slice(managementPath.length);
		if (request.method === 'GET') {
			const record = await this.storage.get<ShareRecord>(recordKey);
			if (record?.owner !== owner) return api(404);
			return isActive(record, Date.now()) ? api(200, record) : api(410);
		}
		if (request.method === 'DELETE') {
			return this.storage.transaction(async tx => {
				const current = await tx.get<ShareRecord>(recordKey);
				const now = Date.now();
				if (current && current.owner !== owner) return api(404);
				if (current && !current.snapshot || !current && !writeWindow(id, now)) return api(204);
				// Keep a tombstone for the remaining creation window, so an in-flight PUT cannot revive the link.
				const cleanupAt = Math.max(now + 1, creationDeadline(id));
				await tx.put(recordKey, { owner, expiresAt: cleanupAt } satisfies ShareRecord);
				await tx.setAlarm(cleanupAt);
				return api(204);
			});
		}
		const duration = request.headers.get(chatShareDurationHeader)
			?? (request.method === 'PUT' ? defaultChatShareDuration : undefined);
		if (!isChatShareDuration(duration)) return api(400);
		if (request.method === 'PATCH') {
			return this.storage.transaction(async tx => {
				const current = await tx.get<ShareRecord>(recordKey);
				if (current?.owner !== owner) return api(404);
				const now = Date.now();
				if (!isActive(current, now)) return api(410);
				if ((current.duration ?? defaultChatShareDuration) === duration) return api(200, current);
				return saveLifetime(tx, id, current, duration, now, 200);
			});
		}
		const snapshot = await readSnapshot(request);
		if (snapshot instanceof Response) return snapshot;
		const checksum = await digest(JSON.stringify(snapshot));
		const reader = request.headers.get(chatShareReaderHeader);
		const readerDigest = reader ? await digest(reader) : undefined;
		return this.storage.transaction(async tx => {
			const current = await tx.get<ShareRecord>(recordKey);
			const now = Date.now();
			if (current) {
				if (current.owner !== owner) return api(404);
				if (!isActive(current, now)) return api(410);
				return current.digest === checksum && current.readerDigest === readerDigest ? api(200, current) : api(409);
			}
			if (!writeWindow(id, now)) return api(410);
			return saveLifetime(tx, id, { owner, snapshot, digest: checksum, readerDigest }, duration, now, 201);
		});
	}

	async alarm(): Promise<void> {
		const record = await this.storage.get<ShareRecord>(recordKey);
		const cleanupAt = record?.snapshot ? record.cleanupAt ?? record.expiresAt : record?.expiresAt;
		if (cleanupAt != null && cleanupAt <= Date.now()) await this.storage.deleteAll();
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
	headers.set(chatShareModeHeader, 'private');
	return new Response(response.body, { status: response.status, headers });
}

export default {
	async fetch(request: Request, env: Environment): Promise<Response> {
		const { pathname, search } = new URL(request.url);
		const privateHost = env.ASH_SHARE_MODE === 'private';
		if (pathname === '/health' && request.method === 'GET') return privateHost ? privateResponse(api(204)) : api(204);
		const prefix = pathname.startsWith(managementPath) ? managementPath : pathname.startsWith(privateReadPath) ? privateReadPath : publicPath;
		const id = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : '';
		if (search || !chatShareId.test(id)) return serve(request);
		if (prefix === publicPath) {
			if (privateHost) return serve(request);
			return request.method === 'GET' ? env.SHARES.getByName(id).fetch(request) : new Response(null, { status: 405, headers: safeHeaders });
		}
		if (prefix === privateReadPath && !privateHost) return api(404);
		if (request.method === 'OPTIONS') return new Response(null, {
			status: 204, headers: {
				...apiHeaders, 'Access-Control-Allow-Methods': 'GET, PUT, PATCH, DELETE',
				'Access-Control-Allow-Headers': `Authorization, Content-Type, ${chatShareDurationHeader}, ${chatShareReaderHeader}`,
			}
		});
		if (request.method !== 'GET' && request.method !== 'PUT' && request.method !== 'PATCH' && request.method !== 'DELETE') return api(405);
		const token = bearerToken(request);
		if (!token) return api(401);
		if (prefix === privateReadPath && request.method !== 'GET') return api(405);
		if (request.method === 'PUT') {
			const reader = request.headers.get(chatShareReaderHeader);
			if (privateHost ? !reader || !chatShareToken.test(reader) || token === reader : reader !== null) return api(400);
		}
		if (request.method !== 'GET' && !await permitWrite(request, env)) return api(429);
		const response = await env.SHARES.getByName(id).fetch(request);
		return privateHost ? privateResponse(response) : response;
	},
};
