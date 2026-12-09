import { addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { AnimationFrameScheduler } from '../../../../base/browser/scheduler.js';
import { binarySearch2 } from '../../../../base/common/arrays.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import type { PdfPage, PdfRect } from '../../../../platform/pdf/common/pdfService.js';
import type { PdfTextPosition } from './pdfTextLayer.js';

interface PdfSelectionLine {
	readonly first: number;
	readonly end: number;
	readonly bounds: PdfRect;
	readonly baseline: number | undefined;
	readonly textHeight: number;
	readonly hasStackedText: boolean;
	verticalBounds?: Pick<PdfRect, 'y' | 'height'>;
}

/** Paints the native selection over the page raster without changing the DOM text range. */
export class PdfTextSelection extends Disposable {
	private lines: readonly PdfSelectionLine[] | undefined;
	private raster: ImageData | null | undefined;

	constructor(
		private readonly page: PdfPage,
		private readonly getRasterImage: () => HTMLImageElement | undefined,
		private readonly content: HTMLElement,
		private readonly highlight: HTMLElement,
		private readonly positions: readonly PdfTextPosition[],
	) {
		super();
		const update = this._register(new AnimationFrameScheduler(getWindow(content), () => this.paint()));
		this._register(addDisposableListener(content.ownerDocument, 'selectionchange', () => update.schedule()));
		update.schedule();
	}

	private paint(): void {
		const document = this.content.ownerDocument;
		const selection = document.getSelection();
		const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
		if (!range?.intersectsNode(this.content)) {
			this.raster = undefined;
			if (this.highlight.firstChild) { this.highlight.replaceChildren(); }
			return;
		}
		const { first, end } = this.characterRange(range);

		const bands = document.createDocumentFragment();
		const lines = this.lines ??= selectionLines(this.page);
		const firstLine = ~binarySearch2(lines.length, index => lines[index].end <= first ? -1 : 1);
		let paddingAbove = 0;
		for (let index = firstLine; index < lines.length; index++) {
			const line = lines[index];
			if (line.first >= end) { break; }
			const horizontal = first <= line.first && end >= line.end
				? line.bounds
				: this.selectedBounds(Math.max(first, line.first), Math.min(end, line.end));
			if (!horizontal) { continue; }

			// A range that ends inside a formula should only reach the selected glyphs.
			const vertical = line.hasStackedText ? horizontal : this.verticalBounds(line);
			const next = lines[index + 1];
			const paddingBelow = next && next.first < end ? this.interlinePadding(line, next) : 0;
			const band = document.createElement('div');
			band.style.left = `${horizontal.x * 100}%`;
			band.style.width = `${horizontal.width * 100}%`;
			band.style.top = `${(vertical.y - paddingAbove) * 100}%`;
			band.style.height = `${(vertical.height + paddingAbove + paddingBelow) * 100}%`;
			bands.append(band);
			paddingAbove = paddingBelow;
		}
		this.highlight.replaceChildren(bands);
	}

	private verticalBounds(line: PdfSelectionLine): Pick<PdfRect, 'y' | 'height'> {
		// A partial selection uses the same ink alignment as the whole printed line.
		if (!line.verticalBounds) {
			if (this.raster === undefined) { this.raster = this.readRaster(); }
			line.verticalBounds = this.raster && !line.hasStackedText ? alignToInk(line.bounds, this.raster) ?? line.bounds : line.bounds;
		}
		return line.verticalBounds;
	}

	private interlinePadding(upper: PdfSelectionLine, lower: PdfSelectionLine): number {
		// Use the printed lines to identify the column. The selected fragments can start at opposite ends.
		const overlap = Math.min(upper.bounds.x + upper.bounds.width, lower.bounds.x + lower.bounds.width) - Math.max(upper.bounds.x, lower.bounds.x);
		if (overlap < Math.min(upper.bounds.width, lower.bounds.width) / 2) { return 0; }

		const top = this.verticalBounds(upper);
		const bottom = this.verticalBounds(lower);
		const gap = bottom.y - (top.y + top.height);
		const height = Math.min(top.height, bottom.height);
		const baselineGap = upper.baseline !== undefined && lower.baseline !== undefined ? lower.baseline - upper.baseline : undefined;
		const lineHeight = Math.max(upper.textHeight, lower.textHeight);
		// Share ordinary leading, leaving a fine seam. Wider paragraph spacing stays on the page.
		if (gap <= 0 || (baselineGap === undefined ? gap > height * 0.6 : baselineGap <= 0 || baselineGap > lineHeight * 1.9)) { return 0; }
		return Math.max(0, gap - Math.min(height, lineHeight) * 0.06) / 2;
	}

	public getBounds(range: Range): PdfRect | undefined {
		const { first, end } = this.characterRange(range);
		return this.selectedBounds(first, end);
	}

	private characterRange(range: Range): { readonly first: number; readonly end: number; } {
		const first = ~binarySearch2(this.positions.length, index => {
			const { node, end } = this.positions[index];
			const endsAtStart = node === range.startContainer && end === range.startOffset;
			return endsAtStart || range.comparePoint(node, end) < 0 ? -1 : 1;
		});
		const end = ~binarySearch2(this.positions.length, index => {
			const { node, start } = this.positions[index];
			const startsAtEnd = node === range.endContainer && start === range.endOffset;
			return startsAtEnd || range.comparePoint(node, start) > 0 ? 1 : -1;
		});
		return { first, end };
	}

	private selectedBounds(first: number, end: number): PdfRect | undefined {
		let bounds: PdfRect | undefined;
		for (let index = first; index < end; index++) {
			const character = this.page.characters[index];
			if (character.bounds.width && character.bounds.height && character.text.trim()) {
				bounds = bounds ? union(bounds, character.bounds) : character.bounds;
			}
		}
		return bounds;
	}

	private readRaster(): ImageData | null {
		const image = this.getRasterImage();
		if (!image?.naturalWidth) { return null; }
		// Sampling is lazy and bounded. A raster sharpen can reuse the normalized line alignment.
		const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
		const canvas = this.content.ownerDocument.createElement('canvas');
		canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
		canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
		try {
			const context = canvas.getContext('2d', { willReadFrequently: true });
			if (!context) { return null; }
			context.drawImage(image, 0, 0, canvas.width, canvas.height);
			return context.getImageData(0, 0, canvas.width, canvas.height);
		} catch {
			return null;
		} finally {
			canvas.width = canvas.height = 0;
		}
	}
}

function selectionLines(page: PdfPage): PdfSelectionLine[] {
	const lines: PdfSelectionLine[] = [];
	let run: Pick<PdfSelectionLine, 'first' | 'end' | 'bounds'> | undefined;
	let previous: PdfRect | undefined;
	let wordSpace = 0;
	const pageAspectRatio = page.height / page.width;
	const finishRun = () => {
		if (!run) { return; }
		const baselines: number[] = [];
		const heights: number[] = [];
		for (let index = run.first; index < run.end; index++) {
			const { baseline, bounds, text } = page.characters[index];
			if (!text.trim() || !bounds.width || !bounds.height) { continue; }
			if (baseline !== undefined) { baselines.push(baseline); }
			heights.push(bounds.height);
		}
		baselines.sort((left, right) => left - right);
		heights.sort((left, right) => left - right);
		const baseline = baselines[Math.floor(baselines.length / 2)];
		// Use the upper quartile of ink heights. Short marks and oversized delimiters
		// should have little effect on the size used to compare neighboring runs.
		const textHeight = heights[Math.floor((heights.length - 1) * 0.75)];
		const line = { ...run, baseline, textHeight, hasStackedText: run.bounds.height > textHeight * 1.7 };
		const last = lines.at(-1);
		const connection = last && connectedRuns(last, line, pageAspectRatio);
		if (last && connection) {
			const bounds = union(last.bounds, line.bounds);
			lines[lines.length - 1] = {
				first: last.first,
				end: line.end,
				bounds,
				baseline: last.baseline,
				textHeight: Math.max(last.textHeight, line.textHeight),
				hasStackedText: last.hasStackedText || line.hasStackedText || connection === 'stacked',
			};
		} else {
			lines.push(line);
		}
		run = undefined;
	};
	for (let index = 0; index < page.characters.length; index++) {
		const { bounds, text } = page.characters[index];
		// A PDFium line break ends a text run. The runs may still share a printed line.
		if (text === '\r' || text === '\n') {
			finishRun();
			previous = undefined;
			wordSpace = 0;
			continue;
		}
		if (!text.trim()) {
			wordSpace += bounds.width;
			continue;
		}
		if (!bounds.width || !bounds.height) { continue; }
		if (run && previous && onSameLine(run.bounds, previous, bounds, wordSpace, pageAspectRatio)) {
			run = { first: run.first, end: index + 1, bounds: union(run.bounds, bounds) };
		} else {
			finishRun();
			run = { first: index, end: index + 1, bounds };
		}
		previous = bounds;
		wordSpace = 0;
	}
	finishRun();
	return lines;
}

function connectedRuns(left: PdfSelectionLine, right: PdfSelectionLine, pageAspectRatio: number): 'baseline' | 'stacked' | undefined {
	if (left.baseline === undefined || right.baseline === undefined) { return; }
	const textHeight = Math.max(left.textHeight, right.textHeight);
	const margin = textHeight * pageAspectRatio * 1.25;
	const horizontalGap = Math.max(right.bounds.x - left.bounds.x - left.bounds.width, left.bounds.x - right.bounds.x - right.bounds.width);
	if (right.bounds.x < left.bounds.x - margin) { return; }
	if (horizontalGap <= margin && Math.abs(left.baseline - right.baseline) <= textHeight * 0.25) { return 'baseline'; }
	// A tall delimiter or an inline numerator can enclose later runs on different
	// baselines. The run's center must stay inside that envelope to join the formula.
	if (horizontalGap > margin * 1.8) { return; }
	if (left.hasStackedText && withinHeight(right.bounds, left.bounds) ||
		right.hasStackedText && withinHeight(left.bounds, right.bounds)) { return 'stacked'; }
	// A small denominator can fall entirely below the surrounding ink. It still
	// belongs to the run above it if it sits under the end of that run.
	if (horizontalGap <= 0 && right.textHeight < left.textHeight * 0.8 &&
		right.bounds.width <= margin * 2 && right.bounds.x + right.bounds.width >= left.bounds.x + left.bounds.width - margin &&
		Math.abs(left.baseline - right.baseline) <= Math.min(left.bounds.height, left.textHeight * 1.25)) { return 'stacked'; }
}

function withinHeight(inner: PdfRect, outer: PdfRect): boolean {
	const center = inner.y + inner.height / 2;
	return center >= outer.y && center <= outer.y + outer.height;
}

function union(left: PdfRect, right: PdfRect): PdfRect {
	const x = Math.min(left.x, right.x);
	const y = Math.min(left.y, right.y);
	return { x, y, width: Math.max(left.x + left.width, right.x + right.width) - x, height: Math.max(left.y + left.height, right.y + right.height) - y };
}

function onSameLine(line: PdfRect, previous: PdfRect, next: PdfRect, wordSpace: number, pageAspectRatio: number): boolean {
	// A period or dash can sit outside the previous glyph's ink box but still belong to the line.
	const lineHeight = Math.max(line.height, next.height);
	const verticalOffset = Math.abs(line.y + line.height / 2 - (next.y + next.height / 2));
	const gap = Math.max(previous.x - next.x - next.width, next.x - previous.x - previous.width);
	// Judge whitespace at the glyph boundary. A tall bracket elsewhere in the
	// run should never pull a distant equation number into its band.
	const gapLimit = Math.min(lineHeight, Math.max(previous.height, next.height)) * pageAspectRatio * 1.25;
	// Account for an explicit space without joining distant blocks separated by whitespace.
	return verticalOffset <= lineHeight * 0.65 && gap <= gapLimit + Math.min(wordSpace, gapLimit);
}

function alignToInk(bounds: PdfRect, raster: ImageData): Pick<PdfRect, 'y' | 'height'> | undefined {
	const { data, width, height } = raster;
	const left = Math.max(0, Math.floor(bounds.x * width));
	const right = Math.min(width, Math.ceil((bounds.x + bounds.width) * width));
	const lineHeight = bounds.height * height;
	if (lineHeight < 4 || right - left < lineHeight * 2) { return; }

	// OCR bounds can sit below or above the visible ink. Limit the search to the neighborhood of the line.
	const top = Math.max(0, Math.floor(bounds.y * height - lineHeight * 0.35));
	const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height) * height + lineHeight * 0.35));
	const rows = new Uint16Array(Math.max(0, bottom - top));
	const stride = Math.max(1, Math.floor((right - left) / 256));
	let peak = 0;
	for (let y = top; y < bottom; y++) {
		let count = 0;
		for (let x = left; x < right; x += stride) {
			const offset = (y * width + x) * 4;
			if (data[offset + 3] >= 128 && data[offset] + data[offset + 1] + data[offset + 2] < 480) { count++; }
		}
		rows[y - top] = count;
		peak = Math.max(peak, count);
	}
	const minimum = Math.max(2, Math.ceil((right - left) / stride * 0.04), Math.ceil(peak * 0.17));
	let first = -1;
	let last = -1;
	for (let row = 0; row < rows.length; row++) {
		if (rows[row] < minimum) { continue; }
		if (first === -1) { first = row; }
		last = row;
	}
	const inkHeight = last - first + 1;
	// Continuous dark backgrounds and ambiguous projections keep the PDF's original geometry.
	if (first <= 0 || last === rows.length - 1 || inkHeight < lineHeight * 0.5 || inkHeight > lineHeight * 1.35) { return; }

	const bandHeight = Math.max(lineHeight, inkHeight);
	const center = top + (first + last + 1) / 2;
	return { y: Math.max(0, Math.min(height - bandHeight, center - bandHeight / 2)) / height, height: bandHeight / height };
}
