import { createHash, createHmac, timingSafeEqual, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import type { TLSSocket } from 'node:tls';
import { isRecord } from '../../../base/common/types.js';
import { shareToken } from '../../share/common/shareLink.js';
import { isPairingOrigin, pairingCode, privateChatOrigin } from '../common/ashCloud.js';

export interface CloudCredential {
	readonly origin: string;
	readonly token: string;
	readonly ca?: string;
}

function current(certificate: X509Certificate): boolean {
	const now = Date.now();
	return Date.parse(certificate.validFrom) <= now && now <= Date.parse(certificate.validTo);
}

function validLeaf(host: string, leaf: X509Certificate, ca: X509Certificate): boolean {
	return ca.ca && current(ca) && !leaf.ca && current(leaf) && leaf.checkIP(host) === host
		&& !!leaf.keyUsage?.includes('1.3.6.1.5.5.7.3.1') && leaf.checkIssued(ca) && leaf.verify(ca.publicKey);
}

/** Allow a private issuer only for this installation's HTTPS listeners. */
export function trustsCloudCertificate(saved: CloudCredential, url: string, certificate: string): boolean {
	if (!saved.ca || !isPairingOrigin(saved.origin)) return false;
	try {
		const target = new URL(url);
		if (target.origin !== saved.origin && target.origin !== privateChatOrigin(saved.origin)) return false;
		return validLeaf(target.hostname, new X509Certificate(certificate), new X509Certificate(saved.ca));
	} catch { return false; }
}

function exchange(origin: string, verified?: { ca: string; code: string; }): Promise<{ body: unknown; leaf: Buffer; }> {
	return new Promise((resolve, reject) => {
		// Only the anonymous GET may use an unverified connection. Never reuse
		// that socket or send credentials until a fresh TLS handshake trusts the CA.
		const req = request(origin + '/v1/pair', {
			agent: false, signal: AbortSignal.timeout(5000),
			...(verified ? { method: 'POST', ca: verified.ca, rejectUnauthorized: true, headers: { 'Content-Type': 'application/json' } }
				: { method: 'GET', rejectUnauthorized: false }),
		}, response => {
			const leaf = (response.socket as TLSSocket).getPeerCertificate()?.raw;
			const chunks: Buffer[] = [];
			let size = 0;
			response.on('error', reject);
			if (response.statusCode !== 200 || !leaf) {
				response.destroy(new Error('Pairing unavailable'));
				return;
			}
			response.on('data', (chunk: Buffer) => {
				size += chunk.length;
				if (size > 16384) response.destroy(new Error('Invalid pairing response'));
				else chunks.push(chunk);
			});
			response.on('end', () => {
				try { resolve({ body: JSON.parse(Buffer.concat(chunks).toString()), leaf }); }
				catch { reject(new Error('Invalid pairing response')); }
			});
		});
		req.on('error', reject);
		req.end(verified ? JSON.stringify({ code: verified.code }) : undefined);
	});
}

export async function pairAshCloud(origin: string, input: string): Promise<CloudCredential> {
	const code = pairingCode(input);
	if (!code || !isPairingOrigin(origin)) throw new Error('Invalid pairing request');
	const { body, leaf } = await exchange(origin);
	if (!isRecord(body) || typeof body.ca !== 'string' || typeof body.proof !== 'string' || !shareToken.test(body.proof)) {
		throw new Error('Invalid challenge');
	}
	const fingerprint = createHash('sha256').update(leaf).digest('hex');
	const expected = createHmac('sha256', code).update(['ash-cloud-pair-v1', origin, fingerprint, body.ca].join('\n')).digest();
	if (!timingSafeEqual(expected, Buffer.from(body.proof, 'hex'))
		|| !validLeaf(new URL(origin).hostname, new X509Certificate(leaf), new X509Certificate(body.ca))) {
		throw new Error('Pairing verification failed');
	}
	const result = await exchange(origin, { ca: body.ca, code });
	if (!isRecord(result.body) || typeof result.body.token !== 'string' || !shareToken.test(result.body.token)) {
		throw new Error('Invalid pairing response');
	}
	return { origin, ca: body.ca, token: result.body.token };
}
