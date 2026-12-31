import { canvasShapeNames, pathNode, roundedRectangle } from '../../canvas/common/model/canvasShapes.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import type { CanvasBounds, CanvasPoint } from '../../canvas/common/canvasGeometry.js';
import { createLayer } from '../../canvas/common/commands/layerCommands.js';
import type { CanvasShapeDrag } from './canvasEditorBrowser.js';
import { CanvasTool, type CanvasShapeTool } from '../common/canvasEditorModes.js';
import { connectorRoute, isCanvasConnector } from '../../canvas/common/model/canvasConnectors.js';
import { canvasPathGeometry, canvasPathData } from '../../canvas/common/model/canvasVector.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import type { WasmCanvasScene } from '../../canvas/common/engine/wasmCanvasScene.js';

export const canvasShapeTools = {
	[CanvasTool.Rectangle]: canvasShapeNames.rectangle,
	[CanvasTool.RoundedRectangle]: localize2('sessions.artifacts.canvas.roundedRectangle', 'Rounded rectangle'),
	[CanvasTool.Ellipse]: canvasShapeNames.ellipse,
	[CanvasTool.Diamond]: localize2('sessions.artifacts.canvas.diamond', 'Diamond'),
	[CanvasTool.ArrowRight]: localize2('sessions.artifacts.canvas.arrowRight', 'Arrow right'),
	[CanvasTool.ArrowLeft]: localize2('sessions.artifacts.canvas.arrowLeft', 'Arrow left'),
	[CanvasTool.ArrowUp]: localize2('sessions.artifacts.canvas.arrowUp', 'Arrow up'),
	[CanvasTool.ArrowDown]: localize2('sessions.artifacts.canvas.arrowDown', 'Arrow down'),
	[CanvasTool.Line]: localize2('sessions.artifacts.canvas.line', 'Line'),
	[CanvasTool.Connector]: localize2('sessions.artifacts.canvas.connector', 'Connector'),
} satisfies Record<CanvasShapeTool, ILocalizedString>;

export const canvasShapeKinds = Object.keys(canvasShapeTools) as CanvasShapeTool[];

function outline(kind: Exclude<CanvasShapeTool, CanvasTool.Line | CanvasTool.Connector | CanvasTool.Ellipse | CanvasTool.Rectangle>, width: number, height: number) {
	if (kind === CanvasTool.RoundedRectangle) { return roundedRectangle(width, height, Math.min(width, height) * .2); }
	if (kind === CanvasTool.Diamond) { return { closed: true, nodes: [pathNode(.5, 0), pathNode(1, .5), pathNode(.5, 1), pathNode(0, .5)] }; }
	const nodes = [[0, .3], [.58, .3], [.58, 0], [1, .5], [.58, 1], [.58, .7], [0, .7]].map(([x, y]) => {
		switch (kind) {
			case CanvasTool.ArrowRight: return pathNode(x, y);
			case CanvasTool.ArrowLeft: return pathNode(1 - x, y);
			case CanvasTool.ArrowDown: return pathNode(y, x);
			case CanvasTool.ArrowUp: return pathNode(y, 1 - x);
		}
	});
	return { closed: true, nodes };
}

export function shapeIconPath(kind: Exclude<CanvasShapeTool, CanvasTool.Rectangle>): string {
	const frame = { x: 3, y: 3, width: 14, height: 14 };
	switch (kind) {
		// Keep the two rectangle choices distinct at toolbar size.
		case CanvasTool.RoundedRectangle: return canvasPathData([roundedRectangle(14, 14, 4.5)], frame);
		case CanvasTool.Ellipse: return 'M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0';
		case CanvasTool.Line: return 'M4 16L16 4';
		case CanvasTool.Connector: return 'M4 16L16 4M6 4H16V14';
		default: return canvasPathData([outline(kind, 14, 14)], frame);
	}
}

export function createCanvasShape(kind: CanvasShapeTool, center: CanvasPoint, pageBased: boolean): CanvasShape {
	const initial = pageBased
		? { id: generateUuid(), x: center.x - 80, y: center.y - 50, width: 160, height: 100, fill: '#9ab9ef' }
		: createLayer(kind === CanvasTool.Ellipse ? 'ellipse' : 'rectangle', center);
	return drawCanvasShape(kind, initial);
}

export function drawCanvasShape(kind: CanvasShapeTool, initial: CanvasBounds & Pick<CanvasShape, 'id' | 'fill'>,
	bounds: CanvasBounds = initial, drag?: CanvasShapeDrag, scene?: WasmCanvasScene): CanvasShape {
	const { x, y, width, height } = bounds;
	const { id, fill } = initial;
	if (kind === CanvasTool.Line || kind === CanvasTool.Connector) {
		const { start, end } = drag ?? { start: { x, y: y + height }, end: { x: x + width, y } };
		const base = { id, kind: 'path', closed: false, strokeWidth: 2, fill: '#354560' } as const;
		if (kind === CanvasTool.Connector && drag && scene) {
			const from = scene.hitWorld(start);
			const to = scene.hitWorld(end);
			if (from && to && from.id !== to.id && from.kind !== 'frame' && to.kind !== 'frame' && !isCanvasConnector(from) && !isCanvasConnector(to)) {
				return { ...base, connector: { from: from.id, to: to.id }, ...canvasPathGeometry(connectorRoute(from, to), undefined, 'line-arrow') };
			}
		}
		return { ...base, ...canvasPathGeometry([start, end], undefined, kind === CanvasTool.Connector ? 'line-arrow' : undefined) };
	}
	const base = { id, x, y, width, height, rotation: 0, fill };
	if (kind === CanvasTool.Rectangle || kind === CanvasTool.Ellipse) return { ...base, kind };
	return { ...base, kind: 'path', strokeWidth: 0, ...outline(kind, width, height) };
}
