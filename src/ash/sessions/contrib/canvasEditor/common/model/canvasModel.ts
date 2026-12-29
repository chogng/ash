import type { CanvasTextMeasurer } from './canvasText.js';
import { ArtifactWorkspaceId } from '../../../artifact/common/artifactWorkspace.js';
import { Emitter } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { documentFromShapes, serializeCanvasDocument, type CanvasAsset, type CanvasDocument, type CanvasShape } from './canvasDocument.js';
import { recordCanvasOverrides, resolveCanvasComponents } from './components.js';
import { emptyCanvasResources, getCanvasLibraryShapes, recordCanvasResourceEdits, resolveCanvasResources, type CanvasResources } from './canvasResources.js';
import { reconcileInteractionLinks } from './canvasInteractions.js';
import { resolveCanvasLayout } from './layout.js';
import { resolveSceneCharts } from './canvasSceneChart.js';

/** Owns committed edits. A pointer gesture commits once, so undo restores the whole gesture. */
export class CanvasModel extends Disposable {
	private document: CanvasDocument;
	constructor(mode: ArtifactWorkspaceId = ArtifactWorkspaceId.Design, public readonly measureText?: CanvasTextMeasurer) {
		super();
		this.document = documentFromShapes([], { documentId: generateUuid(), artifactId: generateUuid(), mode, createdAt: Date.now() });
	}
	private modelEpoch = generateUuid();
	private editRevision = 0;
	private undoGroup: object | undefined;
	private readonly undoStack: CanvasDocument[] = [];
	private readonly redoStack: CanvasDocument[] = [];
	private readonly changeEmitter = this._register(new Emitter<'edit' | 'replace'>());
	/** Replacement resets per-view selection; edits retain surviving object IDs. */
	public readonly onDidChange = this.changeEmitter.event;

	public get value(): CanvasDocument { return this.document; }
	public get version(): string { return `${this.document.documentId}:${this.modelEpoch}:${this.editRevision}`; }
	public get canUndo(): boolean { return this.undoStack.length > 0; }
	public get canRedo(): boolean { return this.redoStack.length > 0; }

	/** Save As changes identity across history so undo cannot return to the source document. */
	public changeIdentity(documentId: string): void {
		const change = (document: CanvasDocument): CanvasDocument => documentFromShapes(document.shapes, { ...document, documentId }, document.assets);
		this.document = change(this.document);
		for (let index = 0; index < this.undoStack.length; index++) { this.undoStack[index] = change(this.undoStack[index]); }
		for (let index = 0; index < this.redoStack.length; index++) { this.redoStack[index] = change(this.redoStack[index]); }
		this.modelEpoch = generateUuid();
		this.editRevision = 0;
		this.changeEmitter.fire('edit');
	}

	public replace(document: CanvasDocument): void {
		this.undoGroup = undefined;
		// Files retain materialized instances for orphan recovery. A surviving main
		// still owns inherited fields when loading an externally edited document.
		const resources = document.resources ?? emptyCanvasResources;
		const source = resolveCanvasResources(document.shapes, resources);
		const components = resolveCanvasComponents(source, resolveCanvasResources(getCanvasLibraryShapes(resources), resources), this.measureText);
		const resolved = resolveCanvasResources(components, resources);
		this.document = documentFromShapes(resolveCanvasLayout(resolved, resolved, this.measureText), document, document.assets);
		this.modelEpoch = generateUuid();
		this.editRevision = 0;
		this.undoStack.length = 0;
		this.redoStack.length = 0;
		this.changeEmitter.fire('replace');
	}

	/** Font availability changes derived geometry in every history entry, never adds an edit. */
	public refreshTextLayout(): void {
		const refresh = (document: CanvasDocument): CanvasDocument => documentFromShapes(resolveCanvasLayout(document.shapes, document.shapes, this.measureText), document, document.assets);
		const next = refresh(this.document);
		for (let index = 0; index < this.undoStack.length; index++) { this.undoStack[index] = refresh(this.undoStack[index]); }
		for (let index = 0; index < this.redoStack.length; index++) { this.redoStack[index] = refresh(this.redoStack[index]); }
		// An unrelated font load (for example, an accessibility dialog) must not
		// invalidate active property controls or mark an unchanged design dirty.
		if (serializeCanvasDocument(next) === serializeCanvasDocument(this.document)) { return; }
		this.document = next;
		this.editRevision++;
		this.changeEmitter.fire('edit');
	}

	public undo(): void {
		this.undoGroup = undefined;
		const previous = this.undoStack.pop();
		if (previous) {
			this.redoStack.push(this.document);
			this.document = previous;
			this.editRevision++;
			this.changeEmitter.fire('edit');
		}
	}

	public redo(): void {
		this.undoGroup = undefined;
		const next = this.redoStack.pop();
		if (next) {
			this.undoStack.push(this.document);
			this.document = next;
			this.editRevision++;
			this.changeEmitter.fire('edit');
		}
	}

	public applyEdit(shapes: readonly CanvasShape[], assets: readonly CanvasAsset[] = this.document.assets, resources: CanvasResources | undefined = this.document.resources, undoGroup?: object): void {
		const edits = recordCanvasResourceEdits(resolveSceneCharts(shapes, this.document.shapes), this.document.shapes);
		const source = resolveCanvasResources(recordCanvasOverrides(edits, this.document.shapes), resources);
		const layout = resolveCanvasLayout(source, this.document.shapes, this.measureText);
		const components = resolveCanvasResources(resolveCanvasComponents(layout, resolveCanvasResources(getCanvasLibraryShapes(resources), resources), this.measureText), resources);
		// Removing a wire target is derived cleanup, not an explicit instance override.
		const resolved = reconcileInteractionLinks(resolveCanvasLayout(components, components, this.measureText), this.document.shapes);
		const { documentId, artifactId, mode, background, title, createdAt, coverFrameId } = this.document;
		const next = documentFromShapes(resolved, {
			documentId, artifactId, mode,
			...(coverFrameId && resolved.some(shape => shape.kind === 'frame' && shape.id === coverFrameId) ? { coverFrameId } : {}),
			...(this.document.commentPins ? { commentPins: this.document.commentPins } : {}),
			...(createdAt === undefined ? {} : { createdAt }),
			...(background === undefined ? {} : { background }),
			...(title === undefined ? {} : { title }),
			...(resources ? { resources } : {}),
		}, assets);
		this.commit(next, undoGroup);
	}

	public setSlideCover(id: string): void {
		if (this.document.mode !== ArtifactWorkspaceId.Slides || this.document.coverFrameId === id) return;
		if (!this.document.shapes.some(shape => shape.kind === 'frame' && shape.id === id)) return;
		this.commit(Object.freeze({ ...this.document, coverFrameId: id }));
	}

	public setCommentPins(commentPins: CanvasDocument['commentPins']): void {
		this.commit(documentFromShapes(this.document.shapes, { ...this.document, commentPins }, this.document.assets));
	}

	public setBackground(background: string): void {
		this.commit(documentFromShapes(this.document.shapes, { ...this.document, background }, this.document.assets));
	}

	public setTitle(title: string): void {
		this.commit(documentFromShapes(this.document.shapes, { ...this.document, title }, this.document.assets));
	}

	private commit(next: CanvasDocument, undoGroup?: object): void {
		if (serializeCanvasDocument(next) === serializeCanvasDocument(this.document)) {
			return;
		}
		if (!undoGroup || undoGroup !== this.undoGroup) { this.undoStack.push(this.document); }
		this.undoGroup = undoGroup;
		this.redoStack.length = 0;
		this.document = next;
		this.editRevision++;
		this.changeEmitter.fire('edit');
	}
}
