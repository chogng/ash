import { sampleCanvasContour, canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from './canvasVectorStroke.js';
import { canvasPathFillContours, type CanvasPathContour } from './canvasVector.js';
import { polygonWinding, projectToSegment, toCanvasLocal, type CanvasPoint } from '../canvasGeometry.js';
import type { CanvasShape } from './canvasDocument.js';

/** Inverse rotation makes hit testing agree with SVG rendering, including ellipse corners. */
export function hitTestCanvasShapes(shapes: readonly CanvasShape[], point: CanvasPoint, deep = false, vectorContours?: (shape: CanvasShape) => readonly CanvasPathContour[] | undefined): CanvasShape | undefined {
	for (let index = shapes.length - 1; index >= 0; index--) {
		const shape = shapes[index];
		if (shape.visible === false) { continue; }
		const local = toCanvasLocal(shape, point);
		const x = local.x - shape.width / 2;
		const y = local.y - shape.height / 2;
		if (shape.kind === 'path') {
			if (hitTestPath(shape, local)) { return shape; }
			continue;
		}
		if (shape.kind === 'group' && shape.booleanOperation && !deep) {
			const contours = vectorContours?.(shape);
			if (contours) {
				if (contours.length && hitTestPath({ ...shape, kind: 'path', nodes: contours[0].nodes, closed: contours[0].closed, subpaths: contours.slice(1), strokeWidth: 0 }, local)) { return shape; }
				continue;
			}
		}
		const inside = shape.kind === 'ellipse'
			? (x / (shape.width / 2)) ** 2 + (y / (shape.height / 2)) ** 2 <= 1
			: Math.abs(x) <= shape.width / 2 && Math.abs(y) <= shape.height / 2;
		if (shape.locked && inside) return shape;
		if (shape.kind === 'frame') {
			if (inside && !deep && (shape.instance || shape.component?.kind === 'main')) { return shape; }
			if (inside || !shape.clip) {
				const child = hitTestCanvasShapes(shape.children, local, deep, vectorContours);
				if (child) { return child; }
			}
		}
		if (shape.kind === 'group' && deep) {
			const scale = shape.width / shape.contentWidth;
			const child = hitTestCanvasShapes(shape.children, { x: local.x / scale, y: local.y / scale }, true, vectorContours);
			if (child) { return child; }
		}
		if (inside) {
			return shape;
		}
	}
	return undefined;
}

function hitTestPath(shape: Extract<CanvasShape, { kind: 'path'; }>, point: CanvasPoint): boolean {
	for (const decorations of [canvasVariableStrokeContours(shape), canvasEndpointContours(shape)]) {
		if (decorations.length && hitTestPath({ ...shape, network: undefined, nodes: decorations[0].nodes, closed: true, subpaths: decorations.slice(1), strokeWidth: 0, widthPoints: undefined, strokeAlignment: 'center', fillRule: 'nonzero' }, point)) { return true; }
	}
	const sample = (contour: CanvasPathContour) => sampleCanvasContour(shape, contour);
	const inside = (contours: readonly (readonly CanvasPoint[])[]): boolean => {
		const winding = contours.reduce((sum, points) => sum + polygonWinding(points, point), 0);
		return shape.fillRule === 'evenodd' ? winding % 2 !== 0 : winding !== 0;
	};
	if (inside(canvasPathFillContours(shape).map(sample))) { return true; }
	for (const layer of canvasStrokeLayers(shape)) {
		const contours = layer.contours.map(sample), filled = inside(contours.filter((_, i) => layer.contours[i].closed));
		if (layer.alignment === 'inside' && !filled || layer.alignment === 'outside' && filled) { continue; }
		const tolerance = (shape.widthPoints?.length ? 0 : layer.width / 2) + 3;
		for (const points of contours) {
			if (points.length === 1 && Math.hypot(point.x - points[0].x, point.y - points[0].y) <= tolerance) return true;
			for (let i = 1; i < points.length; i++) {
				if (projectToSegment(point, points[i - 1], points[i]).distance <= tolerance) return true;
			}
		}
	}
	return false;
}
