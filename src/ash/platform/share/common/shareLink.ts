import { URI } from '../../../base/common/uri.js';

export const shareId = /^[1-9]\d{12}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export const shareModeHeader = 'X-Ash-Share-Mode';
export const shareReaderHeader = 'X-Ash-Share-Reader';
export const shareToken = /^[a-f0-9]{64}$/u;

export function parseShareOrigin(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 320) return undefined;
	try {
		const url = new URL(value);
		if (!url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
			&& (url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1')) return url.origin;
	} catch { /* An invalid URL is not a share origin. */ }
	return undefined;
}

interface PrivateShareLink {
	readonly origin: string;
	readonly id: string;
	readonly reader: string;
}

export function isPrivateShareLink(uri: URI): boolean {
	return uri.scheme === 'ash' && uri.authority === 'share';
}

export function buildPrivateShareLink({ origin, id, reader }: PrivateShareLink): URI {
	return URI.from({ scheme: 'ash', authority: 'share', path: `/${id}`, query: new URLSearchParams({ origin }).toString(), fragment: reader });
}

export function parsePrivateShareLink(uri: URI): PrivateShareLink | undefined {
	if (!isPrivateShareLink(uri) || uri.query.length > 512 || !shareToken.test(uri.fragment)) return undefined;
	const id = uri.path.slice(1);
	const query = new URLSearchParams(uri.query);
	const origin = query.get('origin');
	if (!shareId.test(id) || [...query.keys()].length !== 1 || origin === null || parseShareOrigin(origin) !== origin) return undefined;
	return { origin, id, reader: uri.fragment };
}
