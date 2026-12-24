import type { ICodeEditor } from '../../../../../../../browser/editorBrowser.js';
import type { View } from '../../../../../../../browser/view.js';
import { Size2D } from '../../../../../../../common/core/2d/size.js';
import { LineRange } from '../../../../../../../common/core/ranges/lineRange.js';
import { splitIntoContinuousLineRanges, WidgetPlacementContext } from './longDistnaceWidgetPlacement.js';

const constants = { previewEditorMargin: 2, widgetPadding: 2, widgetBorder: 1, lowerBarHeight: 20, minWidgetWidth: 250 };

/** Find contiguous empty space beside visible lines. Never scan from the viewport to a distant target. */
export function placeLongDistanceHint(editor: ICodeEditor, view: View, targetTop: number, previewRows: number, desiredWidth: number): { top: number; left: number; width: number; height: number; } {
	const { lineHeight, viewportSize, scrollPosition } = view.viewportLayout;
	const info = editor.getLayoutInfo();
	const right = Math.min(viewportSize.width, info.contentLeft + info.contentWidth) - 8;
	const width = Math.max(0, right - info.contentLeft);
	const height = Math.max(0, viewportSize.height - 8);
	const previewHeight = Math.min(Math.ceil(height * 0.45), previewRows * lineHeight);
	const model = view.textModel;
	const above = targetTop < 0;
	const ranges = editor.getVisibleRanges();
	const getTop = (line: number) => editor.getTopForLineNumber(line, true) - scrollPosition.top;
	for (const range of above ? ranges : [...ranges].reverse()) {
		const start = range.startLineNumber;
		const end = range.endLineNumber;
		if (end - start > 2 * Math.ceil(viewportSize.height / lineHeight) + 2) continue;
		const sizes: Size2D[] = [];
		for (let line = start; line <= end; line++) {
			const lineWidth = view.measureTextWidth(model.getLineContent(line));
			const h = editor.getBottomForLineNumber(line, true) - scrollPosition.top - getTop(line);
			sizes.push(new Size2D(Math.max(0, lineWidth - scrollPosition.left), Math.max(lineHeight, h)));
		}
		const groups = splitIntoContinuousLineRanges(new LineRange(start, end + 1), sizes, getTop(start), getTop);
		for (const group of above ? groups : groups.reverse()) {
			const anchor = above ? group.lineRange.startLineNumber : group.lineRange.endLineNumberExclusive - 1;
			const context = new WidgetPlacementContext(group, width, line => line === anchor ? 40 : 20);
			const outline = context.tryFindWidgetOutline(anchor, previewHeight, right, constants);
			if (!outline) continue;
			const { horizontalWidgetRange: x, verticalWidgetRange: y } = outline;
			if (y.start < 0 || y.endExclusive > viewportSize.height) continue;
			const w = Math.min(425, x.length, Math.max(desiredWidth, constants.minWidgetWidth));
			return { left: right - w, width: w, top: y.start, height: y.length };
		}
	}
	const w = Math.min(width, 375, Math.max(constants.minWidgetWidth, desiredWidth));
	const h = Math.min(height, previewHeight + 30);
	return { top: above ? 4 : Math.max(4, height - h + 4), left: Math.max(0, right - w), width: w, height: h };
}
