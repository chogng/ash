import { encodeBase64, encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import type { IImageResizeService } from '../../../../platform/imageResize/common/imageResizeService.js';
import { localize } from '../../../../nls.js';
import type { ChatContextAttachment } from '../../../services/chat/common/chatContextService.js';

/** Prepares all image inputs consistently before they become persistent draft entries. */
export async function createImageAttachment(name: string, data: Uint8Array, mimeType: string, images: IImageResizeService): Promise<ChatContextAttachment> {
	// These are renderer memory/transport bounds, not a model-specific image policy.
	if (data.byteLength > 20 * 1024 * 1024) {
		throw new Error(localize('chat.image.tooLarge', '{0} exceeds the 20 MB image limit', name));
	}
	let bytes: Uint8Array;
	try {
		bytes = await images.resizeImage(data, mimeType, { maxDimension: 2048 });
	} catch {
		throw new Error(localize('chat.image.invalid', '{0} could not be decoded as an image', name));
	}
	if (bytes !== data) {
		mimeType = mimeType === 'image/jpeg' || mimeType === 'image/jpg' ? 'image/jpeg' : 'image/png';
	}
	const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(data));
	const id = `image:${encodeHex(VSBuffer.wrap(new Uint8Array(digest)))}`;
	const content = `data:${mimeType};base64,${encodeBase64(VSBuffer.wrap(bytes))}`;
	return { id, kind: 'image', name, resolve: async () => ({ name, content, kind: 'image' }) };
}
