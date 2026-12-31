import { decodeWebSessionInfo } from '../../../../../.build/protocol/typescript/WebProtocolDecoder.js';
import type { WebSessionInfo } from '../../../../../.build/protocol/typescript/WebSessionInfo.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { mobileFrameLimit, mobileProtocol, MobileRecordQueue, mobileRoute, phoneHandshake, type MobileChannel } from '../../remoteTunnel/common/encryptedMobileChannel.js';

export class MobileAuthorizationExpired extends Error { }

interface Listeners {
	open(): void;
	frame(text: string): void;
	close(expired: boolean): void;
}

export interface EncryptedMobileSocket {
	readonly session: WebSessionInfo;
	attach(listeners: Listeners): void;
	send(frame: string): void;
	dispose(): void;
}

/** One fresh, authenticated socket per connection attempt. Neither the
 * invitation nor the resumption secret is an HTTP or WebSocket credential. */
export async function openEncryptedMobileSocket(
	client: URL, relay: URL, action: 'claim' | 'renew', secret: string, signal: AbortSignal,
): Promise<EncryptedMobileSocket> {
	const route = await mobileRoute(secret);
	signal.throwIfAborted();
	const protocol = [mobileProtocol, action, route].join('.');
	const url = new URL('/ash/mobile/connect', relay);
	url.protocol = 'wss:';
	const socket = new WebSocket(url, protocol);
	socket.binaryType = 'arraybuffer';
	const authorized = new DeferredPromise<EncryptedMobileSocket>();
	let handshake: Awaited<ReturnType<typeof phoneHandshake>> | undefined;
	let channel: MobileChannel | undefined;
	let listeners: Listeners | undefined;
	let open = false;
	let closed = false;
	const queue = new MobileRecordQueue(() => close(true));
	const timer = setTimeout(() => close(false), 15_000);
	const dispose = () => close(false, true);
	function close(expired: boolean, silent = false) {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		queue.close();
		signal.removeEventListener('abort', dispose);
		socket.close();
		if (!authorized.isSettled) {
			void authorized.error(expired ? new MobileAuthorizationExpired('Phone authorization failed') : new Error('Phone relay unavailable'));
		} else if (!silent) listeners?.close(expired);
	}
	function write(data: ArrayBuffer) {
		if (closed) return;
		if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount + data.byteLength > mobileFrameLimit) { close(false); return; }
		socket.send(data);
	}
	function send(frame: string) {
		queue.push(new TextEncoder().encode(frame).byteLength, async () => write(await channel!.seal(frame)));
	}
	function attach(target: Listeners) {
		if (closed) { target.close(false); return; }
		listeners = target;
		send('attach');
	}
	async function receive(data: ArrayBuffer) {
		if (socket.protocol !== protocol) throw new Error('Invalid phone protocol');
		if (!channel) {
			if (!handshake) {
				handshake = await phoneHandshake({ client: client.origin, relay: relay.origin, action }, secret, data);
				write(handshake.proof);
				return;
			}
			const accepted = await handshake.accept(data);
			if (closed) return;
			handshake = undefined;
			channel = accepted.channel;
			const session = decodeWebSessionInfo(JSON.parse(accepted.metadata));
			// The caller's signal bounds the handshake. The transport now owns
			// the socket until the Workbench suspends or releases this connection.
			signal.removeEventListener('abort', dispose);
			void authorized.complete({ session, attach, send, dispose });
			return;
		}
		const frame = await channel.open(data);
		if (closed) return;
		if (!listeners) throw new Error('Unexpected phone record');
		if (!open) {
			if (frame !== 'ready') throw new Error('Invalid desktop handshake');
			clearTimeout(timer);
			open = true;
			listeners.open();
		} else listeners.frame(frame);
	}
	signal.addEventListener('abort', dispose, { once: true });
	socket.onclose = event => close(event.code === 4401);
	socket.onerror = () => close(false);
	socket.onmessage = ({ data }) => {
		if (!(data instanceof ArrayBuffer)) { close(true); return; }
		queue.push(data.byteLength, () => receive(data));
	};
	return authorized.p;
}
