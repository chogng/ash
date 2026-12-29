import type { WebWorkerRequestHandler } from '../../../base/common/worker/webWorker.js';
import { cacheDiffResult, type DiffResultBase, diffResultDelta } from './diffResultTransfer.js';
import { encodeSnapshot } from './diffSnapshotTransfer.js';
import { type DiffComputationRequest, changedText, isIndex, isRecord, maxLiveEditLength, maxLiveEdits } from './diffComputationService.js';
import type { Span } from './defaultLinesDiffComputer/algorithms/diffAlgorithm.js';
import { computeIncrementalDiff, type LiveDiffResult, type LiveUpdate, prepareUpdate, recordEdit } from './defaultLinesDiffComputer/incrementalLinesDiffComputer.js';
import type { LineMatcher } from './externalLinesDiffComputer.js';
import { LinesDiffWithFallback } from './linesDiffWithFallback.js';
import type { ILinesDiffComputerOptions } from './linesDiffComputer.js';

interface LiveDiffLines {
	readonly id: number;
	readonly original: string[];
	readonly modified: string[];
	completed?: LiveDiffResult;
	reply?: DiffResultBase;
}

/** Publish each input before awaiting work. An older comparison can still be reading either side. */
export function createDiffWorkerHandler(load?: () => Promise<LineMatcher>): WebWorkerRequestHandler {
	const computer = new LinesDiffWithFallback(load);
	let live: LiveDiffLines | undefined;
	const readers = new Set<LiveDiffLines>();

	async function compareLive(pair: LiveDiffLines, options: ILinesDiffComputerOptions, signal: AbortSignal, update?: LiveUpdate, base?: DiffResultBase) {
		live = pair;
		readers.add(pair);
		try {
			const { original, modified } = pair;
			const { result, completed } = await computeIncrementalDiff(original, modified, options, signal, computer, update);
			if (!result.hitTimeout) {
				if (live === pair) {
					pair.completed = completed;
					pair.reply = cacheDiffResult(pair.id, result);
					if (base && pair.reply) return diffResultDelta(base, pair.reply) ?? result;
				}
				if (!result.changes.length && !options.ignoreTrimWhitespace) return 'identical';
			}
			// A timeout reports a placeholder change. An empty trim-insensitive result
			// can hide whitespace differences. Only exact equality means identical.
			if ((result.hitTimeout || !result.changes.length) && original.length === modified.length && original.every((line, i) => line === modified[i])) return 'identical';
			return result;
		} finally {
			readers.delete(pair);
		}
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
				// Sending the previous input does not guarantee its result was received.
				const base = message.resultBase === live.id ? live.reply : undefined;
				const update = live.completed && prepareUpdate(live.completed, options);
				const pair = applyDelta(live, requestId, delta, update, readers);
				return compareLive(pair, options, signal, update, base);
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
			const started = performance.now();
			const alignment = !stats && message.compactSnapshot === true && message.spans !== undefined
				? readAlignment(message.spans, message.fullLengths, original.length, modified.length, request.options.computeMoves)
				: undefined;
			if (alignment?.fullLengths) {
				return encodeSnapshot(await computer.builtin.refineReplacements(original, modified, alignment.spans, alignment.fullLengths, request.options, signal, started));
			}
			if (stats) {
				const matches = await computer.countMatchingLines(original, modified, request.options, signal, started, [before, after]);
				return matches === undefined ? null : {
					additions: right ? modified.length - matches : 0,
					deletions: left ? original.length - matches : 0,
				};
			}
			const result = await computer.computeDiff(original, modified, request.options, signal, started, { text: [before, after], alignment: alignment?.spans });
			return message.compactSnapshot === true ? encodeSnapshot(result) : result;
		},
		handleNotification(message) {
			if (message.kind !== 'release' || !isIndex(message.base)) throw new TypeError('Invalid live diff release');
			if (live?.id === message.base) live = undefined;
		},
	};
}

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

/** Reuse unobserved arrays. Both sides must commit together, even for malformed batches. */
function applyDelta(previous: LiveDiffLines, id: number, delta: Record<string, unknown>, update: LiveUpdate | undefined, readers: ReadonlySet<LiveDiffLines>): LiveDiffLines {
	// Sharing is per side. A pending comparison may still own one of the
	// arrays even after several revisions have replaced the other one.
	const undo: (() => void)[] = [];
	let sharedOriginal = false;
	let sharedModified = false;
	for (const pair of readers) {
		sharedOriginal ||= pair.original === previous.original;
		sharedModified ||= pair.modified === previous.modified;
	}
	try {
		const original = updateLines('original', previous.original, delta.original, update, sharedOriginal ? undefined : undo);
		const modified = updateLines('modified', previous.modified, delta.modified, update, sharedModified ? undefined : undo);
		return { id, original, modified };
	} catch (error) {
		for (let i = undo.length - 1; i >= 0; i--) undo[i]!();
		throw error;
	}
}

function updateLines(side: 'original' | 'modified', previous: string[], edits: unknown, update: LiveUpdate | undefined, undo: (() => void)[] | undefined): string[] {
	if (!Array.isArray(edits) || edits.length > maxLiveEdits) throw new TypeError('Invalid live diff edits');
	if (!edits.length) return previous;
	const lines = undo ? previous : previous.slice();
	let remaining = maxLiveEditLength;
	for (const edit of edits) {
		if (!Array.isArray(edit) || edit.length !== 5) throw new TypeError('Invalid live diff edit');
		const [start, from, end, to, text] = edit;
		if (!isIndex(start) || !isIndex(end) || !isIndex(from) || !isIndex(to) || start > end || end >= lines.length
			|| from > lines[start]!.length || to > lines[end]!.length || (start === end && from > to)
			|| typeof text !== 'string' || text.length > remaining || text.includes('\r')) throw new RangeError('Invalid live diff range');
		remaining -= text.length;
		const singleLine = start === end && !text.includes('\n');
		const replacement = lines[start]!.slice(0, from) + text + lines[end]!.slice(to);
		if (singleLine) {
			if (update) recordEdit(update, side, start, end, lines.length, 1);
			const old = lines[start]!;
			undo?.push(() => { lines[start] = old; });
			lines[start] = replacement;
		} else {
			const inserted = replacement.split('\n');
			if (update) recordEdit(update, side, start, end, lines.length, inserted.length);
			const removed = lines.splice(start, end - start + 1, ...inserted);
			undo?.push(() => {
				lines.splice(start, inserted.length);
				// A deletion can exceed the engine's argument limit.
				for (let i = 0; i < removed.length; i += maxLiveEditLength) {
					lines.splice(start + i, 0, ...removed.slice(i, i + maxLiveEditLength));
				}
			});
		}
	}
	return lines;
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
