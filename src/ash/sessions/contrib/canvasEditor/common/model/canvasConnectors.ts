import { structuralEquals } from '../../../../../base/common/equals.js';
import { canvasPointFromCenter, rotateCanvasDelta, cubicBezierPoint, toCanvasLocal, type CanvasPoint } from '../canvasGeometry.js';
import type { CanvasShape } from './canvasDocument.js';
import { canvasPathGeometry, type CanvasPath } from './canvasVector.js';
import { CanvasShapeIndex, canvasSlots } from './canvasShapes.js';

export interface CanvasConnector {
	readonly from: string;
	readonly to: string;
}

export function isCanvasConnector(shape: CanvasShape): shape is CanvasPath & { readonly connector: CanvasConnector; } {
	return shape.kind === 'path' && !!shape.connector;
}

/** Intersect a center line with a closed outline, including sloped sides and curved edges. */
function edgeFraction(shape: CanvasShape, axis: 'x' | 'y', sign: number): number {
	const path = shape.kind === 'group' && shape.children.length === 2 && shape.children[1].kind === 'text' ? shape.children[0] : shape;
	if (path.kind !== 'path' || !path.closed) { return .5; }
	const contours = [path, ...(path.subpaths ?? [])].filter(contour => contour.closed);
	if (contours.reduce((n, contour) => n + contour.nodes.length, 0) > 64) { return .5; }
	const cross = axis === 'x' ? 'y' : 'x';
	// A multi-part symbol can leave room for its label below the outline.
	const center = { x: .5, y: .5 };
	let factor = 1;
	if (shape.kind === 'group') {
		if (axis === 'y' && sign > 0 && path.height < shape.contentHeight) { return .5; }
		center.x = (shape.contentWidth / 2 - path.x) / path.width;
		center.y = (shape.contentHeight / 2 - path.y) / path.height;
		factor = axis === 'x' ? path.width / shape.contentWidth : path.height / shape.contentHeight;
	}
	let extent = 0;
	for (const { nodes } of contours) {
		for (let i = 0; i < nodes.length; i++) {
			const a = nodes[i], b = nodes[(i + 1) % nodes.length];
			const values = [a[cross], a.outgoing[cross], b.incoming[cross], b[cross]];
			if (Math.min(...values) > center[cross] || Math.max(...values) < center[cross]) { continue; }
			let prev: CanvasPoint = a;
			for (let step = 1; step <= 16; step++) {
				const next = cubicBezierPoint(a, a.outgoing, b.incoming, b, step / 16);
				if ((prev[cross] <= center[cross]) !== (next[cross] <= center[cross])) {
					const t = (center[cross] - prev[cross]) / (next[cross] - prev[cross]);
					extent = Math.max(extent, sign * factor * (prev[axis] + t * (next[axis] - prev[axis]) - center[axis]));
				}
				prev = next;
			}
		}
	}
	return extent || .5;
}

/** Pick the facing sides on the axis with the most space between the two objects. */
export function connectorRoute(from: CanvasShape, to: CanvasShape): readonly CanvasPoint[] {
	const dx = to.x + to.width / 2 - from.x - from.width / 2;
	const dy = to.y + to.height / 2 - from.y - from.height / 2;
	const horizontal = Math.abs(dx) - (from.width + to.width) / 2 >= Math.abs(dy) - (from.height + to.height) / 2;
	const direction = Math.sign(horizontal ? dx : dy) || 1;
	const port = (frame: CanvasShape, sign: number): CanvasPoint => {
		const { x: localX, y: localY } = rotateCanvasDelta(horizontal ? { x: 1, y: 0 } : { x: 0, y: 1 }, -frame.rotation);
		const axis = Math.abs(localX) >= Math.abs(localY) ? 'x' : 'y';
		const side = sign * Math.sign(axis === 'x' ? localX : localY);
		const distance = side * edgeFraction(frame, axis, side);
		const x = axis === 'x' ? distance * frame.width : 0;
		const y = axis === 'y' ? distance * frame.height : 0;
		return canvasPointFromCenter(frame, x, y);
	};
	const a = port(from, direction), b = port(to, -direction);
	if (Math.abs(a.y - b.y) < 1 || Math.abs(a.x - b.x) < 1) { return [a, b]; }
	const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
	return horizontal ? [a, { x, y: a.y }, { x, y: b.y }, b] : [a, { x: a.x, y }, { x: b.x, y }, b];
}

/** Materialize the same path for drag previews, history, hit testing and export. */
export function resolveCanvasConnectors(shapes: readonly CanvasShape[]): readonly CanvasShape[] {
	const hasConnector = (shape: CanvasShape): boolean => isCanvasConnector(shape) || ((shape.kind === 'group' || shape.kind === 'frame') && shape.children.some(hasConnector));
	if (!shapes.some(hasConnector)) { return shapes; }
	const entries = new CanvasShapeIndex(canvasSlots(shapes));
	const siblings = (items: readonly CanvasShape[]): readonly CanvasShape[] => {
		let next: CanvasShape[] | undefined;
		for (let i = 0; i < items.length; i++) {
			const shape = resolve(items[i]);
			if (shape !== items[i]) next ??= items.slice(0, i);
			if (shape) next?.push(shape);
		}
		return next ?? items;
	};
	const resolve = (shape: CanvasShape): CanvasShape | undefined => {
		if (shape.kind === 'frame' || shape.kind === 'group') {
			const children = siblings(shape.children);
			if (children === shape.children) return shape;
			return children.length || shape.kind === 'frame' ? { ...shape, children } : undefined;
		}
		if (!isCanvasConnector(shape)) { return shape; }
		if (shape.closed || shape.network || shape.subpaths) {
			// Explicit conversion to a different vector type ends automatic routing.
			const { connector: _connector, ...path } = shape;
			return path;
		}
		const from = entries.get(shape.connector.from)?.world, to = entries.get(shape.connector.to)?.world;
		if (!from || !to || isCanvasConnector(from) || isCanvasConnector(to)) { return undefined; }
		const entry = entries.get(shape.id)!;
		const parent = entry.parent && entries.get(entry.parent.id)!.world;
		const points = connectorRoute(from, to).map(point => {
			if (!parent) { return point; }
			const local = toCanvasLocal(parent, point);
			return { x: local.x / entry.parentScale, y: local.y / entry.parentScale };
		});
		const geometry = canvasPathGeometry(points, shape.nodes[0]?.endpoint, shape.nodes.at(-1)?.endpoint);
		if (geometry.x === shape.x && geometry.y === shape.y && geometry.width === shape.width && geometry.height === shape.height &&
			geometry.rotation === shape.rotation && structuralEquals(geometry.nodes, shape.nodes)) return shape;
		return { ...shape, ...geometry };
	};
	return siblings(shapes);
}
