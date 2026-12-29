import { LineRange } from '../../core/ranges/lineRange.js';
import type { ILinesDiffComputerOptions } from '../linesDiffComputer.js';
import type { DetailedLineRangeMapping } from '../rangeMapping.js';
import type { Match } from './algorithms/diffAlgorithm.js';
import { matchingItems } from './algorithms/myersDiffAlgorithm.js';

interface MoveFragment {
	readonly range: LineRange;
	readonly lines: string[];
}

interface MoveSpan extends MoveFragment {
	readonly change: DetailedLineRangeMapping;
	readonly text: string;
	readonly words: ReadonlyMap<string, number>;
	readonly weight: number;
}

/** Find disjoint moved blocks before refining their character changes. */
export function* computeMovedLines(changes: readonly DetailedLineRangeMapping[], original: readonly string[], modified: readonly string[], options: ILinesDiffComputerOptions): Generator<void, MoveCandidate[]> {
	const sources: MoveSpan[] = [];
	const destinations: MoveSpan[] = [];
	const destinationWords = new Map<string, Set<MoveSpan>>();
	let work = 0;
	for (const [lines, side, spans] of [[original, 'original', sources], [modified, 'modified', destinations]] as const) {
		for (const change of changes) {
			const range = change[side];
			if (range.isEmpty) {
				continue;
			}
			const content = lines.slice(range.startLineNumber - 1, range.endLineNumberExclusive - 1);
			const words = new Map<string, number>();
			let weight = 0;
			for (const line of content) {
				for (const match of line.matchAll(/[\p{L}\p{N}_$]+/gu)) {
					const word = match[0];
					words.set(word, (words.get(word) ?? 0) + 1);
					weight += word.length;
					if (++work % 256 === 0) {
						yield;
					}
				}
				if (++work % 256 === 0) {
					yield;
				}
			}
			const span: MoveSpan = {
				change, range, lines: content, words, weight,
				text: (options.ignoreTrimWhitespace ? content.map(line => line.trim()) : content).join('\n'),
			};
			spans.push(span);
			if (side === 'modified') {
				for (const word of words.keys()) {
					let entries = destinationWords.get(word);
					if (!entries) {
						entries = new Set();
						destinationWords.set(word, entries);
					}
					entries.add(span);
				}
			}
		}
	}
	const candidates: MoveCandidate[] = [];
	for (const source of sources) {
		const overlaps = new Map<MoveSpan, { weight: number; words: number; }>();
		for (const [word, count] of source.words) {
			for (const destination of destinationWords.get(word) ?? []) {
				if (source.change === destination.change) {
					continue;
				}
				const overlap = overlaps.get(destination) ?? { weight: 0, words: 0 };
				overlap.weight += Math.min(count, destination.words.get(word)!) * word.length;
				overlap.words++;
				overlaps.set(destination, overlap);
				if (++work % 256 === 0) {
					yield;
				}
			}
		}
		for (const [destination, overlap] of overlaps) {
			candidates.push(...(yield* anchoredMoveCandidates(source, destination)));
			// An insertion hunk can contain several separately removed blocks.
			for (let start = 0; start + source.lines.length <= destination.lines.length; start++) {
				let equal = true;
				for (let offset = 0; offset < source.lines.length; offset++) {
					const left = source.lines[offset]!;
					const right = destination.lines[start + offset]!;
					if (++work % 256 === 0) {
						yield;
					}
					if (options.ignoreTrimWhitespace ? left.trim() !== right.trim() : left !== right) {
						equal = false;
						break;
					}
				}
				if (equal) {
					candidates.push({ source, destination: moveFragment(destination, start, start + source.lines.length), score: 2 });
				}
			}
			const exact = source.text === destination.text;
			const similarity = 2 * overlap.weight / (source.weight + destination.weight);
			// Renaming can replace entire words while retaining nearly all characters.
			const characterSimilarity = source.change.modified.isEmpty && destination.change.original.isEmpty
				&& source.lines.length >= 3 && destination.lines.length >= 3
				? yield* moveCharacterSimilarity(source.text, destination.text) : 0;
			// Punctuation and a single shared keyword cannot establish an edited move.
			if (exact || overlap.words >= 2 && overlap.weight >= 8 && (similarity >= 0.7 || characterSimilarity > 0.9)) {
				candidates.push({ source, destination, score: exact ? 2 : Math.max(similarity, characterSimilarity) });
			}
		}
		yield;
	}
	candidates.sort((left, right) => right.score - left.score
		|| Math.abs(left.source.range.startLineNumber - left.destination.range.startLineNumber) - Math.abs(right.source.range.startLineNumber - right.destination.range.startLineNumber));
	const usedSources: LineRange[] = [];
	const usedDestinations: LineRange[] = [];
	const moves: MoveCandidate[] = [];
	for (const candidate of candidates) {
		const { source, destination } = candidate;
		if (usedSources.some(range => range.intersect(source.range)?.isEmpty === false)
			|| usedDestinations.some(range => range.intersect(destination.range)?.isEmpty === false)) {
			continue;
		}
		usedSources.push(source.range);
		usedDestinations.push(destination.range);
		moves.push(candidate);
	}
	return moves;
}

interface MoveCandidate {
	readonly source: MoveFragment;
	readonly destination: MoveFragment;
	readonly score: number;
}

/** Revisit unmatched lines so reordered blocks in the same two hunks remain discoverable. */
function* anchoredMoveCandidates(source: MoveSpan, destination: MoveSpan): Generator<void, MoveCandidate[]> {
	const original = source.lines.map(line => line.trim());
	const modified = destination.lines.map(line => line.trim());
	const remainingOriginal = new Set(original.map((_, index) => index));
	const remainingModified = new Set(modified.map((_, index) => index));
	const candidates: MoveCandidate[] = [];
	for (; ;) {
		const originalIndexes = [...remainingOriginal];
		const modifiedIndexes = [...remainingModified];
		const matches = yield* matchingItems(originalIndexes.map(index => original[index]!), modifiedIndexes.map(index => modified[index]!));
		const anchors = matches.map(([left, right]): Match => [originalIndexes[left]!, modifiedIndexes[right]!]);
		let found = false;
		// Line anchors identify the moved portion of a hunk containing other code.
		// Short gaps may contain edits; unrelated neighboring lines end the fragment.
		for (let first = 0; first < anchors.length;) {
			let last = first;
			while (last + 1 < anchors.length
				&& anchors[last + 1]![0] - anchors[last]![0] <= 3
				&& anchors[last + 1]![1] - anchors[last]![1] <= 3) {
				last++;
			}
			const meaningful = anchors.slice(first, last + 1).filter(([line]) => original[line]!.length >= 2);
			if (last - first >= 2 && meaningful.length >= 2
				&& meaningful.reduce((length, [line]) => length + original[line]!.length, 0) >= 15) {
				let [sourceStart, destinationStart] = anchors[first]!;
				let [sourceEnd, destinationEnd] = anchors[last]!;
				sourceEnd++;
				destinationEnd++;
				while (remainingOriginal.has(sourceStart - 1) && remainingModified.has(destinationStart - 1)
					&& (yield* similarMoveLines(original[sourceStart - 1]!, modified[destinationStart - 1]!))) {
					sourceStart--;
					destinationStart--;
				}
				while (remainingOriginal.has(sourceEnd) && remainingModified.has(destinationEnd)
					&& (yield* similarMoveLines(original[sourceEnd]!, modified[destinationEnd]!))) {
					sourceEnd++;
					destinationEnd++;
				}
				candidates.push({
					source: moveFragment(source, sourceStart, sourceEnd),
					destination: moveFragment(destination, destinationStart, destinationEnd),
					score: 1 + (last - first + 1) / Math.max(sourceEnd - sourceStart, destinationEnd - destinationStart),
				});
				for (let line = sourceStart; line < sourceEnd; line++) remainingOriginal.delete(line);
				for (let line = destinationStart; line < destinationEnd; line++) remainingModified.delete(line);
				found = true;
			}
			first = last + 1;
			yield;
		}
		if (!found) return candidates;
	}
}

function moveFragment(span: MoveFragment, start: number, end: number): MoveFragment {
	return {
		range: new LineRange(span.range.startLineNumber + start, span.range.startLineNumber + end),
		lines: span.lines.slice(start, end),
	};
}

function* similarMoveLines(left: string, right: string): Generator<void, boolean> {
	if (left === right) return true;
	const original = Array.from(left.replace(/\s/gu, ''));
	const modified = Array.from(right.replace(/\s/gu, ''));
	const length = Math.max(original.length, modified.length);
	if (length <= 10) return false;
	const matches = yield* matchingItems(original, modified);
	return matches.length / length > 0.6;
}

function* moveCharacterSimilarity(left: string, right: string): Generator<void, number> {
	const counts = new Map<string, number>();
	let length = 0;
	let shared = 0;
	for (const [text, direction] of [[left, 1], [right, -1]] as const) {
		for (const character of text) {
			if (/\s/u.test(character)) continue;
			length++;
			const count = counts.get(character) ?? 0;
			if (direction === -1 && count > 0) shared++;
			counts.set(character, count + direction);
			if (length % 256 === 0) yield;
		}
	}
	return length === 0 ? 0 : 2 * shared / length;
}
