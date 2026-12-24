import { clamp } from '../../../sdk/builtin-editor/base.js';
import { type PdfPage, type PdfPoint, type PdfRasterRegion, type PdfRect } from '../../../sdk/builtin-editor/pdf.js';

const tileEdge = 2048;
// Overlap neighboring tiles to cover fractional CSS pixel boundaries.
const tileOverlap = 2;
const tileStride = tileEdge - tileOverlap;
export const pdfZoomOutRasterScale = 0.78;

export interface PdfRasterDetail {
	readonly key: string;
	readonly dimension: number;
	readonly region: PdfRasterRegion;
	readonly bounds: PdfRect;
}

export interface PdfZoomRaster {
	readonly dimension: number;
	readonly bounds: PdfRect;
	readonly details: readonly PdfRasterDetail[];
	/** Visible area at the planned transition, before adding raster overscan. */
	readonly handoffBounds?: PdfRect;
}

export interface PdfZoomProjection {
	readonly point: PdfPoint;
	/** Viewport in page coordinates, including the space around a fitted page. */
	readonly viewport: PdfRect;
	readonly physicalDimension: number;
	readonly direction: 'in' | 'out';
}

interface PdfZoomRasterOptions {
	readonly prediction?: PdfZoomProjection;
	readonly warmFit?: boolean;
}

/** Raster dimension for the page at the screen's pixel density, rounded for reuse across small resizes. */
export function getPdfRasterDimension(pageBounds: DOMRect, pixelRatio: number, baseDimension: number, maximumDimension: number): number {
	const physicalEdge = Math.max(pageBounds.width, pageBounds.height) * pixelRatio;
	return physicalEdge <= baseDimension ? baseDimension : Math.min(maximumDimension, Math.ceil(physicalEdge / 256) * 256);
}

/** Visible rectangle in page-relative coordinates shared by rasters at every density. */
export function getPdfVisibleBounds(pageBounds: DOMRect, viewport: DOMRect): PdfRect | undefined {
	const { width, height } = pageBounds;
	const left = Math.max(pageBounds.left, viewport.left) - pageBounds.left;
	const top = Math.max(pageBounds.top, viewport.top) - pageBounds.top;
	const right = Math.min(pageBounds.right, viewport.right) - pageBounds.left;
	const bottom = Math.min(pageBounds.bottom, viewport.bottom) - pageBounds.top;
	if (right <= left || bottom <= top) { return; }
	return { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height };
}

export function pdfRasterIntersects(a: PdfRect, b: PdfRect): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function pdfRasterEncloses(outer: PdfRect, inner: PdfRect): boolean {
	// Raster and viewport edges can round differently at the boundary of a page.
	const epsilon = 1e-9;
	return outer.x <= inner.x + epsilon && outer.y <= inner.y + epsilon
		&& outer.x + outer.width + epsilon >= inner.x + inner.width && outer.y + outer.height + epsilon >= inner.y + inner.height;
}

function rasterSize(page: Pick<PdfPage, 'widthPoints' | 'heightPoints'>, dimension: number): { readonly width: number; readonly height: number; } {
	const scale = dimension / Math.max(page.widthPoints, page.heightPoints);
	return { width: Math.max(1, Math.round(page.widthPoints * scale)), height: Math.max(1, Math.round(page.heightPoints * scale)) };
}

/** Map a base-raster edit to the same native pixel grid used to render this tile. */
export function getPdfDetailEditRegion(page: PdfPage, edit: PdfRasterRegion, detail: Pick<PdfRasterDetail, 'dimension' | 'region'>): PdfRasterRegion | undefined {
	const { width, height } = rasterSize(page, detail.dimension);
	const tile = detail.region;
	const x = Math.max(tile.x, Math.floor(edit.x * width / page.width));
	const y = Math.max(tile.y, Math.floor(edit.y * height / page.height));
	const right = Math.min(tile.x + tile.width, Math.ceil((edit.x + edit.width) * width / page.width));
	const bottom = Math.min(tile.y + tile.height, Math.ceil((edit.y + edit.height) * height / page.height));
	if (x < right && y < bottom) { return { x, y, width: right - x, height: bottom - y }; }
}

/** Whole-page rasters can be taller or wider than a single editable tile. */
export function* splitPdfRasterRegion({ x, y, width, height }: PdfRasterRegion): Iterable<PdfRasterRegion> {
	const right = x + width;
	const bottom = y + height;
	for (let top = y; top < bottom; top += tileEdge) {
		for (let left = x; left < right; left += tileEdge) {
			yield { x: left, y: top, width: Math.min(tileEdge, right - left), height: Math.min(tileEdge, bottom - top) };
		}
	}
}

function rasterDetail(dimension: number, region: PdfRasterRegion, pageWidth: number, pageHeight: number): PdfRasterDetail {
	return {
		key: `${dimension}:${region.x}:${region.y}:${region.width}:${region.height}`, dimension, region,
		bounds: { x: region.x / pageWidth, y: region.y / pageHeight, width: region.width / pageWidth, height: region.height / pageHeight },
	};
}

/** Cover the landing viewport in one display-density request when it fits a native tile. */
export function getPdfViewportDetail(page: Pick<PdfPage, 'widthPoints' | 'heightPoints'>, visible: PdfRect, dimension: number): PdfRasterDetail | undefined {
	const { width, height } = rasterSize(page, dimension);
	const x = Math.max(0, Math.floor(visible.x * width) - tileOverlap);
	const y = Math.max(0, Math.floor(visible.y * height) - tileOverlap);
	const right = Math.min(width, Math.ceil((visible.x + visible.width) * width) + tileOverlap);
	const bottom = Math.min(height, Math.ceil((visible.y + visible.height) * height) + tileOverlap);
	if (right - x > tileEdge || bottom - y > tileEdge) { return; }
	return rasterDetail(dimension, { x, y, width: right - x, height: bottom - y }, width, height);
}

/** Find the missing edge when an existing raster spans the viewport horizontally. */
export function getPdfUncoveredStrip(visible: PdfRect, covered: PdfRect): PdfRect {
	const bottom = visible.y + visible.height;
	const coveredBottom = covered.y + covered.height;
	if (covered.x > visible.x || covered.x + covered.width < visible.x + visible.width) { return visible; }
	if (covered.y <= visible.y && coveredBottom > visible.y && coveredBottom < bottom) {
		return { ...visible, y: coveredBottom, height: bottom - coveredBottom };
	}
	if (coveredBottom >= bottom && covered.y < bottom && covered.y > visible.y) {
		return { ...visible, height: covered.y - visible.y };
	}
	return visible;
}

/** Project the viewport around its page anchor and clip overscan to the paper. */
export function projectPdfZoomBounds({ point, viewport }: PdfZoomProjection, factor: number, overscan = 0): PdfRect {
	const scale = 1 / factor;
	const width = Math.min(1, viewport.width * (scale + 2 * overscan));
	const height = Math.min(1, viewport.height * (scale + 2 * overscan));
	const x = clamp(point.x + (viewport.x - point.x) * scale - viewport.width * overscan, 0, 1 - width);
	const y = clamp(point.y + (viewport.y - point.y) * scale - viewport.height * overscan, 0, 1 - height);
	return { x, y, width, height };
}

/** Cover the viewport during the gesture, with enough pixel density for the next zoom steps. */
export function getPdfZoomRaster(page: PdfPage, visible: PdfRect, dimension: number, maximumDimension: number, options: PdfZoomRasterOptions): PdfZoomRaster {
	// The base PNG estimates how much data a detail request will need to transfer.
	// Bound each transfer on dense scans even when several tiles are presented together.
	const bytesPerPixel = page.imageSize / (page.width * page.height);
	const edge = Math.max(1024, Math.min(tileEdge, Math.floor(Math.sqrt(4 * 1024 * 1024 / bytesPerPixel))));
	const stride = edge - tileOverlap;
	const current = rasterSize(page, dimension);
	const visibleEdge = Math.max(visible.width * current.width, visible.height * current.height);
	// Prefer a single request if it can cover the viewport with useful headroom.
	// Reserve pixels for the padded region and for rounding the PDF coordinates.
	const singleTileDensity = Math.floor(dimension * (edge - 6) / visibleEdge);
	const { prediction, warmFit } = options;
	const zoomingOut = prediction?.direction === 'out';
	let density = zoomingOut ? Math.ceil(dimension * pdfZoomOutRasterScale)
		: Math.max(Math.ceil(dimension * 1.18), Math.min(singleTileDensity, Math.ceil(dimension * 1.5)));
	if (warmFit) { density = Math.ceil(dimension * 1.75); }
	density = Math.min(maximumDimension, density);
	// A zoom-in batch must cover the current viewport when it becomes visible. A
	// little overscan absorbs anchor drift while the next density is decoded.
	const factor = zoomingOut ? density / dimension : 1;
	const target = prediction ? projectPdfZoomBounds(prediction, factor, 0.035) : visible;
	const handoffBounds = zoomingOut ? projectPdfZoomBounds(prediction, factor) : undefined;
	const { width, height } = rasterSize(page, density);
	const left = Math.max(0, Math.floor(target.x * width) - 2);
	const top = Math.max(0, Math.floor(target.y * height) - 2);
	const right = Math.min(width, Math.ceil((target.x + target.width) * width) + 2);
	const bottom = Math.min(height, Math.ceil((target.y + target.height) * height) + 2);
	// Pack batched tiles from one corner. Independently painted tiles prioritize the center.
	const fromCorner = warmFit || prediction?.direction === 'in';
	const centerX = fromCorner ? left : Math.max(left, Math.floor((left + right - edge) / 2));
	const centerY = fromCorner ? top : Math.max(top, Math.floor((top + bottom - edge) / 2));
	const firstX = centerX + Math.floor((left - centerX) / stride) * stride;
	const firstY = centerY + Math.floor((top - centerY) / stride) * stride;
	const details: PdfRasterDetail[] = [];
	for (let y = firstY; y < bottom; y += stride) {
		for (let x = firstX; x < right; x += stride) {
			const startX = Math.max(left, x);
			const startY = Math.max(top, y);
			const region = { x: startX, y: startY, width: Math.min(x + edge, right) - startX, height: Math.min(y + edge, bottom) - startY };
			details.push(rasterDetail(density, region, width, height));
		}
	}
	return { dimension: density, bounds: { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height }, details, handoffBounds };
}

/** Cover the visible page at the requested density while bounding each PDFium bitmap. */
export function getPdfRasterDetails(page: PdfPage, visible: PdfRect, dimension: number): PdfRasterDetail[] {
	const { width: pageWidth, height: pageHeight } = rasterSize(page, dimension);

	const firstX = Math.floor(visible.x * pageWidth / tileStride) * tileStride;
	const firstY = Math.floor(visible.y * pageHeight / tileStride) * tileStride;
	const endX = Math.min(pageWidth, Math.ceil((visible.x + visible.width) * pageWidth));
	const endY = Math.min(pageHeight, Math.ceil((visible.y + visible.height) * pageHeight));
	const details: PdfRasterDetail[] = [];
	for (let y = firstY; y < endY; y += tileStride) {
		for (let x = firstX; x < endX; x += tileStride) {
			const region = { x, y, width: Math.min(tileEdge, pageWidth - x), height: Math.min(tileEdge, pageHeight - y) };
			details.push(rasterDetail(dimension, region, pageWidth, pageHeight));
		}
	}
	return details;
}
