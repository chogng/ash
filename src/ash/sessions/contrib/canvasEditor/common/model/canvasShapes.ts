import { generateUuid } from '../../../../../base/common/uuid.js';
import type { CanvasBounds } from '../../../canvas/common/canvasGeometry.js';
import type { CanvasPathNode, CanvasShape } from './canvasDocument.js';
import type { CanvasPathContour } from './canvasVector.js';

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
