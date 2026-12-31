import { randomBytes } from 'node:crypto';
import { WebSocket } from 'undici';
import * as protocol from '../../../../../.build/protocol/typescript/WebProtocolDecoder.js';
import type { WebListenInfo } from '../../../../../.build/protocol/typescript/WebListenInfo.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { desktopHandshake, MobileRecordQueue, mobileFrameLimit, mobileProtocol, mobileRelay, mobileRoute, type MobileChannel } from '../common/encryptedMobileChannel.js';
import { hostedMobileEntry, hostedMobileKey } from '../common/mobileAccess.js';
import { exchangeMobileSession } from './mobileWeb.js';
import { maintainMobileTunnel, type TunnelProcessConnectionState } from './tunnelProcessCoordinator.js';

const secret = () => randomBytes(32).toString('hex');

/** Only the QR holder can redeem the invite. The independent renewal key is
 * delivered inside the first encrypted session. Local credentials never leave Main. */
export async function connectCloudMobileTunnel(
	origin: URL, info: WebListenInfo, signal: AbortSignal, onPaired: () => void,
	onState: (state: TunnelProcessConnectionState) => void,
): Promise<URL> {
	const upstream = new URL(protocol.decodeWebListenInfo(info).endpoint);
	const localUrl = new URL('/ash/app-server', upstream);
	localUrl.protocol = 'ws:';
	const relay = await mobileRelay(origin, signal);
	const hostUrl = new URL('/ash/mobile/host', relay);
	hostUrl.protocol = 'wss:';
	const owner = secret();
	const ticket = secret();
	const token = secret();
	const inviteId = await mobileRoute(ticket);
	const sessionId = await mobileRoute(token);
	let localToken: string | undefined;

	const connect = async () => {
		signal.throwIfAborted();
		const ready = new DeferredPromise<void>();
		const closed = new DeferredPromise<void>();
		const host = new WebSocket(hostUrl, {
			protocols: mobileProtocol,
			headers: {
				Authorization: 'Bearer ' + owner, 'X-Ash-Mobile-State': localToken ? 'paired' : 'invite',
				'X-Ash-Invite-Id': inviteId, 'X-Ash-Session-Id': sessionId,
			},
		});
		host.binaryType = 'arraybuffer';
		let phone: ReturnType<typeof attach> | undefined;
		let watchdog: ReturnType<typeof setTimeout>;
		const detach = () => {
			phone?.dispose();
			phone = undefined;
		};
		const end = () => {
			if (closed.isSettled) return;
			void closed.complete();
			clearTimeout(watchdog);
			signal.removeEventListener('abort', end);
			detach();
			if (signal.aborted && host.readyState === WebSocket.OPEN) host.send('revoke');
			host.close();
			if (!ready.isSettled) void ready.error(new Error('Could not register the phone tunnel'));
		};
		const send = (value: string | ArrayBuffer) => {
			const size = typeof value === 'string' ? value.length : value.byteLength;
			if (host.readyState !== WebSocket.OPEN || host.bufferedAmount + size > mobileFrameLimit) { end(); return; }
			host.send(value);
		};

		function attach(action: 'claim' | 'renew') {
			const lifetime = new AbortController();
			const claim = action === 'claim';
			let handshake: Awaited<ReturnType<typeof desktopHandshake>> | undefined;
			let channel: MobileChannel | undefined;
			let local: WebSocket | undefined;
			const fail = (status: 'denied' | 'detached') => {
				if (lifetime.signal.aborted) return;
				detach();
				send(status);
			};
			const queue = new MobileRecordQueue(() => fail('denied'));
			queue.push(0, async () => {
				handshake = await desktopHandshake({ client: origin.origin, relay: relay.origin, action }, claim ? ticket : token);
				if (!lifetime.signal.aborted) send(handshake.hello);
			});
			const authenticate = async (proof: ArrayBuffer) => {
				const accepted = await handshake!.accept(proof);
				handshake = undefined;
				if (lifetime.signal.aborted) return;
				// No local capability is exchanged until the peer has proved the
				// correct invitation or renewal key for this fresh attachment.
				const { metadata } = await exchangeMobileSession(protocol, upstream, claim ? info.ticket : '',
					localToken ? 'Bearer ' + localToken : undefined, lifetime.signal);
				if (lifetime.signal.aborted) return;
				if (!metadata || (localToken && metadata.token !== localToken)) { fail('denied'); return; }
				localToken = metadata.token;
				const encrypted = await accepted.session(JSON.stringify({ ...metadata, token }));
				if (lifetime.signal.aborted) return;
				channel = accepted.channel;
				if (claim) { onPaired(); send('paired'); }
				send(encrypted);
			};
			const forward = async (record: ArrayBuffer) => {
				if (!channel) { await authenticate(record); return; }
				const text = await channel.open(record);
				if (lifetime.signal.aborted) return;
				if (local) {
					if (local.readyState !== WebSocket.OPEN || local.bufferedAmount + Buffer.byteLength(text) > mobileFrameLimit) { fail('detached'); return; }
					local.send(text);
					return;
				}
				if (text !== 'attach' || !localToken) { fail('denied'); return; }
				const socket = local = new WebSocket(localUrl, { protocols: 'ash-session.' + localToken, headers: { Origin: upstream.origin } });
				const respond = (frame: string) => queue.push(Buffer.byteLength(frame), async () => {
					const encrypted = await channel!.seal(frame);
					if (!lifetime.signal.aborted) send(encrypted);
				});
				socket.onopen = () => {
					if (lifetime.signal.aborted) return;
					send('attached');
					respond('ready');
				};
				socket.onmessage = ({ data }) => {
					if (typeof data !== 'string') { fail('detached'); return; }
					respond(data);
				};
				socket.onclose = socket.onerror = () => fail('detached');
			};
			return {
				receive: (record: ArrayBuffer) => queue.push(record.byteLength, () => forward(record)),
				dispose: () => { lifetime.abort(); queue.close(); local?.close(); },
			};
		}

		signal.addEventListener('abort', end, { once: true });
		watchdog = setTimeout(end, 15_000);
		host.onclose = host.onerror = end;
		host.onmessage = ({ data }) => {
			if (closed.isSettled) return;
			if (!ready.isSettled) {
				if (data !== 'ready' || host.protocol !== mobileProtocol) { end(); return; }
				clearTimeout(watchdog);
				watchdog = setTimeout(end, 50_000);
				void ready.complete();
				return;
			}
			watchdog.refresh();
			if (data === 'ping') send('pong');
			else if (data === 'detach') detach();
			else if (data === 'claim' || data === 'renew') {
				if (phone || (data === 'claim') === !!localToken) { send('denied'); return; }
				phone = attach(data);
			} else if (data instanceof ArrayBuffer) phone?.receive(data);
			else end();
		};
		await ready.p;
		return { closed: closed.p };
	};
	await maintainMobileTunnel(connect, signal, onState);
	const link = new URL(hostedMobileEntry, origin);
	link.hash = new URLSearchParams({ 'ash-endpoint': origin.origin, [hostedMobileKey]: ticket }).toString();
	return link;
}
