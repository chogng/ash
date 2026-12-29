import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasKeyframe, CanvasPathNode, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasTextShape } from '../../canvasEditor/common/model/canvasText.js';
import { fitCanvasPathBounds } from '../../canvasEditor/common/model/canvasVector.js';

export function rect(x: number, y: number, width: number, height: number, fill: string, rotation = 0): CanvasShape {
	return { kind: 'rectangle', id: generateUuid(), x, y, width, height, fill, rotation };
}

export function oval(x: number, y: number, width: number, height: number, fill: string): CanvasShape {
	return { kind: 'ellipse', id: generateUuid(), x, y, width, height, rotation: 0, fill };
}

export function text(value: string, x: number, y: number, width: number, fontSize: number, fill: string): CanvasTextShape {
	return {
		kind: 'text', id: generateUuid(), text: value, fontFamily: 'Arial', fontWeight: 700, letterSpacing: -fontSize * 0.042,
		fontSize, x, y, width, height: fontSize * 1.4, rotation: 0, fill, textAutoResize: 'height'
	};
}

export type Point = [number, number];
type Segment = Point | [number, number, number, number];

/** Quadratic segments in illustration coordinates are stored as regular, editable cubic handles. */
export function path(fill: string, start: Point, segments: readonly Segment[], strokeWidth = 0): CanvasShape {
	const anchor = ([x, y]: Point): CanvasPathNode => ({ x, y, incoming: { x, y }, outgoing: { x, y } });
	const nodes = [anchor(start)];
	for (const segment of segments) {
		if (segment.length === 2) {
			nodes.push(anchor(segment));
			continue;
		}
		const [cx, cy, x, y] = segment;
		const handle = (point: CanvasPathNode) => ({ x: (point.x + 2 * cx) / 3, y: (point.y + 2 * cy) / 3 });
		const previous = nodes[nodes.length - 1];
		const next = anchor([x, y]);
		nodes[nodes.length - 1] = { ...previous, outgoing: handle(previous) };
		nodes.push({ ...next, incoming: handle(next) });
	}
	return fitCanvasPathBounds({
		kind: 'path', id: generateUuid(), x: 0, y: 0, width: 1, height: 1, rotation: 0,
		nodes, closed: !strokeWidth, strokeWidth, strokeCap: 'round', strokeJoin: 'round', fill,
	});
}

export function track(shape: CanvasShape, duration: number, steps: number, pose: (progress: number) => Partial<CanvasKeyframe>, loop = true): CanvasShape {
	const keyframes = Array.from({ length: steps + 1 }, (_, i) => ({
		offset: i / steps, x: shape.x, y: shape.y, rotation: shape.rotation, opacity: shape.opacity ?? 1, ...pose(i / steps),
	}));
	return { ...shape, motion: { duration, loop, keyframes } };
}

export function group(children: readonly CanvasShape[]): Extract<CanvasShape, { kind: 'group'; }> {
	return { kind: 'group', id: generateUuid(), x: 0, y: 0, width: 1280, height: 720, contentWidth: 1280, contentHeight: 720, fill: '#000000', rotation: 0, children };
}

/** The same editable groups form a horizontal composition and a stacked composition. */
export function compose(...regions: readonly [layers: CanvasShape[], x: number, y: number, at: number, scale: number, bleed?: boolean][]) {
	const children = regions.map(([layers]) => group(layers));
	const portrait = regions.map(([, x, y, at, scale, bleed], i) => ({ id: children[i].id, x, y, at, scale, ...(bleed && { bleed }) }));
	return { children, portrait };
}

export function animate(shape: CanvasShape, dx: number, dy: number, duration: number, loop = false): CanvasShape {
	const end = { x: shape.x, y: shape.y, rotation: shape.rotation, opacity: 1 };
	const start = { ...end, x: end.x + dx, y: end.y + dy, opacity: loop ? 1 : 0 };
	return {
		...shape, motion: {
			duration, loop, keyframes: loop
				? [{ ...start, offset: 0 }, { ...end, offset: 0.5 }, { ...start, offset: 1 }]
				: [{ ...start, offset: 0 }, { ...end, y: end.y - 4, offset: 0.72 }, { ...end, offset: 1 }],
		}
	};
}
