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

/** Returns pixels relative to the unrotated frame's top-left corner. */
export function toCanvasLocal(frame: CanvasFrame, point: CanvasPoint): CanvasPoint {
	const radians = -frame.rotation * Math.PI / 180;
	const dx = point.x - frame.x - frame.width / 2;
	const dy = point.y - frame.y - frame.height / 2;
	return {
		x: dx * Math.cos(radians) - dy * Math.sin(radians) + frame.width / 2,
		y: dx * Math.sin(radians) + dy * Math.cos(radians) + frame.height / 2,
	};
}

/** Resize around the opposite corner. Both the delta and result are in the parent's coordinates. */
export function resizeCanvasFrame(frame: CanvasFrame, corner: CanvasPoint, delta: CanvasPoint, proportional: boolean): CanvasBounds {
	const angle = frame.rotation * Math.PI / 180;
	const cos = Math.cos(angle), sin = Math.sin(angle);
	const dw = corner.x * (delta.x * cos + delta.y * sin);
	const dh = corner.y * (delta.y * cos - delta.x * sin);
	let width = Math.max(1, frame.width + dw);
	let height = Math.max(1, frame.height + dh);
	if (proportional) {
		const factor = Math.max(1 / frame.width, 1 / frame.height, Math.abs(dw / frame.width) > Math.abs(dh / frame.height) ? width / frame.width : height / frame.height);
		width = frame.width * factor;
		height = frame.height * factor;
	}
	// The center moves half the dragged distance along each rotated axis.
	const dx = corner.x * (width - frame.width) / 2;
	const dy = corner.y * (height - frame.height) / 2;
	return {
		x: frame.x + (frame.width - width) / 2 + dx * cos - dy * sin,
		y: frame.y + (frame.height - height) / 2 + dx * sin + dy * cos,
		width, height,
	};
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
	const dx = b.x - a.x, dy = b.y - a.y;
	const x = point.x - a.x, y = point.y - a.y;
	const lengthSquared = dx * dx + dy * dy;
	const t = lengthSquared ? Math.max(0, Math.min(1, (x * dx + y * dy) / lengthSquared)) : 0;
	return { t, distance: Math.hypot(x - t * dx, y - t * dy) };
}

/** Signed crossings add across contours. Their parity also gives the even-odd fill. */
export function polygonWinding(polygon: readonly CanvasPoint[], point: CanvasPoint): number {
	let winding = 0;
	for (let i = 0; i < polygon.length; i++) {
		const a = polygon[i], b = polygon[(i + 1) % polygon.length];
		if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
			winding += b.y > a.y ? 1 : -1;
		}
	}
	return winding;
}

/** Axis-aligned bounds include the rotated frame of every object. */
export function canvasBounds(shapes: readonly CanvasFrame[]): CanvasBounds {
	if (shapes.length === 0) { return { x: 0, y: 0, width: 1, height: 1 }; }
	const points = shapes.flatMap(shape => {
		const radians = shape.rotation * Math.PI / 180;
		return [-1, 1].flatMap(x => [-1, 1].map(y => ({
			x: shape.x + shape.width / 2 + x * shape.width / 2 * Math.cos(radians) - y * shape.height / 2 * Math.sin(radians),
			y: shape.y + shape.height / 2 + x * shape.width / 2 * Math.sin(radians) + y * shape.height / 2 * Math.cos(radians),
		})));
	});
	const x = Math.min(...points.map(point => point.x));
	const y = Math.min(...points.map(point => point.y));
	return { x, y, width: Math.max(...points.map(point => point.x)) - x, height: Math.max(...points.map(point => point.y)) - y };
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
