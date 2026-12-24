import { Position } from '../../../../common/core/position.js';
import { Range } from '../../../../common/core/range.js';
import { TextReplacement } from '../../../../common/core/edits/textEdit.js';
import type { InternalInlineSuggestOptions } from '../../../../common/config/editorOptions.js';
import type { NormalizedInlineCompletion } from './provideInlineCompletions.js';
import { EndOfLinePreference, type ITextModel } from '../../../../common/model.js';
import { inlineCompletionIsVisible } from './inlineCompletionIsVisible.js';
import { computeGhostText } from './computeGhostText.js';
import type { GhostText } from './ghostText.js';
import { TextModelText } from '../../../../common/model/textModelText.js';

export type InlineSuggestion = {
	readonly item: NormalizedInlineCompletion;
	readonly edit: TextReplacement;
} & (
		| { readonly kind: 'ghostText'; readonly ghostText: GhostText; }
		| { readonly kind: 'inlineEdit'; readonly change: TextReplacement; readonly target: Position; readonly otherDocument?: boolean; }
	);

export type InlineCompletionStatus = 'loading' | 'noSuggestion' | InlineSuggestion['kind'];

/** Resolve the edit once. Jumping to a prediction must never move its replacement range. */
export function getInlineSuggestion(model: ITextModel, item: NormalizedInlineCompletion, cursor: Position, options: InternalInlineSuggestOptions): InlineSuggestion | undefined {
	if (item.showRange && !Range.containsPosition(item.showRange, cursor)) return undefined;
	if (item.uri && item.uri.toString() !== model.uri.toString()) {
		if (!options.edits.enabled || (!item.range && !item.jumpToPosition)) return undefined;
		const target = item.jumpToPosition ?? Range.lift(item.range!).getStartPosition();
		const edit = new TextReplacement(item.range ? Range.lift(item.range) : Range.fromPositions(target), item.insertText);
		return { kind: 'inlineEdit', item, edit, change: edit, target, otherDocument: true };
	}
	const range = item.range ? Range.lift(item.range) : Range.fromPositions(cursor);
	if (!range.equalsRange(model.validateRange(range))) return undefined;
	const edit = new TextReplacement(range, item.insertText.replaceAll('\r\n', '\n'));
	const original = model.getValueInRange(range, EndOfLinePreference.LF);
	if (original === edit.text && !item.jumpToPosition) return undefined;
	// Legacy providers can return an explicit replacement at the caret without an edit flag.
	const replacement = item.isInlineEdit === undefined && !range.isEmpty() && cursor.equals(range.getStartPosition())
		&& !computeGhostText(edit, model, options.mode, cursor);
	if (item.isInlineEdit || item.jumpToPosition || item.uri || replacement) {
		if (!options.edits.enabled) return undefined;
		const change = edit.removeCommonPrefixAndSuffix(new TextModelText(model));
		const target = item.jumpToPosition ? model.validatePosition(item.jumpToPosition) : change.range.getStartPosition();
		return { kind: 'inlineEdit', item, edit, change, target };
	}
	if (!range.containsPosition(cursor)) return undefined;
	const filter = item.filterText === undefined ? edit : new TextReplacement(range, item.filterText);
	if (!inlineCompletionIsVisible(filter, range, model, cursor)) return undefined;
	const ghostText = computeGhostText(edit, model, options.mode, cursor);
	if (!ghostText || ghostText.isEmpty()) return undefined;
	return { kind: 'ghostText', item, edit, ghostText };
}

/** Mirror the primary change only where the source between cursor and edit matches. */
export function getSecondaryEdits(model: ITextModel, positions: readonly Position[], primary: TextReplacement): TextReplacement[] {
	if (positions.length < 2) return [];
	const edit = primary.removeCommonPrefixAndSuffix(new TextModelText(model));
	const offset = model.getOffsetAt(positions[0]!);
	const start = model.getOffsetAt(edit.range.getStartPosition()) - offset;
	const end = model.getOffsetAt(edit.range.getEndPosition()) - offset;
	const context = (at: number) => model.getValueInRange(Range.fromPositions(
		model.getPositionAt(at + Math.min(0, start)), model.getPositionAt(at + Math.max(0, end))));
	const expected = context(offset);
	const result: TextReplacement[] = [];
	for (const position of positions.slice(1)) {
		const at = model.getOffsetAt(position);
		if (at + start < 0 || at + end > model.getValueLength() || context(at) !== expected) continue;
		const range = Range.fromPositions(model.getPositionAt(at + start), model.getPositionAt(at + end));
		if (Range.areIntersectingOrTouching(range, primary.range) || result.some(other => Range.areIntersectingOrTouching(range, other.range))) continue;
		result.push(new TextReplacement(range, edit.text));
	}
	return result;
}

export function partialAcceptText(text: string, kind: 'word' | 'line', wordDefinition: RegExp): string {
	if (kind === 'line') {
		const end = text.indexOf('\n');
		return end < 0 ? text : text.slice(0, end + 1);
	}
	const match = new RegExp(wordDefinition.source, wordDefinition.flags.replace('g', '')).exec(text);
	const wordEnd = match ? match.index || match[0].length : text.length;
	const whitespace = /\s+/.exec(text);
	const end = whitespace ? Math.min(wordEnd, whitespace.index + whitespace[0].length) : wordEnd;
	return text.slice(0, end || text.length);
}
