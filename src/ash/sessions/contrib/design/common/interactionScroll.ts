import { getCanvasShapePath, flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { toCanvasLocal, type CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { interactionScrollScope, type InteractionFrame } from '../../canvasEditor/common/model/canvasInteractions.js';

export type InteractionScrollPositions = Readonly<Record<string, CanvasPoint>>;
const zero: CanvasPoint = Object.freeze({ x: 0, y: 0 });
export function interactionScrollFrames(shapes: readonly CanvasShape[]): readonly InteractionFrame[] {
	return flattenCanvasShapes(shapes).filter((shape): shape is InteractionFrame => shape.kind === 'frame' && !!shape.overflowDirection && shape.overflowDirection !== 'none');
}
function parentPoint(shape: CanvasShape, point: CanvasPoint): CanvasPoint {
	const x = (shape.kind === 'group' ? point.x * shape.width / shape.contentWidth : point.x) - shape.width / 2;
	const y = (shape.kind === 'group' ? point.y * shape.height / shape.contentHeight : point.y) - shape.height / 2;
	const angle = shape.rotation * Math.PI / 180;
	return { x: shape.x + shape.width / 2 + x * Math.cos(angle) - y * Math.sin(angle), y: shape.y + shape.height / 2 + x * Math.sin(angle) + y * Math.cos(angle) };
}

// Picker targets are direct children of scrolling frames. Wires can reach deeper descendants.
export function interactionScrollTargets(shapes: readonly CanvasShape[], source: string, direct = true): readonly CanvasShape[] {
	const owner = interactionScrollScope(shapes, source);
	const targets: CanvasShape[] = [];
	const visit = (shape: CanvasShape, inScroll: boolean) => {
		if (shape.visible === false) return;
		if (inScroll && shape.id !== source) targets.push(shape);
		if (shape.kind !== 'frame' && shape.kind !== 'group') return;
		const scrolling = shape.kind === 'frame' && !!shape.overflowDirection && shape.overflowDirection !== 'none';
		for (const child of shape.children) visit(child, scrolling || (!direct && inScroll));
	};
	if (owner) visit(owner, false);
	return targets;
}

function localPoint(shape: CanvasShape, point: CanvasPoint): CanvasPoint {
	const local = toCanvasLocal(shape, point);
	return shape.kind === 'group' ? { x: local.x * shape.contentWidth / shape.width, y: local.y * shape.contentHeight / shape.height } : local;
}
function corners(shape: CanvasShape): readonly CanvasPoint[] {
	const width = shape.kind === 'group' ? shape.contentWidth : shape.width, height = shape.kind === 'group' ? shape.contentHeight : shape.height;
	return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }].map(point => parentPoint(shape, point));
}
/** A nested viewport contributes its bounds, not the independently scrollable content behind it. */
export function interactionScrollRange(frame: InteractionFrame): CanvasPoint {
	const extent = (shape: CanvasShape): readonly CanvasPoint[] => {
		if (shape.visible === false || shape.scrollPosition === 'fixed') { return []; }
		const own = corners(shape);
		if (shape.kind === 'group' || shape.kind === 'frame' && !shape.clip && (!shape.overflowDirection || shape.overflowDirection === 'none')) { return [...own, ...shape.children.flatMap(extent).map(point => parentPoint(shape, point))]; }
		return own;
	};
	const points = frame.children.flatMap(extent);
	return { x: frame.overflowDirection === 'horizontal' || frame.overflowDirection === 'both' ? Math.max(0, ...points.map(point => point.x - frame.width)) : 0, y: frame.overflowDirection === 'vertical' || frame.overflowDirection === 'both' ? Math.max(0, ...points.map(point => point.y - frame.height)) : 0 };
}
export function interactionScrollOffset(frame: InteractionFrame, positions: InteractionScrollPositions): CanvasPoint {
	const range = interactionScrollRange(frame), value = positions[frame.id] ?? zero;
	return { x: Math.max(0, Math.min(range.x, value.x)), y: Math.max(0, Math.min(range.y, value.y)) };
}

/** Geometry is derived for playback only. Sticky layers keep paint order and their direct parent's bounds. */
export function applyInteractionScroll(frame: InteractionFrame, positions: InteractionScrollPositions): InteractionFrame {
	type Viewport = { origin: CanvasPoint; compensation: CanvasPoint; vertical: boolean; owner: boolean; };
	const visit = (shape: CanvasShape, inherited?: Viewport): CanvasShape => {
		if (shape.kind !== 'frame' && shape.kind !== 'group') { return shape; }
		const scrolls = shape.kind === 'frame' && shape.overflowDirection && shape.overflowDirection !== 'none';
		const offset = scrolls ? interactionScrollOffset(shape as InteractionFrame, positions) : zero;
		const viewport: Viewport | undefined = scrolls ? { origin: zero, compensation: offset, vertical: shape.overflowDirection !== 'horizontal', owner: true } : inherited;
		const height = shape.kind === 'group' ? shape.contentHeight : shape.height;
		const children = shape.children.map(child => {
			let x = child.x - offset.x, y = child.y - offset.y;
			const fixed = child.scrollPosition === 'fixed' && (!('autoLayout' in shape) || !shape.autoLayout || child.layoutPositioning === 'absolute');
			if (viewport && fixed) { x += viewport.compensation.x; y += viewport.compensation.y; }
			else if (viewport?.vertical && child.scrollPosition === 'sticky') { y += Math.max(0, Math.min(viewport.origin.y - y, viewport.owner ? Infinity : height - child.height - y)); }
			const placed = { ...child, x, y };
			let next: Viewport | undefined;
			if (viewport && !fixed) {
				const origin = localPoint(placed, viewport.origin), a = localPoint(placed, zero), b = localPoint(placed, { x: viewport.compensation.x - (x - child.x + offset.x), y: viewport.compensation.y - (y - child.y + offset.y) });
				next = { origin, compensation: { x: b.x - a.x, y: b.y - a.y }, vertical: viewport.vertical, owner: false };
			}
			return visit(placed, next);
		});
		return { ...shape, children: [...children.filter(child => child.scrollPosition !== 'fixed'), ...children.filter(child => child.scrollPosition === 'fixed')] };
	};
	return visit(frame) as InteractionFrame;
}

/** Resolve inner viewports first so ancestors scroll to the target's resulting visual position. */
export function interactionScrollTo(frame: InteractionFrame, target: string, positions: InteractionScrollPositions): InteractionScrollPositions {
	const path = getCanvasShapePath([frame], target);
	if (!path.length || path.some(shape => shape.visible === false) || path.at(-1)?.scrollPosition === 'fixed') { return positions; }
	let result = positions;
	for (const ancestor of path.slice(0, -1).reverse()) {
		if (ancestor.scrollPosition === 'fixed' && (ancestor.kind !== 'frame' || !ancestor.overflowDirection || ancestor.overflowDirection === 'none')) { break; }
		if (ancestor.kind !== 'frame' || !ancestor.overflowDirection || ancestor.overflowDirection === 'none') { continue; }
		const visual = applyInteractionScroll(ancestor, { ...result, [ancestor.id]: zero });
		const local = getCanvasShapePath([visual], target).slice(1);
		let points = corners(local.at(-1)!);
		for (const parent of local.slice(0, -1).reverse()) { points = points.map(point => parentPoint(parent, point)); }
		result = { ...result, [ancestor.id]: interactionScrollOffset(ancestor, { [ancestor.id]: { x: Math.min(...points.map(point => point.x)), y: Math.min(...points.map(point => point.y)) } }) };
		if (ancestor.scrollPosition === 'fixed') { break; }
	}
	return result;
}

/** Clipping also limits keyboard hotspots; invisible controls must not receive focus. */
export function interactionVisibleShapes(frame: InteractionFrame): readonly CanvasShape[] {
	return flattenCanvasShapes([frame]).filter(shape => {
		const path = getCanvasShapePath([frame], shape.id);
		if (path.some(item => item.visible === false)) { return false; }
		let points = corners(shape);
		for (const parent of path.slice(0, -1).reverse()) {
			if (parent.kind === 'frame' && (parent.clip || parent === frame) && (Math.max(...points.map(point => point.x)) <= 0 || Math.min(...points.map(point => point.x)) >= parent.width || Math.max(...points.map(point => point.y)) <= 0 || Math.min(...points.map(point => point.y)) >= parent.height)) { return false; }
			points = points.map(point => parentPoint(parent, point));
		}
		return true;
	});
}

/** Convert scroll input vectors through rotated frames and scaled groups without translating them. */
export function interactionScrollVector(path: readonly CanvasShape[], delta: CanvasPoint, toRoot = false): CanvasPoint {
	let result = delta;
	for (const shape of toRoot ? [...path].reverse() : path) {
		const transform = toRoot ? parentPoint : localPoint, a = transform(shape, zero), b = transform(shape, result);
		result = { x: b.x - a.x, y: b.y - a.y };
	}
	return result;
}
