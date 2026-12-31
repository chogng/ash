import { addDisposableListener, fragment as createFragment, getWindow, h, reset, scheduleAtNextAnimationFrame } from '../../../../../base/browser/dom.js';
import { FastDomNode } from '../../../../../base/browser/fastDomNode.js';
import { StandardWheelEvent } from '../../../../../base/browser/mouseEvent.js';
import { createScrollbarAxisMetrics } from '../../../../../base/browser/ui/scrollbar/scrollbarState.js';
import { Disposable, type IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { type IDimension } from '../../../../common/core/2d/dimension.js';
import { LineDiffRows } from '../../../../common/diff/lineDiff.js';
import { EditorOption } from '../../../../common/config/editorOptions.js';
import type { CodeEditorWidget } from '../../codeEditor/codeEditorWidget.js';

export class OverviewRulerFeature extends Disposable {
	private static readonly ONE_OVERVIEW_WIDTH = 15;
	public static readonly ENTIRE_DIFF_OVERVIEW_WIDTH = OverviewRulerFeature.ONE_OVERVIEW_WIDTH * 2;
	private enabled = true;
	private rows: LineDiffRows = LineDiffRows.empty;
	private originalVersion = 0;
	private modifiedVersion = 0;
	public get width(): number {
		return this.enabled ? OverviewRulerFeature.ENTIRE_DIFF_OVERVIEW_WIDTH : 0;
	}

	private readonly domNode: HTMLDivElement;
	private readonly root: FastDomNode<HTMLDivElement>;
	private readonly originalLane: HTMLDivElement;
	private readonly modifiedLane: HTMLDivElement;
	private readonly viewportNode: FastDomNode<HTMLDivElement>;
	private readonly pendingRender = this._register(new MutableDisposable<IDisposable>());
	private dirty = true;
	private viewportWidth = 0;
	private viewportHeight = 0;

	constructor(private readonly rootElement: HTMLElement, private readonly original: CodeEditorWidget, private readonly modified: CodeEditorWidget) {
		super();
		const ownerDocument = rootElement.ownerDocument;
		this.domNode = h(ownerDocument, 'div');
		this.root = new FastDomNode(this.domNode);
		this.originalLane = h(ownerDocument, 'div');
		this.modifiedLane = h(ownerDocument, 'div');
		const viewport = h(ownerDocument, 'div');
		this.viewportNode = new FastDomNode(viewport);

		this.root.setClassName('stanza-diff-overview');
		this.domNode.setAttribute('aria-hidden', 'true');
		this.originalLane.className = 'stanza-diff-overview-lane original';
		this.modifiedLane.className = 'stanza-diff-overview-lane modified';
		this.viewportNode.setClassName('stanza-diff-overview-viewport');
		this.domNode.append(this.originalLane, this.modifiedLane, viewport);
		this.rootElement.classList.add('has-diff-overview');
		this.rootElement.append(this.domNode);
		// Each side can emit multiple geometry events while diff zones are aligned.
		// The widget flushes once at the end of layout. Independent editor changes
		// still update the ruler on the next frame.
		const scheduleRender = () => {
			if (!this.enabled || this.pendingRender.value) return;
			this.pendingRender.value = scheduleAtNextAnimationFrame(getWindow(this.domNode), () => {
				this.renderRows();
				this.updateViewport(this.modified.getContentHeight(), this.modified.getScrollTop());
			});
		};
		this._register(modified.onDidScrollChange(event => {
			if (event.scrollTopChanged) scheduleRender();
		}));
		const invalidate = () => {
			this.dirty = true;
			scheduleRender();
		};
		for (const editor of [original, modified]) {
			this._register(editor.onDidLayoutChange(invalidate));
			this._register(editor.onDidChangeViewZones(invalidate));
			this._register(editor.onDidContentSizeChange(invalidate));
		}
		this._register(addDisposableListener(this.domNode, 'pointerdown', event => this.modified.delegateVerticalScrollbarPointerDown(event)));
		this._register(addDisposableListener(this.domNode, 'wheel', event => {
			if (this.modified.getOption(EditorOption.scrollbar).handleMouseWheel) this.modified.delegateScrollFromMouseWheelEvent(new StandardWheelEvent(event));
		}, { passive: false }));

		this._register(toDisposable(() => {
			this.rootElement.classList.remove('has-diff-overview');
			this.domNode.remove();
		}));
	}

	public setRows(rows: LineDiffRows): void {
		this.rows = rows;
		this.originalVersion = this.original.getModel()!.getVersionId();
		this.modifiedVersion = this.modified.getModel()!.getVersionId();
		this.dirty = true;
	}

	private renderRows(): void {
		this.pendingRender.clear();
		if (!this.dirty || !this.enabled || !this.viewportHeight) return;
		this.dirty = false;
		// Text layout changes before the new diff arrives; old rows belong to the old versions.
		const rows = this.originalVersion === this.original.getModel()!.getVersionId()
			&& this.modifiedVersion === this.modified.getModel()!.getVersionId() ? this.rows : LineDiffRows.empty;
		reset(this.originalLane, createMarkers(this.domNode.ownerDocument, rows, 'original', this.original, this.viewportHeight));
		reset(this.modifiedLane, createMarkers(this.domNode.ownerDocument, rows, 'modified', this.modified, this.viewportHeight));
	}

	public setEnabled(enabled: boolean): void {
		if (this.enabled === enabled) return;
		this.enabled = enabled;
		this.dirty = true;
		if (!enabled) {
			this.pendingRender.clear();
			reset(this.originalLane);
			reset(this.modifiedLane);
		}
		this.domNode.hidden = !enabled;
		this.rootElement.classList.toggle('has-diff-overview', enabled);
	}

	public layout(size: IDimension): void {
		if (this.viewportHeight !== size.height) this.dirty = true;
		this.viewportWidth = size.width;
		this.viewportHeight = size.height;
		this.renderRows();
	}

	public updateViewport(contentHeight: number, scrollTop: number): void {
		this.root.setLeft(Math.max(0, this.viewportWidth - this.width));
		this.root.setHeight(this.viewportHeight);
		const metrics = createScrollbarAxisMetrics(this.viewportHeight, contentHeight, scrollTop, this.viewportHeight, 2);
		this.viewportNode.setHeight(metrics.thumbSize);
		this.viewportNode.setTransform(`translate3d(0, ${metrics.thumbPosition}px, 0)`);
	}
}

function createMarkers(ownerDocument: Document, rows: LineDiffRows, side: 'original' | 'modified', editor: CodeEditorWidget, viewportHeight: number): DocumentFragment {
	const fragment = createFragment(ownerDocument);
	const height = editor.getContentHeight();
	if (!rows.length || height <= 0) return fragment;
	// Match the marker's CSS minimum. Overlapping spans in a lane cover the
	// same pixels, even when thousands of hunks map to a few screen rows.
	const minimum = 2 * height / viewportHeight;
	let top = -1;
	let bottom = -1;
	const flush = () => {
		if (top < 0) return;
		const marker = h(ownerDocument, 'span');
		marker.className = `stanza-diff-overview-marker ${side === 'original' ? 'removed' : 'inserted'}`;
		marker.style.top = `${top / height * 100}%`;
		marker.style.height = `${(bottom - top) / height * 100}%`;
		fragment.append(marker);
	};
	const addRange = (first: number, last: number) => {
		const start = editor.getTopForLineNumber(first);
		const end = editor.getBottomForLineNumber(last);
		if (top >= 0 && start <= Math.max(bottom, top + minimum)) {
			bottom = Math.max(bottom, end, start + minimum);
		} else {
			flush();
			top = start;
			bottom = end;
		}
	};
	let previousRow = -2;
	let first = 0;
	let last = 0;
	for (const [index, row] of rows.changedEntries()) {
		const line = side === 'original' ? row.originalLineIndex : row.modifiedLineIndex;
		if (line === undefined) continue;
		if (previousRow + 1 !== index) {
			if (first) addRange(first, last);
			first = line + 1;
		}
		last = line + 1;
		previousRow = index;
	}
	if (first) addRange(first, last);
	flush();
	return fragment;
}
