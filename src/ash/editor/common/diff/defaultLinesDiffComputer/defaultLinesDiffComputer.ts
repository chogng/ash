import { LineRange } from '../../core/ranges/lineRange.js';
import { Range } from '../../core/range.js';
import { LinesDiff, MovedText, type ILinesDiffComputer, type ILinesDiffComputerOptions } from '../linesDiffComputer.js';
import { DetailedLineRangeMapping, LineRangeMapping, RangeMapping } from '../rangeMapping.js';
import { runDiffAlgorithm, type SearchBounds, type Span } from './algorithms/diffAlgorithm.js';
import { pairChangedLines } from './algorithms/dynamicProgrammingDiffing.js';
import { matchingItems, scanMatches } from './algorithms/myersDiffAlgorithm.js';
import { computeMovedLines } from './computeMovedLines.js';
import { alignLineChangeBoundaries, coalesceCharacterChanges } from './heuristicSequenceOptimizations.js';
import { diffTokens, identifierTokenPattern, tokenContentRange } from './linesSliceCharSequence.js';

/** A candidate script bounds the search without fixing any decisions on ties. */
export type LineAlignment = Span[] | SearchBounds;
export type LineChangeLookup = (span: Span) => DetailedLineRangeMapping | undefined;

/** Computes one document diff; the asynchronous entry yields for Worker cancellation. */
export class DefaultLinesDiffComputer implements ILinesDiffComputer {
	public computeDiff(originalLines: string[], modifiedLines: string[], options: ILinesDiffComputerOptions): LinesDiff {
		const computation = diffLines(originalLines, modifiedLines, options);
		const deadline = options.maxComputationTimeMs === 0 ? Infinity : performance.now() + options.maxComputationTimeMs;
		for (; ;) {
			const step = computation.next();
			if (step.done) return step.value;
			if (performance.now() >= deadline) return timedOutDiff(originalLines.length, modifiedLines.length);
		}
	}

	public async computeDiffAsync(originalLines: string[], modifiedLines: string[], options: ILinesDiffComputerOptions, signal: AbortSignal, spans?: LineAlignment, started = performance.now(), reuse?: LineChangeLookup): Promise<LinesDiff> {
		return await runDiffAlgorithm(diffLines(originalLines, modifiedLines, options, spans, reuse), options, signal, started) ?? timedOutDiff(originalLines.length, modifiedLines.length);
	}

	/** Only replacement blocks crossed the worker boundary. Keep absolute coordinates even on timeout. */
	public async refineReplacements(original: string[], modified: string[], spans: Span[], fullLengths: [number, number], options: ILinesDiffComputerOptions, signal: AbortSignal, started: number): Promise<LinesDiff> {
		const changes = await runDiffAlgorithm(refineChanges(original, modified, spans, options, true), options, signal, started);
		return changes ? new LinesDiff(changes, [], false) : timedOutDiff(...fullLengths);
	}

	/** Boundary alignment only rotates lines. Counts need no character or move analysis. */
	public async countMatchingLines(original: string[], modified: string[], options: ILinesDiffComputerOptions, signal: AbortSignal, started = performance.now()): Promise<number | undefined> {
		return runDiffAlgorithm(matchLines(original, modified, options), options, signal, started);
	}
}

function matchLines(original: readonly string[], modified: readonly string[], options: ILinesDiffComputerOptions, changes?: Span[], bounds?: SearchBounds): Generator<void, number> {
	if (bounds) return scanMatches(original, modified, { changes, bounds, trim: options.ignoreTrimWhitespace });
	const originalCompared = options.ignoreTrimWhitespace ? original.map(line => line.trim()) : original;
	const modifiedCompared = options.ignoreTrimWhitespace ? modified.map(line => line.trim()) : modified;
	return scanMatches(originalCompared, modifiedCompared, { changes });
}

function* diffLines(original: readonly string[], modified: readonly string[], options: ILinesDiffComputerOptions, alignment?: LineAlignment, reuse?: LineChangeLookup): Generator<void, LinesDiff> {
	const spans: Span[] = Array.isArray(alignment) ? alignment : [];
	if (!Array.isArray(alignment)) yield* matchLines(original, modified, options, spans, alignment);
	yield* alignLineChangeBoundaries(original, modified, spans);
	const changes = yield* refineChanges(original, modified, spans, options, false, reuse);
	const moves = options.computeMoves ? yield* findMoves(changes, original, modified, options) : [];
	return new LinesDiff(changes, moves, false);
}

function* refineChanges(original: readonly string[], modified: readonly string[], spans: Span[], options: ILinesDiffComputerOptions, packed: boolean, reuse?: LineChangeLookup): Generator<void, DetailedLineRangeMapping[]> {
	let leftEnd = 0;
	let rightEnd = 0;
	const changes: DetailedLineRangeMapping[] = [];
	for (const span of spans) {
		const previous = reuse?.(span);
		if (previous) {
			changes.push(previous);
			continue;
		}
		const [originalStart, originalEnd, modifiedStart, modifiedEnd] = span;
		const innerChanges: RangeMapping[] = [];
		const leftStart = packed ? leftEnd : originalStart;
		const rightStart = packed ? rightEnd : modifiedStart;
		leftEnd = leftStart + (originalEnd - originalStart);
		rightEnd = rightStart + (modifiedEnd - modifiedStart);
		const pairs = yield* pairChangedLines(original, modified, [leftStart, leftEnd, rightStart, rightEnd]);
		for (const [left, right] of pairs) {
			innerChanges.push(...(yield* diffCharacters(
				original[leftStart + left]!,
				modified[rightStart + right]!,
				originalStart + left + 1,
				modifiedStart + right + 1,
				options,
			)));
			yield;
		}
		changes.push(new DetailedLineRangeMapping(
			new LineRange(originalStart + 1, originalEnd + 1),
			new LineRange(modifiedStart + 1, modifiedEnd + 1),
			innerChanges.length === 0 ? undefined : innerChanges,
		));
	}
	return changes;
}

function* diffCharacters(original: string, modified: string, originalLineNumber: number, modifiedLineNumber: number, options: ILinesDiffComputerOptions): Generator<void, RangeMapping[]> {
	const originalTokens = diffTokens(original);
	const modifiedTokens = diffTokens(modified);
	const originalContent = tokenContentRange(originalTokens.values);
	const modifiedContent = tokenContentRange(modifiedTokens.values);
	const changes: RangeMapping[] = [];
	let matchingWords = 0;
	let originalIndex = 0;
	let modifiedIndex = 0;
	let work = 0;
	// Consume ordered matches immediately. Only gaps need a range object.
	const accept = (left: number, right: number) => {
		if (left > originalIndex || right > modifiedIndex) {
			changes.push(new RangeMapping(
				new Range(originalLineNumber, originalTokens.boundaries[originalIndex]! + 1, originalLineNumber, originalTokens.boundaries[left]! + 1),
				new Range(modifiedLineNumber, modifiedTokens.boundaries[modifiedIndex]! + 1, modifiedLineNumber, modifiedTokens.boundaries[right]! + 1),
			));
		}
		originalIndex = left + 1;
		modifiedIndex = right + 1;
	};
	// Indentation and trailing whitespace belong to the line edges. Otherwise
	// an added trailing space can steal the match for a space between identifiers.
	for (const [leftStart, leftEnd, rightStart, rightEnd] of [
		[0, originalContent[0], 0, modifiedContent[0]],
		[originalContent[0], originalContent[1], modifiedContent[0], modifiedContent[1]],
		[originalContent[1], originalTokens.values.length, modifiedContent[1], modifiedTokens.values.length],
	] as const) {
		let i = leftStart;
		let j = rightStart;
		// Same greedy prefix as scanMatches, without slicing or sorting it.
		while (i < leftEnd && j < rightEnd && originalTokens.values[i] === modifiedTokens.values[j]) {
			if (!matchingWords && identifierTokenPattern.test(originalTokens.values[i]!)) matchingWords++;
			accept(i++, j++);
			if (++work % 2048 === 0) yield;
		}
		if (i === leftEnd || j === rightEnd) continue;
		const segmentMatches = yield* matchingItems(originalTokens.values.slice(i, leftEnd), modifiedTokens.values.slice(j, rightEnd));
		for (const [left, right] of segmentMatches) {
			if (!matchingWords && identifierTokenPattern.test(originalTokens.values[i + left]!)) matchingWords++;
			accept(i + left, j + right);
			if (++work % 2048 === 0) yield;
		}
	}
	accept(originalTokens.values.length, modifiedTokens.values.length);
	return options.computeRawChanges ? changes : coalesceCharacterChanges(original, modified, changes, matchingWords, options.languageId);
}

function* findMoves(changes: readonly DetailedLineRangeMapping[], original: readonly string[], modified: readonly string[], options: ILinesDiffComputerOptions): Generator<void, MovedText[]> {
	const moves: MovedText[] = [];
	const candidates = yield* computeMovedLines(changes, original, modified, options);
	for (const { source, destination } of candidates) {
		const result = yield* diffLines(source.lines, destination.lines, { ...options, computeMoves: false });
		const originalOffset = source.range.startLineNumber - 1;
		const modifiedOffset = destination.range.startLineNumber - 1;
		const moveChanges = result.changes.map(change => change.delta(originalOffset, modifiedOffset));
		moves.push(new MovedText(new LineRangeMapping(source.range, destination.range), moveChanges));
	}
	return moves.sort((left, right) => left.lineRangeMapping.original.startLineNumber - right.lineRangeMapping.original.startLineNumber);
}

function timedOutDiff(originalLineCount: number, modifiedLineCount: number): LinesDiff {
	return new LinesDiff([
		new DetailedLineRangeMapping(new LineRange(1, originalLineCount + 1), new LineRange(1, modifiedLineCount + 1), undefined),
	], [], true);
}
