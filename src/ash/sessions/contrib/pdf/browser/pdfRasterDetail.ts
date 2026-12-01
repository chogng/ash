import { clamp } from '../../../../base/common/numbers.js';
import type { PdfPage, PdfPoint, PdfRasterRegion, PdfRect } from '../../../../platform/pdf/common/pdfService.js';

const tileEdge = 2048;
const focusEdge = 1024;
// Overlap neighboring tiles to cover fractional CSS pixel boundaries.
const tileStride = tileEdge - 2;

export interface PdfRasterDetail {
	readonly kind: 'tile' | 'focus';
	readonly key: string;
	readonly dimension: number;
	readonly region: PdfRasterRegion;
	readonly bounds: PdfRect;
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

export function pdfRasterContains(bounds: PdfRect, point: PdfPoint): boolean {
	return point.x >= bounds.x && point.x <= bounds.x + bounds.width && point.y >= bounds.y && point.y <= bounds.y + bounds.height;
}

function rasterSize(page: PdfPage, dimension: number): { readonly width: number; readonly height: number; } {
	const scale = dimension / Math.max(page.widthPoints, page.heightPoints);
	return { width: Math.max(1, Math.round(page.widthPoints * scale)), height: Math.max(1, Math.round(page.heightPoints * scale)) };
}

function rasterDetail(kind: PdfRasterDetail['kind'], dimension: number, region: PdfRasterRegion, pageWidth: number, pageHeight: number): PdfRasterDetail {
	return {
		kind, key: `${kind}:${dimension}:${region.x}:${region.y}`, dimension, region,
		bounds: { x: region.x / pageWidth, y: region.y / pageHeight, width: region.width / pageWidth, height: region.height / pageHeight },
	};
}

/** A small raster around the zoom anchor, with headroom for subsequent input. */
export function getPdfFocusDetail(page: PdfPage, point: PdfPoint, dimension: number, maximumDimension: number): PdfRasterDetail {
	const density = Math.min(maximumDimension, Math.ceil(dimension * 1.25 / 256) * 256);
	const { width: pageWidth, height: pageHeight } = rasterSize(page, density);
	const width = Math.min(pageWidth, focusEdge);
	const height = Math.min(pageHeight, focusEdge);
	const x = clamp(Math.round(point.x * pageWidth - width / 2), 0, pageWidth - width);
	const y = clamp(Math.round(point.y * pageHeight - height / 2), 0, pageHeight - height);
	return rasterDetail('focus', density, { x, y, width, height }, pageWidth, pageHeight);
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
			details.push(rasterDetail('tile', dimension, region, pageWidth, pageHeight));
		}
	}
	return details;
}
