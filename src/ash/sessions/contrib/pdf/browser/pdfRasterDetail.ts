import { clamp } from '../../../../base/common/numbers.js';
import type { PdfPage, PdfPoint, PdfRasterRegion, PdfRect } from '../../../../platform/pdf/common/pdfService.js';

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
	readonly handoffDimension?: number;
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

function rasterSize(page: PdfPage, dimension: number): { readonly width: number; readonly height: number; } {
	const scale = dimension / Math.max(page.widthPoints, page.heightPoints);
	return { width: Math.max(1, Math.round(page.widthPoints * scale)), height: Math.max(1, Math.round(page.heightPoints * scale)) };
}

function rasterDetail(dimension: number, region: PdfRasterRegion, pageWidth: number, pageHeight: number): PdfRasterDetail {
	return {
		key: `${dimension}:${region.x}:${region.y}:${region.width}:${region.height}`, dimension, region,
		bounds: { x: region.x / pageWidth, y: region.y / pageHeight, width: region.width / pageWidth, height: region.height / pageHeight },
	};
}

/** During zoom-in the next viewport samples a smaller rectangle around the same page point. */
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
	// Smaller tiles let dense scanned pages paint before a large transfer completes.
	const bytesPerPixel = page.imageSize / (page.width * page.height);
	const edge = Math.max(1024, Math.min(tileEdge, Math.floor(Math.sqrt(4 * 1024 * 1024 / bytesPerPixel))));
	const stride = edge - tileOverlap;
	const current = rasterSize(page, dimension);
	const visibleEdge = Math.max(visible.width * current.width, visible.height * current.height);
	// Prefer a single request if it can cover the viewport with useful headroom.
	// Reserve pixels for the padded region and for rounding the PDF coordinates.
	const singleTileDensity = Math.floor(dimension * (edge - 6) / visibleEdge);
	const { prediction, warmFit, handoffDimension } = options;
	// A rounded density is useful for cache reuse but would overestimate the
	// size of the viewport where the next raster actually takes over.
	const projectionDimension = prediction?.direction === 'in' ? prediction.physicalDimension : dimension;
	let density = Math.min(maximumDimension, prediction
		? Math.ceil(dimension * (prediction.direction === 'in' ? 2 : pdfZoomOutRasterScale))
		: Math.max(Math.ceil(dimension * 1.18), Math.min(singleTileDensity, Math.ceil(dimension * 1.5))));
	if (warmFit) { density = Math.min(maximumDimension, Math.ceil(dimension * 1.75)); }
	// Pad a new request for rounding and small changes to the zoom anchor.
	let target = prediction ? projectPdfZoomBounds(prediction, density / projectionDimension, 0.035) : visible;
	let handoffBounds = prediction?.direction === 'out' ? projectPdfZoomBounds(prediction, density / projectionDimension) : undefined;
	if (prediction?.direction === 'in' && handoffDimension) {
		// Cover the viewport when the previous raster runs out of pixels. Use
		// one bitmap for the transition when the screen and tile budget allow it.
		const handoff = clamp(handoffDimension, projectionDimension, density);
		const paddedHandoff = projectPdfZoomBounds(prediction, handoff / projectionDimension, 0.01);
		const handoffEdge = Math.max(paddedHandoff.width * current.width, paddedHandoff.height * current.height);
		const handoffDensity = Math.floor(dimension * (edge - 10) / handoffEdge);
		if (handoffDensity >= dimension * 1.5) {
			density = Math.min(density, handoffDensity);
			target = paddedHandoff;
			handoffBounds = projectPdfZoomBounds(prediction, handoff / projectionDimension);
		}
	}
	const { width, height } = rasterSize(page, density);
	const left = Math.max(0, Math.floor(target.x * width) - 2);
	const top = Math.max(0, Math.floor(target.y * height) - 2);
	const right = Math.min(width, Math.ceil((target.x + target.width) * width) + 2);
	const bottom = Math.min(height, Math.ceil((target.y + target.height) * height) + 2);
	// Keep the largest tile near the viewport center. Edge tiles only paint the remaining pixels.
	const centerX = warmFit ? left : Math.max(left, Math.floor((left + right - edge) / 2));
	const centerY = warmFit ? top : Math.max(top, Math.floor((top + bottom - edge) / 2));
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
