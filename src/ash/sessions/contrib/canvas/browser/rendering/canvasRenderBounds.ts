import type { CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasBounds, canvasPointBounds, canvasPointFromCenter, placeCanvasFrame } from '../../common/canvasGeometry.js';
import { canvasControlPoints, canvasPathStrokeContours } from '../../common/model/canvasVector.js';
import { canvasEndpointContours, canvasVariableStrokeContours } from '../../common/model/canvasVectorStroke.js';
import { isVisible, visibleShape } from '../../common/model/canvasShapes.js';
import { canvasEffectPadding } from '../../common/model/canvasEffects.js';
import { measureCanvasText } from './text/canvasTextRendering.js';

export function renderStrokePadding(shape: CanvasShape): number {
	// Outside miters can extend up to four stroke widths beyond the editable bounds.
	if (shape.kind === 'path') { return shape.strokeWidth * ((shape.strokeJoin ?? 'miter') === 'miter' ? 4 : 1); }
	if (shape.kind === 'frame') { return shape.clip ? 0 : shape.children.reduce((max, child) => Math.max(max, renderStrokePadding(child)), 0); }
	if (shape.kind === 'group') { return shape.children.reduce((max, child) => Math.max(max, renderStrokePadding(child)), 0) * shape.width / shape.contentWidth; }
	return 0;
}

export function canvasExportBounds(shapes: readonly CanvasShape[], margin = 0, animate = false) {
	// Keep transparent entrance keyframes in animated exports only.
	const visible = animate ? shapes.filter(shape => shape.visible !== false).flatMap(shape =>
		[shape, ...(shape.motion?.keyframes.map(frame => ({ ...shape, ...frame })) ?? [])]) : shapes.filter(isVisible).map(visibleShape);
	const bounds = getCanvasRenderBounds(visible);
	const padding = margin + visible.reduce((max, shape) => Math.max(max, renderStrokePadding(shape) + canvasEffectPadding(shape)), 0);
	return { x: bounds.x - padding, y: bounds.y - padding, width: bounds.width + padding * 2, height: bounds.height + padding * 2 };
}

/** Unclipped containers include overflowing content in exports without changing their editable geometry. */
export function getCanvasRenderBounds(shapes: readonly CanvasShape[]): { x: number; y: number; width: number; height: number; } {
	return canvasBounds(shapes.filter(shape => shape.visible !== false).flatMap(shape => {
		if (shape.kind === 'path') {
			const points = [...canvasPathStrokeContours(shape), ...canvasEndpointContours(shape), ...canvasVariableStrokeContours(shape)]
				.flatMap(contour => canvasControlPoints(contour.nodes))
				.map(point => canvasPointFromCenter(shape, (point.x - .5) * shape.width, (point.y - .5) * shape.height));
			return points.length ? [shape, { ...canvasPointBounds(points, 1), rotation: 0 }] : [shape];
		}
		if (shape.kind === 'text' && !shape.textTruncate) {
			const size = measureCanvasText(shape, shape.textAutoResize === 'width' && shape.sizing?.width !== 'fill' && !shape.sizeLimits?.maxWidth ? undefined : shape.width);
			const offset = shape.textVerticalAlign === 'center' ? (shape.height - size.height) / 2 : shape.textVerticalAlign === 'bottom' ? shape.height - size.height : 0;
			const dy = offset + size.height / 2 - shape.height / 2;
			const center = canvasPointFromCenter(shape, 0, dy);
			return [shape, { ...shape, x: center.x - shape.width / 2, y: center.y - size.height / 2, width: Math.max(shape.width, size.width), height: size.height }];
		}
		if ((shape.kind !== 'frame' && shape.kind !== 'group') || (shape.kind === 'frame' && shape.clip) || shape.children.length === 0) { return [shape]; }
		const child = getCanvasRenderBounds(shape.children);
		const scale = shape.kind === 'group' ? shape.width / shape.contentWidth : 1;
		return [shape, placeCanvasFrame(shape, { ...child, rotation: 0 }, scale)];
	}));
}
