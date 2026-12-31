import type { CanvasPoint } from './canvasGeometry.js';

export function cubicBezierPoint(start: CanvasPoint, outgoing: CanvasPoint, incoming: CanvasPoint, end: CanvasPoint, t: number): CanvasPoint {
	const u = 1 - t;
	return {
		x: u ** 3 * start.x + 3 * u ** 2 * t * outgoing.x + 3 * u * t ** 2 * incoming.x + t ** 3 * end.x,
		y: u ** 3 * start.y + 3 * u ** 2 * t * outgoing.y + 3 * u * t ** 2 * incoming.y + t ** 3 * end.y,
	};
}
