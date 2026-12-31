import type { CanvasShape } from '../../canvasEditor/common/model/canvasDocument.js';

/** A hidden or deleted cover follows the first visible slide without changing the saved choice. */
export function slideCover(shapes: readonly CanvasShape[], coverFrameId: string | undefined): CanvasShape | undefined {
	let first: CanvasShape | undefined;
	for (const shape of shapes) {
		if (shape.kind !== 'frame' || shape.visible === false) continue;
		if (shape.id === coverFrameId || !coverFrameId) return shape;
		first ??= shape;
	}
	return first;
}
