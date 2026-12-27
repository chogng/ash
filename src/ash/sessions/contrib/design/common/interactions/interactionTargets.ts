import type { CanvasPoint } from '../../../canvas/common/canvasGeometry.js';
import { flattenCanvasShapes, type CanvasShape } from '../../../canvasEditor/common/model/canvasDocument.js';
import { interactionComponent, interactionScrollScope, type InteractionFrame } from '../../../canvasEditor/common/model/canvasInteractions.js';

export function interactionPath(shapes: readonly CanvasShape[], id: string): readonly CanvasShape[] {
	for (const shape of shapes) {
		if (shape.id === id) { return [shape]; }
		if (shape.kind === 'frame' || shape.kind === 'group') { const path = interactionPath(shape.children, id); if (path.length) { return [shape, ...path]; } }
	}
	return [];
}

export function interactionVariants(shapes: readonly CanvasShape[], id: string): readonly InteractionFrame[] {
	const component = interactionComponent(shapes, id);
	const mainId = component?.instance?.componentId ?? component?.id;
	const set = flattenCanvasShapes(shapes).find(shape => shape.kind === 'frame' && shape.component?.kind === 'set' && shape.children.some(child => child.id === mainId));
	return set?.kind === 'frame' ? set.children.filter((shape): shape is InteractionFrame => shape.kind === 'frame' && shape.component?.kind === 'main' && shape.id !== mainId) : [];
}

/** Picker targets are direct children of scrolling frames; wires may target deeper descendants. */
export function interactionScrollTargets(shapes: readonly CanvasShape[], source: string, direct = true): readonly CanvasShape[] {
	const owner = interactionScrollScope(shapes, source);
	if (!owner) { return []; }
	return flattenCanvasShapes([owner]).filter(shape => {
		const path = interactionPath([owner], shape.id);
		return shape.id !== source && path.every(item => item.visible !== false) && path.slice(0, -1).some((item, index) => item.kind === 'frame' && !!item.overflowDirection && item.overflowDirection !== 'none' && (!direct || index === path.length - 2));
	});
}

export function parentPoint(shape: CanvasShape, point: CanvasPoint): CanvasPoint {
	const x = (shape.kind === 'group' ? point.x * shape.width / shape.contentWidth : point.x) - shape.width / 2;
	const y = (shape.kind === 'group' ? point.y * shape.height / shape.contentHeight : point.y) - shape.height / 2;
	const angle = shape.rotation * Math.PI / 180;
	return { x: shape.x + shape.width / 2 + x * Math.cos(angle) - y * Math.sin(angle), y: shape.y + shape.height / 2 + x * Math.sin(angle) + y * Math.cos(angle) };
}

/** Wires can reach descendants inside groups without changing the editor's group selection contract. */
export function interactionShapeEntries(shapes: readonly CanvasShape[]): readonly { shape: CanvasShape; world: CanvasShape; ancestors: readonly CanvasShape[]; }[] {
	return flattenCanvasShapes(shapes).map(shape => {
		const ancestors = interactionPath(shapes, shape.id).slice(0, -1);
		let center = { x: shape.x + shape.width / 2, y: shape.y + shape.height / 2 }, scale = 1, rotation = shape.rotation;
		for (const parent of [...ancestors].reverse()) { center = parentPoint(parent, center); rotation += parent.rotation; if (parent.kind === 'group') { scale *= parent.width / parent.contentWidth; } }
		const width = shape.width * scale, height = shape.height * scale;
		return { shape, world: { ...shape, x: center.x - width / 2, y: center.y - height / 2, width, height, rotation }, ancestors };
	});
}
