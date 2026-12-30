import { parseShareOrigin } from '../../share/common/shareLink.js';

export const ashCloudChannel = 'ashCloud';
export const ashCloudServer = 'ashCloud.serverUrl';
export const ashCloudPrivateChat = 'ashCloud.privateChat';
export const ashCloudSection = 'ash-cloud';

export function cloudOrigin(value: unknown): string | undefined {
	const origin = parseShareOrigin(value);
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
