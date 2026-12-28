import { raceCancellationError, timeout } from '../../../base/common/async.js';
import { type WebWorkerRequestHandler } from '../../../base/common/worker/webWorker.js';
import type { DiffLineStatistics } from './documentDiffProvider.js';
import { LineRange } from '../core/ranges/lineRange.js';
import { decodeSnapshot, encodeSnapshot } from './diffSnapshotTransfer.js';
import { Range } from '../core/range.js';
import { type DiffComputationRequest } from './diffComputationService.js';
import { DefaultLinesDiffComputer, type Span } from './defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { type ILinesDiffComputerOptions, LinesDiff, MovedText } from './linesDiffComputer.js';
import { DetailedLineRangeMapping, LineRangeMapping, RangeMapping } from './rangeMapping.js';

export const diffWorkerChannel = { protocol: 'ash.editor.diff', version: 3 };

export type LineMatcher = (before: string, after: string, ignoreTrimWhitespace: boolean) => Uint32Array | undefined;

export const maxLiveEditLength = 16 * 1024;
export const maxLiveEdits = 128;
/** Coordinates are zero-based UTF-16 positions in the document before this edit. */
export type LiveDiffEdit = readonly [startLine: number, startColumn: number, endLine: number, endColumn: number, text: string];

interface LiveDiffLines {
	readonly id: number;
	readonly original: string[];
	readonly modified: string[];
	completed?: LiveDiffResult;
}

interface LiveDiffResult {
	readonly options: ILinesDiffComputerOptions;
	readonly prefix: number;
	readonly suffix: number;
	readonly replacements?: readonly DetailedLineRangeMapping[];
}

interface LiveUpdate {
	prefix: number;
	suffix: number;
	local?: LocalReplacements;
}

interface LocalReplacements {
	readonly changes: readonly DetailedLineRangeMapping[];
	readonly edited: Set<number>;
}

/** Replace the active pair before awaiting work. Older requests keep immutable arrays. */
export function createDiffWorkerHandler(load?: () => Promise<LineMatcher>): WebWorkerRequestHandler {
	const accelerator = load && new WorkerLineMatcher(load);
	let live: LiveDiffLines | undefined;

	async function compareLive(pair: LiveDiffLines, options: ILinesDiffComputerOptions, signal: AbortSignal, update?: LiveUpdate) {
		live = pair;
		const { original, modified } = pair;
		const started = performance.now();
		const local = update?.local && localReplacements(original, modified, update.local, options.ignoreTrimWhitespace);
		const spans = local?.spans ?? await accelerator?.compute(original, modified, options, signal, undefined, update);
		let result = await new DefaultLinesDiffComputer().computeDiffAsync(original, modified, options, signal, spans, started);
		if (!result.hitTimeout) {
			if (local?.kept.length) {
				const changes = [...local.kept, ...result.changes].sort((a, b) => a.original.startLineNumber - b.original.startLineNumber);
				result = new LinesDiff(changes, [], false);
			}
			if (live === pair) pair.completed = rememberResult(original.length, result.changes, options);
			if (!result.changes.length && !options.ignoreTrimWhitespace) return 'identical';
		}
		// A timeout reports a placeholder change. An empty trim-insensitive result
		// can hide whitespace differences. Only exact equality means identical.
		if ((result.hitTimeout || !result.changes.length) && original.length === modified.length && original.every((line, i) => line === modified[i])) return 'identical';
		return result;
	}

	return {
		async handleRequest(message, signal) {
			if (message.delta !== undefined) {
				const { delta, requestId, options } = message;
				if (!isRecord(delta) || !isIndex(delta.base) || !isIndex(requestId) || !isOptions(options)) {
					throw new TypeError('Invalid live diff request');
				}
				signal.throwIfAborted();
				if (!live || live.id !== delta.base) return 'resync';
				const update = live.completed && prepareUpdate(live.completed, options);
				const original = updateLines(live.original, delta.original, update);
				const modified = updateLines(live.modified, delta.modified, update);
				return compareLive({ id: requestId, original, modified }, options, signal, update);
			}
			const request = message.request;
			if (!isRecord(request) || !isDocument(request.original) || !isDocument(request.modified) || !isOptions(request.options)) {
				throw new TypeError('Invalid editor diff request');
			}
			signal.throwIfAborted();
			const stats = message.statisticsOnly === true;
			const left = request.original.text;
			let right = request.modified.text;
			const edges = message.sharedEdges;
			if (edges !== undefined && (!Array.isArray(edges) || edges.length !== 2 || !edges.every(isIndex) || edges[0] + edges[1] > left.length)) {
				throw new TypeError('Invalid editor diff shared edges');
			}
			if (message.remember === true) {
				if (stats || message.compactSnapshot || !isIndex(message.requestId)) throw new TypeError('Invalid live diff seed');
				// Drop the previous pair before allocating the next set of lines.
				live = undefined;
				const pair = seedLines(message.requestId, left, right, edges?.[0] ?? 0, edges?.[1] ?? 0);
				return compareLive(pair, request.options, signal);
			}
			if (edges) right = left.slice(0, edges[0]) + right + left.slice(left.length - edges[1]);
			if (stats && left === right) return { additions: 0, deletions: 0 };
			const [before, after] = stats ? changedText(left, right) : [left, right];
			const original = before.split('\n');
			const modified = after.split('\n');
			const computer = new DefaultLinesDiffComputer();
			const started = performance.now();
			const alignment = !stats && message.compactSnapshot === true && message.spans !== undefined
				? readAlignment(message.spans, message.fullLengths, original.length, modified.length, request.options.computeMoves)
				: undefined;
			if (alignment?.fullLengths) {
				return encodeSnapshot(await computer.refineReplacements(original, modified, alignment.spans, alignment.fullLengths, request.options, signal, started));
			}
			const spans = alignment?.spans ?? await accelerator?.compute(original, modified, request.options, signal, [before, after]);
			if (stats) {
				signal.throwIfAborted();
				if (request.options.maxComputationTimeMs && performance.now() - started >= request.options.maxComputationTimeMs) return null;
				// Boundary rotation doesn't affect counts. Skip all character and move analysis.
				const matches = spans
					? original.length - spans.reduce((count, [a, b]) => count + b - a, 0)
					: await computer.countMatchingLines(original, modified, request.options, signal, started);
				return matches === undefined ? null : {
					additions: right ? modified.length - matches : 0,
					deletions: left ? original.length - matches : 0,
				};
			}
			const result = await computer.computeDiffAsync(original, modified, request.options, signal, spans, started);
			return message.compactSnapshot === true ? encodeSnapshot(result) : result;
		},
		handleNotification(message) {
			if (message.kind !== 'release' || !isIndex(message.base)) throw new TypeError('Invalid live diff release');
			if (live?.id === message.base) live = undefined;
		},
	};
}

export const diffWorkerHandler = createDiffWorkerHandler();

/** Split the common lines only once and share the immutable strings across both sides. */
function seedLines(id: number, left: string, right: string, start: number, suffix: number): LiveDiffLines {
	if (!start && !suffix) return { id, original: left.split('\n'), modified: right.split('\n') };
	const end = left.length - suffix;
	if ((start && left[start - 1] !== '\n') || (suffix && left[end] !== '\n')) throw new RangeError('Invalid live diff boundary');
	const head = start ? left.slice(0, start - 1).split('\n') : [];
	const tail = suffix ? left.slice(end + 1).split('\n') : [];
	return {
		id,
		original: head.concat(left.slice(start, end).split('\n'), tail),
		modified: head.concat(right.split('\n'), tail),
	};
}

const maxLocalLines = 64;

function rememberResult(length: number, changes: readonly DetailedLineRangeMapping[], options: ILinesDiffComputerOptions): LiveDiffResult {
	const prefix = changes.length ? changes[0]!.original.startLineNumber - 1 : length;
	const suffix = changes.length ? length + 1 - changes.at(-1)!.original.endLineNumberExclusive : length;
	// Keep only bounded, position-preserving replacements. The matching edges
	// are still useful after insertions, moves or a much larger rewrite.
	let lines = 0;
	let ranges = 0;
	for (const change of changes) {
		lines += change.original.length;
		ranges += change.innerChanges?.length ?? 0;
		if (change.original.length !== change.modified.length || lines > maxLocalLines || ranges > 1024) {
			return { prefix, suffix, options };
		}
	}
	return { prefix, suffix, options, replacements: changes };
}

function prepareUpdate(previous: LiveDiffResult, options: ILinesDiffComputerOptions): LiveUpdate | undefined {
	const old = previous.options;
	if (old.ignoreTrimWhitespace && !options.ignoreTrimWhitespace) return undefined;
	const update: LiveUpdate = { prefix: previous.prefix, suffix: previous.suffix };
	if (previous.replacements && !options.computeMoves && old.ignoreTrimWhitespace === options.ignoreTrimWhitespace
		&& old.languageId === options.languageId && old.computeRawChanges === options.computeRawChanges && old.extendToSubwords === options.extendToSubwords) {
		update.local = { changes: previous.replacements, edited: new Set() };
	}
	return update;
}

function updateLines(previous: string[], edits: unknown, update?: LiveUpdate): string[] {
	if (!Array.isArray(edits) || edits.length > maxLiveEdits) throw new TypeError('Invalid live diff edits');
	if (!edits.length) return previous;
	const lines = previous.slice();
	let remaining = maxLiveEditLength;
	for (const edit of edits) {
		if (!Array.isArray(edit) || edit.length !== 5) throw new TypeError('Invalid live diff edit');
		const [start, from, end, to, text] = edit;
		if (!isIndex(start) || !isIndex(end) || !isIndex(from) || !isIndex(to) || start > end || end >= lines.length
			|| from > lines[start]!.length || to > lines[end]!.length || (start === end && from > to)
			|| typeof text !== 'string' || text.length > remaining || text.includes('\r')) throw new RangeError('Invalid live diff range');
		remaining -= text.length;
		const singleLine = start === end && !text.includes('\n');
		if (update) {
			// Each edit uses the line numbers of the preceding version. Counts
			// from the two ends remain valid even when the middle changes size.
			update.prefix = Math.min(update.prefix, start);
			update.suffix = Math.min(update.suffix, lines.length - end - 1);
			if (singleLine) update.local?.edited.add(start);
			else update.local = undefined;
		}
		const replacement = lines[start]!.slice(0, from) + text + lines[end]!.slice(to);
		if (singleLine) lines[start] = replacement;
		else lines.splice(start, end - start + 1, ...replacement.split('\n'));
	}
	return lines;
}

/**
 * All rows outside the old replacements and this edit still match on the
 * diagonal. With k mismatches an LCS has at least n-k pairs, so a match
 * cannot move more than k rows from the diagonal. If no mismatching row
 * can match either way in that band, every other pair is forced. Otherwise
 * let the general matcher decide, including its tie-breaking for duplicates.
 */
function localReplacements(original: string[], modified: string[], local: LocalReplacements, trim: boolean) {
	const { changes, edited } = local;
	const candidates = new Set(edited);
	for (const change of changes) {
		for (let i = change.original.startLineNumber - 1; i < change.original.endLineNumberExclusive - 1; i++) candidates.add(i);
	}
	if (candidates.size > maxLocalLines) return undefined;
	const key = (line: string) => trim ? line.trim() : line;
	const dirty = [...candidates].filter(i => key(original[i]!) !== key(modified[i]!)).sort((a, b) => a - b);
	const k = dirty.length;
	// One mismatch is isolated by the matcher's greedy prefix and suffix.
	if (k > 1) {
		// Bound repeated comparisons and trimming of unusually long lines.
		let budget = 1024 * 1024;
		for (const i of dirty) {
			const a = key(original[i]!);
			const b = key(modified[i]!);
			const end = Math.min(original.length, i + k + 1);
			for (let j = Math.max(0, i - k); j < end; j++) {
				budget -= original[j]!.length + modified[j]!.length;
				if (budget < 0 || a === key(modified[j]!) || b === key(original[j]!)) return undefined;
			}
		}
	}

	const spans: Span[] = [];
	const kept: DetailedLineRangeMapping[] = [];
	let previous = 0;
	for (let i = 0; i < k;) {
		const start = dirty[i]!;
		let touched = edited.has(start);
		let end = start + 1;
		while (++i < k && dirty[i] === end) {
			if (edited.has(end)) touched = true;
			end++;
		}
		while (previous < changes.length && changes[previous]!.original.startLineNumber < start + 1) previous++;
		const prior = changes[previous];
		if (!touched && prior && prior.original.startLineNumber === start + 1 && prior.original.endLineNumberExclusive === end + 1) {
			kept.push(prior);
		} else {
			spans.push([start, end, start, end]);
		}
	}
	return { spans, kept };
}

function readAlignment(value: unknown, lengths: unknown, before: number, after: number, moves: boolean | undefined) {
	const invalid = () => new TypeError('Invalid snapshot line alignment');
	let fullLengths: [number, number] | undefined;
	if (lengths !== undefined) {
		if (moves || !Array.isArray(lengths) || lengths.length !== 2 || !lengths.every(isIndex)) throw invalid();
		fullLengths = [lengths[0], lengths[1]];
	}
	if (!Array.isArray(value)) throw invalid();
	const spans: Span[] = [];
	let left = 0, right = 0, changedLeft = 0, changedRight = 0;
	for (const item of value) {
		if (!Array.isArray(item) || item.length !== 4 || !item.every(n => Number.isSafeInteger(n) && n >= 0)) throw invalid();
		const [a, b, c, d] = item;
		if (a < left || a > b || c < right || c > d || a - left !== c - right || (a === b && c === d)
			|| (fullLengths && (a === b || c === d))) throw invalid();
		spans.push([a, b, c, d]);
		changedLeft += b - a;
		changedRight += d - c;
		left = b;
		right = d;
	}
	const [original, modified] = fullLengths ?? [before, after];
	if (left > original || right > modified || original - left !== modified - right
		|| (fullLengths && (changedLeft !== before || changedRight !== after))) throw invalid();
	return { spans, fullLengths };
}

class WorkerLineMatcher {
	private loading: Promise<LineMatcher | undefined> | undefined;
	private match: LineMatcher | undefined;

	constructor(private readonly load: () => Promise<LineMatcher>) { }

	async compute(original: string[], modified: string[], options: DiffComputationRequest['options'],
		signal: AbortSignal, text?: readonly [string, string], update?: LiveUpdate): Promise<Span[] | undefined> {
		// Larger inputs stay on the cooperatively cancellable path.
		if (original.length > 200_000 || modified.length > 200_000) return undefined;
		const started = performance.now();
		const trim = options.ignoreTrimWhitespace;
		const same = (a: string, b: string) => a === b || trim && a.trim() === b.trim();
		let start = update?.prefix ?? 0;
		let end = original.length;
		let otherEnd = modified.length;
		let left = 0;
		let right = 0;
		let leftEnd = text?.[0].length ?? 0;
		let rightEnd = text?.[1].length ?? 0;
		// Follow Myers' prefix-before-suffix order even for duplicate lines. Only
		// encode the undecided window, preserving the full arrays for alignment.
		while (start < end && start < otherEnd && same(original[start]!, modified[start]!)) {
			if (text) {
				left += original[start]!.length + 1;
				right += modified[start]!.length + 1;
			}
			start++;
		}
		// Prefix wins ties. It may have consumed some of the known suffix.
		if (update) {
			const skip = Math.min(update.suffix, end - start, otherEnd - start);
			end -= skip;
			otherEnd -= skip;
		}
		while (start < end && start < otherEnd && same(original[end - 1]!, modified[otherEnd - 1]!)) {
			end--;
			otherEnd--;
			if (text) {
				leftEnd -= original[end]!.length + 1;
				rightEnd -= modified[otherEnd]!.length + 1;
			}
		}
		if (start === end && start === otherEnd) return [];
		if (start === end || start === otherEnd) return [[start, end, start, otherEnd]];
		// Avoid encoding and indexing the unchanged middle when there is
		// only one optimal alignment of the remaining rows.
		if (Math.min(end, otherEnd) - start >= 256) {
			const spans = end === otherEnd
				? independentReplacements(original, modified, start, end, trim)
				: oneSidedChanges(original, modified, start, end, otherEnd, trim);
			if (spans) return spans;
		}
		// A delta already has indexed lines. Materialize only the unmatched window.
		const a = text ? text[0].slice(left, leftEnd) : original.slice(start, end).join('\n');
		const b = text ? text[1].slice(right, rightEnd) : modified.slice(start, otherEnd).join('\n');
		// UTF-8 conversion would conflate lone UTF-16 surrogates with U+FFFD.
		const limit = 8 * 1024 * 1024;
		if (a.length > limit || b.length > limit || /[\ud800-\udfff]/u.test(a) || /[\ud800-\udfff]/u.test(b)) return undefined;
		if (!this.match) {
			// Keep loading in the background if the asset takes too long to arrive.
			this.loading ??= Promise.resolve().then(this.load).catch(() => undefined);
			const remaining = options.maxComputationTimeMs ? options.maxComputationTimeMs - (performance.now() - started) : Infinity;
			if (remaining <= 0) return undefined;
			const wait = timeout(Math.min(40, Math.ceil(remaining)));
			try {
				const match = await raceCancellationError(Promise.race([this.loading, wait]), signal);
				if (!match) return undefined;
				this.match = match;
			} finally {
				wait.cancel();
			}
		}
		signal.throwIfAborted();
		if (options.maxComputationTimeMs && performance.now() - started >= options.maxComputationTimeMs) return undefined;
		let packed: Uint32Array | undefined;
		try {
			packed = this.match(a, b, trim);
		} catch {
			// A trapped instance may be unusable. Keep this worker on the TS path.
			this.match = undefined;
			this.loading = Promise.resolve(undefined);
		}
		signal.throwIfAborted();
		return packed && unpackSpans(packed, start, end, otherEnd);
	}
}

/** Greedily match the shorter side at its earliest possible positions.
 * A different embedding would shift its last differing match into the
 * skipped run immediately following it. Reject that ambiguity. */
function oneSidedChanges(original: string[], modified: string[], start: number, end: number, otherEnd: number, trim: boolean): Span[] | undefined {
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
function independentReplacements(original: string[], modified: string[], start: number, end: number, trim: boolean): Span[] | undefined {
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

function unpackSpans(packed: Uint32Array, start: number, originalLength: number, modifiedLength: number): Span[] | undefined {
	// Both edges of this window differ. An empty result or an unchanged
	// leading/trailing gap would silently drop a change.
	if (!packed.length || packed.length % 4 || packed[0] !== 0 || packed[2] !== 0) return undefined;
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
		spans.push([a, b, c, d]);
		left = b;
		right = d;
	}
	return originalLength === left && modifiedLength === right ? spans : undefined;
}

/** Each comparison can be decoded independently, even if a prior request was cancelled. */
export function compactDiffRequest(request: DiffComputationRequest, statisticsOnly = false) {
	const original = request.original.text;
	const modified = request.modified.text;
	if (Math.min(original.length, modified.length) < 64 * 1024) return { request };
	const [start, suffix] = sharedLineOffsets(original, modified);
	if (!start && !suffix) return { request };
	// Keep the first shared newline in both statistics windows. This keeps
	// CRLF intact and distinguishes an empty changed line from an empty file.
	const end = statisticsOnly && suffix ? suffix - 1 : suffix;
	const modifiedWindow = { ...request.modified, text: modified.slice(start, modified.length - end) };
	if (statisticsOnly && modifiedWindow.text && start + end < original.length) {
		const originalWindow = { ...request.original, text: original.slice(start, original.length - end) };
		return { request: { ...request, original: originalWindow, modified: modifiedWindow } };
	}
	return { request: { ...request, modified: modifiedWindow }, sharedEdges: [start, end] };
}

function changedText(before: string, after: string): [string, string] {
	const original = before.includes('\r') ? before.replace(/\r\n?/g, '\n') : before;
	const modified = after.includes('\r') ? after.replace(/\r\n?/g, '\n') : after;
	const [start, suffix] = sharedLineOffsets(original, modified);
	return [original.slice(start, original.length - suffix), modified.slice(start, modified.length - suffix)];
}

/** Compare blocks before splitting so a local edit only allocates lines near the edit. */
function sharedLineOffsets(original: string, modified: string): [number, number] {
	const limit = Math.min(original.length, modified.length);
	const block = 4096;
	let start = 0;
	while (start + block <= limit && original.slice(start, start + block) === modified.slice(start, start + block)) start += block;
	// Keep both partial lines, including an empty line at the start or end of either side.
	if (start) start = original.lastIndexOf('\n', start - 1) + 1;
	let suffix = 0;
	while (start + suffix + block <= limit
		&& original.slice(original.length - suffix - block, original.length - suffix) === modified.slice(modified.length - suffix - block, modified.length - suffix)) {
		suffix += block;
	}
	if (suffix) {
		const newline = original.indexOf('\n', original.length - suffix);
		suffix = newline < 0 ? 0 : original.length - newline;
	}
	return [start, suffix];
}

export function readDiffStatistics(value: unknown): DiffLineStatistics | undefined {
	if (value === null) return undefined;
	if (!isRecord(value) || !isIndex(value.additions) || !isIndex(value.deletions)) throw new TypeError('Invalid diff line statistics');
	return { additions: value.additions, deletions: value.deletions };
}

export interface DiffLineIndex {
	readonly lineCount: number;
	getLineLength(lineNumber: number): number;
}

function indexText(text: string): DiffLineIndex {
	const lines = text.split('\n');
	return { lineCount: lines.length, getLineLength: line => lines[line - 1]!.length };
}

/** Validates Worker coordinates and restores the standard diff value classes. */
export function readDiffResult(value: unknown, request: DiffComputationRequest,
	original: DiffLineIndex = indexText(request.original.text), modified: DiffLineIndex = indexText(request.modified.text)): LinesDiff {
	if (value instanceof ArrayBuffer) value = decodeSnapshot(value);
	if (!isRecord(value) || !Array.isArray(value.changes) || !Array.isArray(value.moves) || typeof value.hitTimeout !== 'boolean') {
		throw new TypeError('Invalid editor diff result');
	}
	const originalCount = original.lineCount;
	const modifiedCount = modified.lineCount;
	let originalEnd = 1;
	let modifiedEnd = 1;
	const changes = value.changes.map((item): DetailedLineRangeMapping => {
		if (!isRecord(item)) throw new TypeError('Invalid editor diff change');
		const left = readLineRange(item.original, originalCount);
		const right = readLineRange(item.modified, modifiedCount);
		if (left.startLineNumber < originalEnd || right.startLineNumber < modifiedEnd
			|| left.startLineNumber - originalEnd !== right.startLineNumber - modifiedEnd
			|| left.isEmpty && right.isEmpty) {
			throw new RangeError('Invalid editor diff change order');
		}
		originalEnd = left.endLineNumberExclusive;
		modifiedEnd = right.endLineNumberExclusive;
		const innerChanges = item.innerChanges === undefined ? undefined : readRangeMappings(item.innerChanges, original, modified, left, right);
		return new DetailedLineRangeMapping(left, right, innerChanges);
	});
	if (originalCount + 1 - originalEnd !== modifiedCount + 1 - modifiedEnd) {
		throw new RangeError('Editor diff changes do not cover the requested lines');
	}
	const moves = value.moves.map((item): MovedText => {
		if (!isRecord(item) || !isRecord(item.lineRangeMapping) || !Array.isArray(item.changes)) {
			throw new TypeError('Invalid editor diff move');
		}
		const left = readLineRange(item.lineRangeMapping.original, originalCount);
		const right = readLineRange(item.lineRangeMapping.modified, modifiedCount);
		const moveChanges = item.changes.map((change): DetailedLineRangeMapping => {
			if (!isRecord(change)) throw new TypeError('Invalid editor diff move change');
			const changeLeft = readLineRange(change.original, originalCount);
			const changeRight = readLineRange(change.modified, modifiedCount);
			if (!left.containsRange(changeLeft) || !right.containsRange(changeRight)) {
				throw new RangeError('Invalid editor diff move change range');
			}
			return new DetailedLineRangeMapping(changeLeft, changeRight,
				change.innerChanges === undefined ? undefined : readRangeMappings(change.innerChanges, original, modified, changeLeft, changeRight));
		});
		return new MovedText(new LineRangeMapping(left, right), moveChanges);
	});
	return new LinesDiff(changes, moves, value.hitTimeout);
}

function readLineRange(value: unknown, lineCount: number): LineRange {
	if (!isRecord(value) || !isIndex(value.startLineNumber) || !isIndex(value.endLineNumberExclusive)
		|| value.startLineNumber < 1 || value.startLineNumber > value.endLineNumberExclusive
		|| value.endLineNumberExclusive > lineCount + 1) {
		throw new RangeError('Invalid editor diff line range');
	}
	return new LineRange(value.startLineNumber, value.endLineNumberExclusive);
}

function readRangeMappings(value: unknown, original: DiffLineIndex, modified: DiffLineIndex, left: LineRange, right: LineRange): RangeMapping[] {
	if (!Array.isArray(value)) throw new TypeError('Invalid editor diff inner changes');
	let previousOriginal: Range | undefined;
	let previousModified: Range | undefined;
	return value.map((item): RangeMapping => {
		if (!isRecord(item)) throw new TypeError('Invalid editor diff inner change');
		const originalRange = readRange(item.originalRange, original, left);
		const modifiedRange = readRange(item.modifiedRange, modified, right);
		if ((previousOriginal && startsBeforeEnd(originalRange, previousOriginal))
			|| (previousModified && startsBeforeEnd(modifiedRange, previousModified))) {
			throw new RangeError('Invalid editor diff inner change order');
		}
		previousOriginal = originalRange;
		previousModified = modifiedRange;
		return new RangeMapping(originalRange, modifiedRange);
	});
}

function startsBeforeEnd(next: Range, previous: Range): boolean {
	return next.startLineNumber < previous.endLineNumber
		|| (next.startLineNumber === previous.endLineNumber && next.startColumn < previous.endColumn);
}

function readRange(value: unknown, lines: DiffLineIndex, parent: LineRange): Range {
	if (!isRecord(value) || !isIndex(value.startLineNumber) || !isIndex(value.endLineNumber)
		|| !isIndex(value.startColumn) || !isIndex(value.endColumn)
		|| value.startLineNumber !== value.endLineNumber
		|| !parent.contains(value.startLineNumber)
		|| value.startColumn < 1 || value.startColumn > value.endColumn
		|| value.endColumn > lines.getLineLength(value.startLineNumber) + 1) {
		throw new RangeError('Invalid editor diff text range');
	}
	return new Range(value.startLineNumber, value.startColumn, value.endLineNumber, value.endColumn);
}

function isDocument(value: unknown): value is { version: number; text: string; } {
	return isRecord(value) && isIndex(value.version) && typeof value.text === 'string';
}

function isOptions(value: unknown): value is DiffComputationRequest['options'] {
	return isRecord(value)
		&& typeof value.ignoreTrimWhitespace === 'boolean'
		&& typeof value.computeMoves === 'boolean'
		&& typeof value.maxComputationTimeMs === 'number'
		&& Number.isFinite(value.maxComputationTimeMs)
		&& value.maxComputationTimeMs >= 0
		&& (value.computeRawChanges === undefined || typeof value.computeRawChanges === 'boolean')
		&& (value.extendToSubwords === undefined || typeof value.extendToSubwords === 'boolean')
		&& (value.languageId === undefined || typeof value.languageId === 'string');
}

function isIndex(value: unknown): value is number {
	return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}
