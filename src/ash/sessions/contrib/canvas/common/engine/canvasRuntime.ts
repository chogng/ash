import initialize, * as bindings from '../../../../../../../.build/canvas/web/ash_canvas_runtime.js';

export const dragCoordinate = bindings.dragCoordinate;
export type { CanvasAnchors, CanvasFrames, CanvasScene, CanvasSelection as CanvasSelectionState, CanvasStore, CanvasWrite } from '../../../../../../../.build/canvas/web/ash_canvas_runtime.js';

let loading: Promise<void> | undefined;

/** Only an operation that needs a document may start the WASM download.
 * Concurrent opens share the same instance. A failed fetch can be retried. */
export function loadCanvasRuntime(): Promise<void> {
	return loading ??= initialize().then(() => undefined, cause => {
		loading = undefined;
		throw new Error('Canvas initialization failed', { cause });
	});
}

/** Synchronous commands run inside an initialized model or importer. */
export function canvasRuntime(): typeof bindings {
	return bindings;
}

/** Reject non-finite coordinates before JSON can turn them into omitted tool fields. */
export function canvasInput(value: unknown): string {
	return JSON.stringify(value, (_key, field) => {
		if (typeof field === 'number' && !Number.isFinite(field)) throw new TypeError('invalidNumber');
		return field;
	});
}
