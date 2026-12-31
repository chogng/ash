import { localize } from '../../../nls.js';
import { AbstractDisposable } from '../../../base/common/lifecycle.js';
import { mobileRelay } from '../../remoteTunnel/common/encryptedMobileChannel.js';
import { hostedMobileEntry } from '../../remoteTunnel/common/mobileAccess.js';
import { openEncryptedMobileSocket, MobileAuthorizationExpired, type EncryptedMobileSocket } from './encryptedMobileSocket.js';
import { isRecord } from '../../../base/common/types.js';
import { decodeWebSessionInfo } from '../../../../../.build/protocol/typescript/WebProtocolDecoder.js';
import type { WebSessionInfo } from '../../../../../.build/protocol/typescript/index.js';
import { AppServerFrame, type AppServerTransport, WEB_APP_SERVER_CLOSED_EVENT, WEB_APP_SERVER_CONNECT_EVENT, WEB_APP_SERVER_DISCONNECT_EVENT, WEB_APP_SERVER_FRAME_EVENT, WEB_APP_SERVER_CONNECTED_EVENT, WEB_APP_SERVER_PROTOCOL_VERSION } from '../common/appServerTransport.js';

const maxBufferedBytes = 320 * 1024 * 1024;

interface HostedConnection {
	readonly relay: URL;
	initial?: EncryptedMobileSocket;
}

async function authenticateHosted(endpoint: URL, storage: Storage, invitation: string | null): Promise<AppServerWebSocketTransport> {
	const key = 'ash.mobile.v2.session';
	if (invitation) storage.removeItem(key);
	const secret = invitation ?? storage.getItem(key);
	if (!secret) throw new MobileAuthorizationExpired('Open a new phone link');
	const signal = AbortSignal.timeout(25_000);
	const relay = await mobileRelay(endpoint, signal);
	try {
		const initial = await openEncryptedMobileSocket(endpoint, relay, invitation ? 'claim' : 'renew', secret, signal);
		const { session } = initial;
		if (!invitation && session.token !== secret) {
			initial.dispose();
			throw new MobileAuthorizationExpired('Phone authorization changed');
		}
		try { storage.setItem(key, session.token); }
		catch (error) { initial.dispose(); throw error; }
		return new AppServerWebSocketTransport(endpoint, session, () => {
			if (storage.getItem(key) === session.token) storage.removeItem(key);
		}, { relay, initial });
	} catch (error) {
		if (error instanceof MobileAuthorizationExpired && storage.getItem(key) === secret) storage.removeItem(key);
		throw error;
	}
}

export async function authenticateWebAppServer(endpoint: URL, storage: Storage, ticket: string | null): Promise<AppServerWebSocketTransport> {
	const loopback = endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && !!endpoint.port;
	const secure = endpoint.protocol === 'https:' && endpoint.origin === globalThis.location?.origin;
	if ((!loopback && !secure) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
		throw new Error('Expected a loopback or same-origin HTTPS App Server endpoint');
	}
	if (globalThis.location?.pathname === hostedMobileEntry) {
		if (!secure) throw new Error('Expected the trusted phone origin');
		return authenticateHosted(endpoint, storage, ticket);
	}
	const key = `ash.appServer.session:${endpoint.origin}`;
	const token = ticket ? undefined : storage.getItem(key);
	if (!ticket && !token) { throw new Error('Open the authenticated Web URL provided by the Ash launcher.'); }
	const response = await fetch(new URL('/ash/session', endpoint), {
		method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
		headers: token ? { Authorization: `Bearer ${token}` } : {}, body: ticket ?? '',
	});
	if (response.status === 401 || response.status === 403) {
		if (token && storage.getItem(key) === token) storage.removeItem(key);
		throw new Error(localize('appServer.webAuthorizationExpired', 'Web authorization expired or was revoked. Open a new authenticated link.'));
	}
	if (!response.ok) throw new Error('Web App Server is unavailable');
	const session = decodeWebSessionInfo(await response.json());
	storage.setItem(key, session.token);
	storage.setItem('ash.appServer.endpoint', endpoint.href);
	return new AppServerWebSocketTransport(endpoint, session, () => {
		if (storage.getItem(key) === session.token) storage.removeItem(key);
	});
}

/** Carries raw JSON-RPC frames over one authenticated browser connection. */
export class AppServerWebSocketTransport extends AbstractDisposable implements AppServerTransport {
	private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
	private socket: WebSocket | undefined;
	private encrypted: EncryptedMobileSocket | undefined;
	private closed = true;
	private attemptedConnection = false;
	private authentication: AbortController | undefined;

	constructor(private readonly endpoint: URL, private readonly session: WebSessionInfo, private readonly forgetSession?: () => void, private readonly hosted?: HostedConnection) { super(); }

	public get encryptedMobileSession(): boolean { return !!this.hosted; }
	public get sessionToken(): string | undefined { return this.hosted ? undefined : this.session.token; }
	public get sessionWorkspace(): WebSessionInfo['workspace'] { return this.session.workspace; }

	public on(event: string, listener: (payload: unknown) => void): void {
		let listeners = this.listeners.get(event);
		if (!listeners) { this.listeners.set(event, listeners = new Set()); }
		listeners.add(listener);
	}

	public off(event: string, listener: (payload: unknown) => void): void { this.listeners.get(event)?.delete(listener); }

	public send(event: string, payload?: unknown): void {
		if (this.isDisposed) { return; }
		if (event === WEB_APP_SERVER_CONNECT_EVENT) {
			if (!this.closed) { return; }
			this.releaseSocket();
			this.closed = false;
			void this.openSocket();
			return;
		}
		if (event === WEB_APP_SERVER_DISCONNECT_EVENT) {
			this.handleClose();
			return;
		}
		if (event !== WEB_APP_SERVER_FRAME_EVENT || this.closed) { return; }
		if (!isRecord(payload) || typeof payload.frame !== 'string') { this.handleClose(); return; }
		if (this.encrypted) { this.encrypted.send(payload.frame); return; }
		if (!this.socket || this.socket.readyState !== WebSocket.OPEN
			|| this.socket.bufferedAmount + new TextEncoder().encode(payload.frame).byteLength > maxBufferedBytes) {
			this.handleClose(); return;
		}
		this.socket.send(payload.frame);
	}

	private readonly handleOpen = (): void => {
		this.emit(WEB_APP_SERVER_CONNECTED_EVENT, { protocolVersion: WEB_APP_SERVER_PROTOCOL_VERSION, workspaceId: this.session.workspaceId, workspaceRoot: this.session.workspaceRoot });
	};

	private expire(message = localize('appServer.webAuthorizationExpired', 'Web authorization expired or was revoked. Open a new authenticated link.')): void {
		this.closed = true;
		this.releaseSocket();
		this.forgetSession?.();
		this.emit(WEB_APP_SERVER_CLOSED_EVENT, { intentional: true, message });
	}

	private matchesSession(session: WebSessionInfo): boolean {
		if (session.token === this.session.token && session.workspaceId === this.session.workspaceId && session.workspaceRoot === this.session.workspaceRoot) return true;
		this.expire(localize('appServer.webWorkspaceChanged', 'Web workspace changed. Open a new authenticated link.'));
		return false;
	}

	private async openSocket(): Promise<void> {
		const authentication = new AbortController();
		this.authentication = authentication;
		try {
			if (this.hosted) {
				const connection = this.hosted.initial ?? await openEncryptedMobileSocket(this.endpoint, this.hosted.relay, 'renew', this.session.token, authentication.signal);
				this.hosted.initial = undefined;
				if (authentication.signal.aborted) { connection.dispose(); return; }
				this.encrypted = connection;
				if (!this.matchesSession(connection.session)) return;
				connection.attach({
					open: this.handleOpen, frame: frame => this.receive(frame),
					close: expired => expired ? this.expire() : this.handleClose(),
				});
				return;
			}
			if (this.attemptedConnection) {
				const response = await fetch(new URL('/ash/session', this.endpoint), {
					method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
					headers: { Authorization: `Bearer ${this.session.token}` }, body: '',
					signal: AbortSignal.any([authentication.signal, AbortSignal.timeout(10_000)]),
				});
				if (authentication.signal.aborted) { return; }
				if (response.status === 401 || response.status === 403) {
					this.expire();
					return;
				}
				if (!response.ok) { throw new Error('Web App Server is unavailable'); }
				const session = decodeWebSessionInfo(await response.json());
				if (authentication.signal.aborted) { return; }
				if (!this.matchesSession(session)) return;
			}
			if (authentication.signal.aborted || this.isDisposed || this.closed) { return; }
			const url = new URL('/ash/app-server', this.endpoint);
			url.protocol = this.endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
			this.attemptedConnection = true;
			this.socket = new WebSocket(url, `ash-session.${this.session.token}`);
			this.socket.addEventListener('open', this.handleOpen);
			this.socket.addEventListener('message', this.handleMessage);
			this.socket.addEventListener('close', this.handleClose);
			this.socket.addEventListener('error', this.handleClose);
		} catch (error) {
			if (authentication.signal.aborted) return;
			if (error instanceof MobileAuthorizationExpired) this.expire();
			else this.handleClose();
		}
	}

	private readonly handleMessage = (event: MessageEvent): void => {
		if (typeof event.data !== 'string') {
			this.handleClose();
			return;
		}
		this.receive(event.data);
	};

	private receive(frame: string): void {
		const byteLength = new TextEncoder().encode(frame).byteLength;
		if (byteLength > maxBufferedBytes) {
			this.handleClose();
			return;
		}
		this.emit(WEB_APP_SERVER_FRAME_EVENT, new AppServerFrame(frame, byteLength));
	}

	private readonly handleClose = (): void => {
		if (this.closed) { return; }
		this.closed = true;
		this.releaseSocket();
		this.emit(WEB_APP_SERVER_CLOSED_EVENT, { message: 'Web App Server connection closed' });
	};

	private emit(event: string, payload: unknown): void {
		for (const listener of this.listeners.get(event) ?? []) { listener(payload); }
	}

	private releaseSocket(): void {
		this.authentication?.abort();
		this.authentication = undefined;
		this.encrypted?.dispose();
		this.encrypted = undefined;
		const socket = this.socket;
		this.socket = undefined;
		if (!socket) { return; }
		socket.removeEventListener('open', this.handleOpen);
		socket.removeEventListener('message', this.handleMessage);
		socket.removeEventListener('close', this.handleClose);
		socket.removeEventListener('error', this.handleClose);
		socket.close();
	}

	protected override disposeCore(): void { this.hosted?.initial?.dispose(); this.handleClose(); this.listeners.clear(); }
}
