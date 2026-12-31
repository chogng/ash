import { canvasInput, canvasRuntime } from '../../canvasEditor/common/engine/canvasRuntime.js';
import { translateCanvasMotion, type CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';
import { mapCanvasShapes } from '../../canvasEditor/common/model/canvasShapes.js';
import { updateCanvasText, type CanvasTextShape } from '../../canvasEditor/common/model/canvasText.js';

/** Keep geometry, text runs and animation tracks in the projection. Chart
 * dependencies only need the editable leaves of their own scene. */
export function resolveSceneCharts(shapes: readonly CanvasShape[], didChange: (shape: CanvasTextShape) => boolean): readonly CanvasShape[] {
	const scenes = [];
	for (const frame of shapes) {
		if (frame.kind !== 'frame' || !frame.scene?.chart || frame.locked || frame.instance) continue;
		const layers = Object.create(null);
		const collect = (shape: CanvasShape) => {
			if (shape.locked || shape.kind === 'frame' && shape.instance) return;
			if ('children' in shape) return shape.children.forEach(collect);
			layers[shape.id] = { kind: shape.kind, y: shape.y, height: shape.height, text: shape.kind === 'text' ? shape.text : undefined, changed: shape.kind === 'text' && didChange(shape) };
		};
		frame.children.forEach(collect);
		scenes.push({ chart: frame.scene.chart, layers });
	}
	if (!scenes.length) return shapes;
	const updates = new Map<string, { text?: string; y?: number; height?: number; opacity?: number; }>(JSON.parse(canvasRuntime().chartUpdates(canvasInput(scenes))));
	return !updates.size ? shapes : mapCanvasShapes(shapes, shape => {
		const patch = updates.get(shape.id);
		if (!patch) return shape;
		const source = shape.kind === 'text' && patch.text !== undefined ? updateCanvasText(shape, patch.text) : shape;
		const next = { ...source, ...patch };
		return shape.motion ? { ...next, motion: translateCanvasMotion(shape.motion, shape, next) } : next;
	});
}
