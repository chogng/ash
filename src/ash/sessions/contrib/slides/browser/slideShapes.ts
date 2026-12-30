import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2 } from '../../../../nls.js';
import type { CanvasBounds } from '../../canvasEditor/common/canvasGeometry.js';
import type { CanvasShapeDrag } from '../../canvasEditor/browser/canvasEditorBrowser.js';
import { connectorGeometry, connectorRoute, isCanvasConnector } from '../../canvasEditor/common/model/canvasConnectors.js';
import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { pathNode, roundedRectangle } from '../../canvasEditor/common/model/canvasShapes.js';
import { canvasPathData } from '../../canvasEditor/common/model/canvasVector.js';
import { getCanvasShapeEntries, hitTestCanvasShapes } from '../../canvasEditor/common/model/hitTest.js';

export const slideShapes = {
	rectangle: localize2('sessions.design.rectangle', 'Rectangle'),
	roundedRectangle: localize2('sessions.artifacts.slides.roundedRectangle', 'Rounded rectangle'),
	ellipse: localize2('sessions.design.ellipse', 'Ellipse'),
	diamond: localize2('sessions.artifacts.slides.diamond', 'Diamond'),
	arrowRight: localize2('sessions.artifacts.slides.arrowRight', 'Arrow right'),
	arrowLeft: localize2('sessions.artifacts.slides.arrowLeft', 'Arrow left'),
	arrowUp: localize2('sessions.artifacts.slides.arrowUp', 'Arrow up'),
	arrowDown: localize2('sessions.artifacts.slides.arrowDown', 'Arrow down'),
	line: localize2('sessions.artifacts.slides.line', 'Line'),
	connector: localize2('sessions.artifacts.slides.connector', 'Connector'),
};

export type SlideShape = keyof typeof slideShapes;

function outline(kind: Exclude<SlideShape, 'line' | 'connector' | 'ellipse' | 'rectangle'>, width: number, height: number) {
	if (kind === 'roundedRectangle') { return roundedRectangle(width, height, Math.min(width, height) * .2); }
	if (kind === 'diamond') { return { closed: true, nodes: [pathNode(.5, 0), pathNode(1, .5), pathNode(.5, 1), pathNode(0, .5)] }; }
	const nodes = [[0, .3], [.58, .3], [.58, 0], [1, .5], [.58, 1], [.58, .7], [0, .7]].map(([x, y]) => {
		switch (kind) {
			case 'arrowRight': return pathNode(x, y);
			case 'arrowLeft': return pathNode(1 - x, y);
			case 'arrowDown': return pathNode(y, x);
			case 'arrowUp': return pathNode(y, 1 - x);
		}
	});
	return { closed: true, nodes };
}

export function shapeIconPath(kind: Exclude<SlideShape, 'rectangle'>): string {
	const frame = { x: 3, y: 3, width: 14, height: 14 };
	switch (kind) {
		// Keep the two rectangle choices distinct at toolbar size.
		case 'roundedRectangle': return canvasPathData([roundedRectangle(14, 14, 4.5)], frame);
		case 'ellipse': return 'M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0';
		case 'line': return 'M4 16L16 4';
		case 'connector': return 'M4 16L16 4M6 4H16V14';
		default: return canvasPathData([outline(kind, 14, 14)], frame);
	}
}

export function createSlideShape(kind: SlideShape, bounds: CanvasBounds, shapes: readonly CanvasShape[], drag?: CanvasShapeDrag): CanvasShape {
	const click = bounds.width <= 4 && bounds.height <= 4;
	const box = click ? { x: bounds.x - 80, y: bounds.y - 50, width: 160, height: 100 } : bounds;
	const id = generateUuid();
	if (kind === 'line' || kind === 'connector') {
		const { start, end } = !click && drag ? drag : { start: { x: box.x, y: box.y + box.height }, end: { x: box.x + box.width, y: box.y } };
		const base = { id, kind: 'path', closed: false, strokeWidth: 2, fill: '#354560' } as const;
		if (kind === 'connector' && !click) {
			const from = hitTestCanvasShapes(shapes, start);
			const to = hitTestCanvasShapes(shapes, end);
			if (from && to && from !== to && from.kind !== 'frame' && to.kind !== 'frame' && !isCanvasConnector(from) && !isCanvasConnector(to)) {
				const entries = getCanvasShapeEntries(shapes);
				const route = connectorRoute(entries.find(e => e.shape === from)!.world, entries.find(e => e.shape === to)!.world);
				return { ...base, connector: { from: from.id, to: to.id }, ...connectorGeometry(route, undefined, 'line-arrow') };
			}
		}
		return { ...base, ...connectorGeometry([start, end], undefined, kind === 'connector' ? 'line-arrow' : undefined) };
	}
	const base = { id, ...box, rotation: 0, fill: '#9ab9ef' };
	if (kind === 'rectangle' || kind === 'ellipse') { return { ...base, kind }; }
	return { ...base, kind: 'path', strokeWidth: 0, ...outline(kind, box.width, box.height) };
}
