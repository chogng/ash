import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2 } from '../../../../nls.js';
import { connectorGeometry } from '../../canvasEditor/common/model/canvasConnectors.js';
import type { CanvasShapeDrag } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import type { CanvasBounds } from '../../canvas/common/canvasGeometry.js';
import type { CanvasPathNode, CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasPathContour } from '../../canvasEditor/common/model/canvasVector.js';

export const shapeNames = {
	rectangle: localize2('sessions.design.rectangle', 'Rectangle'),
	ellipse: localize2('sessions.design.ellipse', 'Ellipse'),
	terminal: localize2('sessions.artifacts.whiteboard.terminal', 'Start or end'),
	diamond: localize2('sessions.artifacts.whiteboard.decision', 'Decision'),
	hexagon: localize2('sessions.artifacts.whiteboard.preparation', 'Preparation'),
	parallelogram: localize2('sessions.artifacts.whiteboard.inputOutput', 'Input or output'),
	database: localize2('sessions.artifacts.whiteboard.database', 'Database'),
	cylinder: localize2('sessions.artifacts.whiteboard.cylinder', 'Horizontal cylinder'),
	document: localize2('sessions.artifacts.whiteboard.document', 'Document'),
	cloud: localize2('sessions.artifacts.whiteboard.cloud', 'Cloud'),
	person: localize2('sessions.artifacts.whiteboard.person', 'Person'),
	elbow: localize2('sessions.artifacts.whiteboard.elbow', 'Elbow arrow'),
	section: localize2('sessions.artifacts.whiteboard.section', 'Section'),
	table: localize2('sessions.artifacts.whiteboard.table', 'Table'),
	operation: localize2('sessions.artifacts.whiteboard.operation', 'Manual operation'),
};

export type WhiteboardShape = keyof typeof shapeNames;

function node(x: number, y: number, inX = x, inY = y, outX = x, outY = y): CanvasPathNode {
	return { x, y, incoming: { x: inX, y: inY }, outgoing: { x: outX, y: outY } };
}

/** The picker, preview and saved drawing use the same normalized contours. */
export function shapeContours(kind: WhiteboardShape, width: number, height: number): CanvasPathContour[] {
	const cap = .14 / 3;
	const closed = (nodes: CanvasPathNode[]) => [{ nodes, closed: true }];
	switch (kind) {
		case 'rectangle':
		case 'terminal': {
			const radius = Math.min(width / 2, height / 2, kind === 'rectangle' ? Math.min(12, height * .14) : Infinity);
			const x = radius / width, y = radius / height, k = .448;
			return closed([
				node(x, 0, k * x, 0), node(1 - x, 0, 1 - x, 0, 1 - k * x, 0),
				node(1, y, 1, k * y), node(1, 1 - y, 1, 1 - y, 1, 1 - k * y),
				node(1 - x, 1, 1 - k * x, 1), node(x, 1, x, 1, k * x, 1),
				node(0, 1 - y, 0, 1 - k * y), node(0, y, 0, y, 0, k * y),
			]);
		}
		case 'ellipse': return closed([node(.5, 0, .224, 0, .776, 0), node(1, .5, 1, .224, 1, .776), node(.5, 1, .776, 1, .224, 1), node(0, .5, 0, .776, 0, .224)]);
		case 'diamond': return closed([node(.5, 0), node(1, .5), node(.5, 1), node(0, .5)]);
		case 'hexagon': return closed([node(.16, 0), node(.84, 0), node(1, .5), node(.84, 1), node(.16, 1), node(0, .5)]);
		case 'parallelogram': return closed([node(.16, 0), node(1, 0), node(.84, 1), node(0, 1)]);
		case 'operation': return closed([node(0, 0), node(1, 0), node(.84, 1), node(.16, 1)]);
		case 'database': return [
			...closed([node(0, .14, 0, .14, 0, -cap), node(1, .14, 1, -cap), node(1, .86, 1, .86, 1, 1 + cap), node(0, .86, 0, 1 + cap)]),
			{ closed: false, nodes: [node(0, .14, 0, .14, 0, .33), node(1, .14, 1, .33)] },
		];
		case 'cylinder': return [
			...closed([node(.14, 0, -cap, 0), node(.86, 0, .86, 0, 1 + cap, 0), node(.86, 1, 1 + cap, 1), node(.14, 1, .14, 1, -cap, 1)]),
			{ closed: false, nodes: [node(.86, 0, .86, 0, .67, 0), node(.86, 1, .67, 1)] },
		];
		case 'person': return [
			...closed([node(.5, 0, .35, 0, .65, 0), node(.77, .22, .77, .1, .77, .34), node(.5, .44, .65, .44, .35, .44), node(.23, .22, .23, .34, .23, .1)]),
			...closed([node(0, .92, 0, .92, 0, .46), node(1, .92, 1, .46), node(.94, 1), node(.06, 1)]),
		];
		case 'elbow': return [
			{ closed: false, nodes: [node(0, 1), node(.45, 1), node(.45, .25), node(1, .25)] },
			{ closed: false, nodes: [node(.75, 0), node(1, .25), node(.75, .5)] },
		];
		case 'section':
		case 'table': return [
			...(kind === 'table' ? shapeContours('rectangle', width, height) : []),
			...[1 / 3, 2 / 3].flatMap(t => [
				{ closed: false, nodes: [node(t, 0), node(t, 1)] },
				{ closed: false, nodes: [node(0, t), node(1, t)] },
			]),
		];
		case 'document': return closed([node(0, 0), node(1, 0), node(1, .88, 1, .88, .63, .48), node(0, .88, .37, 1.28)]);
		case 'cloud': return closed([
			node(.2, .96, -.04, .96, .2, .96), node(.83, .96, .83, .96, 1.06, .96),
			node(.87, .36, 1.06, .4, .87, .13), node(.56, .17, .74, .03, .4, -.15),
			node(.15, .42, .15, .01, -.06, .43),
		]);
	}
}

function elbowArrow({ start, end }: CanvasShapeDrag): CanvasShape {
	const x = (start.x + end.x) / 2;
	const points = Math.abs(start.x - end.x) < 1 || Math.abs(start.y - end.y) < 1 ? [start, end] : [start, { x, y: start.y }, { x, y: end.y }, end];
	return {
		id: generateUuid(), kind: 'path', fill: '#607087', strokeWidth: 2, strokeJoin: 'round', closed: false,
		...connectorGeometry(points, undefined, 'triangle-arrow'),
	};
}

const defaultSizes: Partial<Record<WhiteboardShape, [number, number]>> = {
	diamond: [180, 116], database: [120, 116], person: [96, 144], table: [300, 144], section: [480, 320],
};

export function createWhiteboardShape(kind: WhiteboardShape, bounds: CanvasBounds, drag?: CanvasShapeDrag): CanvasShape {
	const click = bounds.width <= 4 && bounds.height <= 4;
	const [w, h] = defaultSizes[kind] ?? [180, 88];
	const width = click ? w : Math.max(kind === 'table' ? 120 : 48, bounds.width);
	const height = click ? h : Math.max(kind === 'table' ? 78 : 36, bounds.height);
	const x = click ? bounds.x - width / 2 : bounds.x, y = click ? bounds.y - height / 2 : bounds.y;
	const label = (x: number, y: number, width: number, height: number, text = ''): CanvasShape => ({
		id: generateUuid(), kind: 'text', x, y, width, height, rotation: 0, fill: '#202936', text,
		textAlign: 'center', textVerticalAlign: 'center', textAutoResize: 'none', fontSize: 16,
	});
	if (kind === 'section') {
		return {
			id: generateUuid(), kind: 'frame', x, y, width, height, rotation: 0, fill: '#f1f4f8', clip: false,
			children: [label(0, 0, width, 32, shapeNames.section.value)],
		};
	}
	if (kind === 'elbow') {
		return elbowArrow(!click && drag ? drag : { start: { x, y: y + height }, end: { x: x + width, y } });
	}
	const bodyHeight = kind === 'person' ? height * .76 : height;
	const [outline, ...subpaths] = shapeContours(kind, width, bodyHeight);
	const fill = '#e6ebf1';
	const inset = kind === 'diamond' ? .21 : kind === 'rectangle' ? .06 : .14;
	const top = kind === 'database' ? .25 : kind === 'rectangle' ? .08 : .18;
	const bottom = kind === 'document' ? .27 : kind === 'database' ? .1 : top;
	const labels = kind === 'table'
		? Array.from({ length: 9 }, (_, i) => label((i % 3) * width / 3, Math.floor(i / 3) * height / 3, width / 3, height / 3))
		: kind === 'person' ? [label(0, bodyHeight, width, height - bodyHeight)]
			: [label(width * inset, height * top, width * (1 - 2 * inset), height * (1 - top - bottom))];
	return {
		id: generateUuid(), kind: 'group', x, y, width, height, contentWidth: width, contentHeight: height, rotation: 0, fill,
		children: [
			{ id: generateUuid(), kind: 'path', x: 0, y: 0, width, height: bodyHeight, rotation: 0, fill: kind === 'table' ? '#ffffff' : fill, stroke: '#8794a4', strokeWidth: 1.5, strokeJoin: 'round', ...outline, ...(subpaths.length ? { subpaths } : {}) },
			...labels,
		],
	};
}

export function whiteboardLabel(shape: CanvasShape) {
	if (shape.kind !== 'group' || shape.children.length !== 2) { return undefined; }
	const [body, label] = shape.children;
	return label.kind === 'text' && (body.kind === 'rectangle' || body.kind === 'ellipse' || (body.kind === 'path' && body.closed)) ? label : undefined;
}

export function adjacentShape(source: CanvasShape, dx: number, dy: number): CanvasShape {
	const x = source.x + dx * (source.width + 56), y = source.y + dy * (source.height + 56);
	if (source.kind === 'group' && whiteboardLabel(source)) {
		return {
			...source, id: generateUuid(), x, y,
			children: source.children.map(child => child.kind === 'text'
				? { ...child, id: generateUuid(), text: '', textRuns: undefined }
				: { ...child, id: generateUuid() }),
		};
	}
	return createWhiteboardShape(source.kind === 'ellipse' ? 'ellipse' : 'rectangle', { x, y, width: source.width, height: source.height });
}
