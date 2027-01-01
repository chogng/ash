import { URI } from '../../../base/common/uri.js';

export interface IProtocolUrl {
	readonly uri: URI;
	readonly originalUrl: string;
}

/** Parses an OS-dispatched protocol URL without throwing on malformed input. */
export function parseProtocolUrl(rawUrl: string): IProtocolUrl | undefined {
	try {
		const uri = URI.parse(rawUrl, true);
		return uri.scheme ? { uri, originalUrl: rawUrl } : undefined;
	} catch {
		return undefined;
	}
}
