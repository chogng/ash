import { Disposable, isCancellationError, toDisposable } from '../../../../sdk/builtin-editor/base.js';
import { localize } from '../../../../sdk/builtin-editor/nls.js';
import type { PdfRasterImage, PdfRect } from '../../../../sdk/builtin-editor/pdf.js';
import { h, observeElementSize } from '../../../../sdk/builtin-editor/ui.js';
import type { PdfDocumentModel } from '../pdfDocumentModel.js';
import { toolButton } from './pdfTool.js';

/** A fitted reader raster with overlays in displayed-page coordinates. */
export class PdfToolPreview extends Disposable {
	readonly element: HTMLElement;
	public readonly sheet: HTMLElement;
	private overlay?: HTMLCanvasElement;
	private zoom = 1;
	private readonly canvas: HTMLCanvasElement;
	private readonly marks: HTMLElement;
	private readonly message: HTMLElement;
	private request?: AbortController;
	private dimensions?: { width: number; height: number; };
	private rotation = 0;
	private source?: { model: PdfDocumentModel; page: number; };

	constructor(parent: HTMLElement, label: string) {
		super();
		const document = parent.ownerDocument;
		this.element = h(document, 'div', { className: 'ash-pdf-tool-preview', attributes: { role: 'img', 'aria-label': label } });
		this.sheet = h(document, 'div', { className: 'ash-pdf-tool-sheet' });
		this.canvas = h(document, 'canvas');
		this.marks = h(document, 'div', { className: 'ash-pdf-tool-regions' });
		this.sheet.append(this.canvas, this.marks);
		this.message = h(document, 'span');
		this.element.append(this.sheet, this.message);
		parent.append(this.element);
		this._register(observeElementSize(this.element, () => this.layout()));
		this._register(toDisposable(() => this.clear()));
		this.clear();
	}

	public clear(message = ''): void {
		this.request?.abort();
		this.clearOverlap();
		this.source = undefined;
		this.dimensions = undefined;
		this.rotation = 0;
		this.sheet.style.transform = '';
		this.sheet.hidden = true;
		this.message.textContent = message;
		this.canvas.width = this.canvas.height = 0;
		this.marks.replaceChildren();
	}

	public blank(width: number, height: number): void {
		this.clear();
		this.dimensions = { width, height };
		this.sheet.hidden = false;
		this.layout();
	}

	public show(model: PdfDocumentModel, page: number, regions: readonly PdfRect[] = [], rotation = 0): void {
		if (this.source?.model !== model || this.source.page !== page) {
			this.clear(localize('sessions.pdfPreview.tools.loadingPage', 'Loading page…'));
			this.source = { model, page };
			const request = this.request = new AbortController();
			void this.paint(model, page, request.signal);
		}
		this.sheet.style.transform = `rotate(${rotation}deg)`;
		this.rotation = rotation;
		this.setRegions(regions);
		this.layout();
	}

	public addZoomControl(pager: HTMLElement): void {
		this.element.classList.add('ash-pdf-preparation-preview');
		const magnify = localize('sessions.pdfPreview.tools.double', 'Zoom to 2×');
		const button = this._register(toolButton(pager, magnify, () => {
			this.zoom = this.zoom === 1 ? 2 : 1;
			button.label = this.zoom === 2 ? localize('sessions.pdfPreview.tools.fit', 'Fit page') : magnify;
			this.layout();
			// Keep the fitted raster on screen while the native reader refines it.
			if (this.zoom === 2 && this.source && !this.overlay && Math.max(this.canvas.width, this.canvas.height) < 2048) {
				this.request?.abort();
				this.request = new AbortController();
				void this.paint(this.source.model, this.source.page, this.request.signal);
			}
		}));
	}

	public setRegions(regions: readonly PdfRect[], selected = -1): void {
		this.marks.replaceChildren(...regions.map((region, index) => {
			const mark = h(this.element.ownerDocument, 'span');
			mark.classList.toggle('selected-area', selected === index);
			mark.style.left = `${100 * region.x}%`;
			mark.style.top = `${100 * region.y}%`;
			mark.style.width = `${100 * region.width}%`;
			mark.style.height = `${100 * region.height}%`;
			return mark;
		}));
	}

	public clearOverlap(): void {
		this.overlay?.remove();
		this.overlay = undefined;
	}

	/** Normalize the outer page edges, keeping a single preview-sized composite. */
	public async overlap(model: PdfDocumentModel, pages: readonly number[], signal: AbortSignal): Promise<void> {
		const overlay = h(this.element.ownerDocument, 'canvas');
		const scratch = h(this.element.ownerDocument, 'canvas');
		const context = overlay.getContext('2d')!;
		for (const page of pages) {
			const image = await model.renderThumbnail(page, signal, 768);
			signal.throwIfAborted();
			await paintRaster(scratch, image, signal);
			if (page === pages[0]) {
				overlay.width = scratch.width;
				overlay.height = scratch.height;
				context.globalCompositeOperation = 'darken';
			}
			context.drawImage(scratch, 0, 0, overlay.width, overlay.height);
		}
		signal.throwIfAborted();
		this.clearOverlap();
		this.overlay = overlay;
		overlay.className = 'ash-pdf-page-overlap';
		this.sheet.insertBefore(overlay, this.marks);
	}

	private async paint(model: PdfDocumentModel, number: number, signal: AbortSignal): Promise<void> {
		try {
			const image = await model.renderThumbnail(number, signal, this.zoom === 2 ? 2048 : 1280);
			signal.throwIfAborted();
			await paintRaster(this.canvas, image, signal);
			signal.throwIfAborted();
			this.dimensions = { width: image.width, height: image.height };
			this.sheet.hidden = false;
			this.message.textContent = '';
			this.layout();
		} catch (error) {
			if (!this.dimensions && !signal.aborted && !isCancellationError(error)) {
				this.clear(localize('sessions.pdfPreview.tools.previewFailed', 'This page could not be previewed.'));
			}
		}
	}

	private layout(): void {
		if (!this.dimensions) { return; }
		const { width, height } = this.dimensions;
		const sideways = this.rotation % 180 !== 0;
		const scale = this.zoom * Math.min(this.element.clientWidth / (sideways ? height : width), this.element.clientHeight / (sideways ? width : height));
		this.sheet.style.width = `${width * scale}px`;
		this.sheet.style.height = `${height * scale}px`;
	}
}

async function paintRaster(canvas: HTMLCanvasElement, { bytes, width, height }: PdfRasterImage, signal: AbortSignal): Promise<void> {
	const context = canvas.getContext('2d')!;
	if (bytes instanceof Uint8Array) {
		const bitmap = await createImageBitmap(new Blob([bytes.slice()], { type: 'image/png' }));
		try {
			signal.throwIfAborted();
			canvas.width = width;
			canvas.height = height;
			context.drawImage(bitmap, 0, 0);
		} finally { bitmap.close(); }
	} else {
		canvas.width = width;
		canvas.height = height;
		context.putImageData(new ImageData(bytes.rgba, width, height), 0, 0);
	}
}
