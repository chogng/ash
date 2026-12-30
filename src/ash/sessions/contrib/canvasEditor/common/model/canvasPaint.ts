import { isCanvasOption } from './canvasShapes.js';
import { isFiniteNumber, clamp } from '../../../../../base/common/numbers.js';
import { isRecord } from '../../../../../base/common/types.js';
import { generateUuid, isUUID } from '../../../../../base/common/uuid.js';
import { localize, localize2 } from '../../../../../nls.js';
import type { CanvasPoint } from '../canvasGeometry.js';
import type { CanvasShape } from './canvasDocument.js';

const blendNames = {
	normal: localize2('sessions.design.blendNormal', 'Normal'),
	darken: localize2('sessions.design.blendDarken', 'Darken'),
	multiply: localize2('sessions.design.blendMultiply', 'Multiply'),
	'plus-darker': localize2('sessions.design.blendPlusDarker', 'Plus darker'),
	'color-burn': localize2('sessions.design.blendBurn', 'Color burn'),
	lighten: localize2('sessions.design.blendLighten', 'Lighten'),
	screen: localize2('sessions.design.blendScreen', 'Screen'),
	'plus-lighter': localize2('sessions.design.blendPlusLighter', 'Plus lighter'),
	'color-dodge': localize2('sessions.design.blendDodge', 'Color dodge'),
	overlay: localize2('sessions.design.blendOverlay', 'Overlay'),
	'soft-light': localize2('sessions.design.blendSoft', 'Soft light'),
	'hard-light': localize2('sessions.design.blendHard', 'Hard light'),
	difference: localize2('sessions.design.blendDifference', 'Difference'),
	exclusion: localize2('sessions.design.blendExclusion', 'Exclusion'),
	hue: localize2('sessions.design.blendHue', 'Hue'),
	saturation: localize2('sessions.design.blendSaturation', 'Saturation'),
	color: localize2('sessions.design.blendColor', 'Color'),
	luminosity: localize2('sessions.design.blendLuminosity', 'Luminosity'),
};
export type CanvasBlendMode = keyof typeof blendNames;
export const canvasBlendModes = Object.keys(blendNames) as readonly CanvasBlendMode[];

export function canvasBlendLabel(mode: CanvasBlendMode | 'pass-through'): string {
	return mode === 'pass-through' ? localize('sessions.design.blendPass', 'Pass through') : blendNames[mode].value;
}

interface CanvasGradientStop {
	readonly id: string;
	readonly position: number;
	readonly color: string;
}
export type CanvasPaint = {
	readonly id: string;
	readonly visible?: boolean;
	readonly opacity?: number;
	readonly blendMode?: CanvasBlendMode;
} & ({
	readonly type: 'solid';
	readonly color: string;
} | {
	readonly type: 'linear' | 'radial' | 'angular' | 'diamond';
	readonly stops: readonly CanvasGradientStop[];
	/** Three normalized handles map the gradient's origin and two unit axes into the layer. */
	readonly handles: readonly [CanvasPoint, CanvasPoint, CanvasPoint];
});

type Gradient = Exclude<CanvasPaint, { type: 'solid'; }>;
export const maxGradientStops = 256;

export function isCanvasColor(value: unknown): value is string {
	return typeof value === 'string' && /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/iu.test(value);
}
const fail = (): never => {
	throw new TypeError(localize('sessions.design.invalidPaint', 'Invalid design fill, gradient, or blend mode'));
};

export function parseCanvasPaints(value: unknown): readonly CanvasPaint[] {
	if (!Array.isArray(value) || value.length > 64) {
		return fail();
	}
	const ids = new Set<string>();
	return value.map(paint => {
		if (!isRecord(paint) ||
			typeof paint.id !== 'string' || !isUUID(paint.id) ||
			ids.has(paint.id) ||
			!isCanvasOption(paint.type, ['solid', 'linear', 'radial', 'angular', 'diamond']) ||
			Object.keys(paint).some(key => !['id', 'type', 'visible', 'opacity', 'blendMode', ...(paint.type === 'solid' ? ['color'] : ['stops', 'handles'])].includes(key)) ||
			paint.visible !== undefined && typeof paint.visible !== 'boolean' ||
			paint.opacity !== undefined && (!isFiniteNumber(paint.opacity) ||
				paint.opacity < 0 ||
				paint.opacity > 1) ||
			paint.blendMode !== undefined && !canvasBlendModes.includes(paint.blendMode as CanvasBlendMode)) {
			return fail();
		}
		ids.add(paint.id);
		const base = {
			id: paint.id,
			...(paint.visible !== undefined ? { visible: paint.visible as boolean } : {}),
			...(paint.opacity !== undefined ? { opacity: paint.opacity as number } : {}),
			...(paint.blendMode !== undefined ? { blendMode: paint.blendMode as CanvasBlendMode } : {})
		};
		if (paint.type === 'solid') {
			if (!isCanvasColor(paint.color)) {
				return fail();
			}
			return { ...base, type: 'solid', color: paint.color };
		}
		if (!Array.isArray(paint.handles) || paint.handles.length !== 3 || !Array.isArray(paint.stops) || paint.stops.length < 2 || paint.stops.length > maxGradientStops) {
			return fail();
		}
		const handles = Array.from(paint.handles, p => {
			if (!isRecord(p) || Object.keys(p).some(key => !['x', 'y'].includes(key)) || !isFiniteNumber(p.x) || !isFiniteNumber(p.y)) return fail();
			return { x: p.x, y: p.y };
		});
		if (!validHandles(handles)) return fail();
		const stopIds = new Set<string>();
		let position = -1;
		const stops = paint.stops.map(stop => {
			if (!isRecord(stop) ||
				Object.keys(stop).some(key => !['id', 'position', 'color'].includes(key)) ||
				typeof stop.id !== 'string' || !isUUID(stop.id) ||
				stopIds.has(stop.id) ||
				!isFiniteNumber(stop.position) ||
				stop.position < position ||
				stop.position < 0 ||
				stop.position > 1 ||
				!isCanvasColor(stop.color)) {
				return fail();
			}
			position = stop.position;
			stopIds.add(stop.id);
			return { id: stop.id, position: stop.position, color: stop.color };
		});
		return { ...base, type: paint.type as Exclude<CanvasPaint['type'], 'solid'>, handles, stops };
	});
}
/** Explicit stacks are authoritative; absent stacks keep legacy single-color files editable without migration. Topmost paint is first. */

export function canvasPaints(shape: Pick<CanvasShape, 'fill' | 'fills' | 'id'>): readonly CanvasPaint[] {
	return shape.fills ?? [{ id: shape.id, type: 'solid', color: shape.fill }];
}

// A library update can replace the selected paint or stop while the inspector stays open.
export function getCanvasPaint(shape: CanvasShape, id: string | undefined): CanvasPaint | undefined {
	const paints = canvasPaints(shape);
	return paints.find(paint => paint.id === id) ?? paints[0];
}

export function getCanvasGradientStop(paint: Gradient, id: string | undefined): CanvasGradientStop {
	return paint.stops.find(stop => stop.id === id) ?? paint.stops[0];
}

export function withCanvasPaint(shape: CanvasShape, paint: CanvasPaint): CanvasShape {
	return { ...shape, fills: canvasPaints(shape).map(item => item.id === paint.id ? paint : item) };
}

export function createCanvasPaint(type: CanvasPaint['type'], color = '#808080'): CanvasPaint {
	const id = generateUuid();
	return type === 'solid' ? { id, type, color } : {
		id,
		type,
		stops: [{ id: generateUuid(), position: 0, color }, { id: generateUuid(), position: 1, color: '#ffffff' }],
		handles: type === 'linear' ? [{ x: 0, y: .5 }, { x: 1, y: .5 }, { x: 0, y: 1.5 }] : [{ x: .5, y: .5 }, { x: 1, y: .5 }, { x: .5, y: 1 }]
	};
}

function validHandles(points: readonly CanvasPoint[]): points is Gradient['handles'] {
	if (points.length !== 3 || !points.every(p => Math.abs(p.x) <= 10000 && Math.abs(p.y) <= 10000)) return false;
	const [a, b, c] = points;
	return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) >= 1e-8;
}

/** Dragging the origin translates both axes. Numeric fields edit one handle at a time. */
export function moveCanvasGradientHandle(paint: Gradient, index: number, position: CanvasPoint, translateOrigin = false): Gradient | undefined {
	if (!Number.isInteger(index) || index < 0 || index >= paint.handles.length) return undefined;
	const handles = [...paint.handles];
	if (index === 0 && translateOrigin) {
		const [origin, x, y] = paint.handles;
		const translate = (p: CanvasPoint) => ({ x: p.x + position.x - origin.x, y: p.y + position.y - origin.y });
		handles[1] = translate(x);
		handles[2] = translate(y);
	}
	handles[index] = position;
	return validHandles(handles) ? { ...paint, handles } : undefined;
}

export function moveCanvasGradientStop(paint: Gradient, id: string, position: number): Gradient {
	const stops = paint.stops.map(stop => stop.id === id ? { ...stop, position: clamp(position, 0, 1) } : stop);
	return { ...paint, stops: stops.sort((a, b) => a.position - b.position) };
}

export function addCanvasGradientStop(paint: Gradient, position: number) {
	if (paint.stops.length >= maxGradientStops) return undefined;
	const value = clamp(position, 0, 1);
	const color = '#' + sampleCanvasPaint(paint, value).map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');
	const stop = { id: generateUuid(), position: value, color };
	const stops = [...paint.stops, stop].sort((a, b) => a.position - b.position);
	return { paint: { ...paint, stops }, stop };
}

export function canvasGradientPosition(paint: Gradient, point: CanvasPoint): number {
	const [a, b, c] = paint.handles, xx = b.x - a.x, xy = b.y - a.y, yx = c.x - a.x, yy = c.y - a.y, determinant = xx * yy - xy * yx;
	const x = ((point.x - a.x) * yy - (point.y - a.y) * yx) / determinant, y = ((point.y - a.y) * xx - (point.x - a.x) * xy) / determinant;
	return paint.type === 'linear' ? x : paint.type === 'radial' ? Math.hypot(x, y) : paint.type === 'diamond' ? Math.abs(x) + Math.abs(y) : ((Math.atan2(y, x) / (2 * Math.PI)) % 1 + 1) % 1;
}
function rgba(color: string): readonly number[] {
	return [parseInt(color.slice(1, 3), 16), parseInt(color.slice(3, 5), 16), parseInt(color.slice(5, 7), 16), color.length === 9 ? parseInt(color.slice(7, 9), 16) : 255];
}
/** Premultiplied interpolation avoids dark fringes next to transparent stops; equal-position stops make a hard edge. */

export function sampleCanvasPaint(paint: CanvasPaint, position: number): readonly number[] {
	if (paint.type === 'solid') {
		return rgba(paint.color);
	}
	const stops = paint.stops;
	let low = 0, high = stops.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if (stops[middle].position <= position) {
			low = middle + 1;
		}
		else {
			high = middle;
		}
	}
	if (low === 0) {
		return rgba(stops[0].color);
	}
	if (low === stops.length) {
		return rgba(stops.at(-1)!.color);
	}
	const left = stops[low - 1];
	const right = stops[low];
	const a = rgba(left.color);
	const b = rgba(right.color);
	const t = (position - left.position) / (right.position - left.position);
	const alpha = a[3] * (1 - t) + b[3] * t;
	return [...[0, 1, 2].map(i => alpha ? (a[i] * a[3] * (1 - t) + b[i] * b[3] * t) / alpha : 0), alpha];
}

export function withCanvasPaintColor(shape: CanvasShape, paintId: string | undefined, stopId: string | undefined, color: string): CanvasShape {
	if (!shape.fills) {
		return { ...shape, fill: color };
	}
	if (!shape.fills.length) {
		return { ...shape, fills: [createCanvasPaint('solid', color)] };
	}
	const selected = getCanvasPaint(shape, paintId)!;
	if (selected.type === 'solid') return withCanvasPaint(shape, { ...selected, color });
	const selectedStop = getCanvasGradientStop(selected, stopId);
	return withCanvasPaint(shape, { ...selected, stops: selected.stops.map(stop => stop === selectedStop ? { ...stop, color } : stop) });
}
