import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import type { CanvasPoint } from '../../common/canvasGeometry.js';
import { canvasModes, type CanvasKind } from '../../common/canvasKinds.js';
import { canvasEdits } from '../../common/commands/canvasEdits.js';
import { DocumentCommands } from '../../common/commands/documentCommands.js';
import type { ICanvasDocumentEngine } from '../../common/engine/canvasDocumentEngine.js';
import { parseCanvasDocument } from '../../common/model/canvasDocument.js';
import { CanvasModel } from '../../common/model/canvasModel.js';
import { canvasParentDelta } from '../../common/model/canvasShapes.js';

/** Drive the real model, editor commands and tool interpreter without opening a pane. */
export class ExistingDocument extends CanvasModel implements ICanvasDocumentEngine {
	constructor(private readonly kind: CanvasKind, manifest: string) {
		super(canvasModes[kind]);
		this.replace(parseCanvasDocument(manifest));
	}

	translate(base: string, id: string, worldDelta: CanvasPoint): void {
		if (this.version !== base) throw new Error('staleVersion');
		const entry = this.getShapeEntry(id)!;
		const delta = canvasParentDelta(entry, worldDelta);
		new DocumentCommands(this).updateShapes([{ ...entry.shape, x: entry.shape.x + delta.x, y: entry.shape.y + delta.y }]);
	}

	apply(base: string, edits: readonly ArtifactCanvasEdit[]): void {
		if (this.version !== base) throw new Error('staleVersion');
		const next = canvasEdits(this.kind, this.serialized, edits);
		this.applyEdit(next.shapes, next.assets, next.resources);
	}
}
