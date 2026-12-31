export const cloudToken = /^[a-f0-9]{64}$/u;
export const CloudServerSettingId = 'ashCloud.serverUrl';
export const CloudPrivateChatSettingId = 'ashCloud.privateChat';
export const CloudSettingsSectionId = 'ash-cloud';

export function parseCloudListenerOrigin(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 320) return undefined;
	try {
		const url = new URL(value);
		if (!url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
			&& (url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1')) return url.origin;
	} catch { /* Ignore malformed addresses. */ }
	return undefined;
}

export function parseCloudServerOrigin(value: unknown): string | undefined {
	const origin = parseCloudListenerOrigin(value);
	if (!origin) return undefined;
	const port = new URL(origin).port;
	return port === '0' || port === '65535' ? undefined : origin;
}

/** The Ash Cloud CLI reserves the next listener for authenticated chat readers. */
export function privateChatOrigin(origin: string): string {
	const url = new URL(origin);
	url.port = String(Number(url.port || (url.protocol === 'https:' ? 443 : 80)) + 1);
	return url.origin;
}

export function isPairingOrigin(origin: string): boolean {
	if (parseCloudServerOrigin(origin) !== origin) return false;
	const url = new URL(origin);
	return url.protocol === 'https:' && +url.port >= 1024
		&& /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/u.test(url.hostname);
}

export function pairingCode(value: string): string | undefined {
	const code = value.replace(/[\s-]/gu, '').toUpperCase().replace(/O/gu, '0').replace(/[IL]/gu, '1');
	return /^[0-9A-HJKMNP-TV-Z]{20}$/u.test(code) ? code : undefined;
}

export interface CloudPairingInvite {
	readonly origin: string;
	readonly code: string;
}

/** Only accept the canonical, non-URL v1 payload emitted by the CLI. */
export function parsePairingInvite(payload: string): CloudPairingInvite | undefined {
	if (payload.length > 64) return undefined;
	const match = /^ASH-CLOUD\/1\/PAIR\/(\d{1,3}(?:\.\d{1,3}){3}:[1-9]\d{3,4})\/([0-9A-HJKMNP-TV-Z]{20})$/u.exec(payload);
	if (!match) return undefined;
	const origin = 'https://' + match[1];
	return isPairingOrigin(origin) ? { origin, code: match[2] } : undefined;
}
