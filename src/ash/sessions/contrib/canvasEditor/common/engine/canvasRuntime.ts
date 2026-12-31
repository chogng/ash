import initialize, * as bindings from '../../../../../../../.build/canvas/web/ash_canvas_runtime.js';

export const dragCoordinate = bindings.dragCoordinate;
export type { CanvasAnchors, CanvasFrames, CanvasScene, CanvasSelection as CanvasSelectionState, CanvasStore, CanvasWrite } from '../../../../../../../.build/canvas/web/ash_canvas_runtime.js';

// A missing or incompatible binary must fail canvas opens without blocking other editors.
const failure = await initialize().then(() => undefined, cause => new Error('Canvas initialization failed', { cause }));

export function canvasRuntime(): typeof bindings {
	if (failure) throw failure;
	return bindings;
}

/** Reject non-finite coordinates before JSON can turn them into omitted tool fields. */
export function canvasInput(value: unknown): string {
	return JSON.stringify(value, (_key, field) => {
		if (typeof field === 'number' && !Number.isFinite(field)) throw new TypeError('invalidNumber');
		return field;
	});
}
