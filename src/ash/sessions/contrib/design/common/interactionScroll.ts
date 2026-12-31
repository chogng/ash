import { WeakCachedFunction } from '../../../../base/common/cache.js';
import { canvasRuntime } from '../../canvasEditor/common/engine/canvasRuntime.js';
import { canvasSlots, flattenCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasPoint } from '../../canvasEditor/common/canvasGeometry.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { interactionScrollScope, type InteractionFrame } from '../../canvasEditor/common/model/canvasInteractions.js';

export type InteractionScrollPositions = Readonly<Record<string, CanvasPoint>>;

export function interactionScrollFrames(shapes: readonly CanvasShape[]): readonly InteractionFrame[] {
	return flattenCanvasShapes(shapes).filter((shape): shape is InteractionFrame => shape.kind === 'frame' && !!shape.overflowDirection && shape.overflowDirection !== 'none');
}

const axes = { none: 0, horizontal: 1, vertical: 2, both: 3 };
const position = { scroll: 0, fixed: 4, sticky: 8 };
const stride = 11;
const frames = new WeakCachedFunction((root: InteractionFrame) => {
	const { flat, parents } = canvasSlots([root]);
	const rows = new Float64Array(stride * flat.length);
	const scrolling: number[] = [];
	for (let i = 0; i < flat.length; i++) {
		const shape = flat[i];
		const { x, y, width, height, rotation } = shape;
		const direction = axes[shape.overflowDirection ?? 'none'];
		if (direction) scrolling.push(i);
		const flags = direction | position[shape.scrollPosition ?? 'scroll'] | (shape.visible === false ? 64 : 0)
			| (shape.kind === 'frame' ? 16 | (shape.clip ? 32 : 0) | (shape.autoLayout ? 128 : 0) : 0)
			| (shape.layoutPositioning === 'absolute' ? 256 : 0) | (shape.kind === 'group' ? 512 : 0);
		rows.set([parents[i] ?? -1, x, y, width, height, rotation, shape.kind === 'group' ? shape.contentWidth : width,
		shape.kind === 'group' ? shape.contentHeight : height, flags], i * stride);
	}
	return { flat, parents, rows, scrolling };
});

function input(root: InteractionFrame, positions: InteractionScrollPositions) {
	const { flat, parents, rows, scrolling } = frames.get(root);
	let moved: Float64Array | undefined;
	for (const i of scrolling) {
		const point = positions[flat[i].id];
		if (!point) continue;
		moved ??= rows.slice();
		moved[stride * i + 9] = point.x;
		moved[stride * i + 10] = point.y;
	}
	return { flat, parents, rows: moved ?? rows };
}

function updated(flat: readonly CanvasShape[], positions: InteractionScrollPositions, updates: Float64Array): InteractionScrollPositions {
	if (!updates.length) return positions;
	const result = { ...positions };
	for (let i = 0; i < updates.length; i += 3) result[flat[updates[i]].id] = { x: updates[i + 1], y: updates[i + 2] };
	return result;
}

export function interactionScrollTargets(shapes: readonly CanvasShape[], source: string, direct = true): readonly CanvasShape[] {
	const owner = interactionScrollScope(shapes, source);
	if (!owner) return [];
	const { flat, rows } = frames.get(owner);
	return Array.from(canvasRuntime().scrollTargets(rows, flat.findIndex(shape => shape.id === source), direct), i => flat[i]);
}

const ranges = new WeakCachedFunction((frame: InteractionFrame) => {
	const [x, y] = canvasRuntime().scrollMetrics(frames.get(frame).rows);
	return Object.freeze({ x, y });
});
export function interactionScrollRange(frame: InteractionFrame): CanvasPoint { return ranges.get(frame); }

export function interactionScrollOffset(frame: InteractionFrame, positions: InteractionScrollPositions): CanvasPoint {
	const [, , x, y] = canvasRuntime().scrollMetrics(input(frame, positions).rows);
	return { x, y };
}

/** Rust supplies paint order and local poses. Keep rich layer data in the host. */
export function applyInteractionScroll(frame: InteractionFrame, positions: InteractionScrollPositions): InteractionFrame {
	const { flat, rows, parents } = input(frame, positions);
	const poses = canvasRuntime().scrollProjection(rows);
	const groups: CanvasShape[][] = [];
	let root: InteractionFrame | undefined;
	for (let i = 0; i < poses.length; i += 3) {
		const slot = poses[i], source = flat[slot], parent = parents[slot];
		const pose = { ...source, x: poses[i + 1], y: poses[i + 2] };
		const layer = 'children' in pose ? { ...pose, children: groups[slot] ??= [] } : pose;
		if (parent === undefined) root = layer as InteractionFrame;
		else (groups[parent] ??= []).push(layer);
	}
	return root!;
}

export function interactionScrollTo(frame: InteractionFrame, target: string, positions: InteractionScrollPositions): InteractionScrollPositions {
	const { flat, rows } = input(frame, positions);
	return updated(flat, positions, canvasRuntime().revealSlot(rows, flat.findIndex(shape => shape.id === target)));
}

export function interactionScrollBy(frame: InteractionFrame, target: string, positions: InteractionScrollPositions, delta: CanvasPoint, edge?: boolean): InteractionScrollPositions {
	const { flat, rows } = input(frame, positions);
	return updated(flat, positions, canvasRuntime().scrollBy(rows, flat.findIndex(shape => shape.id === target), delta.x, delta.y, edge));
}

export function rememberInteractionScroll(from: InteractionFrame, to: InteractionFrame, positions: InteractionScrollPositions, reset: boolean): InteractionScrollPositions {
	const family = (frame: InteractionFrame) => frame.name?.split('/')[0].trim();
	if (!reset && (from.id === to.id || !family(from) || family(from) !== family(to))) return positions;
	const source = input(from, positions), target = frames.get(to);
	const ids = new Map<string, number>();
	const names = reset ? new Uint32Array() : Uint32Array.from([...source.flat, ...target.flat], shape => {
		const name = shape.name ?? shape.kind;
		if (!ids.has(name)) ids.set(name, ids.size);
		return ids.get(name)!;
	});
	return updated(target.flat, positions, canvasRuntime().carryScroll(source.rows, target.rows, names, reset));
}

export function interactionVisibleShapes(frame: InteractionFrame, clip = true): readonly CanvasShape[] {
	const { flat, rows } = frames.get(frame);
	return Array.from(canvasRuntime().visibleSlots(rows, clip), i => flat[i]);
}
