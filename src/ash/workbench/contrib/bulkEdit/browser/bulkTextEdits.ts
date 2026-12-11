import type { URI } from '../../../../base/common/uri.js';
import type { LanguageTextDocumentEdit } from '../../../../editor/common/languages.js';
import { WorkspaceEditConflictError } from '../../../../editor/browser/services/bulkEditService.js';
import type { ITextModelResourceService, TextModelReference } from '../../../services/textmodelResolver/common/textModelResourceService.js';
import type { TextModelEditSource } from '../../../../editor/common/textModelEditSource.js';
import type { DisposableMap } from '../../../../base/common/lifecycle.js';
import type { TextModel, TextModelUndoRedoSnapshot } from '../../../../editor/common/model/textModel.js';

export interface BulkTextEditModel {
	readonly reference: TextModelReference;
	readonly wasOpen: boolean;
	version: number;
	undoRedoSnapshot?: TextModelUndoRedoSnapshot;
	relocated?: { readonly resource: URI; readonly model: WeakRef<TextModel>; version: number; };
}

interface TextOperation {
	readonly entry: LanguageTextDocumentEdit;
	readonly model: BulkTextEditModel;
	readonly before: string;
	readonly after: string;
}

/** Applies a preflighted text step through the shared model and retains its exact inverse. */
export class BulkTextEdits {
	constructor(
		private readonly operation: TextOperation,
		private readonly models: ITextModelResourceService,
		private readonly inverses: (() => Promise<void>)[],
		private readonly failedSaves: DisposableMap<string, TextModelReference>,
		private readonly signal: AbortSignal,
		private readonly reason: TextModelEditSource | undefined,
		private readonly skipSave: boolean,
	) { }

	public async apply(): Promise<readonly URI[]> {
		const { entry, model, before, after } = this.operation;
		if (model.reference.model.version !== model.version) {
			throw new WorkspaceEditConflictError(`Workspace edit for '${entry.resource.toString()}' is stale`);
		}
		if (model.reference.model.getText() !== before) {
			throw new WorkspaceEditConflictError(`Workspace edit content for '${entry.resource.toString()}' changed during application`);
		}
		if (before === after) {
			return [];
		}
		model.reference.model.applyOperations(entry.edits, { editSource: this.reason });
		model.version = model.reference.model.version;
		const appliedVersion = model.reference.model.getAlternativeVersionId();
		const snapshot = model.reference.model.createUndoRedoSnapshot();
		model.undoRedoSnapshot = snapshot;
		this.inverses.push(() => this.undoText(appliedVersion, snapshot));
		if (!model.wasOpen && !this.skipSave) {
			try {
				// These writes persist the workspace transaction, rather than starting a user save.
				await model.reference.save(this.signal, { skipSaveParticipants: true });
			} catch (error) {
				this.failedSaves.set(entry.resource.toString(), model.reference);
				throw error;
			}
		}
		if (model.reference.model.getText() !== after) {
			throw new WorkspaceEditConflictError(`Workspace edit for '${entry.resource.toString()}' produced an inconsistent result`);
		}
		return [entry.resource];
	}

	private async undoText(appliedVersion: number, snapshot: TextModelUndoRedoSnapshot | undefined): Promise<void> {
		const { entry, before, after, model } = this.operation;
		const relocated = model.relocated;
		using reference = await this.models.acquire({ resource: relocated?.resource ?? model.reference.resource }, new AbortController().signal);
		if (relocated) {
			// The replacement editor owns a fresh undo stack. Reverse this step only against the exact handed-off draft.
			if (reference.model !== relocated.model.deref() || reference.model.getAlternativeVersionId() !== relocated.version || reference.model.getText() !== after) {
				throw new WorkspaceEditConflictError(`Workspace edit target '${relocated.resource.toString()}' changed before replacement`);
			}
			reference.model.applyOperations([{ range: reference.model.getFullModelRange(), text: before }], { editSource: this.reason });
			relocated.version = reference.model.getAlternativeVersionId();
			return;
		}
		// The resolver's bounded cache may evict this step between validation and rollback.
		// Restore only a fresh model; live edits must still fail the version check below.
		if (snapshot && reference.model.version === 1 && !reference.model.canUndo() && !reference.model.canRedo()) {
			reference.model.restoreUndoRedoSnapshot(snapshot);
		}
		if (reference.model.getText() !== after || reference.model.getAlternativeVersionId() !== appliedVersion) {
			throw new WorkspaceEditConflictError(`Workspace edit target '${entry.resource.toString()}' changed before replacement`);
		}
		if (!reference.model.undo() || reference.model.getText() !== before) {
			throw new WorkspaceEditConflictError(`Workspace edit for '${entry.resource.toString()}' is no longer the latest undo step`);
		}
		if (!model.wasOpen && !this.skipSave) {
			await reference.save(new AbortController().signal, { skipSaveParticipants: true });
			if (this.failedSaves.get(entry.resource.toString()) === model.reference) {
				this.failedSaves.deleteAndDispose(entry.resource.toString());
			}
		}
	}
}
