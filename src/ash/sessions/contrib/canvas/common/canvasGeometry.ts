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

export function cubicBezierPoint(start: CanvasPoint, outgoing: CanvasPoint, incoming: CanvasPoint, end: CanvasPoint, t: number): CanvasPoint {
	const u = 1 - t;
	return {
		x: u ** 3 * start.x + 3 * u ** 2 * t * outgoing.x + 3 * u * t ** 2 * incoming.x + t ** 3 * end.x,
		y: u ** 3 * start.y + 3 * u ** 2 * t * outgoing.y + 3 * u * t ** 2 * incoming.y + t ** 3 * end.y,
	};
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
