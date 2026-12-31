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

export function cubicBezierPoint(start: CanvasPoint, outgoing: CanvasPoint, incoming: CanvasPoint, end: CanvasPoint, t: number): CanvasPoint {
	const [x, y] = canvasRuntime().cubicSamples(Float64Array.of(start.x, start.y, outgoing.x, outgoing.y, incoming.x, incoming.y, end.x, end.y), Float64Array.of(t));
	return { x, y };
}

/** De Casteljau subdivision keeps both halves on the original curve. */
export function splitCubicBezier(start: CanvasPoint, outgoing: CanvasPoint, incoming: CanvasPoint, end: CanvasPoint, t = .5): readonly [CubicBezier, CubicBezier] {
	const points = canvasRuntime().splitCubic(Float64Array.of(start.x, start.y, outgoing.x, outgoing.y, incoming.x, incoming.y, end.x, end.y), t);
	const at = (i: number) => ({ x: points[i], y: points[i + 1] });
	const anchor = at(6);
	return [[start, at(2), at(4), anchor], [anchor, at(8), at(10), end]];
}

export function projectToSegment(point: CanvasPoint, a: CanvasPoint, b: CanvasPoint): { t: number; distance: number; } {
	const [t, distance] = canvasRuntime().projectSegment(point.x, point.y, a.x, a.y, b.x, b.y);
	return { t, distance };
}

/** Adapt to the curve in design pixels. The length check also catches a curve doubling back along its chord. */
export function flattenCubicBezier(curve: CubicBezier, tolerance: number): CanvasPoint[] {
	const [a, b, c, d] = curve;
	const points = canvasRuntime().flattenCubic(new Float64Array([a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y]), tolerance);
	const result: CanvasPoint[] = [];
	for (let i = 0; i < points.length; i += 2) result.push({ x: points[i], y: points[i + 1] });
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
	const [x, y] = canvasRuntime().snapAngle(origin.x, origin.y, target.x, target.y, frame?.width ?? 1, frame?.height ?? 1, step);
	return { x, y };
}

export function canvasPointBounds(points: readonly CanvasPoint[], minimum = 0): CanvasBounds {
	const rows = new Float64Array(points.length * 2);
	for (let i = 0; i < points.length; i++) {
		rows[i * 2] = points[i].x;
		rows[i * 2 + 1] = points[i].y;
	}
	const [x, y, width, height] = canvasRuntime().pointBounds(rows, minimum);
	return { x, y, width, height };
}

/** Axis-aligned bounds include the rotated frame of every object. */
export function canvasBounds(shapes: readonly CanvasFrame[]): CanvasBounds {
	const frames = new Float64Array(shapes.length * 5);
	for (const [i, shape] of shapes.entries()) frames.set([shape.x, shape.y, shape.width, shape.height, shape.rotation], i * 5);
	const [x, y, width, height] = canvasRuntime().frameBounds(frames);
	return { x, y, width, height };
}

/** Each pane owns a separate camera. Measurements and pointer events use CSS pixels. */
export class CanvasViewport {
	private readonly camera = new (canvasRuntime().CanvasCamera)();
	public zoomLimits = { min: 0.2, max: 4 };
	public get scale(): number { return this.camera.scale; }
	public get panX(): number { return this.camera.panX; }
	public get panY(): number { return this.camera.panY; }

	public toWorld(point: CanvasPoint): CanvasPoint {
		const [x, y] = this.camera.world(point.x, point.y);
		return { x, y };
	}

	public panBy(x: number, y: number): void { this.camera.pan(x, y, false); }
	public panByStep(direction: CanvasPoint): void { this.camera.pan(direction.x, direction.y, true); }
	public clampZoom(scale: number): number { return canvasRuntime().CanvasCamera.clamp(scale, this.zoomLimits.min, this.zoomLimits.max); }

	public zoomByStep(point: CanvasPoint, step: -1 | 1): void {
		this.camera.zoomStep(point.x, point.y, step, this.zoomLimits.min, this.zoomLimits.max);
	}

	public zoomByWheel(point: CanvasPoint, deltaY: number): void {
		this.camera.wheel(point.x, point.y, deltaY, this.zoomLimits.min, this.zoomLimits.max);
	}

	public zoomAt(point: CanvasPoint, factor: number): void {
		this.camera.zoom(point.x, point.y, factor, this.zoomLimits.min, this.zoomLimits.max);
	}

	public reset(): void { this.camera.reset(); }
	public dispose(): void { this.camera.free(); }
	public [Symbol.dispose](): void { this.dispose(); }

	public static fitScale(bounds: CanvasBounds, width: number, height: number, padding: CanvasPoint): number {
		return canvasRuntime().CanvasCamera.fitScale(bounds.width, bounds.height, width, height, padding.x, padding.y);
	}

	public fitBounds(bounds: CanvasBounds, width: number, height: number, padding: CanvasPoint, limits = { min: 0.2, max: 1 }): void {
		this.camera.fit(Float64Array.of(bounds.x, bounds.y, bounds.width, bounds.height, limits.min, limits.max), width, height, padding.x, padding.y);
	}
}
