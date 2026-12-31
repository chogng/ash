import type { EncryptionContext, SenderContext } from '@hpke/core';
import { TaskQueue } from '../../../base/common/async.js';
import { VSBuffer, encodeHex } from '../../../base/common/buffer.js';
import { Lazy } from '../../../base/common/lazy.js';
import { isRecord } from '../../../base/common/types.js';
import { hostedMobileKey as mobileProtocol } from './mobileAccess.js';

export { mobileProtocol };
export const mobileFrameLimit = 32 * 1024 * 1024;
const cipherSuite = new Lazy(async () => {
	const { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } = await import('@hpke/core');
	return new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() });
});
const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const requestLabel = utf8.encode(mobileProtocol + '/phone');
const responseLabel = utf8.encode(mobileProtocol + '/desktop');
const metadataLabel = utf8.encode('session');
const frameLabel = utf8.encode('rpc');

/** Only the release's trusted Web origin may advertise the opaque relay. */
export async function mobileRelay(client: URL, signal: AbortSignal): Promise<URL> {
	if (client.protocol !== 'https:') throw new Error('Expected an HTTPS phone service');
	const response = await fetch(new URL('/ash/mobile/config', client), {
		credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	});
	if (!response.ok) throw new Error('Phone service unavailable');
	const config: unknown = await response.json();
	if (!isRecord(config) || config.protocol !== mobileProtocol || typeof config.relay !== 'string') throw new Error('Unsupported phone service');
	const relay = new URL(config.relay);
	if (relay.protocol !== 'https:' || relay.origin !== config.relay || relay.origin === client.origin || relay.port === '0'
		|| relay.hostname === '0.0.0.0' || relay.hostname === '[::]') throw new Error('Expected an independent HTTPS relay');
	return relay;
}

export async function mobileRoute(secret: string): Promise<string> {
	if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid phone key');
	return encodeHex(VSBuffer.wrap(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(secret)))));
}

export interface MobileBinding {
	readonly client: string;
	readonly relay: string;
	readonly action: 'claim' | 'renew';
}

function parameters(binding: MobileBinding, secret: string) {
	if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('Invalid phone key');
	const info = utf8.encode(JSON.stringify([mobileProtocol, binding.client, binding.relay, binding.action]));
	return { info, psk: { id: requestLabel, key: utf8.encode(secret) } };
}

async function responseParameters(request: EncryptionContext) {
	return { info: responseLabel, psk: { id: responseLabel, key: await request.export(responseLabel, 32) } };
}

async function firstRecord(sender: SenderContext, data: ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
	const ciphertext = await sender.seal(data, metadataLabel);
	return VSBuffer.concat([VSBuffer.wrap(new Uint8Array(sender.enc)), VSBuffer.wrap(new Uint8Array(ciphertext))]).buffer.buffer;
}

function channel(sender: SenderContext, recipient: EncryptionContext) {
	return {
		seal: (frame: string) => sender.seal(utf8.encode(frame), frameLabel),
		open: async (frame: ArrayBuffer) => decoder.decode(await recipient.open(frame, frameLabel)),
	};
}

export type MobileChannel = ReturnType<typeof channel>;

/**
 * RFC 9180 PSK mode. Each attachment starts with a fresh desktop public key.
 * The phone authenticates its own fresh response key in the first record.
 * A second HPKE context uses an exported PSK bound to this exact request.
 * Each direction has its own sequenced context, including across reconnects.
 */
export async function desktopHandshake(binding: MobileBinding, secret: string) {
	const suite = await cipherSuite.value;
	const recipientKey = await suite.kem.generateKeyPair();
	const hello = await suite.kem.serializePublicKey(recipientKey.publicKey);
	return {
		hello,
		async accept(proof: ArrayBuffer) {
			if (proof.byteLength !== suite.kem.encSize + suite.kem.publicKeySize + suite.aead.tagSize) throw new Error('Invalid phone handshake');
			const request = await suite.createRecipientContext({
				...parameters(binding, secret), recipientKey, enc: proof.slice(0, suite.kem.encSize),
			});
			const publicKey = await request.open(proof.slice(suite.kem.encSize), metadataLabel);
			const response = await suite.createSenderContext({
				...await responseParameters(request), recipientPublicKey: await suite.kem.deserializePublicKey(publicKey),
			});
			return {
				channel: channel(response, request),
				session: (metadata: string) => firstRecord(response, utf8.encode(metadata)),
			};
		},
	};
}

export async function phoneHandshake(binding: MobileBinding, secret: string, hello: ArrayBuffer) {
	const suite = await cipherSuite.value;
	if (hello.byteLength !== suite.kem.publicKeySize) throw new Error('Invalid desktop handshake');
	const recipientKey = await suite.kem.generateKeyPair();
	const request = await suite.createSenderContext({
		...parameters(binding, secret), recipientPublicKey: await suite.kem.deserializePublicKey(hello),
	});
	const proof = await firstRecord(request, await suite.kem.serializePublicKey(recipientKey.publicKey));
	return {
		proof,
		async accept(record: ArrayBuffer) {
			if (record.byteLength > 1024 * 1024) throw new Error('Invalid desktop session');
			const response = await suite.createRecipientContext({
				...await responseParameters(request), recipientKey, enc: record.slice(0, suite.kem.encSize),
			});
			const metadata = await response.open(record.slice(suite.kem.encSize), metadataLabel);
			return { channel: channel(request, response), metadata: decoder.decode(metadata) };
		},
	};
}

/** A failed record retires the whole sequence before another task can run. */
export class MobileRecordQueue {
	private readonly queue = new TaskQueue();
	private pending = 0;
	private bytes = 0;
	private closed = false;

	constructor(private readonly fail: () => void) { }

	push(size: number, task: () => Promise<void>): void {
		if (this.closed) return;
		this.bytes += size;
		if (++this.pending > 2048 || this.bytes > mobileFrameLimit * 2 || size > mobileFrameLimit) {
			this.close();
			this.fail();
			return;
		}
		void this.queue.scheduleSkipIfCleared(async () => {
			try { await task(); }
			catch { this.close(); this.fail(); }
			finally { this.bytes -= size; this.pending--; }
		});
	}

	close(): void {
		this.closed = true;
		this.queue.clearPending();
	}
}
