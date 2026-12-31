import type { Span } from './algorithms/diffAlgorithm.js';
import { linesEqual } from './utils.js';

export interface LineWords {
	readonly counts: ReadonlyMap<string, number>;
	readonly weight: number;
}

export function lineWords(line: string): LineWords {
	const counts = new Map<string, number>();
	let weight = 0;
	for (const match of line.matchAll(/[$_\p{ID_Continue}]+/gu)) {
		const word = match[0];
		counts.set(word, (counts.get(word) ?? 0) + 1);
		weight += Math.min(word.length, 32);
	}
	return { counts, weight };
}

export function similarityScore(overlap: number, totalWeight: number): number {
	return overlap === 0 ? 0 : Math.max(0, 2 * overlap / totalWeight - 0.3);
}

export function lineSimilarity(original: LineWords, modified: LineWords): number {
	let overlap = 0;
	for (const [word, count] of original.counts) {
		overlap += Math.min(count, modified.counts.get(word) ?? 0) * Math.min(word.length, 32);
	}
	// Shared punctuation cannot anchor a pair, and weak word overlap should not
	// consume a line that has a more convincing counterpart later in the hunk.
	return similarityScore(overlap, original.weight + modified.weight);
}

export const maxLocalLines = 128;

/** An equally good alignment skips at most 'removed' and 'added' rows.
 * If no changed line can match within that band, all context pairs are forced.
 * Share one inspection budget across all spans, including reused live hunks. */
export function createIsolationCheck(original: string[], modified: string[], removed: number, added: number, trim: boolean) {
	let budget = 2 * 1024 * 1024;
	function isolated(rows: string[], other: string[], from: number, to: number, before: number, after: number) {
		for (let i = from; i < to; i++) {
			const line = trim ? rows[i]!.trim() : rows[i]!;
			const end = Math.min(other.length, i + after + 1);
			for (let j = Math.max(0, i - before); j < end; j++) {
				budget -= other[j]!.length + 1;
				if (budget < 0 || line === (trim ? other[j]!.trim() : other[j]!)) return false;
			}
		}
		return true;
	}
	return (a: number, b: number, c: number, d: number) =>
		isolated(original, modified, a, b, removed, added) && isolated(modified, original, c, d, added, removed);
}

/** As in ash-diff's sparse_editor_line_spans, one row of lookahead only
 * proposes a script. Verify it before skipping the general matcher. */
export function mixedChanges(original: string[], modified: string[], start: number, end: number, otherEnd: number, trim: boolean): Span[] | undefined {
	const spans: Span[] = [];
	let removed = 0, added = 0;
	let i = start, j = start;
	let shifted = false;
	while (i < end || j < otherEnd) {
		if (i < end && j < otherEnd && linesEqual(original[i]!, modified[j]!, trim)) {
			i++;
			j++;
			continue;
		}
		const a = i, c = j;
		do {
			const deletion = j === otherEnd || i + 1 < end && linesEqual(original[i + 1]!, modified[j]!, trim);
			const insertion = i === end || j + 1 < otherEnd && linesEqual(original[i]!, modified[j + 1]!, trim);
			if (deletion && insertion) return undefined;
			if (!insertion) { i++; removed++; }
			if (!deletion) { j++; added++; }
			if (removed > maxLocalLines || added > maxLocalLines) return undefined;
		} while ((i < end || j < otherEnd) && (i === end || j === otherEnd || !linesEqual(original[i]!, modified[j]!, trim)));
		shifted ||= i !== j;
		spans.push([a, i, c, j]);
	}
	if (!shifted) return undefined;
	const independent = createIsolationCheck(original, modified, removed, added, trim);
	return spans.every(span => independent(...span)) ? spans : undefined;
}

/** Greedily match the shorter side at its earliest possible positions.
 * A different embedding would shift its last differing match into the
 * skipped run immediately following it. Reject that ambiguity. */
export function oneSidedChanges(original: string[], modified: string[], start: number, end: number, otherEnd: number, trim: boolean): Span[] | undefined {
	const inserting = end < otherEnd;
	const shorter = inserting ? original : modified;
	const longer = inserting ? modified : original;
	const shortEnd = Math.min(end, otherEnd);
	const longEnd = Math.max(end, otherEnd);
	const spans: Span[] = [];
	let j = start;
	let previous: string | undefined;
	for (let i = start; i <= shortEnd; i++) {
		const from = j;
		const target = i < shortEnd ? (trim ? shorter[i]!.trim() : shorter[i]!) : undefined;
		while (j < longEnd) {
			const value = trim ? longer[j]!.trim() : longer[j]!;
			if (value === target) break;
			if (value === previous || longEnd - j <= shortEnd - i) return undefined;
			j++;
		}
		if (from < j) spans.push(inserting ? [i, i, from, j] : [from, j, i, i]);
		previous = target;
		j++;
	}
	return spans;
}

/** Prove the equal rows form the unique longest common subsequence. */
export function independentReplacements(original: string[], modified: string[], start: number, end: number, trim: boolean): Span[] | undefined {
	const removed = new Set<string>();
	const added = new Set<string>();
	const spans: Span[] = [];
	// Bound speculation on rewrites and on shifted blocks.
	const limit = Math.floor((end - start) / 4);
	let changed = 0;
	let run = start;
	for (let i = start; i < end; i++) {
		const a = trim ? original[i]!.trim() : original[i]!;
		const b = trim ? modified[i]!.trim() : modified[i]!;
		if (a === b) {
			if (run < i) spans.push([run, i, run, i]);
			run = i + 1;
		} else {
			if (++changed > limit || added.has(a) || removed.has(b)) return undefined;
			removed.add(a);
			added.add(b);
		}
	}
	if (run < end) spans.push([run, end, run, end]);
	// Cross-matches between edits were excluded above. If all additions are
	// novel, every unchanged modified row must be matched (and vice versa).
	let novelAdditions = true;
	let novelRemovals = true;
	let position = start;
	for (const [from, to] of spans) {
		for (; position < from; position++) {
			const line = trim ? original[position]!.trim() : original[position]!;
			if (novelAdditions && added.has(line)) novelAdditions = false;
			if (novelRemovals && removed.has(line)) novelRemovals = false;
			if (!novelAdditions && !novelRemovals) return undefined;
		}
		position = to;
	}
	if (novelAdditions && novelRemovals) return spans;

	// The first row shifted left or the last row shifted right would have
	// to match inside the immediately adjacent edit. Rule out both choices.
	const rows = novelAdditions ? original : modified;
	const key = (i: number) => trim ? rows[i]!.trim() : rows[i]!;
	for (const [from, to] of spans) {
		const previous = from > start ? key(from - 1) : undefined;
		const next = to < end ? key(to) : undefined;
		for (let i = from; i < to; i++) {
			const line = key(i);
			if (line === previous || line === next) return undefined;
		}
	}
	return spans;
}
