import { VSBuffer } from '../../../../base/common/buffer.js';

export const largeDocumentLength = 1024 * 1024;
const maximumBytes = 10 * 1024 * 1024;

/** UTF-8 needs between one and three bytes per UTF-16 code unit. */
export function exceedsLanguageDocumentBudget(text: string): boolean {
	return text.length > maximumBytes || (text.length * 3 > maximumBytes && /[^\x00-\x7f]/u.test(text) && VSBuffer.fromString(text).byteLength > maximumBytes);
}

/** Full-document requests get more time to coalesce as encoding cost grows. */
export function languageDocumentDelay(length: number): number {
	return length >= largeDocumentLength ? 500 : length >= 128 * 1024 ? 200 : 0;
}
