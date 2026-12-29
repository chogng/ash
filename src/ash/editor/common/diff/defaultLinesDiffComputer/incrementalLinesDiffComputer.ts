import { LineRange } from '../../core/ranges/lineRange.js';
import { type ILinesDiffComputerOptions, LinesDiff } from '../linesDiffComputer.js';
import type { DetailedLineRangeMapping } from '../rangeMapping.js';
import type { SearchBounds, Span } from './algorithms/diffAlgorithm.js';
import type { LinesDiffWithFallback } from '../linesDiffWithFallback.js';
import type { LineChangeLookup } from './defaultLinesDiffComputer.js';
import type { MatchingEdges } from './utils.js';

export interface LiveDiffResult extends MatchingEdges {
	readonly options: ILinesDiffComputerOptions;
	readonly changes?: readonly DetailedLineRangeMapping[];
	readonly isolated?: boolean;
}

export interface LiveUpdate extends MatchingEdges {
	local?: Candidate[];
	reuseIsolation: boolean;
}

interface Candidate {
	original: LineRange;
	modified: LineRange;
	readonly previous?: DetailedLineRangeMapping;
}

const maxLocalLines = 128;

function rememberResult(length: number, changes: readonly DetailedLineRangeMapping[], options: ILinesDiffComputerOptions, isolated: boolean): LiveDiffResult {
	const prefix = changes.length ? changes[0]!.original.startLineNumber - 1 : length;
	const suffix = changes.length ? length + 1 - changes.at(-1)!.original.endLineNumberExclusive : length;
	// The matching edges remain useful even after a large rewrite.
	let removed = 0, added = 0, ranges = 0;
	for (const change of changes) {
		removed += change.original.length;
		added += change.modified.length;
		ranges += change.innerChanges?.length ?? 0;
		if (removed > maxLocalLines || added > maxLocalLines || ranges > 1024) return { prefix, suffix, options };
	}
	return { prefix, suffix, options, changes, isolated };
}

export function prepareUpdate(previous: LiveDiffResult, options: ILinesDiffComputerOptions): LiveUpdate | undefined {
	const old = previous.options;
	if (old.ignoreTrimWhitespace && !options.ignoreTrimWhitespace) return undefined;
	const update: LiveUpdate = { prefix: previous.prefix, suffix: previous.suffix, reuseIsolation: !!previous.isolated };
	if (previous.changes && !options.computeMoves && old.ignoreTrimWhitespace === options.ignoreTrimWhitespace
		&& old.languageId === options.languageId && old.computeRawChanges === options.computeRawChanges && old.extendToSubwords === options.extendToSubwords) {
		update.local = previous.changes.map(change => ({ original: change.original, modified: change.modified, previous: change }));
	}
	return update;
}

/** Edits use the coordinates of the preceding version, including earlier edits in this batch. */
export function recordEdit(update: LiveUpdate, side: 'original' | 'modified', start: number, end: number, lineCount: number, inserted: number): void {
	update.prefix = Math.min(update.prefix, start);
	update.suffix = Math.min(update.suffix, lineCount - end - 1);
	const local = update.local;
	if (!local) return;
	const other = side === 'original' ? 'modified' : 'original';
	let affected = new LineRange(start + 1, end + 2);
	const delta = inserted - affected.length;
	// Join adjacent hunks too. No unchanged line would separate them after the edit.
	let from = 0;
	while (from < local.length && local[from]![side].endLineNumberExclusive < affected.startLineNumber) from++;
	let to = from;
	while (to < local.length && affected.intersectsOrTouches(local[to]![side])) affected = affected.join(local[to++]![side]);
	if (affected.length > maxLocalLines || affected.length + delta > maxLocalLines || local.length > 2 * maxLocalLines) {
		update.local = undefined;
		return;
	}
	// With edits strictly inside existing hunks, all comparisons between
	// untouched lines in the previous search band are still valid.
	if (delta || to !== from + 1 || local[from]![side].length !== affected.length) update.reuseIsolation = false;
	// Outside the window both sides are paired. Translate its two boundaries
	// independently, since the window may contain insertions or deletions.
	const offset = (index: number) => index === 0 ? 0
		: local[index - 1]![other].endLineNumberExclusive - local[index - 1]![side].endLineNumberExclusive;
	const opposite = new LineRange(affected.startLineNumber + offset(from), affected.endLineNumberExclusive + offset(to));
	const edited = affected.deltaLength(delta);
	if (delta) for (let i = to; i < local.length; i++) local[i]![side] = local[i]![side].delta(delta);
	local.splice(from, to - from, side === 'original' ? { original: edited, modified: opposite } : { original: opposite, modified: edited });
}

export async function computeIncrementalDiff(original: string[], modified: string[], options: ILinesDiffComputerOptions,
	signal: AbortSignal, computer: LinesDiffWithFallback, update?: LiveUpdate) {
	const started = performance.now();
	const local = update?.local && localChanges(original, modified, update.local, options.ignoreTrimWhitespace, update.reuseIsolation);
	// A competing match requires a new search. The candidate still gives
	// Myers a valid edit-distance bound. Keep the usual tie-breaking order.
	const alignment = local?.spans ?? (update?.local && searchBounds(update.local, original, modified, options.ignoreTrimWhitespace));
	const reuse = !local && update?.local ? unchangedMappings(update.local) : undefined;
	let result = await computer.computeDiff(original, modified, options, signal, started, { alignment, edges: update, reuse });
	if (result.hitTimeout) return { result };
	if (local?.kept.length) {
		const changes = [...local.kept, ...result.changes].sort((a, b) => a.original.startLineNumber - b.original.startLineNumber);
		result = new LinesDiff(changes, [], false);
	}
	return { result, completed: rememberResult(original.length, result.changes, options, !!local?.isolated) };
}

/** Even when repeated lines require another search, an untouched hunk
 * with exactly the same final boundaries has the same character diff.
 * Both sequences are ordered. Compare only after boundary rotation.
 */
function unchangedMappings(candidates: Candidate[]): LineChangeLookup {
	let index = 0;
	return ([a, b, c, d]) => {
		while (index < candidates.length && candidates[index]!.original.startLineNumber < a + 1) index++;
		const candidate = candidates[index];
		if (!candidate?.previous || candidate.original.startLineNumber !== a + 1 || candidate.original.endLineNumberExclusive !== b + 1
			|| candidate.modified.startLineNumber !== c + 1 || candidate.modified.endLineNumberExclusive !== d + 1) return undefined;
		const previous = candidate.previous;
		return previous.delta(a + 1 - previous.original.startLineNumber, c + 1 - previous.modified.startLineNumber);
	};
}

function searchBounds(candidates: Candidate[], leftLines: string[], rightLines: string[], trim: boolean): SearchBounds | undefined {
	if (!candidates.length) return undefined;
	const start = candidates[0]!.original.startLineNumber - 1;
	const length = candidates.at(-1)!.original.endLineNumberExclusive - 1 - start;
	if (length < 256) return undefined;
	const equalRuns: Span[] = [];
	let left = 0, right = 0, maxEdits = 0;
	for (const { original, modified } of candidates) {
		maxEdits += original.length + modified.length;
		if (maxEdits > 2 * maxLocalLines) return undefined;
		const a = original.startLineNumber - 1;
		const b = modified.startLineNumber - 1;
		if (a > left) equalRuns.push([left, a, right, b]);
		left = original.endLineNumberExclusive - 1;
		right = modified.endLineNumberExclusive - 1;
	}
	// A bidirectional search explores a quadratic number of diagonals up
	// to half the edit distance. Prefer the ordinary matcher for dense
	// windows and for long repeated runs on competing diagonals.
	if (maxEdits * maxEdits > 4 * length) return undefined;
	if (maxEdits > 32) {
		const sample = new Set<string>();
		for (let i = 0; i < 16 && sample.size <= 4; i++) {
			const line = leftLines[start + Math.floor(length * i / 16)]!;
			sample.add(trim ? line.trim() : line);
		}
		if (sample.size <= 4) return undefined;
	}
	if (leftLines.length > left) equalRuns.push([left, leftLines.length, right, rightLines.length]);
	return { maxEdits, equalRuns };
}

function localChanges(original: string[], modified: string[], local: Candidate[], trim: boolean, reuseIsolation: boolean) {
	const key = (line: string) => trim ? line.trim() : line;
	const same = (a: number, b: number) => key(original[a]!) === key(modified[b]!);
	const spans: Span[] = [];
	const kept: DetailedLineRangeMapping[] = [];
	let removed = 0, added = 0;
	for (const { original: left, modified: right, previous } of local) {
		removed += left.length;
		added += right.length;
		if (removed > maxLocalLines || added > maxLocalLines) return undefined;
		if (previous) {
			kept.push(previous.delta(left.startLineNumber - previous.original.startLineNumber, right.startLineNumber - previous.modified.startLineNumber));
			continue;
		}
		let a = left.startLineNumber - 1, b = left.endLineNumberExclusive - 1;
		let c = right.startLineNumber - 1, d = right.endLineNumberExclusive - 1;
		// Peel matching edges, then split an equal-height window around restored lines.
		while (a < b && c < d && same(a, c)) { a++; c++; }
		while (a < b && c < d && same(b - 1, d - 1)) { b--; d--; }
		if (b - a !== left.length || d - c !== right.length) reuseIsolation = false;
		if (b - a === d - c) {
			for (let i = a; i < b; i++) {
				const j = c + i - a;
				if (!same(i, j)) continue;
				reuseIsolation = false;
				if (i > a) spans.push([a, i, c, j]);
				a = i + 1;
				c = j + 1;
			}
		}
		if (a < b || c < d) spans.push([a, b, c, d]);
	}

	// Matching all context lines leaves at most 'removed' and 'added' skips.
	// No optimal match can cross those bounds. If no changed row can match
	// within that band, all context pairs are forced, even with shifted hunks.
	// Otherwise use the full matcher for ambiguity and boundary rotation.
	if (spans.length + kept.length === 1 && removed === 1 && added === 1) return { spans, kept, isolated: false };
	let budget = 2 * 1024 * 1024;
	function isolated(rows: string[], other: string[], from: number, to: number, before: number, after: number) {
		for (let i = from; i < to; i++) {
			const line = key(rows[i]!);
			const end = Math.min(other.length, i + after + 1);
			for (let j = Math.max(0, i - before); j < end; j++) {
				budget -= other[j]!.length + 1;
				if (budget < 0 || line === key(other[j]!)) return false;
			}
		}
		return true;
	}
	const independent = (a: number, b: number, c: number, d: number) =>
		isolated(original, modified, a, b, removed, added) && isolated(modified, original, c, d, added, removed);
	for (const span of spans) if (!independent(...span)) return undefined;
	if (!reuseIsolation) for (const { original: a, modified: b } of kept) {
		if (!independent(a.startLineNumber - 1, a.endLineNumberExclusive - 1, b.startLineNumber - 1, b.endLineNumberExclusive - 1)) return undefined;
	}
	return { spans, kept, isolated: true };
}
