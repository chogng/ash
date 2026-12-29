import { linesEqual } from '../utils.js';
import type { Match, SearchBounds, Span } from './diffAlgorithm.js';

export function* matchingItems(original: readonly string[], modified: readonly string[]): Generator<void, Match[]> {
	const matches: Match[] = [];
	yield* scanMatches(original, modified, { matches });
	return matches;
}

interface Search {
	readonly matches?: Match[];
	readonly changes?: Span[];
	readonly bounds?: SearchBounds;
	readonly trim?: boolean;
}

// Jump only when the current diagonal is exactly the known pairing.
// A different diagonal can still win a tie, including inside a repeated run.
function equalLength(bounds: SearchBounds, x: number, y: number, reverse: boolean, limit: number): number {
	const runs = bounds.equalRuns;
	let lo = 0, hi = runs.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (runs[mid]![1] <= x) lo = mid + 1;
		else hi = mid;
	}
	const run = runs[lo];
	if (!run || x < run[0] || y - x !== run[2] - run[0]) return 1;
	return Math.min(limit, reverse ? x - run[0] + 1 : run[1] - x);
}

// Left partitions are processed first. Adjacent deletions and insertions
// describe one replacement, even if a partition split the edit in two.
function appendChange(output: Span[] | undefined, a: number, b: number, c: number, d: number): void {
	if (!output || a === b && c === d) return;
	const last = output.at(-1);
	if (last && last[1] === a && last[3] === c) output[output.length - 1] = [last[0], b, last[2], d];
	else output.push([a, b, c, d]);
}

/** Lines need only the unmatched spans. Token and move analysis request explicit pairs. */
export function* scanMatches(original: readonly string[], modified: readonly string[], search: Search = {}): Generator<void, number> {
	const { matches, changes, bounds, trim = false } = search;
	const maxEdits = bounds?.maxEdits ?? Infinity;
	const pending: Span[] = [[0, original.length, 0, modified.length]];
	let count = 0;
	let work = 0;
	while (pending.length) {
		let [leftStart, leftEnd, rightStart, rightEnd] = pending.pop()!;
		while (leftStart < leftEnd && rightStart < rightEnd && linesEqual(original[leftStart]!, modified[rightStart]!, trim)) {
			matches?.push([leftStart, rightStart]);
			const length = bounds && !matches && !(leftStart & 31)
				? equalLength(bounds, leftStart, rightStart, false, Math.min(leftEnd - leftStart, rightEnd - rightStart)) : 1;
			leftStart += length;
			rightStart += length;
			count += length;
			if (++work % 2048 === 0) {
				yield;
			}
		}
		while (leftStart < leftEnd && rightStart < rightEnd && linesEqual(original[leftEnd - 1]!, modified[rightEnd - 1]!, trim)) {
			matches?.push([leftEnd - 1, rightEnd - 1]);
			const length = bounds && !matches && !(leftEnd & 31)
				? equalLength(bounds, leftEnd - 1, rightEnd - 1, true, Math.min(leftEnd - leftStart, rightEnd - rightStart)) : 1;
			leftEnd -= length;
			rightEnd -= length;
			count += length;
			if (++work % 2048 === 0) {
				yield;
			}
		}
		if (leftStart === leftEnd || rightStart === rightEnd) {
			appendChange(changes, leftStart, leftEnd, rightStart, rightEnd);
			continue;
		}
		if (leftEnd - leftStart === 1 || rightEnd - rightStart === 1) {
			let found = false;
			for (let left = leftStart; left < leftEnd; left++) {
				for (let right = rightStart; right < rightEnd; right++) {
					if (linesEqual(original[left]!, modified[right]!, trim)) {
						found = true;
						appendChange(changes, leftStart, left, rightStart, right);
						appendChange(changes, left + 1, leftEnd, right + 1, rightEnd);
						matches?.push([left, right]);
						count++;
						left = leftEnd;
						break;
					}
					if (++work % 2048 === 0) {
						yield;
					}
				}
			}
			if (!found) appendChange(changes, leftStart, leftEnd, rightStart, rightEnd);
			continue;
		}
		// Disjoint inputs would cost their combined length. A cheaper known
		// script rules this out without building a set of all document lines.
		if (leftEnd - leftStart + rightEnd - rightStart <= maxEdits) {
			const values = new Set<string>();
			for (let index = leftStart; index < leftEnd; index++) {
				values.add(trim ? original[index]!.trim() : original[index]!);
				if (++work % 2048 === 0) {
					yield;
				}
			}
			let hasMatch = false;
			for (let index = rightStart; index < rightEnd; index++) {
				if (values.has(trim ? modified[index]!.trim() : modified[index]!)) {
					hasMatch = true;
					break;
				}
				if (++work % 2048 === 0) {
					yield;
				}
			}
			if (!hasMatch) {
				appendChange(changes, leftStart, leftEnd, rightStart, rightEnd);
				continue;
			}
		}
		const [left, right] = yield* partition(original, modified, [leftStart, leftEnd, rightStart, rightEnd], bounds, trim);
		pending.push([left, leftEnd, right, rightEnd], [leftStart, left, rightStart, right]);
	}
	matches?.sort((left, right) => left[0] - right[0]);
	return count;
}

function* partition(original: readonly string[], modified: readonly string[], span: Span, bounds: SearchBounds | undefined, trim: boolean): Generator<void, Match> {
	const [leftStart, leftEnd, rightStart, rightEnd] = span;
	const leftLength = leftEnd - leftStart;
	const rightLength = rightEnd - rightStart;
	const distance = Math.ceil(Math.min(bounds?.maxEdits ?? Infinity, leftLength + rightLength) / 2);
	const offset = distance + 1;
	const forward = new Int32Array(2 * distance + 3).fill(-1);
	const backward = new Int32Array(forward.length).fill(-1);
	forward[offset + 1] = 0;
	backward[offset + 1] = 0;
	const delta = leftLength - rightLength;
	const odd = delta % 2 !== 0;
	let work = 0;
	for (let edits = 0; edits <= distance; edits++) {
		for (const reverse of [false, true]) {
			const frontier = reverse ? backward : forward;
			for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
				const index = offset + diagonal;
				let left = diagonal === -edits || (diagonal !== edits && frontier[index - 1]! < frontier[index + 1]!)
					? frontier[index + 1]!
					: frontier[index - 1]! + 1;
				let right = left - diagonal;
				while (left < leftLength && right < rightLength && linesEqual(original[reverse ? leftEnd - left - 1 : leftStart + left]!, modified[reverse ? rightEnd - right - 1 : rightStart + right]!, trim)) {
					const length = bounds && !(left & 31)
						? equalLength(bounds, reverse ? leftEnd - left - 1 : leftStart + left, reverse ? rightEnd - right - 1 : rightStart + right,
							reverse, Math.min(leftLength - left, rightLength - right))
						: 1;
					left += length;
					right += length;
					if (++work % 2048 === 0) {
						yield;
					}
				}
				frontier[index] = left;
				const otherDiagonal = delta - diagonal;
				const otherDistance = reverse ? edits : edits - 1;
				if (reverse !== odd && Math.abs(otherDiagonal) <= otherDistance) {
					const other = (reverse ? forward : backward)[offset + otherDiagonal]!;
					if (other >= 0 && left + other >= leftLength) {
						return reverse ? [leftStart + other, rightStart + other - otherDiagonal] : [leftStart + left, rightStart + right];
					}
				}
				if (++work % 2048 === 0) {
					yield;
				}
			}
		}
	}
	throw new Error('Diff partition did not intersect');
}
