import { Range } from '../../../../../common/core/range.js';
import { OffsetRange } from '../../../../../common/core/ranges/offsetRange.js';
import { InjectedTextCursorStops, type IModelDeltaDecoration, type ITextModel } from '../../../../../common/model.js';
import type { GhostText } from '../../model/ghostText.js';
import type { InlineProjection } from '../inlineSuggestionsView.js';

/** Inject the first row into the editor's normal wrapping, hit testing and cursor mapping.
 * After a line break the remaining source suffix belongs on the final preview row. */
export function renderGhostText(model: ITextModel, ghost: GhostText, highlight: boolean, className = 'stanza-editor-inline-completion'): InlineProjection {
	const line = ghost.lineNumber;
	const source = model.getLineContent(line);
	const decorations: IModelDeltaDecoration[] = [];
	const rows = [''];
	let offset = 0;
	const segments: { column: number; start: number; text: string; preview: boolean; replaceLength: number; }[] = [];
	for (const part of ghost.parts) {
		rows[rows.length - 1] += source.slice(offset, part.column - 1);
		offset = part.column - 1;
		const [first, ...rest] = part.lines;
		if (rows.length === 1) {
			if (first?.line || rest.length && offset < source.length) {
				segments.push({
					column: part.column, start: rows[0]!.length, text: first?.line ?? '', preview: part.preview,
					replaceLength: rest.length ? source.length - offset : 0,
				});
			}
		}
		rows[rows.length - 1] += first?.line ?? '';
		rows.push(...rest.map(l => l.line));
	}
	rows[rows.length - 1] += source.slice(offset);
	const tokens = highlight ? model.tokenization.tokenizeLinesAt(line, rows) : null;
	for (const segment of segments) {
		decorations.push({
			range: new Range(line, segment.column, line, segment.column),
			options: {
				description: 'ghost-text',
				showIfCollapsed: true,
				after: {
					content: segment.text || '\u200b',
					replaceLength: segment.replaceLength,
					cursorStops: InjectedTextCursorStops.Left,
					inlineClassName: className + (segment.preview ? ' ghost-text-preview' : ''),
					tokens: !segment.text ? null : tokens?.[0]?.getTokensInRange(new OffsetRange(segment.start, segment.start + segment.text.length)) ?? null,
				},
			},
		});
	}
	return {
		decorations,
		zone: rows.length > 1 ? {
			after: line, lines: rows.slice(1), className,
			tokens: tokens?.slice(1), suffixLength: source.length - offset,
		} : undefined,
	};
}
