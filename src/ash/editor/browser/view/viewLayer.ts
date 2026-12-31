import '../viewParts/viewLines/viewLines.css';
import { h } from '../../../base/browser/dom.js';
import { FastDomNode } from '../../../base/browser/fastDomNode.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import { type EditorVisualLine, type EditorVisualLineProjection } from '../../common/viewModel/modelLineProjection.js';
import { type ViewportData } from '../../common/viewLayout/viewLinesViewportData.js';
import { type RestrictedRenderingContext } from './renderingContext.js';
import { type EditorLineRange } from '../../common/viewModel.js';

export interface ViewLayerLineRenderer<TLine> {
	createLines(lines: readonly EditorVisualLine[]): readonly TLine[];
	getDomNode(line: TLine): HTMLElement;
	isDirty(line: TLine): boolean;
	renderLine(line: TLine, visualLine: EditorVisualLine): void;
	layoutLine(line: TLine, lineHeight: number): void;
}

export interface ViewLayerOptions<TLine> {
	readonly host: HTMLElement;
	readonly readVisualProjection: () => EditorVisualLineProjection;
	readonly readProjectionRevision: () => number;
	readonly readContentRevision: () => number;
	readonly lineRenderer: ViewLayerLineRenderer<TLine>;
}

/**
 * Reconciles the virtualized visual-line window and owns only its layer DOM.
 *
 * Content-specific rendering belongs to the ViewLines part; overlays consume
 * the stable line objects exposed by this layer.
 */
export class ViewLayer<TLine> extends Disposable {
	readonly domNode: HTMLDivElement;
	private readonly root: FastDomNode<HTMLDivElement>;
	private readonly readVisualProjection: () => EditorVisualLineProjection;
	private readonly readProjectionRevision: () => number;
	private readonly readContentRevision: () => number;
	private readonly lineRenderer: ViewLayerLineRenderer<TLine>;
	private lines = new Map<number, TLine>();
	private renderedRange: EditorLineRange = { startLineIndex: 0, endLineIndexExclusive: 0 };
	private mappedModelVersion = -1;
	private renderedLineHeight = -1;
	private renderedHeights?: readonly number[];
	private renderedProjectionRevision = -1;
	private renderedContentRevision = -1;
	private renderedVerticalOffsets: readonly number[] | undefined;

	constructor(options: ViewLayerOptions<TLine>) {
		super();
		this.readVisualProjection = options.readVisualProjection;
		this.readProjectionRevision = options.readProjectionRevision;
		this.readContentRevision = options.readContentRevision;
		this.lineRenderer = options.lineRenderer;
		const domNode = h(options.host.ownerDocument, 'div');
		this._register(toDisposable(() => domNode.remove()));
		this.domNode = domNode;
		this.root = new FastDomNode(this.domNode);
		this.root.setClassName('view-lines');
	}

	get renderedLines(): ReadonlyMap<number, TLine> {
		return this.lines;
	}

	get renderedLineRange(): EditorLineRange {
		return this.renderedRange;
	}

	clear(): void {
		this.lines.clear();
		this.renderedRange = { startLineIndex: 0, endLineIndexExclusive: 0 };
		this.mappedModelVersion = -1;
		this.domNode.replaceChildren();
	}

	/** An in-place line event certifies the row mapping for exactly one edit.
	 * Missed events, a flush or a new projection still force reconciliation. */
	acceptLineChange(version: number): void {
		if (this.mappedModelVersion + 1 === version) this.mappedModelVersion = version;
	}

	render(viewportData: ViewportData): void {
		this.root.setTop(viewportData.bigNumbersDelta);
		const visualProjection = this.readVisualProjection();
		const projectionRevision = this.readProjectionRevision();
		const contentRevision = this.readContentRevision();
		const renderRange = { startLineIndex: viewportData.startLineNumber - 1, endLineIndexExclusive: viewportData.endLineNumber };
		const structureChanged = this.mappedModelVersion !== visualProjection.modelVersion || this.renderedProjectionRevision !== projectionRevision;
		const contentChanged = this.renderedContentRevision !== contentRevision;
		if (
			!structureChanged &&
			this.renderedLineHeight === viewportData.lineHeight &&
			numberArraysEqual(this.renderedHeights, viewportData.lineHeights) &&
			numberArraysEqual(this.renderedVerticalOffsets, viewportData.relativeVerticalOffset) &&
			lineRangesEqual(this.renderedRange, renderRange)
		) {
			if (!contentChanged) return;
			// Token batches can invalidate a row without changing its viewport or
			// position. Keep the row window and geometry intact in that case.
			for (const [lineIndex, line] of this.lines) {
				if (!this.lineRenderer.isDirty(line)) continue;
				const visualLine = visualProjection.lineAt(lineIndex);
				if (!visualLine) throw new Error('Viewport render range exceeds the visual line projection');
				this.lineRenderer.renderLine(line, visualLine);
			}
			this.renderedContentRevision = contentRevision;
			return;
		}

		// Build just the incoming rows together. The overlapping window keeps
		// its DOM nodes, selection and cached measurements.
		const entering: EditorVisualLine[] = [];
		for (let i = renderRange.startLineIndex; i < renderRange.endLineIndexExclusive; i++) {
			if (this.lines.has(i)) continue;
			const visualLine = visualProjection.lineAt(i);
			if (!visualLine) throw new Error('Viewport render range exceeds the visual line projection');
			entering.push(visualLine);
		}
		const incoming = entering.length ? this.lineRenderer.createLines(entering) : [];
		let created = 0;
		const ordered: HTMLElement[] = [];
		const next = new Map<number, TLine>();
		for (let visualLineIndex = renderRange.startLineIndex; visualLineIndex < renderRange.endLineIndexExclusive; visualLineIndex += 1) {
			const existing = this.lines.get(visualLineIndex);
			const line = existing ?? incoming[created++]!;
			const needsLineRender = existing && (structureChanged || (contentChanged && this.lineRenderer.isDirty(line)));
			if (needsLineRender) {
				const visualLine = visualProjection.lineAt(visualLineIndex);
				if (!visualLine) throw new Error('Viewport render range exceeds the visual line projection');
				this.lineRenderer.renderLine(line, visualLine);
			}
			const height = viewportData.lineHeights?.[visualLineIndex - renderRange.startLineIndex] ?? viewportData.lineHeight;
			const previousHeight = this.renderedHeights?.[visualLineIndex - this.renderedRange.startLineIndex] ?? this.renderedLineHeight;
			if (!existing || previousHeight !== height) this.lineRenderer.layoutLine(line, height);
			const domNode = this.lineRenderer.getDomNode(line);
			const top = viewportData.relativeVerticalOffset[visualLineIndex - renderRange.startLineIndex];
			if (!existing || this.renderedVerticalOffsets?.[visualLineIndex - this.renderedRange.startLineIndex] !== top) {
				domNode.style.top = `${top}px`;
			}
			next.set(visualLineIndex, line);
			ordered.push(domNode);
		}
		reconcileChildren(this.domNode, ordered);
		this.lines = next;
		this.renderedRange = renderRange;
		this.mappedModelVersion = visualProjection.modelVersion;
		this.renderedLineHeight = viewportData.lineHeight;
		this.renderedHeights = viewportData.lineHeights;
		this.renderedProjectionRevision = projectionRevision;
		this.renderedContentRevision = contentRevision;
		this.renderedVerticalOffsets = viewportData.relativeVerticalOffset;
	}
}

function numberArraysEqual(left: readonly number[] | undefined, right: readonly number[] | undefined): boolean {
	return left === right || right !== undefined && left !== undefined && left.length === right.length && left.every((value, index) => value === right[index]);
}

function lineRangesEqual(left: EditorLineRange, right: EditorLineRange): boolean {
	return left.startLineIndex === right.startLineIndex && left.endLineIndexExclusive === right.endLineIndexExclusive;
}
export class ViewPartRows extends Disposable {
	public readonly domNode: FastDomNode<HTMLDivElement>;
	private rows = new Map<number, FastDomNode<HTMLDivElement>>();
	private projected = new Map<number, HTMLElement>();
	private detached: FastDomNode<HTMLDivElement>[] = [];

	constructor(host: HTMLElement, private readonly layer: 'view-overlays' | 'margin-view-overlays') {
		super();
		const element = h(host.ownerDocument, 'div');
		this.domNode = new FastDomNode(element);
		this.domNode.setClassName(`stanza-editor-row-layer ${layer}`);
		element.setAttribute('role', 'presentation');
		element.setAttribute('aria-hidden', 'true');
		this._register(toDisposable(() => {
			this.detached.length = 0;
			element.remove();
		}));
	}

	public hasViewport(startLineNumber: number, endLineNumber: number): boolean {
		const count = endLineNumber - startLineNumber + 1;
		if (this.rows.size !== count) return false;
		if (count === 0) return true;
		return this.rows.has(startLineNumber - 1) && this.rows.has(endLineNumber - 1);
	}

	public render(context: RestrictedRenderingContext): ReadonlyMap<number, HTMLElement> {
		this.domNode.setTop(context.bigNumbersDelta);
		const { startLineNumber, endLineNumber, relativeVerticalOffset } = context.viewportData;
		if (this.hasViewport(startLineNumber, endLineNumber)) {
			// Content and cursor changes need new overlay HTML, but leave the
			// row order intact. Heights and offsets may still change in place.
			for (const [index, row] of this.rows) {
				const height = context.getLineHeightForLineNumber(index + 1);
				row.setHeight(height);
				row.setLineHeight(height);
				row.setTop(relativeVerticalOffset[index + 1 - startLineNumber]!);
			}
			return this.projected;
		}
		const next = new Map<number, FastDomNode<HTMLDivElement>>();
		const projected = new Map<number, HTMLElement>();
		// Margin labels can move directly to the other edge. A content row
		// must leave the document before it can represent another line.
		const parent = this.domNode.domNode;
		const outgoing: FastDomNode<HTMLDivElement>[] = [];
		let firstRetained: HTMLElement | null = null;
		for (const [index, row] of this.rows) {
			if (index + 1 < startLineNumber || index + 1 > endLineNumber) {
				outgoing.push(row);
			} else {
				firstRetained ??= row.domNode;
			}
		}
		const reusable = this.layer === 'margin-view-overlays' ? outgoing : this.detached;
		let used = 0;
		let before = firstRetained;
		for (let lineNumber = startLineNumber; lineNumber <= endLineNumber; lineNumber += 1) {
			const lineIndex = lineNumber - 1;
			let row = this.rows.get(lineIndex);
			if (row) {
				before = null;
			} else {
				row = reusable[used++];
				if (!row) {
					row = new FastDomNode(h(this.domNode.domNode.ownerDocument, 'div'));
					row.setClassName('view-overlay-line');
					row.setPosition('absolute');
				}
				if (!row.domNode.parentNode) {
					parent.insertBefore(row.domNode, before);
				} else if (firstRetained) {
					if (parent.moveBefore) parent.moveBefore(row.domNode, before);
					else parent.insertBefore(row.domNode, before);
				}
				row.domNode.dataset.lineIndex = String(lineIndex);
			}
			const height = context.getLineHeightForLineNumber(lineNumber);
			row.setHeight(height);
			row.setLineHeight(height);
			row.setTop(relativeVerticalOffset[lineNumber - startLineNumber]!);
			next.set(lineIndex, row);
			projected.set(lineIndex, row.domNode);
		}
		if (this.layer === 'view-overlays') {
			// Only keep the previous batch, bounded by the new viewport size.
			for (const row of outgoing) row.domNode.remove();
			if (outgoing.length > next.size) outgoing.length = next.size;
			this.detached = outgoing;
		} else {
			for (; used < outgoing.length; used++) outgoing[used]!.domNode.remove();
		}
		this.rows = next;
		this.projected = projected;
		return projected;
	}
}

function reconcileChildren(parent: HTMLElement, ordered: readonly HTMLElement[]): void {
	// Virtual rows retain their order across scrolls. Drop the old prefix
	// before inserting new rows so a one-line scroll never moves retained DOM.
	const first = ordered.findIndex(row => row.parentNode === parent);
	if (first < 0) {
		parent.replaceChildren(...ordered);
		return;
	}
	// Both windows are contiguous. Only their edges can differ, so submit
	// the incoming rows at each edge in one DOM operation.
	let last = ordered.length - 1;
	while (last > first && ordered[last]!.parentNode !== parent) last--;
	while (parent.firstChild !== ordered[first]) parent.firstChild!.remove();
	while (parent.lastChild !== ordered[last]) parent.lastChild!.remove();
	if (first > 0) parent.prepend(...ordered.slice(0, first));
	if (last + 1 < ordered.length) parent.append(...ordered.slice(last + 1));
}

export function renderViewPartRows(context: RestrictedRenderingContext, ownerDocument: Document, project: (rows: ReadonlyMap<number, HTMLElement>) => void): string[] {
	const rows = new Map<number, HTMLElement>();
	for (let lineNumber = context.viewportData.startLineNumber; lineNumber <= context.viewportData.endLineNumber; lineNumber += 1) {
		rows.set(lineNumber - 1, h(ownerDocument, 'div'));
	}
	project(rows);
	return [...rows.values()].map(row => row.innerHTML);
}
