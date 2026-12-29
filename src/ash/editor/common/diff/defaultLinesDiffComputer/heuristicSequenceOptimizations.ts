import { RangeMapping } from '../rangeMapping.js';
import type { Span } from './algorithms/diffAlgorithm.js';

/** Rotate identical edge lines to keep an insertion or deletion out of an indented block's body. */
export function* alignLineChangeBoundaries(original: readonly string[], modified: readonly string[], spans: Span[]): Generator<void> {
	let work = 0;
	for (let index = 0; index < spans.length; index++) {
		if (++work % 256 === 0) {
			yield;
		}
		const span = spans[index]!;
		if (span[0] !== span[1] && span[2] !== span[3]) {
			continue;
		}
		const isInsertion = span[0] === span[1];
		const contextSide = isInsertion ? 0 : 2;
		const editedSide = isInsertion ? 2 : 0;
		const context = isInsertion ? original : modified;
		const edited = isInsertion ? modified : original;
		const contextPosition = span[contextSide];
		const start = span[editedSide];
		const end = span[editedSide + 1]!;
		const previous = spans[index - 1];
		const next = spans[index + 1];
		// Retain an unchanged line between hunks; a boundary adjustment must not
		// consume context belonging to an adjacent replacement or another block.
		const minimumContext = (previous?.[contextSide + 1] ?? -1) + 1;
		const minimumEdited = (previous?.[editedSide + 1] ?? -1) + 1;
		const maximumContext = (next?.[contextSide] ?? context.length + 1) - 1;
		const maximumEdited = (next?.[editedSide] ?? edited.length + 1) - 1;
		let bestPosition = contextPosition;
		let bestStart = start;
		const initialCost = lineIndentation(edited[start]!) + lineIndentation(edited[end - 1]!);
		if (initialCost === 0) {
			continue;
		}
		let bestCost = initialCost;
		for (const direction of [-1, 1]) {
			let position = contextPosition;
			let from = start;
			let to = end;
			while (position + direction >= minimumContext && position + direction <= maximumContext
				&& from + direction >= minimumEdited && to + direction <= maximumEdited) {
				const edgeOffset = direction < 0 ? -1 : 0;
				const line = edited[from + edgeOffset]!;
				// Exact equality on both documents keeps ignored whitespace from
				// turning a visual adjustment into a different text edit.
				if (line !== edited[to + edgeOffset] || line !== context[position + edgeOffset]) {
					break;
				}
				position += direction;
				from += direction;
				to += direction;
				const cost = lineIndentation(edited[from]!) + lineIndentation(edited[to - 1]!);
				// Prefer shallower block edges, then the earlier equivalent range
				// so a leading blank separator stays with the inserted block.
				if (cost < bestCost || cost === bestCost && from < bestStart) {
					bestPosition = position;
					bestStart = from;
					bestCost = cost;
				}
				if (++work % 256 === 0) {
					yield;
				}
			}
		}
		// Blank-only edits and equally indented repeated lines need no adjustment.
		if (bestCost < initialCost) {
			const bestEnd = bestStart + end - start;
			spans[index] = isInsertion ? [bestPosition, bestPosition, bestStart, bestEnd] : [bestStart, bestEnd, bestPosition, bestPosition];
		}
	}
}

function lineIndentation(line: string): number {
	const indentation = line.search(/\S/u);
	return indentation < 0 ? 0 : indentation;
}

export function coalesceCharacterChanges(original: string, modified: string, changes: RangeMapping[], matchingWords: number, languageId: string | undefined): RangeMapping[] {
	if (changes.length <= 1) return changes;
	const originalNameHyphens = nameHyphens(original, languageId);
	const modifiedNameHyphens = nameHyphens(modified, languageId);
	const result: RangeMapping[] = [];
	for (const change of changes) {
		const previous = result.at(-1);
		if (previous) {
			const gap = original.slice(previous.originalRange.endColumn - 1, change.originalRange.startColumn - 1);
			const isNameHyphen = /^-+$/u.test(gap)
				&& originalNameHyphens.has(previous.originalRange.endColumn - 1)
				&& modifiedNameHyphens.has(previous.modifiedRange.endColumn - 1);
			const beforeLength = Math.max(previous.originalRange.endColumn - previous.originalRange.startColumn, previous.modifiedRange.endColumn - previous.modifiedRange.startColumn);
			const afterLength = Math.max(change.originalRange.endColumn - change.originalRange.startColumn, change.modifiedRange.endColumn - change.modifiedRange.startColumn);
			// Internal name hyphens join neighboring edits, including single-letter names.
			// A rewrite may span incidental punctuation, but subtraction still separates expressions.
			if (isNameHyphen || matchingWords === 0 && !gap.includes('-')
				|| gap.length <= 4 && /^[\s,.]*$/u.test(gap) && Math.min(beforeLength, afterLength) > gap.length) {
				result[result.length - 1] = new RangeMapping(previous.originalRange.plusRange(change.originalRange), previous.modifiedRange.plusRange(change.modifiedRange));
				continue;
			}
		}
		result.push(change);
	}
	return result;
}

/** Only stylesheet identifiers unambiguously allow bare hyphens; a-b is subtraction in code. */
function nameHyphens(text: string, languageId: string | undefined): ReadonlySet<number> {
	const result = new Set<number>();
	if (languageId !== 'css' && languageId !== 'scss' && languageId !== 'less') {
		return result;
	}
	for (const name of text.matchAll(/(?<![-\p{ID_Continue}])(?:--|-?[_\p{ID_Start}])[-_\p{ID_Continue}]*/gu)) {
		for (const hyphens of name[0].matchAll(/(?<=[_\p{ID_Continue}])-+(?=[_\p{ID_Continue}])/gu)) {
			result.add(name.index + hyphens.index);
		}
	}
	return result;
}
