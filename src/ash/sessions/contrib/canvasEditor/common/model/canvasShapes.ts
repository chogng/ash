import { generateUuid } from '../../../../../base/common/uuid.js';
import type { CanvasBounds } from '../canvasGeometry.js';
import type { CanvasDocument, CanvasPathNode, CanvasShape } from './canvasDocument.js';
import type { CanvasPathContour } from './canvasVector.js';

export const canvasEndpointStyles = ['butt', 'round', 'square', 'line-arrow', 'triangle-arrow', 'reverse-triangle', 'diamond-arrow', 'circle-arrow'] as const;
export type CanvasEndpoint = typeof canvasEndpointStyles[number];

/** Containers retain the only copy of their children; consumers derive identity lookup from this tree. */
export function flattenCanvasShapes(shapes: readonly CanvasShape[]): readonly CanvasShape[] {
	return shapes.flatMap(shape => [shape, ...(shape.kind === 'group' || shape.kind === 'frame' ? flattenCanvasShapes(shape.children) : [])]);
}

/** Place a child and its motion in the parent coordinate space of a uniformly scaled group. */
export function canvasGroupChildGeometry(group: Extract<CanvasShape, { kind: 'group'; }>, child: CanvasShape): CanvasShape {
	const scale = group.width / group.contentWidth;
	const radians = group.rotation * Math.PI / 180;
	const width = child.width * scale, height = child.height * scale;
	const place = (point: Pick<CanvasShape, 'x' | 'y' | 'rotation'>) => {
		const dx = (point.x + child.width / 2) * scale - group.width / 2;
		const dy = (point.y + child.height / 2) * scale - group.height / 2;
		return {
			x: group.x + group.width / 2 + dx * Math.cos(radians) - dy * Math.sin(radians) - width / 2,
			y: group.y + group.height / 2 + dx * Math.sin(radians) + dy * Math.cos(radians) - height / 2,
			rotation: point.rotation + group.rotation,
		};
	};
	return {
		...child, ...place(child), width, height,
		...(child.motion && { motion: { ...child.motion, keyframes: child.motion.keyframes.map(frame => ({ ...frame, ...place(frame) })) } }),
	};
}

/** Apply an immutable edit in tree order. Returning undefined leaves the whole subtree untouched. */
export function mapCanvasShapes(shapes: readonly CanvasShape[], edit: (shape: CanvasShape) => CanvasShape | undefined): readonly CanvasShape[] {
	let result: CanvasShape[] | undefined;
	for (let i = 0; i < shapes.length; i++) {
		let next = edit(shapes[i]);
		if (!next) continue;
		if (next.kind === 'frame' || next.kind === 'group') {
			const children = mapCanvasShapes(next.children, edit);
			if (children !== next.children) next = { ...next, children };
		}
		if (next !== shapes[i]) (result ??= shapes.slice())[i] = next;
	}
	return result ?? shapes;
}

/** Path from the outermost container through the requested shape, or empty if it is absent. */
export function getCanvasShapePath(shapes: readonly CanvasShape[], id: string): readonly CanvasShape[] {
	for (const shape of shapes) {
		if (shape.id === id) return [shape];
		if (shape.kind !== 'frame' && shape.kind !== 'group') continue;
		const path = getCanvasShapePath(shape.children, id);
		if (path.length) return [shape, ...path];
	}
	return [];
}

/** Resolve the version pinned by the shape, including versions older than the library head. */
export function getCanvasImage(document: CanvasDocument, shape: CanvasShape) {
	if (shape.kind !== 'image') return undefined;
	const asset = document.assets.find(item => item.id === shape.assetId);
	const version = asset?.versions.find(item => item.id === shape.assetVersionId);
	return asset && version ? { asset, version } : undefined;
}

export function pathNode(x: number, y: number, inX = x, inY = y, outX = x, outY = y): CanvasPathNode {
	return { x, y, incoming: { x: inX, y: inY }, outgoing: { x: outX, y: outY } };
}

export function roundedRectangle(width: number, height: number, limit = Math.min(12, height * .14)): CanvasPathContour {
	const radius = Math.min(width / 2, height / 2, limit);
	const x = radius / width, y = radius / height, k = .448;
	return {
		closed: true, nodes: [
			pathNode(x, 0, k * x, 0), pathNode(1 - x, 0, 1 - x, 0, 1 - k * x, 0),
			pathNode(1, y, 1, k * y), pathNode(1, 1 - y, 1, 1 - y, 1, 1 - k * y),
			pathNode(1 - x, 1, 1 - k * x, 1), pathNode(x, 1, x, 1, k * x, 1),
			pathNode(0, 1 - y, 0, 1 - k * y), pathNode(0, y, 0, y, 0, k * y),
		]
	};
}

export function tableLines(): CanvasPathContour[] {
	return [1 / 3, 2 / 3].flatMap(t => [
		{ closed: false, nodes: [pathNode(t, 0), pathNode(t, 1)] },
		{ closed: false, nodes: [pathNode(0, t), pathNode(1, t)] },
	]);
}

/** Keep the grid and nine individually editable text cells in one undoable group. */
export function createCanvasTable({ x, y, width, height }: CanvasBounds): CanvasShape {
	const cells = Array.from({ length: 9 }, (_, i): CanvasShape => ({
		id: generateUuid(), kind: 'text', x: (i % 3) * width / 3, y: Math.floor(i / 3) * height / 3,
		width: width / 3, height: height / 3, rotation: 0, fill: '#202936', text: '',
		textAlign: 'center', textVerticalAlign: 'center', textAutoResize: 'none', fontSize: 16,
	}));
	return {
		id: generateUuid(), kind: 'group', x, y, width, height, contentWidth: width, contentHeight: height, rotation: 0, fill: '#e6ebf1',
		children: [
			{ id: generateUuid(), kind: 'path', x: 0, y: 0, width, height, rotation: 0, fill: '#ffffff', stroke: '#8794a4', strokeWidth: 1.5, strokeJoin: 'round', ...roundedRectangle(width, height), subpaths: tableLines() },
			...cells,
		],
	};
}
