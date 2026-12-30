import type { CanvasDocument } from '../../../../../../../.build/canvas/web/ash_canvas.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasPoint } from '../../common/canvasGeometry.js';
import type { ICanvasDocumentEngine } from '../../common/engine/canvasDocumentEngine.js';

/** Explicitly opened for comparison. The caller owns this isolated document and its WASM handle. */
export class WasmCanvasDocument extends Disposable implements ICanvasDocumentEngine {
	private readonly changed = this._register(new Emitter<'edit' | 'replace'>());
	readonly onDidChange = this.changed.event;

	constructor(private readonly document: CanvasDocument) {
		super();
		this._register(toDisposable(() => document.free()));
	}

	get version(): string { return this.document.version; }
	get serialized(): string { return this.document.serialized; }
	get canUndo(): boolean { return this.document.canUndo; }
	get canRedo(): boolean { return this.document.canRedo; }

	translate(base: string, id: string, worldDelta: CanvasPoint): void {
		if (this.document.translate(base, id, worldDelta.x, worldDelta.y)) this.changed.fire('edit');
	}

	apply(base: string, edits: readonly ArtifactCanvasEdit[]): void {
		// JSON.stringify converts non-finite values to null, which means "retain" in an update.
		const batch = JSON.stringify(edits, (_key, value) => {
			if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('invalidNumber');
			return value;
		});
		if (this.document.apply(base, batch)) this.changed.fire('edit');
	}

	undo(base: string): void { if (this.document.undo(base)) this.changed.fire('edit'); }
	redo(base: string): void { if (this.document.redo(base)) this.changed.fire('edit'); }
}

let bindings: Promise<typeof import('../../../../../../../.build/canvas/web/ash_canvas.js')> | undefined;

export function loadCanvasBindings() {
	bindings ??= import('../../../../../../../.build/canvas/web/ash_canvas.js').then(async module => {
		await module.default();
		return module;
	}).catch(error => {
		bindings = undefined;
		throw error;
	});
	return bindings;
}

export async function openWasmCanvasDocument(manifest: string): Promise<WasmCanvasDocument> {
	const { CanvasDocument } = await loadCanvasBindings();
	return new WasmCanvasDocument(new CanvasDocument(manifest));
}
