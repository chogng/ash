import type { LinesDiff } from './linesDiffComputer.js';
import type { DetailedLineRangeMapping } from './rangeMapping.js';

/**
 * Large snapshot replies transfer a single buffer. Each hunk stores two
 * half-open line ranges and an inner range count. Each inner pair stores
 * (line, startColumn, endColumn) for each side. All coordinates are one-based.
 * Moves and incomplete results keep the normal structured-clone protocol.
 */
export function encodeSnapshot(diff: LinesDiff): LinesDiff | ArrayBuffer {
	if (diff.hitTimeout || diff.moves.length) return diff;
	let size = 0;
	for (const change of diff.changes) size += 5 + 6 * (change.innerChanges?.length ?? 0);
	if (size < 512) return diff;

	const words = new Uint32Array(size);
	return writeChanges(words, diff.changes) ? words.buffer : diff;
}

/** Live splices use short number arrays with the same coordinates as a transferred snapshot. */
export function writeChanges(words: Uint32Array | number[], changes: readonly DetailedLineRangeMapping[], start = 0, end = changes.length): boolean {
	let i = 0;
	for (let index = start; index < end; index++) {
		const change = changes[index]!;
		words[i++] = change.original.startLineNumber;
		words[i++] = change.original.endLineNumberExclusive;
		words[i++] = change.modified.startLineNumber;
		words[i++] = change.modified.endLineNumberExclusive;
		words[i++] = change.innerChanges?.length ?? 0;
		for (const { originalRange: left, modifiedRange: right } of change.innerChanges ?? []) {
			if (left.startLineNumber !== left.endLineNumber || right.startLineNumber !== right.endLineNumber) return false;
			words[i++] = left.startLineNumber;
			words[i++] = left.startColumn;
			words[i++] = left.endColumn;
			words[i++] = right.startLineNumber;
			words[i++] = right.startColumn;
			words[i++] = right.endColumn;
		}
	}
	return true;
}

/** Check record sizes before allocating. The normal reader validates all coordinates. */
export function decodeSnapshot(buffer: ArrayBuffer): unknown {
	const words = new Uint32Array(buffer);
	if (words.length === 0) throw new RangeError('Empty diff snapshot');
	return { changes: readChanges(words), moves: [], hitTimeout: false };
}

export function readChanges(words: Uint32Array | number[]) {
	let i = 0;
	const readLines = () => ({ startLineNumber: words[i++]!, endLineNumberExclusive: words[i++]! });
	const readColumns = () => {
		const line = words[i++]!;
		return { startLineNumber: line, endLineNumber: line, startColumn: words[i++]!, endColumn: words[i++]! };
	};
	const changes = [];
	while (i < words.length) {
		if (words.length - i < 5) throw new RangeError('Truncated diff hunk');
		const original = readLines();
		const modified = readLines();
		const count = words[i++]!;
		if (!Number.isSafeInteger(count) || count < 0 || count * 6 > words.length - i) throw new RangeError('Truncated diff ranges');
		const innerChanges = [];
		for (let j = 0; j < count; j++) {
			innerChanges.push({ originalRange: readColumns(), modifiedRange: readColumns() });
		}
		changes.push({ original, modified, innerChanges: count ? innerChanges : undefined });
	}
	return changes;
}
