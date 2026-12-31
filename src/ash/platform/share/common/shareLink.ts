import { URI } from '../../../base/common/uri.js';
import { parseCloudListenerOrigin } from '../../cloud/common/cloud.js';
import { shareId, shareToken } from './shareProtocol.js';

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
	if (!shareId.test(id) || [...query.keys()].length !== 1 || origin === null || parseCloudListenerOrigin(origin) !== origin) return undefined;
	return { origin, id, reader: uri.fragment };
}
