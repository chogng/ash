import { stringDiff } from '../../../../../../base/common/diff/diff.js';
import type { ICodeEditor } from '../../../../../browser/editorBrowser.js';
import type { View } from '../../../../../browser/view.js';
import { EditorOption } from '../../../../../common/config/editorOptions.js';
import { Range } from '../../../../../common/core/range.js';
import { Position } from '../../../../../common/core/position.js';
import { InjectedTextCursorStops, type IModelDeltaDecoration, type ITextModel } from '../../../../../common/model.js';
import type { InlineSuggestion } from '../../model/inlineCompletionsModel.js';
import type { InlineProjection } from '../inlineSuggestionsView.js';
import { distributeFlexBoxLayout } from './utils/flexBoxLayout.js';
import { GhostText, GhostTextPart } from '../../model/ghostText.js';
import { renderGhostText } from '../ghostText/ghostTextView.js';

export function renderInlineEdit(editor: ICodeEditor, view: View, model: ITextModel, suggestion: Extract<InlineSuggestion, { kind: 'inlineEdit'; }>, collapsed: boolean): InlineProjection {
	const { change: { range, text }, target } = suggestion;
	const options = editor.getOption(EditorOption.inlineSuggest);
	const decorations: IModelDeltaDecoration[] = [{
		range: Range.fromPositions(target),
		options: { description: 'inline-edit-gutter', linesDecorationsClassName: 'inline-edit-gutter', showIfCollapsed: true },
	}];
	if (collapsed || suggestion.item.jumpToPosition) return { kind: collapsed ? 'collapsed' : 'jumpTo', decorations };
	const first = range.startLineNumber;
	const last = range.endLineNumber;
	const original = model.getValueInRange(range);
	const shifting = options.edits.allowCodeShifting;
	const cursor = editor.getPosition();
	const beforeCursor = cursor?.lineNumber === first && cursor.column > range.startColumn;
	const singleLine = first === last && !text.includes('\n');
	const insertion = range.isEmpty();
	if (insertion && !singleLine && shifting === 'always') {
		const ghost = new GhostText(first, [new GhostTextPart(range.startColumn, text, false)]);
		const projection = renderGhostText(model, ghost, options.syntaxHighlightingEnabled, 'inline-edit-inserted');
		return { ...projection, kind: 'insertionMultiLine', decorations: decorations.concat(projection.decorations) };
	}

	const inlineInsertion = insertion && !beforeCursor && shifting !== 'never';
	const word = !insertion && text && text.length < 100 && original.length < 100
		&& !text.includes('\t') && !original.includes('\t');
	const inject = singleLine && (inlineInsertion || word && shifting !== 'never' && !beforeCursor);
	if (!insertion) {
		const start = model.getOffsetAt(range.getStartPosition());
		// Bound character diff work for generated files and large pastes.
		const changes = !inject && text && original.length + text.length <= 5000
			? stringDiff(original, text, true) : [{ originalStart: 0, originalLength: original.length }];
		for (const change of changes) {
			if (!change.originalLength) continue;
			const offset = start + change.originalStart;
			decorations.push({
				range: Range.fromPositions(model.getPositionAt(offset), model.getPositionAt(offset + change.originalLength)),
				options: { description: 'inline-edit-original', inlineClassName: 'inline-edit-removed', className: 'inline-edit-original' },
			});
		}
	}
	if (!text) return { kind: 'deletion', decorations };
	if (inject) {
		decorations.push({
			range: Range.fromPositions(range.getEndPosition()),
			options: {
				description: 'inline-edit-inserted', showIfCollapsed: true,
				after: { content: text, inlineClassName: 'inline-edit-inserted', cursorStops: InjectedTextCursorStops.Left },
			},
		});
		return { kind: insertion ? 'insertionInline' : 'wordReplacements', decorations };
	}

	const prefix = model.getLineContent(first).slice(0, range.startColumn - 1);
	const suffix = model.getLineContent(last).slice(range.endColumn - 1);
	const lines = (prefix + text + suffix).split('\n');
	const tokens = options.syntaxHighlightingEnabled ? model.tokenization.tokenizeLinesAt(first, lines) : null;
	const { contentWidth } = editor.getLayoutInfo();
	const previewWidth = Math.ceil(lines.reduce((max, line) => Math.max(max, view.measureTextWidth(line)), 0)) + 16;
	let originalWidth = 0;
	for (let line = first; line <= last && originalWidth < contentWidth; line++) {
		originalWidth = Math.max(originalWidth, view.measureTextWidth(model.getLineContent(line)));
	}
	const side = !singleLine && options.edits.renderSideBySide === 'auto' && distributeFlexBoxLayout(contentWidth, {
		original: { min: Math.ceil(originalWidth), max: Math.ceil(originalWidth) },
		gap: { min: 24, max: 24 },
		preview: { min: previewWidth, max: previewWidth },
	});
	if (side || shifting !== 'always') {
		const left = side ? side.original + side.gap : undefined;
		return {
			kind: side ? 'sideBySide' : 'lineReplacement', decorations,
			overlay: { lines, tokens, position: new Position(first, 1), left, width: Math.min(contentWidth, previewWidth) },
		};
	}
	return { kind: 'lineReplacement', decorations, zone: { after: last, lines, tokens, className: 'inline-edit-inserted', suffixLength: 0 } };
}
