import { getWindow, h } from '../../../../base/browser/dom.js';
import { observeElementSize } from '../../../../base/browser/observer.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { Disposable, toDisposable, type DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ICodeEditor, IViewZone } from '../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../editor/common/core/range.js';
import type { LineDiffRows } from '../../../../editor/common/diff/lineDiff.js';
import { localize } from '../../../../nls.js';
import type { ICommentThreadPresentation } from './commentThreadEditorWidget.js';

export interface IReviewZoneComparison {
	readonly editor: ICodeEditor;
	readonly original: boolean;
	readonly rows: () => LineDiffRows | undefined;
}

export class ReviewZoneWidget implements ICommentThreadPresentation {
	readonly closeLabel = localize('comments.review.close', 'Close inline comments');

	constructor(private readonly editor: ICodeEditor, private readonly comparison?: IReviewZoneComparison) { }

	revealLine(line: number): void {
		this.editor.setPosition({ lineNumber: line, column: 1 });
		this.editor.revealRange(new Range(line, 1, line, 1));
	}

	mount(line: number, panel: HTMLElement, resources: DisposableStore): boolean {
		const root = h(panel.ownerDocument, 'div', { className: 'ash-review-zone' });
		root.append(panel);
		const updateWidth = () => { panel.style.width = `${this.editor.getLayoutInfo().contentWidth}px`; };
		const updateOffset = () => { panel.style.marginLeft = `${this.editor.getScrollLeft()}px`; };
		updateWidth();
		updateOffset();
		resources.add(this.editor.onDidLayoutChange(updateWidth));
		resources.add(this.editor.onDidScrollChange(event => { if (event.scrollLeftChanged) updateOffset(); }));
		resources.add(toDisposable(() => {
			panel.style.removeProperty('width');
			panel.style.removeProperty('margin-left');
		}));

		const zone = resources.add(new ReviewZone(this.editor, this.comparison, line, root, true));
		let pixels = 0;
		// Laying out the zone can resize both diff editors. Do it outside observer delivery.
		const layout = resources.add(new AnimationFrameScheduler(getWindow(panel), () => zone.layout(pixels)));
		resources.add(observeElementSize(panel, ({ height }) => {
			pixels = Math.ceil(height);
			layout.schedule();
		}));
		return true;
	}
}

/** Inline threads and docked cards reserve the same space on both sides of a diff. */
export class ReviewZone extends Disposable {
	private readonly zones: { editor: ICodeEditor; zone: IViewZone; id: string; }[] = [];

	constructor(editor: ICodeEditor, comparison: IReviewZoneComparison | undefined, line: number, node: HTMLElement, accessible = false) {
		super();
		const alignment = this.getAlignment(line, comparison);
		this.add(editor, { afterLineNumber: line, ordinal: alignment?.ordinal, heightInPx: 1, domNode: node, isAccessible: accessible });
		if (alignment && comparison) {
			this.add(comparison.editor, { afterLineNumber: alignment.line, ordinal: alignment.ordinal, heightInPx: 1, domNode: h(node.ownerDocument, 'div') });
		}
	}

	private add(editor: ICodeEditor, zone: IViewZone): void {
		editor.changeViewZones(accessor => {
			const id = accessor.addZone(zone);
			this.zones.push({ editor, zone, id });
			this._register(toDisposable(() => editor.changeViewZones(zones => zones.removeZone(id))));
		});
	}

	layout(height: number): void {
		if (!height) return;
		for (const { editor, zone, id } of this.zones) {
			if (height === zone.heightInPx) continue;
			zone.heightInPx = height;
			editor.changeViewZones(accessor => accessor.layoutZone(id));
		}
	}

	private getAlignment(line: number, comparison?: IReviewZoneComparison): { line: number; ordinal: number; } | undefined {
		if (!comparison) return undefined;
		const rows = comparison.rows();
		if (!rows) return undefined;
		let previousPeerLine = 0;
		for (const [index, row] of rows.alignmentEntries()) {
			const source = comparison.original ? row.originalLineIndex : row.modifiedLineIndex;
			const peer = comparison.original ? row.modifiedLineIndex : row.originalLineIndex;
			if (source !== undefined && source + 1 >= line) {
				// Unchanged runs are represented by their last row in alignmentEntries.
				const offset = source + 1 - line;
				return { line: peer === undefined ? previousPeerLine : peer + 1 - offset, ordinal: index - offset + 0.5 };
			}
			if (peer !== undefined) previousPeerLine = peer + 1;
		}
		return undefined;
	}
}
