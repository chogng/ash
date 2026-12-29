import { getTextGraphemeBoundaries } from '../../core/textSegmentation.js';

export const identifierTokenPattern = /^[$_\p{ID_Continue}]+$/u;

export function tokenContentRange(tokens: readonly string[]): readonly [number, number] {
	let start = 0;
	let end = tokens.length;
	while (start < end && /^\s+$/u.test(tokens[start]!)) {
		start++;
	}
	while (end > start && /^\s+$/u.test(tokens[end - 1]!)) {
		end--;
	}
	return [start, end];
}

/** Identifiers are indivisible; punctuation and whitespace retain grapheme-level precision. */
export function diffTokens(text: string): { values: string[]; boundaries: number[]; } {
	// ASCII graphemes are individual code units except for CRLF. Keep the
	// Unicode segmenter for every other case, including combining marks.
	if (/^[\x00-\x7f]*$/u.test(text) && !text.includes('\r\n')) {
		const values = text.match(/[$_a-zA-Z0-9]+|[^$_a-zA-Z0-9]/g) ?? [];
		const boundaries = [0];
		for (const token of values) boundaries.push(boundaries[boundaries.length - 1]! + token.length);
		return { values, boundaries };
	}
	const graphemes = getTextGraphemeBoundaries(text);
	const boundaries = [0];
	let previousIsWord = false;
	for (let index = 1; index < graphemes.length; index++) {
		const start = graphemes[index - 1]!;
		const end = graphemes[index]!;
		const isWord = identifierTokenPattern.test(text.slice(start, end));
		if (isWord && previousIsWord) {
			boundaries[boundaries.length - 1] = end;
		} else {
			boundaries.push(end);
		}
		previousIsWord = isWord;
	}
	return { values: boundaries.slice(1).map((end, index) => text.slice(boundaries[index], end)), boundaries };
}
