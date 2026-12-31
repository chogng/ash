import type { CanvasModel } from '../model/canvasModel.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import type { CanvasFrame, CanvasPoint } from '../canvasGeometry.js';
import { canvasInput, canvasRuntime } from '../engine/canvasRuntime.js';
import { moveCanvasShape, type CanvasShape } from '../model/canvasDocument.js';
import { scaleCanvasText } from '../model/canvasText.js';
import type { CanvasBooleanOperation } from '../model/canvasVector.js';

function frame({ x, y, width, height, rotation }: CanvasFrame) { return [x, y, width, height, rotation]; }

export function createLayer(kind: 'frame' | 'rectangle' | 'ellipse' | 'path' | 'text', center: CanvasPoint, text = ''): CanvasShape {
	return JSON.parse(canvasRuntime().layerCommand(canvasInput({ type: 'create', id: generateUuid(), kind, center: [center.x, center.y], text })));
}

function appearance(shape: CanvasShape) {
	const { kind, name, fill, fills, blendMode, opacity, effects, bindings, styleBindings } = shape;
	return { kind, name, fill, fills, blendMode, opacity, effects, bindings, styleBindings, autoLayout: kind === 'frame' ? !!shape.autoLayout || undefined : undefined };
}

export function wrapLayers(children: readonly CanvasShape[], type: 'layout' | 'component' | 'group' | 'componentSet', operation?: CanvasBooleanOperation, label?: string, property?: string) {
	const input = { type, id: generateUuid(), operation, label, property, frames: children.map(frame), first: appearance(children[0]), last: appearance(children.at(-1)!) };
	const { existing, fields, positions } = JSON.parse(canvasRuntime().layerCommand(canvasInput(input))) as {
		existing: boolean; fields: Partial<CanvasShape>; positions: [number, number][];
	};
	const layer = existing ? { ...children[0], ...fields } : { ...fields, children: children.map((child, i) => moveCanvasShape(child, ...positions[i])) };
	return { existing, layer: layer as CanvasShape };
}

export function wrapSelection(model: CanvasModel, ids: ReadonlySet<string>, type: 'layout' | 'component', label?: string): string | undefined {
	const plan = model.selectionPlan(ids);
	if (!plan[type]) return;
	const entries = model.shapeEntries;
	const children = plan.editable.map(slot => entries[slot].shape);
	const { existing, layer } = wrapLayers(children, type, undefined, label);
	if (existing) model.replaceShape(layer);
	else model.editOrder(plan.editable, { type: 'wrap' }, () => [layer]);
	return layer.id;
}

/** One packet per gesture sample. Controls, media and unchanged subtrees stay in the host. */
export function transformLayers(shapes: readonly CanvasShape[], scale: number, center?: CanvasPoint, owner?: CanvasFrame, relative = false): CanvasShape[] {
	const rows: number[] = [];
	function write(shape: CanvasShape, local: number) {
		rows.push(...frame(shape), local, shape.kind === 'path' ? shape.strokeWidth : 0, 0);
		for (const key of shape.motion?.keyframes ?? []) rows.push(key.x, key.y, shape.width, shape.height, key.rotation, local + 2, 0, 0);
		if (shape.kind === 'frame' && !relative) for (const child of shape.children) write(child, 1);
	}
	for (const shape of shapes) write(shape, 0);
	const poses = Float64Array.from(rows);
	canvasRuntime().transformLayers(poses, Float64Array.of(scale, ...(owner ? [...frame(owner), Number(relative)] : center ? [center.x, center.y] : [])));
	let cursor = 0;
	function read(shape: CanvasShape): CanvasShape {
		const i = cursor;
		cursor += 8;
		let next = { ...shape, x: poses[i], y: poses[i + 1], width: poses[i + 2], height: poses[i + 3], rotation: poses[i + 4] };
		if (shape.motion) {
			const keyframes = shape.motion.keyframes.map(key => {
				const k = cursor;
				cursor += 8;
				return { ...key, x: poses[k], y: poses[k + 1], rotation: poses[k + 4] };
			});
			next = { ...next, motion: { ...shape.motion, keyframes } };
		}
		if (next.kind === 'frame' && !relative) return { ...next, children: next.children.map(read) };
		if (next.kind === 'text') return scaleCanvasText(next, poses[i + 7]);
		if (next.kind === 'path') return { ...next, strokeWidth: poses[i + 6] };
		return next;
	}
	return shapes.map(read);
}
