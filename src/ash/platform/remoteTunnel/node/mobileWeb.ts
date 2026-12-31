import { readFile } from 'node:fs/promises';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest } from 'node:https';
import type { Duplex } from 'node:stream';
import type { decodeWebListenInfo, decodeWebSessionInfo } from '../../../../../.build/protocol/typescript/WebProtocolDecoder.js';
import type { WebListenInfo } from '../../../../../.build/protocol/typescript/WebListenInfo.js';

export type WebProtocol = {
	readonly decodeWebListenInfo: typeof decodeWebListenInfo;
	readonly decodeWebSessionInfo: typeof decodeWebSessionInfo;
};

export const mobileAccessLifetime = 8 * 60 * 60_000;
const entry = '/browser/sessions/sessions.html';

export function mobileWebOrigin(value: string): URL {
	const url = new URL(value);
	if (url.port === '0' || url.origin !== value || url.username || url.password || !url.hostname || url.hostname === '0.0.0.0' || url.hostname === '[::]'
		|| !(url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port)) {
		throw new Error('Expected an HTTPS origin or http://127.0.0.1:<forwarded port>');
	}
	return url;
}

export async function mobileWebSettings(environment: NodeJS.ProcessEnv) {
	const origin = mobileWebOrigin(environment.ASH_MOBILE_ORIGIN ?? 'http://127.0.0.1:5175');
	const { ASH_MOBILE_CERT: cert, ASH_MOBILE_KEY: key } = environment;
	if (origin.protocol === 'http:') return { origin, tls: undefined };
	if (!cert || !key) throw new Error('Set ASH_MOBILE_CERT and ASH_MOBILE_KEY to the trusted certificate chain and private key paths.');
	return { origin, tls: { cert: await readFile(cert), key: await readFile(key) } };
}

function matches(candidate: string | undefined, expected: string): boolean {
	return !!candidate && /^[a-f0-9]{64}$/.test(candidate) && timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
}

export function mobileWebLink(origin: URL, ticket: string): URL {
	const link = new URL(entry, origin);
	link.hash = new URLSearchParams({ 'ash-endpoint': origin.origin, 'ash-ticket': ticket }).toString();
	return link;
}

/** Only the window's attached App Server may issue or refresh a Web session. */
export async function exchangeMobileSession(protocol: WebProtocol, upstream: URL, body: string, authorization?: string, signal?: AbortSignal) {
	const timeout = AbortSignal.timeout(10_000);
	const response = await fetch(new URL('/ash/session', upstream), {
		method: 'POST', body, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		headers: { Origin: upstream.origin, ...(authorization && { Authorization: authorization }) },
	});
	if (!response.ok) {
		await response.body?.cancel();
		return { status: response.status };
	}
	return { status: 200, metadata: protocol.decodeWebSessionInfo(await response.json()) };
}

/**
 * One foreground device lease. Only the managed listener exchanges the ticket
 * and authorizes sessions. Never forward workspace control or arbitrary upgrades.
 */
export function createMobileWebGateway(protocol: WebProtocol, info: WebListenInfo, origin: URL, tls?: { cert: Buffer; key: Buffer; } | 'ssh-relay', onPaired?: () => void) {
	const { decodeWebListenInfo } = protocol;
	const upstream = new URL(decodeWebListenInfo(info).endpoint);
	origin = mobileWebOrigin(origin.origin);
	if ((origin.protocol === 'https:') !== !!tls) throw new Error('HTTPS requires a certificate and private key.');
	const relay = tls === 'ssh-relay';
	let challenge: string | undefined;
	const target = { hostname: upstream.hostname, port: upstream.port, agent: false as const };
	const link = mobileWebLink(origin, info.ticket);
	const sockets = new Set<Duplex>();
	let session: string | undefined;
	let revoked = false;
	const revoke = () => {
		revoked = true;
		session = undefined;
		for (const socket of sockets) socket.destroy();
	};
	const authorized = (token: string | undefined) => !revoked && !!session && matches(token, session);
	// The trusted TLS proxy preserves Host and marks the original request as HTTPS.
	// The only plaintext hop on this machine must be from the SSH client on loopback.
	const validHost = (req: IncomingMessage) => req.headers.host === origin.host && (!relay
		|| req.socket.remoteAddress === '127.0.0.1' && req.headers['x-forwarded-proto'] === 'https');
	const validOrigin = (req: IncomingMessage) => validHost(req) && req.headers.origin === origin.origin;

	// Check the exact public route before exposing a QR code. The probe carries
	// no ticket, cookies or session token and never follows redirects.
	async function verifyRelay(signal: AbortSignal): Promise<void> {
		if (!relay || revoked) throw new Error('No active relay');
		const expected = challenge = randomUUID();
		try {
			await new Promise<void>((resolve, reject) => {
				const req = httpsRequest(new URL('/ash/mobile-ready', origin), {
					method: 'HEAD', agent: false, rejectUnauthorized: true,
					signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
				}, response => {
					response.resume();
					if (response.statusCode === 204 && response.headers['x-ash-gateway'] === expected && !revoked) resolve();
					else reject(new Error('The public origin did not reach this gateway'));
				});
				req.on('error', reject).end();
			});
		} finally { challenge = undefined; }
	}

	async function authenticate(req: IncomingMessage, res: ServerResponse): Promise<void> {
		if (!validOrigin(req)) { res.writeHead(403).end(); return; }
		const authorization = req.headers.authorization;
		const chunks: Buffer[] = [];
		let length = 0;
		for await (const chunk of req) {
			length += chunk.length;
			if (length > 64) { res.writeHead(400).end(); return; }
			chunks.push(chunk);
		}
		const body = Buffer.concat(chunks).toString();
		if (revoked || (authorization !== undefined
			? body || !authorization.startsWith('Bearer ') || !authorized(authorization.slice(7))
			: session || !matches(body, info.ticket))) {
			res.writeHead(401).end();
			return;
		}
		const { status, metadata } = await exchangeMobileSession(protocol, upstream, body, authorization);
		if (!metadata) { res.writeHead(status).end(); return; }
		if (revoked || session && !authorized(metadata.token)) { res.writeHead(401).end(); return; }
		const first = !session;
		session = metadata.token;
		if (first) onPaired?.();
		res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(metadata));
	}

	const serve = (req: IncomingMessage, res: ServerResponse) => {
		res.setHeader('cache-control', 'no-store');
		res.setHeader('referrer-policy', 'no-referrer');
		res.setHeader('content-security-policy', "frame-ancestors 'none'");
		if (!validHost(req)) { res.writeHead(403).end(); return; }
		if (challenge && !revoked && req.method === 'HEAD' && req.url === '/ash/mobile-ready') {
			res.writeHead(204, { 'x-ash-gateway': challenge }).end();
			return;
		}
		if (req.url === '/ash/session' && req.method === 'POST') {
			void authenticate(req, res).catch(() => res.writeHead(502).end());
			return;
		}
		if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.startsWith('/ash/') || !['GET', 'HEAD'].includes(req.method ?? '')) {
			res.writeHead(404).end();
			return;
		}
		// The existing static handler owns canonicalization, MIME types and worker headers.
		const asset = request({ ...target, path: req.url === '/' ? entry : req.url, method: req.method }, response => {
			res.writeHead(response.statusCode ?? 502, response.headers);
			response.on('error', () => res.destroy()).pipe(res);
		});
		res.on('close', () => asset.destroy());
		asset.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end()).end();
	};

	const server = tls && tls !== 'ssh-relay'
		? createHttpsServer({ ...tls, minVersion: 'TLSv1.2' }, serve)
		: createHttpServer(serve);
	server.maxConnections = 128;
	server.requestTimeout = 15_000;
	server.on('upgrade', (req, client, head) => {
		client.on('error', () => client.destroy());
		const protocol = req.headers['sec-websocket-protocol'];
		const key = req.headers['sec-websocket-key'];
		if (!validOrigin(req) || req.method !== 'GET' || req.url !== '/ash/app-server'
			|| req.headers.upgrade?.toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' || !key
			|| !protocol?.startsWith('ash-session.') || !authorized(protocol.slice('ash-session.'.length))) {
			client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
			return;
		}
		const remote = request({
			...target, path: '/ash/app-server', headers: {
				Origin: upstream.origin, Upgrade: 'websocket', Connection: 'Upgrade',
				'Sec-WebSocket-Protocol': protocol, 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13',
			}
		});
		sockets.add(client);
		client.once('close', () => { sockets.delete(client); remote.destroy(); });
		remote.on('error', () => client.destroy());
		remote.on('response', response => { response.destroy(); client.destroy(); });
		remote.on('upgrade', (response, socket, initial) => {
			const accept = response.headers['sec-websocket-accept'];
			if (client.destroyed || revoked || !accept || response.headers['sec-websocket-protocol'] !== protocol) {
				socket.destroy(); client.destroy(); return;
			}
			client.once('close', () => socket.destroy());
			socket.on('error', () => client.destroy()).once('close', () => client.destroy());
			client.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
				+ 'Sec-WebSocket-Accept: ' + accept + '\r\nSec-WebSocket-Protocol: ' + protocol + '\r\n\r\n');
			if (initial.length) client.write(initial);
			if (head.length) socket.write(head);
			client.pipe(socket).pipe(client);
		});
		remote.end();
	});
	const expiry = setTimeout(revoke, mobileAccessLifetime);
	expiry.unref();
	server.on('close', () => clearTimeout(expiry));
	return {
		server, link, revoke, verifyRelay,
		close() {
			revoke();
			clearTimeout(expiry);
			server.close();
			server.closeAllConnections();
		},
	};
}
