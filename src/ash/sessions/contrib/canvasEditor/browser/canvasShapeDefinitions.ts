import type { Icon } from '../../../../base/common/icon.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2, type ILocalizedString } from '../../../../nls.js';
import type { CanvasBounds, CanvasPoint } from '../../canvas/common/canvasGeometry.js';
import { createLayer } from '../../canvas/common/commands/layerCommands.js';
import { connectorRoute, isCanvasConnector } from '../../canvas/common/model/canvasConnectors.js';
import type { CanvasShape } from '../../canvas/common/model/canvasDocument.js';
import type { CanvasModel } from '../../canvas/common/model/canvasModel.js';
import { canvasShapeNames, diamondContour, pathNode, roundedRectangle } from '../../canvas/common/model/canvasShapes.js';
import { canvasPathGeometry, canvasPathData, type CanvasPathContour } from '../../canvas/common/model/canvasVector.js';
import type { CanvasShapeDrag } from './canvasEditorBrowser.js';

export interface CanvasShapeCreation {
	/** A click supplies the insertion point. A drag supplies the preview bounds. */
	readonly bounds: CanvasBounds;
	readonly drag?: CanvasShapeDrag & { readonly initial: CanvasShape; };
	readonly pageBased: boolean;
	readonly model: CanvasModel;
	hitTest(point: CanvasPoint): CanvasShape | undefined;
}

/** An insertion preset. Only the resulting CanvasShape enters the document. */
export interface CanvasShapeDefinition {
	readonly id: string;
	readonly label: ILocalizedString;
	readonly icon: Icon | { readonly path: string; readonly size?: number; };
	create(context: CanvasShapeCreation): CanvasShape;
}

function geometry({ bounds, drag, pageBased }: CanvasShapeCreation, kind: 'rectangle' | 'ellipse' = 'rectangle') {
	const initial = drag?.initial ?? (pageBased
		? { id: generateUuid(), x: bounds.x - 80, y: bounds.y - 50, width: 160, height: 100, fill: '#9ab9ef' }
		: createLayer(kind, bounds));
	const { x, y, width, height } = drag ? bounds : initial;
	return { id: initial.id, x, y, width, height, rotation: 0, fill: initial.fill };
}

export const rectangle: CanvasShapeDefinition = {
	id: 'rectangle', label: canvasShapeNames.rectangle, icon: Lxicon.square,
	create: context => ({ ...geometry(context), kind: 'rectangle' }),
};

export const ellipse: CanvasShapeDefinition = {
	id: 'ellipse', label: canvasShapeNames.ellipse, icon: { path: 'M3 10a7 7 0 1 0 14 0a7 7 0 1 0 -14 0' },
	create: context => ({ ...geometry(context, 'ellipse'), kind: 'ellipse' }),
};

function pathShape(id: string, label: ILocalizedString, outline: (width: number, height: number) => CanvasPathContour,
	icon = outline(14, 14)): CanvasShapeDefinition {
	return {
		id, label, icon: { path: canvasPathData([icon], { x: 3, y: 3, width: 14, height: 14 }) },
		create(context) {
			const base = geometry(context);
			return { ...base, kind: 'path', strokeWidth: 0, ...outline(base.width, base.height) };
		},
	};
}

function arrow(id: string, label: ILocalizedString, transform: (x: number, y: number) => CanvasPoint): CanvasShapeDefinition {
	return pathShape(id, label, () => ({
		closed: true,
		nodes: [[0, .3], [.58, .3], [.58, 0], [1, .5], [.58, 1], [.58, .7], [0, .7]].map(([x, y]) => {
			const point = transform(x, y);
			return pathNode(point.x, point.y);
		}),
	}));
}

function lineShape(context: CanvasShapeCreation, connector: boolean): CanvasShape {
	const { id, x, y, width, height } = geometry(context);
	const { start, end } = context.drag ?? { start: { x, y: y + height }, end: { x: x + width, y } };
	const base = { id, kind: 'path', closed: false, strokeWidth: 2, fill: '#354560' } as const;
	if (connector && context.drag) {
		const from = context.hitTest(start);
		const to = context.hitTest(end);
		if (from && to && from.id !== to.id && from.kind !== 'frame' && to.kind !== 'frame' && !isCanvasConnector(from) && !isCanvasConnector(to)) {
			return { ...base, connector: { from: from.id, to: to.id }, ...canvasPathGeometry(connectorRoute(from, to), undefined, 'line-arrow') };
		}
	}
	return { ...base, ...canvasPathGeometry([start, end], undefined, connector ? 'line-arrow' : undefined) };
}

export const standardShapes: readonly CanvasShapeDefinition[] = [
	rectangle,
	// Keep the two rectangle choices distinct at toolbar size.
	pathShape('roundedRectangle', localize2('sessions.artifacts.canvas.roundedRectangle', 'Rounded rectangle'),
		(width, height) => roundedRectangle(width, height, Math.min(width, height) * .2), roundedRectangle(14, 14, 4.5)),
	ellipse,
	pathShape('diamond', localize2('sessions.artifacts.canvas.diamond', 'Diamond'), diamondContour),
	arrow('arrowRight', localize2('sessions.artifacts.canvas.arrowRight', 'Arrow right'), (x, y) => ({ x, y })),
	arrow('arrowLeft', localize2('sessions.artifacts.canvas.arrowLeft', 'Arrow left'), (x, y) => ({ x: 1 - x, y })),
	arrow('arrowUp', localize2('sessions.artifacts.canvas.arrowUp', 'Arrow up'), (x, y) => ({ x: y, y: 1 - x })),
	arrow('arrowDown', localize2('sessions.artifacts.canvas.arrowDown', 'Arrow down'), (x, y) => ({ x: y, y: x })),
	{
		id: 'line', label: localize2('sessions.artifacts.canvas.line', 'Line'), icon: { path: 'M4 16L16 4' },
		create: context => lineShape(context, false),
	},
	{
		id: 'connector', label: localize2('sessions.artifacts.canvas.connector', 'Connector'), icon: { path: 'M4 16L16 4M6 4H16V14' },
		create: context => lineShape(context, true),
	},
];
