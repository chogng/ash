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

export function rotateCanvasDelta({ x, y }: CanvasPoint, degrees: number): CanvasPoint {
	const radians = degrees * Math.PI / 180;
	const cos = Math.cos(radians), sin = Math.sin(radians);
	return { x: x * cos - y * sin, y: x * sin + y * cos };
}

/** Offset in the frame's axes, measured in pixels from its center. */
export function canvasPointFromCenter(frame: CanvasFrame, dx: number, dy: number): CanvasPoint {
	const offset = rotateCanvasDelta({ x: dx, y: dy }, frame.rotation);
	return { x: frame.x + frame.width / 2 + offset.x, y: frame.y + frame.height / 2 + offset.y };
}

/** Returns pixels relative to the unrotated frame's top-left corner. */
export function toCanvasLocal(frame: CanvasFrame, point: CanvasPoint): CanvasPoint {
	const offset = rotateCanvasDelta({ x: point.x - frame.x - frame.width / 2, y: point.y - frame.y - frame.height / 2 }, -frame.rotation);
	return { x: offset.x + frame.width / 2, y: offset.y + frame.height / 2 };
}

export function placeCanvasFrame(parent: CanvasFrame, child: CanvasFrame, scale: number): CanvasFrame {
	const center = canvasPointFromCenter(parent, (child.x + child.width / 2) * scale - parent.width / 2, (child.y + child.height / 2) * scale - parent.height / 2);
	const width = child.width * scale, height = child.height * scale;
	return { x: center.x - width / 2, y: center.y - height / 2, width, height, rotation: parent.rotation + child.rotation };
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
	let winding = 0;
	for (let i = 0; i < polygon.length; i++) {
		const a = polygon[i], b = polygon[(i + 1) % polygon.length];
		if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) {
			winding += b.y > a.y ? 1 : -1;
		}
	}
	return winding;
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
	const corners: CanvasPoint[] = [];
	for (const shape of shapes) {
		const radians = shape.rotation * Math.PI / 180;
		const sin = Math.abs(Math.sin(radians)), cos = Math.abs(Math.cos(radians));
		const dx = (shape.width * cos + shape.height * sin) / 2;
		const dy = (shape.width * sin + shape.height * cos) / 2;
		const x = shape.x + shape.width / 2, y = shape.y + shape.height / 2;
		corners.push({ x: x - dx, y: y - dy }, { x: x + dx, y: y + dy });
	}
	return canvasPointBounds(corners);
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
