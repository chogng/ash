import { canvasRuntime } from './engine/canvasRuntime.js';

export interface CanvasPoint {
	readonly x: number;
	readonly y: number;
}

export interface CanvasBounds extends CanvasPoint {
	readonly width: number;
	readonly height: number;
}

export interface CanvasFrame extends CanvasBounds {
	/** Clockwise degrees around the frame center. */
	readonly rotation: number;
}

function frameValues({ x, y, width, height, rotation }: CanvasFrame): Float64Array {
	return Float64Array.of(x, y, width, height, rotation);
}

export function rotateCanvasDelta({ x, y }: CanvasPoint, degrees: number, scale = 1): CanvasPoint {
	const [dx, dy] = canvasRuntime().parentDelta(degrees, scale, x, y);
	return { x: dx, y: dy };
}

/** Offset in the frame's axes, measured in pixels from its center. */
export function canvasPointFromCenter(frame: CanvasFrame, dx: number, dy: number): CanvasPoint {
	const offset = rotateCanvasDelta({ x: dx, y: dy }, frame.rotation);
	return { x: frame.x + frame.width / 2 + offset.x, y: frame.y + frame.height / 2 + offset.y };
}

/** Returns pixels relative to the unrotated frame's top-left corner. */
export function toCanvasLocal(frame: CanvasFrame, point: CanvasPoint): CanvasPoint {
	const [x, y] = canvasRuntime().localPoint(frameValues(frame), point.x, point.y);
	return { x, y };
}

function readFrame([x, y, width, height, rotation]: Float64Array): CanvasFrame {
	return { x, y, width, height, rotation };
}

export function placeCanvasFrame(parent: CanvasFrame, child: CanvasFrame, scale: number): CanvasFrame {
	return readFrame(canvasRuntime().placeFrame(frameValues(parent), frameValues(child), scale));
}

export function relativeCanvasFrame(parent: CanvasFrame, child: CanvasFrame, scale: number): CanvasFrame {
	return readFrame(canvasRuntime().relativeFrame(frameValues(parent), frameValues(child), scale));
}

export function scaleCanvasFrame(shape: CanvasFrame, center: CanvasPoint, scale: number): CanvasFrame {
	return readFrame(canvasRuntime().scaleFrame(frameValues(shape), center.x, center.y, scale));
}

export function resizeCanvasFrame(frame: CanvasFrame, corner: CanvasPoint, delta: CanvasPoint, proportional: boolean): CanvasBounds {
	const [x, y, width, height] = canvasRuntime().resizeFrame(frameValues(frame), delta.x, delta.y, corner.x, corner.y, proportional);
	return { x, y, width, height };
}

export type CubicBezier = readonly [CanvasPoint, CanvasPoint, CanvasPoint, CanvasPoint];

/** De Casteljau subdivision keeps both halves on the original curve. */
export function splitCubicBezier(start: CanvasPoint, outgoing: CanvasPoint, incoming: CanvasPoint, end: CanvasPoint, t = .5): readonly [CubicBezier, CubicBezier] {
	const lerp = (a: CanvasPoint, b: CanvasPoint) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
	const a = lerp(start, outgoing), b = lerp(outgoing, incoming), c = lerp(incoming, end);
	const d = lerp(a, b), e = lerp(b, c), anchor = lerp(d, e);
	return [[start, a, d, anchor], [anchor, e, c, end]];
}

export function cubicBezierPoint(start: CanvasPoint, outgoing: CanvasPoint, incoming: CanvasPoint, end: CanvasPoint, t: number): CanvasPoint {
	const u = 1 - t;
	return {
		x: u ** 3 * start.x + 3 * u ** 2 * t * outgoing.x + 3 * u * t ** 2 * incoming.x + t ** 3 * end.x,
		y: u ** 3 * start.y + 3 * u ** 2 * t * outgoing.y + 3 * u * t ** 2 * incoming.y + t ** 3 * end.y,
	};
}

export function projectToSegment(point: CanvasPoint, a: CanvasPoint, b: CanvasPoint): { t: number; distance: number; } {
	const [t, distance] = canvasRuntime().projectSegment(point.x, point.y, a.x, a.y, b.x, b.y);
	return { t, distance };
}

/** Adapt to the curve in design pixels. The length check also catches a curve doubling back along its chord. */
export function flattenCubicBezier(curve: CubicBezier, tolerance: number): CanvasPoint[] {
	const result = [curve[0]];
	const visit = (segment: CubicBezier, depth: number): void => {
		const [a, b, c, d] = segment;
		const chord = Math.hypot(d.x - a.x, d.y - a.y);
		const polygon = Math.hypot(b.x - a.x, b.y - a.y) + Math.hypot(c.x - b.x, c.y - b.y) + Math.hypot(d.x - c.x, d.y - c.y);
		if (depth >= 12 || polygon - chord <= tolerance * .4 &&
			projectToSegment(b, a, d).distance <= tolerance && projectToSegment(c, a, d).distance <= tolerance) {
			result.push(d);
			return;
		}
		const [left, right] = splitCubicBezier(...segment);
		visit(left, depth + 1);
		visit(right, depth + 1);
	};
	visit(curve, 0);
	return result;
}

/** Signed crossings add across contours. Their parity also gives the even-odd fill. */
export function polygonWinding(polygon: readonly CanvasPoint[], point: CanvasPoint): number {
	const points = new Float64Array(2 * polygon.length);
	for (const [i, p] of polygon.entries()) {
		points[i * 2] = p.x;
		points[i * 2 + 1] = p.y;
	}
	return canvasRuntime().polygonWinding(points, point.x, point.y);
}

/** Snap in document pixels, even when the handle is stored relative to a non-square frame. */
export function snapCanvasAngle(origin: CanvasPoint, target: CanvasPoint, frame?: Pick<CanvasBounds, 'width' | 'height'>, step = Math.PI / 4): CanvasPoint {
	const width = frame?.width ?? 1, height = frame?.height ?? 1;
	const dx = (target.x - origin.x) * width, dy = (target.y - origin.y) * height;
	const angle = Math.round(Math.atan2(dy, dx) / step) * step;
	const length = Math.hypot(dx, dy);
	return { x: origin.x + Math.cos(angle) * length / width, y: origin.y + Math.sin(angle) * length / height };
}

export function canvasPointBounds(points: readonly CanvasPoint[], minimum = 0): CanvasBounds {
	if (!points.length) return { x: 0, y: 0, width: 1, height: 1 };
	let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
	for (const point of points) {
		x = Math.min(x, point.x);
		y = Math.min(y, point.y);
		right = Math.max(right, point.x);
		bottom = Math.max(bottom, point.y);
	}
	return { x, y, width: Math.max(minimum, right - x), height: Math.max(minimum, bottom - y) };
}

/** Axis-aligned bounds include the rotated frame of every object. */
export function canvasBounds(shapes: readonly CanvasFrame[]): CanvasBounds {
	const frames = new Float64Array(shapes.length * 5);
	for (const [i, shape] of shapes.entries()) frames.set([shape.x, shape.y, shape.width, shape.height, shape.rotation], i * 5);
	const [x, y, width, height] = canvasRuntime().frameBounds(frames);
	return { x, y, width, height };
}

/** Viewport and world coordinates use CSS pixels; display density does not change the document. */
export class CanvasViewport {
	public scale = 1;
	public panX = 0;
	public panY = 0;
	public zoomLimits = { min: 0.2, max: 4 };

	public toWorld(point: CanvasPoint): CanvasPoint {
		return { x: (point.x - this.panX) / this.scale, y: (point.y - this.panY) / this.scale };
	}

	public panBy(x: number, y: number): void {
		this.panX += x;
		this.panY += y;
	}

	public clampZoom(scale: number): number {
		return Math.min(this.zoomLimits.max, Math.max(this.zoomLimits.min, scale));
	}

	public zoomAt(point: CanvasPoint, factor: number): void {
		const nextScale = this.clampZoom(this.scale * factor);
		const world = this.toWorld(point);
		this.panX = point.x - world.x * nextScale;
		this.panY = point.y - world.y * nextScale;
		this.scale = nextScale;
	}

	public reset(): void {
		this.scale = 1;
		this.panX = 0;
		this.panY = 0;
	}

	public static fitScale(bounds: CanvasBounds, width: number, height: number, padding: CanvasPoint): number {
		return Math.min((width - 2 * padding.x) / bounds.width, (height - 2 * padding.y) / bounds.height);
	}

	/** Centers content in the usable area; callers own the insets occupied by their editor controls. */
	public fitBounds(bounds: CanvasBounds, width: number, height: number, padding: CanvasPoint, limits = { min: 0.2, max: 1 }): void {
		this.scale = Math.max(limits.min, Math.min(limits.max, CanvasViewport.fitScale(bounds, width, height, padding)));
		this.panX = width / 2 - (bounds.x + bounds.width / 2) * this.scale;
		this.panY = height / 2 - (bounds.y + bounds.height / 2) * this.scale;
	}
}
