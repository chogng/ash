import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';

export async function artifactDigest(content: string | Uint8Array): Promise<string> {
	const bytes = typeof content === 'string' ? VSBuffer.fromString(content) : VSBuffer.wrap(content);
	const digest = await crypto.subtle.digest('SHA-256', bytes.buffer);
	return encodeHex(VSBuffer.wrap(new Uint8Array(digest)));
}
