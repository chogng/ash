import { clamp } from '../../../../base/common/numbers.js';
import type { PdfPage, PdfRasterRegion, PdfRect } from '../../../../platform/pdf/common/pdfService.js';

const maximumRegionEdge = 2048;
const maximumDetailDimension = 32768;

export interface PdfRasterDetail {
	readonly dimension: number;
	readonly region: PdfRasterRegion;
	readonly visible: PdfRasterRegion;
	readonly bounds: PdfRect;
}

/** Fits a buffered region to the visible part of the page and the raster pixel budget. */
export function getPdfRasterDetail(page: PdfPage, pageBounds: DOMRect, viewport: DOMRect, pixelRatio: number): PdfRasterDetail | undefined {
	const { width, height } = pageBounds;
	if (width <= 0 || height <= 0) { return; }
	const left = Math.max(pageBounds.left, viewport.left) - pageBounds.left;
	const top = Math.max(pageBounds.top, viewport.top) - pageBounds.top;
	const right = Math.min(pageBounds.right, viewport.right) - pageBounds.left;
	const bottom = Math.min(pageBounds.bottom, viewport.bottom) - pageBounds.top;
	if (right <= left || bottom <= top) { return; }
	const longest = Math.max(width, height);
	const viewportEdge = Math.max(Math.min(width, viewport.width), Math.min(height, viewport.height));
	const dimension = Math.min(maximumDetailDimension, Math.ceil(longest * pixelRatio / 256) * 256,
		Math.floor((maximumRegionEdge - 2) * longest / viewportEdge));
	const points = Math.max(page.widthPoints, page.heightPoints);
	const pageWidth = Math.max(1, Math.round(page.widthPoints * (dimension / points)));
	const pageHeight = Math.max(1, Math.round(page.heightPoints * (dimension / points)));
	const x = Math.floor(left * pageWidth / width);
	const y = Math.floor(top * pageHeight / height);
	const visible = { x, y, width: Math.ceil(right * pageWidth / width) - x, height: Math.ceil(bottom * pageHeight / height) - y };
	const regionWidth = Math.min(maximumRegionEdge, pageWidth, Math.ceil(visible.width * 1.5));
	const regionHeight = Math.min(maximumRegionEdge, pageHeight, Math.ceil(visible.height * 1.5));
	const region = {
		x: clamp(x - Math.floor((regionWidth - visible.width) / 2), 0, pageWidth - regionWidth),
		y: clamp(y - Math.floor((regionHeight - visible.height) / 2), 0, pageHeight - regionHeight),
		width: regionWidth,
		height: regionHeight,
	};
	return { dimension, region, visible, bounds: { x: region.x / pageWidth, y: region.y / pageHeight, width: region.width / pageWidth, height: region.height / pageHeight } };
}

export function containsPdfRasterRegion(outer: PdfRasterRegion, inner: PdfRasterRegion): boolean {
	return outer.x <= inner.x && outer.y <= inner.y &&
		outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;
}
