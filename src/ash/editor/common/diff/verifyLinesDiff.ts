import type { Span } from './defaultLinesDiffComputer/algorithms/diffAlgorithm.js';
import { linesEqual } from './defaultLinesDiffComputer/utils.js';
import type { DetailedLineRangeMapping } from './rangeMapping.js';

export interface DiffLineIndex {
	readonly lineCount: number;
	getLineLength(lineNumber: number): number;
}

/** Validate a complete reply, including coordinates retained from a previous revision. */
export function verifyLinesDiff(changes: readonly DetailedLineRangeMapping[], original: DiffLineIndex, modified: DiffLineIndex, reused = false): void {
	const originalCount = original.lineCount;
	const modifiedCount = modified.lineCount;
	let originalEnd = 1;
	let modifiedEnd = 1;
	for (const { original: left, modified: right, innerChanges } of changes) {
		if (left.startLineNumber < originalEnd || right.startLineNumber < modifiedEnd
			|| left.startLineNumber - originalEnd !== right.startLineNumber - modifiedEnd
			|| left.endLineNumberExclusive > originalCount + 1 || right.endLineNumberExclusive > modifiedCount + 1
			|| left.isEmpty && right.isEmpty) {
			throw new RangeError('Invalid editor diff change order');
		}
		// Previously validated columns can be outside a shorter line in this revision.
		if (reused && innerChanges) {
			for (const { originalRange: a, modifiedRange: b } of innerChanges) {
				if (a.endColumn > original.getLineLength(a.endLineNumber) + 1 || b.endColumn > modified.getLineLength(b.endLineNumber) + 1) {
					throw new RangeError('Invalid editor diff text range');
				}
			}
		}
		originalEnd = left.endLineNumberExclusive;
		modifiedEnd = right.endLineNumberExclusive;
	}
	if (originalCount + 1 - originalEnd !== modifiedCount + 1 - modifiedEnd) {
		throw new RangeError('Editor diff changes do not cover the requested lines');
	}
}

/** Verify both the coordinate structure and every omitted gap in the external alignment. */
export function readExternalSpans(packed: Uint32Array, original: string[], modified: string[], trim: boolean, start: number, originalLength: number, modifiedLength: number): Span[] | undefined {
	// Both edges of this window differ. An empty result or an unchanged
	// leading/trailing gap would silently drop a change.
	if (!(packed instanceof Uint32Array) || !packed.length || packed.length % 4 || packed[0] !== 0 || packed[2] !== 0) return undefined;
	const spans: Span[] = [];
	let left = start;
	let right = start;
	for (let i = 0; i < packed.length; i += 4) {
		const a = start + packed[i]!;
		const b = start + packed[i + 1]!;
		const c = start + packed[i + 2]!;
		const d = start + packed[i + 3]!;
		if (a < left || a > b || b > originalLength || c < right || c > d || d > modifiedLength
			|| a - left !== c - right || a === b && c === d) return undefined;
		for (let j = 0; j < a - left; j++) {
			if (!linesEqual(original[left + j]!, modified[right + j]!, trim)) return undefined;
		}
		spans.push([a, b, c, d]);
		left = b;
		right = d;
	}
	return originalLength === left && modifiedLength === right ? spans : undefined;
}
