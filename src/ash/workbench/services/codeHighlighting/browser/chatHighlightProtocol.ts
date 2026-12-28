export const chatHighlightChannel = { protocol: 'ash.chat.highlight', version: 2 } as const;
export const maximumChatHighlightLength = 256 * 1024;
export const chatHighlightTokenTypes = new Set([
	'attribute', 'comment', 'constant', 'function', 'keyword', 'number',
	'operator', 'property', 'punctuation', 'string', 'type', 'variable',
]);

/** A completed line prefix in one Worker instance. The last line is always re-tokenized. */
export interface HighlightCheckpoint {
	readonly requestId: number;
	readonly offset: number;
	readonly tokenCount: number;
}
