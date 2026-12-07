import { Selection } from '../../../common/core/selection.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { WordPartOperations } from '../../../common/cursor/cursorWordOperations.js';
import { type TextModel } from '../../../common/model/textModel.js';

/** Returns the next word-level selection without requesting syntax ranges. */
export function expandSmartSelectionToWord(model: TextModel, selection: Selection, selectSubwords: boolean): Selection | undefined {
	if (selection.startLineNumber !== selection.endLineNumber || (!selectSubwords && !selection.isEmpty())) {
		return undefined;
	}
	const position = selection.getStartPosition();
	const word = model.getWordAtPosition(position);
	if (!word || selection.endColumn > word.endColumn) {
		return undefined;
	}
	const wordRange = new Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
	if (wordRange.equalsRange(selection)) {
		return undefined;
	}
	const part = selectSubwords ? WordPartOperations.getWordPartRange(word, position) : undefined;
	const containingPart = part?.containsRange(selection) ? part : undefined;
	if (!selection.isEmpty() && !containingPart) {
		return undefined;
	}
	const next = containingPart && !containingPart.equalsRange(selection) ? containingPart : wordRange;
	return Selection.fromRange(next, selection.getDirection());
}

/** Expands one selection through word, parser, enclosing-pair, line, and document scopes. */
export function expandSmartSelection(model: TextModel, selection: Selection, syntaxRanges: readonly Range[] = [], selectSubwords = true): Selection {
	return expandSmartSelectionToWord(model, selection, selectSubwords)
		?? Selection.fromRange(expandRange(model, selection, syntaxRanges), selection.getDirection());
}

function expandRange(model: TextModel, range: Range, syntaxRanges: readonly Range[]): Range {
	const structural = smallestStrictlyContainingRange(model, range, syntaxRanges);
	if (structural) return structural;
	const enclosing = findEnclosingPair(model, range);
	if (enclosing) return enclosing;
	const lineStart = new Position(range.startLineNumber, 1);
	const lineEnd = new Position(range.endLineNumber, model.getLineContent(range.endLineNumber).length + 1);
	const lineRange = Range.fromPositions(lineStart, lineEnd);
	if (!lineRange.equalsRange(range)) return lineRange;
	return model.getFullModelRange();
}

function smallestStrictlyContainingRange(model: TextModel, current: Range, ranges: readonly Range[]): Range | undefined {
	let best: Range | undefined;
	let bestLength = Number.POSITIVE_INFINITY;
	for (const candidate of ranges) {
		if (candidate.equalsRange(current) || !candidate.containsRange(current)) continue;
		const length = model.offsetAt(candidate.getEndPosition()) - model.offsetAt(candidate.getStartPosition());
		if (length < bestLength) {
			best = candidate;
			bestLength = length;
		}
	}
	return best;
}

const closingDelimiters = new Map([['(', ')'], ['[', ']'], ['{', '}'], ['"', '"'], ["'", "'"]]);

function findEnclosingPair(model: TextModel, range: Range): Range | undefined {
	const startOffset = model.offsetAt(range.getStartPosition());
	const endOffset = model.offsetAt(range.getEndPosition());
	const selectionLength = endOffset - startOffset;
	const openingOffsets = new Map<string, number[]>();
	let bestStart = 0;
	let bestLength = Number.POSITIVE_INFINITY;
	for (const match of model.getText().matchAll(/[()[\]{}"']/g)) {
		const delimiter = match[0];
		const offset = match.index;
		const closeEnd = offset + 1;
		// A pair starting after the selection cannot enclose it. Once a pair is
		// found, a later closing delimiter must still be able to shorten it.
		if ((offset > startOffset && openingOffsets.size === 0) || closeEnd - startOffset >= bestLength) {
			break;
		}
		const closing = closingDelimiters.get(delimiter);
		const openings = openingOffsets.get(closing ?? delimiter);
		if (closing !== undefined && (delimiter !== closing || !openings)) {
			if (openings) {
				openings.push(offset);
			} else {
				openingOffsets.set(closing, [offset]);
			}
			continue;
		}
		if (!openings) {
			continue;
		}
		const openOffset = openings.pop()!;
		if (openings.length === 0) {
			openingOffsets.delete(delimiter);
		}
		const length = closeEnd - openOffset;
		if (openOffset <= startOffset && closeEnd > startOffset && closeEnd >= endOffset && length > selectionLength && length < bestLength) {
			bestStart = openOffset;
			bestLength = length;
		}
	}
	return Number.isFinite(bestLength)
		? Range.fromPositions(model.positionAt(bestStart), model.positionAt(bestStart + bestLength))
		: undefined;
}
