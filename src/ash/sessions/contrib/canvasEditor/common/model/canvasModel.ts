import { LRUCachedFunction } from '../../../../../base/common/cache.js';
import { getCanvasShapeEntries, type ShapeEntry } from './hitTest.js';
import type { CanvasTextMeasurer } from './canvasText.js';
import { CanvasWorkspaceId } from '../canvasKinds.js';
import { Emitter } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { documentFromShapes, getChangedCanvasOverrides, serializeCanvasDocument, type CanvasAsset, type CanvasDocument, type CanvasShape } from './canvasDocument.js';
import { resolveCanvasComponents } from './components.js';
import { detachEditedBindings, emptyCanvasResources, getCanvasLibraryShapes, resolveCanvasResources, type CanvasResources } from './canvasResources.js';
import { reconcileInteractionLinks } from './canvasInteractions.js';
import { resolveCanvasLayout } from './layout.js';
import { resolveSceneCharts } from './canvasSceneChart.js';

/** Owns committed edits. A pointer gesture commits once, so undo restores the whole gesture. */
export class CanvasModel extends Disposable {
	private document: CanvasDocument;
	constructor(mode: CanvasWorkspaceId = CanvasWorkspaceId.Design, public readonly measureText?: CanvasTextMeasurer) {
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

	// Retain geometry for one committed shape tree. Preview scenes have their own coordinates.
	private readonly shapeIndex = new LRUCachedFunction((shapes: readonly CanvasShape[]) => {
		const entries = getCanvasShapeEntries(shapes);
		return { entries, byId: new Map(entries.map(entry => [entry.shape.id, entry])) };
	});

	public get shapeEntries(): readonly ShapeEntry[] { return this.shapeIndex.get(this.document.shapes).entries; }
	public getShapeEntry(id: string): ShapeEntry | undefined { return this.shapeIndex.get(this.document.shapes).byId.get(id); }

	/** Keep document order. Editing a container can include its descendants in one operation. */
	public getShapeEntries(ids: ReadonlySet<string>, options?: { readonly rootsOnly?: boolean; }): readonly ShapeEntry[] {
		if (!ids.size) return [];
		if (ids.size === 1) {
			const [id] = ids;
			const entry = this.getShapeEntry(id);
			return entry ? [entry] : [];
		}
		return this.shapeEntries.filter(entry => ids.has(entry.shape.id) && (!options?.rootsOnly || !entry.ancestors.some(id => ids.has(id))));
	}

	public findAncestor(id: string, matches: (parent: NonNullable<ShapeEntry['parent']>) => boolean): ShapeEntry['parent'] {
		let parent = this.getShapeEntry(id)?.parent;
		while (parent && !matches(parent)) parent = this.getShapeEntry(parent.id)?.parent;
		return parent;
	}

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
		this.document = documentFromShapes(this.resolveComponents(source, resources), document, document.assets);
		this.modelEpoch = generateUuid();
		this.editRevision = 0;
		this.undoStack.length = 0;
		this.redoStack.length = 0;
		this.changeEmitter.fire('replace');
	}

	public pendingPages(includeHistory = false): number[] {
		const pages = new Set<number>();
		for (const document of includeHistory ? [this.document, ...this.undoStack, ...this.redoStack] : [this.document]) {
			for (const shape of document.shapes) {
				if (shape.kind === 'frame' && shape.sourcePage !== undefined) pages.add(shape.sourcePage);
			}
		}
		return [...pages].sort((a, b) => a - b);
	}

	/** Loading a page must neither create an undo step nor undo a move or deletion made while reading. */
	public resolvePages(indices: readonly number[], frames: readonly CanvasShape[], assets: readonly CanvasAsset[]): void {
		const imported = documentFromShapes(resolveCanvasLayout(frames, frames, this.measureText), undefined, assets);
		const pages = new Map(indices.map((index, slot) => [index, imported.shapes[slot]]));
		const resolve = (document: CanvasDocument): CanvasDocument => {
			let changed = false;
			const shapes = document.shapes.map(shape => {
				if (shape.kind !== 'frame' || shape.sourcePage === undefined) return shape;
				const page = pages.get(shape.sourcePage);
				if (!page) return shape;
				changed = true;
				return Object.freeze({ ...page, id: shape.id, x: shape.x, y: shape.y });
			});
			return changed ? Object.freeze({ ...document, shapes: Object.freeze(shapes), assets: Object.freeze([...document.assets, ...imported.assets]) }) : document;
		};
		for (let index = 0; index < this.undoStack.length; index++) this.undoStack[index] = resolve(this.undoStack[index]);
		for (let index = 0; index < this.redoStack.length; index++) this.redoStack[index] = resolve(this.redoStack[index]);
		const next = resolve(this.document);
		if (next === this.document) return;
		this.document = next;
		this.editRevision++;
		this.changeEmitter.fire('edit');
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

	/** Rebuild only the path to the changed object, then commit through the normal history boundary. */
	public replaceShape(shape: CanvasShape, assets?: readonly CanvasAsset[], undoGroup?: object): void {
		const entry = this.getShapeEntry(shape.id);
		if (!entry || shape === entry.shape) return;
		const replace = (siblings: readonly CanvasShape[], value: CanvasShape) => siblings.map(sibling => sibling.id === value.id ? value : sibling);
		let parent = entry.parent;
		while (parent) {
			shape = { ...parent, children: replace(parent.children, shape) };
			parent = this.getShapeEntry(parent.id)?.parent;
		}
		this.applyEdit(replace(this.document.shapes, shape), assets, undefined, undoGroup);
	}

	public editSiblings(parentId: string | undefined, edit: (shapes: readonly CanvasShape[]) => readonly CanvasShape[]): void {
		if (parentId === undefined) {
			this.applyEdit(edit(this.document.shapes));
			return;
		}
		const parent = this.getShapeEntry(parentId)?.shape;
		if (parent?.kind === 'frame' || parent?.kind === 'group') this.replaceShape({ ...parent, children: edit(parent.children) });
	}

	/** Capture literal edits before layout. Explicit reset and swap commands set their own overrides. */
	private recordEdits(shapes: readonly CanvasShape[], inherited = false): readonly CanvasShape[] {
		return shapes.map(shape => {
			const old = this.getShapeEntry(shape.id)?.shape;
			if (old === shape) return shape;
			const instance = inherited || shape.kind === 'frame' && !!shape.instance;
			let next = old ? detachEditedBindings(shape, old) : shape;
			if (instance && old && shape.overrides === old.overrides) {
				const changed = getChangedCanvasOverrides(next, old);
				if (changed.length) next = { ...next, overrides: [...new Set([...(shape.overrides ?? []), ...changed])] };
			}
			return next.kind === 'frame' || next.kind === 'group' ? { ...next, children: this.recordEdits(next.children, instance) } : next;
		});
	}

	private resolveComponents(shapes: readonly CanvasShape[], resources = emptyCanvasResources): readonly CanvasShape[] {
		const library = resolveCanvasResources(getCanvasLibraryShapes(resources), resources);
		const instances = resolveCanvasComponents(shapes, library, this.measureText);
		const resolved = resolveCanvasResources(instances, resources);
		return resolveCanvasLayout(resolved, resolved, this.measureText);
	}

	public applyEdit(shapes: readonly CanvasShape[], assets: readonly CanvasAsset[] = this.document.assets, resources: CanvasResources | undefined = this.document.resources, undoGroup?: object): void {
		const charts = resolveSceneCharts(shapes, shape => {
			const old = this.getShapeEntry(shape.id)?.shape;
			return old?.kind === 'text' && old.text !== shape.text;
		});
		const source = resolveCanvasResources(this.recordEdits(charts), resources);
		const layout = resolveCanvasLayout(source, this.document.shapes, this.measureText);
		// Removing a wire target is derived cleanup, not an explicit instance override.
		const resolved = reconcileInteractionLinks(this.resolveComponents(layout, resources), this.document.shapes);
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
		if (this.document.mode !== CanvasWorkspaceId.Slides || this.document.coverFrameId === id) return;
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
