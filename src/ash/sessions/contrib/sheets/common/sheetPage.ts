import type { ArtifactSheetPage, ArtifactSheetRead } from '../../../../platform/agentHost/common/appServerApi.js';
import { parseSheetRange, rangeLabel } from './sheetCells.js';
import type { Worksheet } from './worksheet.js';

// Budget the UTF-8 rows JSON, before the host wraps it in a tool response.
// Even if every byte needs escaping again, the response fits the host limit.
const pageBytes = 32 * 1024;
const encoder = new TextEncoder();

function splitsPair(text: string, index: number): boolean {
	const left = text.charCodeAt(index - 1), right = text.charCodeAt(index);
	return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

/** Return one rectangle of raw worksheet cells, or one fragment of an oversized cell. */
export function readSheetPage({ name, rows }: Pick<Worksheet, 'name' | 'rows'>, request: ArtifactSheetRead, revision: string): {
	content: string; sheet: ArtifactSheetPage;
} {
	const rowCount = rows.length, columnCount = rows[0].length;
	const area = request.range === undefined
		? { top: 0, left: 0, bottom: rowCount - 1, right: columnCount - 1 }
		: parseSheetRange(request.range);
	if (!area || area.top >= rowCount || area.left >= columnCount) throw new Error('Expected an A1 range within the active worksheet.');
	const bottom = Math.min(area.bottom, rowCount - 1), right = Math.min(area.right, columnCount - 1);
	const { offset = 0, limit = 100, columnOffset = 0, textOffset = 0 } = request;
	const top = area.top + offset, left = area.left + columnOffset;
	if (![offset, columnOffset, textOffset, limit].every(n => Number.isSafeInteger(n) && n >= 0)
		|| limit < 1 || limit > 1000 || top > bottom || left > right) {
		throw new Error('Expected an offset within the range and a row limit from 1 to 1000.');
	}
	const first = rows[top][left];
	if (textOffset && (textOffset >= first.length || splitsPair(first, textOffset))) throw new Error('Invalid worksheet text offset.');
	const lines: string[] = [];
	let remaining = pageBytes - 2; // Outer brackets.
	let width = 0;
	let fragment: { textOffset: number; textLength: number; } | undefined;
	let nextText = 0;
	for (let row = top; row <= bottom && row < top + limit; row++) {
		const cells: string[] = [];
		remaining -= lines.length ? 3 : 2; // Row brackets and separator.
		for (let column = left; column <= right; column++) {
			const text = rows[row][column];
			// Avoid serializing even a single unbounded cell. Only split it
			// when it cannot fit on an otherwise empty page.
			let end = Math.min(text.length, textOffset + pageBytes);
			if (splitsPair(text, end)) end--;
			let value = JSON.stringify(text.slice(textOffset, end));
			let bytes = encoder.encode(value).length + (cells.length ? 1 : 0);
			if (end < text.length || bytes > remaining) {
				if (cells.length || lines.length) break;
				while (bytes > remaining) {
					end = textOffset + Math.floor((end - textOffset) / 2);
					if (splitsPair(text, end)) end--;
					value = JSON.stringify(text.slice(textOffset, end));
					bytes = encoder.encode(value).length;
				}
			}
			cells.push(value);
			remaining -= bytes;
			if (textOffset || end < text.length) {
				fragment = { textOffset, textLength: text.length };
				if (end < text.length) nextText = end;
				break;
			}
		}
		// Leave an incomplete subsequent row for the start of the next page.
		if (lines.length && cells.length !== width) break;
		width = cells.length;
		lines.push('[' + cells.join(',') + ']');
		if (fragment || columnOffset || left + width <= right) break;
	}
	const last = top + lines.length - 1;
	const endColumn = left + width - 1;
	const sameRow = nextText > 0 || endColumn < right;
	const next = sameRow || last < bottom ? {
		range: rangeLabel(area), limit, revision,
		offset: (sameRow ? last : last + 1) - area.top,
		columnOffset: sameRow ? endColumn - area.left + (nextText ? 0 : 1) : 0,
		textOffset: nextText,
	} : undefined;
	return {
		content: '[' + lines.join(',') + ']',
		sheet: { name, rowCount, columnCount, range: rangeLabel({ top, left, bottom: last, right: endColumn }), ...fragment, next },
	};
}
