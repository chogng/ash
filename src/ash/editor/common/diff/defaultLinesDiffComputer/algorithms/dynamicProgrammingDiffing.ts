import { lineSimilarity, type LineWords, lineWords, similarityScore } from '../lineSequence.js';
import type { Match, Span } from './diffAlgorithm.js';

/**
 * A positive, row-maximal diagonal is the unique optimal ordered alignment:
 * any other alignment must skip at least one row. Bound the score against
 * all off-diagonal partners by dropping words absent from those lines and
 * using the lightest possible denominator. An inconclusive bound leaves
 * insertion, movement and repeated-line tie breaking to the normal search.
 */
function* diagonalIsOptimal(original: readonly LineWords[], modified: readonly LineWords[]): Generator<void, boolean> {
	const owner = new Map<string, number>();
	let lightest = Infinity;
	let work = 0;
	for (let i = 0; i < modified.length; i++) {
		const line = modified[i]!;
		lightest = Math.min(lightest, line.weight);
		for (const word of line.counts.keys()) {
			owner.set(word, owner.has(word) ? -1 : i);
			if (++work % 2048 === 0) yield;
		}
	}
	for (let i = 0; i < original.length; i++) {
		const line = original[i]!;
		const score = lineSimilarity(line, modified[i]!);
		if (score === 0) return false;
		let possible = 0;
		for (const [word, count] of line.counts) {
			const target = owner.get(word);
			if (target !== undefined && target !== i) possible += count * Math.min(word.length, 32);
			if (++work % 2048 === 0) yield;
		}
		if (score < similarityScore(possible, line.weight + lightest)) return false;
	}
	return true;
}

/** Weighted ordered alignment with linear memory, yielding for the diff's deadline and cancellation. */
function* similarLinePairs(original: readonly LineWords[], modified: readonly LineWords[]): Generator<void, Match[]> {
	const pending: Span[] = [[0, original.length, 0, modified.length]];
	const matches: Match[] = [];
	while (pending.length) {
		const [leftStart, leftEnd, rightStart, rightEnd] = pending.pop()!;
		if (leftStart === leftEnd || rightStart === rightEnd) {
			continue;
		}
		if (leftEnd - leftStart === 1) {
			let bestScore = 0;
			let bestRight = rightStart;
			for (let right = rightStart; right < rightEnd; right++) {
				const score = lineSimilarity(original[leftStart]!, modified[right]!);
				if (score > bestScore) {
					bestScore = score;
					bestRight = right;
				}
				if ((right - rightStart) % 256 === 0) {
					yield;
				}
			}
			if (bestScore > 0) {
				matches.push([leftStart, bestRight]);
			}
			continue;
		}
		const middle = Math.floor((leftStart + leftEnd) / 2);
		const forward = yield* lineAlignmentScores(original, modified, [leftStart, middle, rightStart, rightEnd], 'forward');
		const backward = yield* lineAlignmentScores(original, modified, [middle, leftEnd, rightStart, rightEnd], 'backward');
		let bestScore = 0;
		let split = rightStart;
		for (let offset = 0; offset <= rightEnd - rightStart; offset++) {
			const score = forward[offset]! + backward[rightEnd - rightStart - offset]!;
			if (score > bestScore) {
				bestScore = score;
				split = rightStart + offset;
			}
		}
		if (bestScore > 0) {
			pending.push([middle, leftEnd, split, rightEnd], [leftStart, middle, rightStart, split]);
		}
		yield;
	}
	return matches;
}

function* lineAlignmentScores(original: readonly LineWords[], modified: readonly LineWords[], span: Span, direction: 'forward' | 'backward'): Generator<void, Float64Array> {
	const [leftStart, leftEnd, rightStart, rightEnd] = span;
	const scores = new Float64Array(rightEnd - rightStart + 1);
	let work = 0;
	for (let left = 0; left < leftEnd - leftStart; left++) {
		const words = original[direction === 'forward' ? leftStart + left : leftEnd - left - 1]!;
		let diagonal = 0;
		for (let right = 1; right < scores.length; right++) {
			const previous = scores[right]!;
			const similarity = lineSimilarity(words, modified[direction === 'forward' ? rightStart + right - 1 : rightEnd - right]!);
			scores[right] = Math.max(previous, scores[right - 1]!, diagonal + similarity);
			diagonal = previous;
			if (++work % 256 === 0) {
				yield;
			}
		}
	}
	return scores;
}

/** Only the selected rows are scored. Pair indices are relative to the two starts. */
export function* pairChangedLines(original: readonly string[], modified: readonly string[], span: Span): Generator<void, Match[]> {
	const [leftStart, leftEnd, rightStart, rightEnd] = span;
	const leftLength = leftEnd - leftStart;
	const rightLength = rightEnd - rightStart;
	if (leftLength === 0 || rightLength === 0) {
		return [];
	}
	if (leftLength === 1 && rightLength === 1) return [[0, 0]];
	const originals: LineWords[] = [];
	const modifications: LineWords[] = [];
	for (const [lines, words, from, to] of [[original, originals, leftStart, leftEnd], [modified, modifications, rightStart, rightEnd]] as const) {
		for (let i = from; i < to; i++) {
			words.push(lineWords(lines[i]!));
			if (words.length % 256 === 0) {
				yield;
			}
		}
	}
	if (leftLength === rightLength && leftLength >= 16 && (yield* diagonalIsOptimal(originals, modifications))) {
		return originals.map((_, i) => [i, i] as const);
	}
	const words = new Set<string>();
	let work = 0;
	for (const line of originals) {
		for (const word of line.counts.keys()) {
			words.add(word);
			if (++work % 2048 === 0) {
				yield;
			}
		}
	}
	let hasSharedWords = false;
	for (const line of modifications) {
		for (const word of line.counts.keys()) {
			if (words.has(word)) {
				hasSharedWords = true;
				break;
			}
			if (++work % 2048 === 0) {
				yield;
			}
		}
		if (hasSharedWords) {
			break;
		}
	}
	// A disjoint vocabulary cannot produce anchors; skip the quadratic scoring pass.
	const anchors = hasSharedWords ? yield* similarLinePairs(originals, modifications) : [];
	anchors.push([leftLength, rightLength]);
	const pairs: Match[] = [];
	let left = 0;
	let right = 0;
	for (const [originalAnchor, modifiedAnchor] of anchors) {
		// With no content evidence, retain positional replacement behavior inside
		// the gap. Anchors keep those gaps from swallowing inserted setup lines.
		while (left < originalAnchor && right < modifiedAnchor) {
			pairs.push([left++, right++]);
		}
		if (originalAnchor < leftLength && modifiedAnchor < rightLength) {
			pairs.push([originalAnchor, modifiedAnchor]);
		}
		left = originalAnchor + 1;
		right = modifiedAnchor + 1;
	}
	return pairs;
}
