import { checkpointScene } from '../engine/wasmCanvasScene.js';
import { resolveCanvasMode } from './canvasModes.js';
import { NativeBoard } from './canvasNativeBoard.js';
import { canvasBoardStart, isResolvedWindow, takeNativeRoot, type NativeSnapshot } from './canvasPackage.js';
import { bufferedPath, samePathContours } from './canvasPathBuffer.js';
import { structuralEquals } from '../../../../../base/common/equals.js';
import { LRUCachedFunction } from '../../../../../base/common/cache.js';
import type { ArtifactCanvasEdit } from '../../../../../platform/agentHost/common/appServerApi.js';
import { canvasEdits, type CanvasTextResolver } from '../commands/canvasEdits.js';
import { canvasInput, canvasRuntime, type CanvasScene, type CanvasSelectionState, type CanvasStore, type CanvasWrite } from '../engine/canvasRuntime.js';
import { canvasTreeSome, canvasSelectionSlots, CanvasFrameSet, canvasSlotIndex, flattenCanvasShapes, CanvasShapeIndex, canvasSlots, mapCanvasShapes, mapCanvasSiblings, type ShapeEntry } from './canvasShapes.js';
import type { CanvasTextMeasurer } from './canvasText.js';
import { isPagedCanvasMode, CanvasWorkspaceId, type CanvasKind } from '../canvasKinds.js';
import { Emitter } from '../../../../../base/common/event.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { documentFromShapes, hasFixedCanvasLayout, canPackCanvasPath, snapshotCanvasValue, type CanvasAsset, type CanvasDocument, type CanvasPathNode, type CanvasShape } from './canvasDocument.js';
import { recordCanvasEdit, resolveCanvasComponents } from './components.js';
import { emptyCanvasResources, getCanvasLibraryShapes, resolveCanvasResources, type CanvasResources } from './canvasResources.js';
import { reconcileInteractionLinks } from './canvasInteractions.js';
import { resolveCanvasEditLayout, resolveCanvasLayout } from './layout.js';

type Component = NonNullable<Extract<CanvasShape, { kind: 'frame'; }>['component']>;
type VariantPlans = {
	append: { x: number; y: number; width: number; height: number; name: string; };
	properties: { set: Component; mains: Component[]; };
	value: Component;
};
type VariantEdit = { type: 'append'; source: string; label: string; }
	| { type: 'properties'; properties: readonly string[]; renamed?: readonly [string, string]; default: string; }
	| { type: 'value'; source: string; property: string; value: string; };

type OrderEdit = { type: 'front' | 'back' | 'forward' | 'backward' | 'wrap' | 'duplicate'; }
	| { type: 'place'; target: string; after: boolean; copy: boolean; }
	| { type: 'replace'; parent?: string; };

const hasInstance = canvasTreeSome(shape => shape.kind === 'frame' && !!shape.instance);

/** A stable tree only needs new records for changed nodes. Rust retains the ownership edges. */
function changedLayers(before: readonly CanvasShape[], after: readonly CanvasShape[], result: object[]): boolean {
	if (before === after) return true;
	if (before.length !== after.length) return false;
	for (let i = 0; i < before.length; i++) {
		const previous = before[i], shape = after[i];
		if (previous === shape) continue;
		if (previous.id !== shape.id || previous.kind !== shape.kind) return false;
		if (shape.kind === 'frame' || shape.kind === 'group') {
			if (!('children' in previous)) return false;
			// A changed child replaces each ancestor in the projection. Sending
			// the ancestor as well would clone its entire ordered ID list in Rust.
			const fields = { ...shape, children: null };
			if (!structuralEquals(fields, { ...previous, children: null })) result.push(fields);
			if (!changedLayers(previous.children, shape.children, result)) return false;
		} else if (shape.kind === 'path' && previous.kind === 'path' && !shape.network && !previous.network
			&& samePathContours(previous, shape)) {
			// Keep the original field positions while borrowing this revision's contours.
			result.push(bufferedPath(shape)?.packed(shape, true) ?? { ...shape, nodes: null, subpaths: shape.subpaths ? null : undefined });
		} else {
			result.push(shape);
		}
	}
	return true;
}

// One normalized buffer for both persistence and scene construction. Optional
// vertex fields and custom order remain in the ordinary JSON representation.
function packLayers(frames: CanvasFrameSet) {
	let size = 0;
	// A native file already owns a contiguous control stream in traversal
	// order. Only changed layouts and mixed representations need repacking.
	let start: ReturnType<typeof bufferedPath>;
	let contiguous = true;
	for (const shape of frames.slots.flat) {
		const block = shape.kind === 'path' && bufferedPath(shape);
		if (block) {
			start ??= block;
			if (!block.adjacentTo(start, size * 6)) contiguous = false;
			size += block.length / 6;
			continue;
		}
		if (!canPackCanvasPath(shape)) continue;
		contiguous = false;
		size += shape.nodes.length;
		for (const contour of shape.subpaths ?? []) size += contour.nodes.length;
	}
	const controls = start && contiguous ? start.span(size * 6) : new Float64Array(size * 6);
	let offset = 0;
	const pack = (nodes: readonly CanvasPathNode[]) => {
		for (const { x, y, incoming, outgoing } of nodes) {
			controls[offset++] = x;
			controls[offset++] = y;
			controls[offset++] = incoming.x;
			controls[offset++] = incoming.y;
			controls[offset++] = outgoing.x;
			controls[offset++] = outgoing.y;
		}
		return nodes.length;
	};
	const packLayer = (shape: CanvasShape): object | string => {
		if ((shape.kind === 'rectangle' || shape.kind === 'ellipse') && Object.keys(shape).length === 8
			&& [shape.x, shape.y, shape.width, shape.height, shape.rotation].every(value => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)) {
			return shape.id + shape.fill;
		}
		if (shape.kind === 'frame' || shape.kind === 'group') return { ...shape, children: shape.children.map(packLayer) };
		const block = shape.kind === 'path' && bufferedPath(shape);
		if (block) {
			if (!contiguous) block.copyTo(controls, offset);
			offset += block.length;
			return block.packed(shape);
		}
		if (canPackCanvasPath(shape)) {
			return { ...shape, nodes: pack(shape.nodes), subpaths: shape.subpaths?.map(contour => ({ ...contour, nodes: pack(contour.nodes) })) };
		}
		return shape;
	};
	return { shapes: frames.shapes.map(packLayer), controls };
}

// Only the bounded manifest cache owns reusable writer roots. Projection
// identity protects against layout changes and separate revisions of the file.
interface OpenRoot {
	checkpoint?: ReturnType<CanvasStore['checkpoint']>;
	scene?: CanvasScene;
	fixedLayout?: boolean;
}
const openRoots = new WeakMap<CanvasDocument, OpenRoot>();

export function retainCanvasFile(document: CanvasDocument) {
	const entry: OpenRoot = { checkpoint: takeNativeRoot(document) };
	openRoots.set(document, entry);
	return toDisposable(() => {
		openRoots.delete(document);
		entry.scene?.free();
		entry.checkpoint?.free();
	});
}

interface SelectionPlan extends SelectionCapabilities {
	readonly editable: readonly number[];
	readonly copies: readonly number[];
	readonly variant: number | null;
}

export interface SelectionCapabilities {
	readonly componentSet: boolean;
	readonly hasInstanceChild: boolean;
	readonly hasIndependent: boolean;
	readonly hasText: boolean;
	readonly textOnly: boolean;
	readonly vector: boolean;
	readonly flatten: boolean;
	readonly group: boolean;
	readonly combine: boolean;
	readonly component: boolean;
	readonly layout: boolean;
	readonly align: boolean;
	readonly grid: boolean;
	readonly distribute: boolean;
	readonly sizes: boolean;
	readonly ungroup: boolean;
}

/** Read projection and command adapter for the working copy's single Rust writer. */
export class CanvasModel extends Disposable {
	private readonly writer: CanvasStore;
	private readonly frames = this._register(new MutableDisposable<CanvasFrameSet>());
	private get store(): CanvasStore {
		if (this.isDisposed) throw new Error('disposed');
		return this.writer;
	}
	private readonly groups = new WeakMap<object, string>();
	private document: CanvasDocument;
	private content?: string;
	private revision?: string;

	constructor(mode: CanvasWorkspaceId = CanvasWorkspaceId.Design, public readonly measureText?: CanvasTextMeasurer, private readonly options: {
		readonly checkWrite?: () => void;
		readonly resolveTextChanges?: CanvasTextResolver;
	} = {}) {
		super();
		this.document = documentFromShapes([], { documentId: generateUuid(), artifactId: generateUuid(), mode, createdAt: Date.now() });
		const { CanvasStore } = canvasRuntime();
		this.writer = new CanvasStore(canvasInput(this.document), this.document);
		this._register(toDisposable(() => this.writer.free()));
	}

	private readonly changeEmitter = this._register(new Emitter<'edit' | 'replace' | 'hydrate'>());
	/** Replacement resets per-view selection; edits retain surviving object IDs. */
	public readonly onDidChange = this.changeEmitter.event;

	// Retain geometry for one committed shape tree. Preview scenes have their own coordinates.
	private readonly shapeIndex = new LRUCachedFunction((shapes: readonly CanvasShape[]) =>
		NativeBoard.get(shapes) ?? CanvasFrameSet.get(shapes)?.index ?? new CanvasShapeIndex(canvasSlots(shapes)));

	public get shapeEntries(): readonly ShapeEntry[] { return this.shapeIndex.get(this.document.shapes).entries; }
	public getShapeSlot(id: string): number | undefined {
		return this.shapeIndex.get(this.document.shapes).byId.get(id);
	}

	public getShapeEntry(id: string): ShapeEntry | undefined {
		const index = this.shapeIndex.get(this.document.shapes);
		const slot = index.byId.get(id);
		return slot === undefined ? undefined : index.entry(slot);
	}

	/** Keep document order. Editing a container can include its descendants in one operation. */
	public getShapeEntries(ids: ReadonlySet<string>, options?: { readonly rootsOnly?: boolean; }): readonly ShapeEntry[] {
		if (!ids.size) return [];
		if (ids.size === 1) {
			const [id] = ids;
			const entry = this.getShapeEntry(id);
			return entry ? [entry] : [];
		}
		return this.shapeIndex.get(this.document.shapes).selection(ids).filter(entry => !options?.rootsOnly || !entry.ancestors.some(id => ids.has(id)));
	}

	public selectionCapabilities(selection: CanvasSelectionState): SelectionCapabilities {
		return JSON.parse(this.store.selectionCapabilities(selection));
	}

	public selectionPlan(ids: ReadonlySet<string>): SelectionPlan {
		const slots = canvasSelectionSlots(this.shapeIndex.get(this.document.shapes), ids);
		return JSON.parse(this.store.selectionPlan(this.version, slots));
	}

	public retainSelection(selection: CanvasSelectionState): boolean {
		return this.store.retainSelection(selection);
	}

	public isLocked(id: string, includeSelf = true): boolean {
		return this.store.locked(id, includeSelf);
	}

	public findAncestor(id: string, matches: (parent: NonNullable<ShapeEntry['parent']>) => boolean): ShapeEntry['parent'] {
		let parent = this.getShapeEntry(id)?.parent;
		while (parent && !matches(parent)) parent = this.getShapeEntry(parent.id)?.parent;
		return parent;
	}

	public snapshot() { return { version: this.version, content: this.serialized } as const; }
	/** Retain the immutable file root without exporting a manifest just to check for changes. */
	public nativeSnapshot(): NativeSnapshot {
		return { document: this.document, root: this.store.checkpoint() };
	}

	public checkpoint(written?: { readonly document: CanvasDocument; readonly content?: string; readonly root?: NativeSnapshot['root']; }) {
		const document = written?.document ?? this.document;
		// A pinned tool write or Save As can finish after a newer edit. Only
		// the bytes of that write can serve as its baseline in that case.
		const root = written?.root ?? (document === this.document ? this.store.checkpoint() : undefined);
		const fallback = root ? undefined : written?.content;
		let checked: string | undefined;
		let clean = false;
		return Object.assign(toDisposable(() => root?.free()), {
			document, root,
			matches: () => {
				if (this.document === document) return true;
				if (checked !== this.version) {
					clean = root ? this.store.matches(root) : this.serialized === fallback;
					checked = this.version;
				}
				return clean;
			},
		});
	}

	public get serialized(): string { return this.content ??= this.store.serialized; }
	public get value(): CanvasDocument { return this.document; }
	public get version(): string {
		const store = this.store;
		return this.revision ??= store.version;
	}
	public get canUndo(): boolean { return !this.isDisposed && this.store.canUndo; }
	public get canRedo(): boolean { return !this.isDisposed && this.store.canRedo; }

	private publish(kind: 'edit' | 'replace' | 'hydrate', beforeNotify?: () => void): void {
		this.document = this.store.projection(0);
		if (this.frames.value?.shapes !== this.document.shapes) {
			this.frames.clear();
			// Existing panes apply the pose delta. A newly opened pane or a
			// non-adjacent history jump may need the complete checkpoint scene.
			const frames = new CanvasFrameSet(this.document.shapes);
			if (NativeBoard.get(this.document.shapes)) {
				frames.attach(() => {
					using root = this.store.checkpoint();
					return root.scene()!;
				});
			} else {
				frames.attachPaths(() => {
					using root = this.store.checkpoint();
					return root.bindPaths(frames.frames);
				});
			}
			this.frames.value = frames;
		}
		this.content = undefined;
		this.revision = undefined;
		beforeNotify?.();
		this.changeEmitter.fire(kind);
	}

	/** Resolve host-dependent changes outside the WASM borrow and publish all roots atomically. */
	private rewriteHistory(change: (document: CanvasDocument) => CanvasDocument, identity?: string, beforeNotify?: () => void): void {
		const base = this.version;
		const slots: number[] = [], inputs: string[] = [], views: CanvasDocument[] = [];
		for (let i = 0; ; i++) {
			const before: CanvasDocument | undefined = this.store.projection(i);
			if (!before) break;
			const next = change(before);
			if (next === before) continue;
			slots.push(i);
			inputs.push(canvasInput(next));
			views.push(next);
		}
		if (this.store.rewrite(base, identity, Uint32Array.from(slots), inputs, views)) this.publish('edit', beforeNotify);
	}

	public changeIdentity(documentId: string): void {
		this.options.checkWrite?.();
		this.rewriteHistory(document => snapshotCanvasValue({ ...document, documentId }), documentId);
	}

	public replace(document: CanvasDocument, beforeNotify?: () => void, kind: 'edit' | 'replace' | 'hydrate' = 'replace'): void {
		const base = this.version;
		// Files retain materialized instances for orphan recovery. A surviving main
		// still owns inherited fields when loading an externally edited document.
		const entry = openRoots.get(document);
		const resources = document.resources ?? emptyCanvasResources;
		const board = NativeBoard.get(document.shapes);
		using native = takeNativeRoot(document);
		const source = entry?.checkpoint ?? native;
		const fixed = hasFixedCanvasLayout(document);
		const layout = fixed || board || entry?.fixedLayout || kind === 'hydrate' && source && isResolvedWindow(document) ? document.shapes
			: this.resolveComponents(resolveCanvasResources(document.shapes, resources), resources);
		const next = layout === document.shapes && (fixed || board || source)
			? document : documentFromShapes(layout, document, document.assets);
		const frames = new CanvasFrameSet(next.shapes);
		try {
			const cached = next.shapes === document.shapes ? entry : undefined;
			const changes: object[] = [];
			using adjusted = source && next.shapes !== document.shapes && changedLayers(document.shapes, next.shapes, changes)
				? source.withLayers(canvasInput(changes)) : undefined;
			const checkpoint = next.shapes === document.shapes ? source : adjusted;
			if (checkpoint) {
				const scene = cached?.scene?.fork() ?? checkpointScene(checkpoint, frames);
				if (scene) {
					frames.attach(scene);
					this.store.restore(base, checkpoint, next);
					if (cached && !cached.scene) cached.scene = scene.fork();
				} else {
					frames.attach(this.store.reopen(base, checkpoint, next, frames.frames));
				}
			} else {
				const { shapes, controls } = packLayers(frames);
				const input = { ...next, shapes };
				// The file reader has checked the numbers in a fixed snapshot already.
				frames.attach(this.store.replace(base, fixed ? JSON.stringify(input) : canvasInput(input), next, frames.frames, controls));
				if (cached) cached.checkpoint = this.store.checkpoint();
			}
			// Only reuse a layout that resolved to the exact input. Text can
			// change when a font arrives, including inside library instances.
			if (cached && cached.fixedLayout === undefined) {
				cached.fixedLayout = !!board || !document.resources && !frames.slots.flat.some(shape => shape.kind === 'text' || shape.kind === 'frame' && shape.instance);
			}
		} catch (error) {
			frames.dispose();
			throw error;
		}
		this.frames.value = frames;
		this.publish(kind, beforeNotify);
	}

	/** Only unchanged leaves can leave the resident window. A structural
	 * change keeps all resident ranges until the ownership graph is saved. */
	public boardPins(before: CanvasDocument, selection?: ReadonlySet<string>): ReadonlySet<string> | undefined {
		const pins = new Set(selection);
		const original = NativeBoard.get(before.shapes);
		const frame = original ? original.frame : before.shapes[0]?.kind === 'frame' ? before.shapes[0] : undefined;
		for (let i = 0; ; i++) {
			const doc: CanvasDocument | undefined = this.store.projection(i);
			if (!doc) return pins;
			if (doc.shapes === before.shapes) continue;
			const board = NativeBoard.get(doc.shapes);
			if (original && board?.leaves === original.leaves) {
				for (const [slot, shape] of board.positions) if (original.positions.get(slot) !== shape) pins.add(shape.id);
				for (const [slot, shape] of original.positions) if (!board.positions.has(slot)) pins.add(shape.id);
				continue;
			}
			const first = doc.shapes[0];
			if (frame && (doc.shapes.length !== 1 || first.kind !== 'frame' || first.id !== frame.id)) return;
			// Mixed history can include a structural edit. Compare like-for-like
			// immutable shapes only after the slot-based comparison no longer applies.
			const saved = frame?.children ?? before.shapes;
			const leaves = frame && first.kind === 'frame' ? first.children : doc.shapes;
			if (leaves.length !== saved.length) return;
			for (let j = 0; j < leaves.length; j++) {
				if (leaves[j].id !== saved[j].id) return;
				if (leaves[j] !== saved[j]) pins.add(leaves[j].id);
			}
		}
	}

	/** Newly visible leaves are inserted before their next loaded sibling in
	 * each history root. Keep moves, deletions and user-created layers intact. */
	public expandBoard(saved: NativeSnapshot, after: CanvasDocument, ready: (root: NativeSnapshot['root']) => void, nested = false): void {
		const base = this.version;
		const before = saved.document;
		const original = NativeBoard.get(before.shapes), target = NativeBoard.get(after.shapes);
		const frame = original ? original.frame : before.shapes.length === 1 && before.shapes[0].kind === 'frame' ? before.shapes[0] : undefined;
		const previous = new Set((nested ? flattenCanvasShapes(before.shapes) : original?.leaves ?? frame?.children ?? before.shapes).map(shape => shape.id));
		const merge = (current: readonly CanvasShape[], all: readonly CanvasShape[]) => {
			const present = new Set(current.map(s => s.id));
			const additions = new Map<string | undefined, CanvasShape[]>();
			let pending: CanvasShape[] = [];
			for (const shape of all) {
				if (!previous.has(shape.id)) pending.push(shape);
				else if (pending.length && present.has(shape.id)) { additions.set(shape.id, pending); pending = []; }
			}
			const kept = current.filter(shape => !previous.has(shape.id) || disk.has(shape.id));
			return [...kept.flatMap(shape => [...additions.get(shape.id) ?? [], shape]), ...pending];
		};
		const disk = target?.byId ?? canvasSlotIndex(flattenCanvasShapes(after.shapes));
		const parents = new Map<string, readonly CanvasShape[]>();
		if (nested) {
			for (const item of flattenCanvasShapes(after.shapes)) {
				if ((item.kind === 'frame' || item.kind === 'group') && item.children.some(child => !previous.has(child.id))) {
					parents.set(item.id, item.children);
				}
			}
		}
		const plan: number[] = [], views: CanvasDocument[] = [];
		for (let i = 0; ; i++) {
			const doc: CanvasDocument | undefined = this.store.projection(i);
			if (!doc) break;
			const board = NativeBoard.get(doc.shapes);
			if (original && target && board?.leaves === original.leaves) {
				plan.push(target.length);
				for (const [id, slot] of disk) plan.push(board.byId.get(id) ?? ~slot);
				views.push(board.rebase(target, original).document(doc));
				continue;
			}
			const all = frame && after.shapes[0].kind === 'frame' ? after.shapes[0].children : after.shapes;
			const shapes = nested ? mapCanvasShapes(doc.shapes, shape => {
				const incoming = parents.get(shape.id);
				return incoming && (shape.kind === 'group' || shape.kind === 'frame')
					? { ...shape, children: merge(shape.children, incoming) } : shape;
			}) : frame ? doc.shapes.map(shape => shape.id === frame.id && shape.kind === 'frame'
				? { ...shape, children: merge(shape.children, all) } : shape) : merge(doc.shapes, all);
			const next = documentFromShapes(shapes, doc, doc.assets);
			const old = canvasSlotIndex(flattenCanvasShapes(doc.shapes));
			const flat = flattenCanvasShapes(next.shapes);
			plan.push(flat.length);
			for (const layer of flat) plan.push(old.get(layer.id) ?? ~disk.get(layer.id)!);
			views.push(next);
		}
		const root = takeNativeRoot(after) ?? openRoots.get(after)?.checkpoint?.duplicate();
		if (!root) throw new Error('Missing native canvas root');
		try { this.store.expand(base, root, saved.root, Uint32Array.from(plan), views); }
		catch (error) { root.free(); throw error; }
		this.publish('hydrate', () => ready(root));
	}

	public pendingPages(includeHistory = false): number[] {
		return Array.from(this.store.pendingPages(includeHistory));
	}

	/** Loading a page must neither create an undo step nor undo a move or deletion made while reading. */
	public resolvePages(indices: readonly number[], frames: readonly CanvasShape[], assets: readonly CanvasAsset[], native?: { baseline?: CanvasDocument; beforeNotify: (baseline?: CanvasDocument) => void; }): void {
		const imported = documentFromShapes(resolveCanvasLayout(frames, frames, this.measureText), undefined, assets);
		const pages = new Map(indices.map((index, slot) => [index, imported.shapes[slot]]));
		const resolve = (document: CanvasDocument): CanvasDocument => {
			let changed = false;
			const shapes = document.shapes.map(shape => {
				if (shape.kind !== 'frame' || shape.sourcePage === undefined) return shape;
				const page = pages.get(shape.sourcePage);
				if (!page) return shape;
				changed = true;
				if (native) {
					// The root owns the editable frame, including newer notes and styles.
					if (page.kind !== 'frame' || page.id !== shape.id) throw new TypeError('Invalid canvas page');
					const { sourcePage: _, ...frame } = shape;
					return Object.freeze({ ...frame, children: page.children });
				}
				return Object.freeze({ ...page, id: shape.id, x: shape.x, y: shape.y });
			});
			return changed ? Object.freeze({ ...document, shapes: Object.freeze(shapes), assets: Object.freeze([...document.assets, ...imported.assets]) }) : document;
		};
		// The saved root is outside the undo stack. Resolve its placeholders
		// as well so undoing the last edit still matches the saved revision.
		const baseline = native?.baseline && resolve(native.baseline);
		this.rewriteHistory(resolve, undefined, native && (() => native.beforeNotify(baseline)));
	}

	/** Font availability changes derived geometry in every history entry, never adds an edit. */
	public refreshTextLayout(): void {
		this.rewriteHistory(document => NativeBoard.get(document.shapes) ? document :
			documentFromShapes(resolveCanvasLayout(document.shapes, document.shapes, this.measureText), document, document.assets));
	}

	public undo(base = this.version): void { this.options.checkWrite?.(); if (this.store.undo(base)) this.publish('edit'); }
	public redo(base = this.version): void { this.options.checkWrite?.(); if (this.store.redo(base)) this.publish('edit'); }

	/** Rebuild only the path to the changed object, then commit through the normal history boundary. */
	public replaceShape(shape: CanvasShape, assets?: readonly CanvasAsset[], undoGroup?: object): void {
		const entry = this.getShapeEntry(shape.id);
		if (!entry || (shape === entry.shape && (!assets || assets === this.document.assets))) return;
		const board = (!assets || assets === this.document.assets) && NativeBoard.get(this.document.shapes)?.translated(shape);
		if (board) {
			const layer = shape.kind === 'path' ? bufferedPath(shape)!.packed(shape, true) : shape;
			using edit = this.store.prepareLayers(this.version, canvasInput([layer]), board.document(this.document));
			this.commitEdit(edit, undoGroup);
			return;
		}
		const replace = (siblings: readonly CanvasShape[], value: CanvasShape) => siblings.map(sibling => sibling.id === value.id ? value : sibling);
		const leaf = shape;
		let parent = entry.parent;
		while (parent) {
			shape = { ...parent, children: replace(parent.children, shape) };
			parent = this.getShapeEntry(parent.id)?.parent;
		}
		const shapes = replace(this.document.shapes, shape);
		// A placed view can only change the frame. On an independent board
		// translation cannot affect layout, bindings, connectors or other layers.
		if (leaf.kind === 'path' && entry.shape.kind === 'path' && (!assets || assets === this.document.assets)
			&& leaf.width === entry.shape.width && leaf.height === entry.shape.height && leaf.rotation === entry.shape.rotation) {
			const block = bufferedPath(leaf);
			if (block && block === bufferedPath(entry.shape)
				&& canvasBoardStart(this.document, this.frames.value?.slots.flat ?? flattenCanvasShapes(this.document.shapes), 0) !== undefined) {
				const next = documentFromShapes(shapes, this.document, this.document.assets);
				using edit = this.store.prepareLayers(this.version, canvasInput([block.packed(leaf, true)]), next);
				this.commitEdit(edit, undoGroup);
				return;
			}
		}
		this.applyEdit(shapes, assets, undefined, undoGroup);
	}

	public insertionFrame(shape: CanvasShape, target?: string): ShapeEntry | undefined {
		const center = [shape.x + shape.width / 2, shape.y + shape.height / 2];
		const id: string | null = JSON.parse(this.store.planEdit(this.version, new Uint32Array(), canvasInput({ type: 'insert', center, target })));
		return id ? this.getShapeEntry(id) : undefined;
	}

	public planVariant<T extends VariantEdit>(id: string, change: T): VariantPlans[T['type']] | undefined | null {
		const slot = this.getShapeSlot(id);
		if (slot === undefined || this.isLocked(id)) return;
		return JSON.parse(this.store.planEdit(this.version, Uint32Array.of(slot), canvasInput({ type: 'component', change })));
	}

	public variantFrames(slot: number, sizes: readonly { width: number; height: number; }[]): readonly [number, number, number, number, number][] {
		const input = { type: 'sizes', sizes: sizes.map(({ width, height }) => [width, height]) };
		return JSON.parse(this.store.planEdit(this.version, Uint32Array.of(slot), canvasInput(input)));
	}

	public arrange(slots: readonly number[], axis: 'horizontal' | 'vertical', alignment?: 'start' | 'center' | 'end'): readonly number[] {
		return JSON.parse(this.store.planEdit(this.version, Uint32Array.from(slots), canvasInput({ type: 'arrange', axis, alignment })));
	}

	/** The store returns only changed sibling orders. Slots reuse the exact
	 * projection, including path buffers and untouched descendant lists. */
	public editOrder(slots: readonly number[], edit: OrderEdit, insert?: (previous: CanvasShape | undefined) => readonly CanvasShape[]): boolean {
		const orders = new Map<string | null, (number | null)[]>(JSON.parse(this.store.planEdit(this.version, Uint32Array.from(slots), canvasInput(edit))));
		if (!orders.size) return false;
		const project = (parent: string | null, siblings: readonly CanvasShape[]) => {
			const order = orders.get(parent);
			if (!order) return siblings;
			orders.delete(parent);
			const next: CanvasShape[] = [];
			for (const slot of order) {
				if (slot === null) next.push(...insert!(next.at(-1)));
				else next.push(siblings[slot]);
			}
			return next;
		};
		const roots = project(null, this.document.shapes);
		this.applyEdit(!orders.size ? roots : mapCanvasShapes(roots, shape => {
			if (!orders.size) return undefined;
			return 'children' in shape && orders.has(shape.id) ? { ...shape, children: project(shape.id, shape.children) } : shape;
		}));
		return true;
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
	private recordEdits(shapes: readonly CanvasShape[], inherited = false, previous = this.document.shapes): readonly CanvasShape[] {
		return mapCanvasSiblings(shapes, (shape, index) => {
			const sibling = previous[index];
			const old = shape.id === sibling?.id ? sibling : this.getShapeEntry(shape.id)?.shape;
			if (old === shape) return shape;
			const instance = inherited || shape.kind === 'frame' && !!shape.instance;
			const next = old ? recordCanvasEdit(shape, old, instance) : shape;
			if (!('children' in next)) return next;
			const children = this.recordEdits(next.children, instance, old && 'children' in old ? old.children : []);
			return children === next.children ? next : { ...next, children };
		});
	}

	private resolveComponents(shapes: readonly CanvasShape[], resources = emptyCanvasResources, previous?: readonly CanvasShape[]): readonly CanvasShape[] {
		// Inputs already have their resources resolved. Only inherited fields need
		// another binding and layout pass after component expansion.
		if (!hasInstance(shapes)) {
			return previous ? resolveCanvasEditLayout(shapes, previous, this.measureText) : resolveCanvasLayout(shapes, shapes, this.measureText);
		}
		if (previous) shapes = resolveCanvasLayout(shapes, previous, this.measureText);
		const library = resolveCanvasResources(getCanvasLibraryShapes(resources), resources);
		const instances = resolveCanvasComponents(shapes, library, this.measureText);
		const resolved = resolveCanvasResources(instances, resources);
		return resolveCanvasLayout(resolved, resolved, this.measureText);
	}

	/** A mode selection changes neither the variable graph nor layer ownership. */
	public changeMode(ids: ReadonlySet<string>, collectionId: string, modeId: string): void {
		if (!this.document.resources) return;
		const base = this.version;
		const index = this.shapeIndex.get(this.document.shapes);
		if (index instanceof NativeBoard) return;
		const next = resolveCanvasMode(this.store, base, this.document, index, ids, collectionId, modeId, this.measureText);
		if (!next) return;
		using edit = this.prepareChanges(base, next);
		this.commitEdit(edit);
	}

	public applyEdit(shapes: readonly CanvasShape[], assets: readonly CanvasAsset[] = this.document.assets, resources: CanvasResources | undefined = this.document.resources, undoGroup?: object): void {
		using edit = this.prepareEdit(this.version, shapes, assets, resources);
		this.commitEdit(edit, undoGroup);
	}

	public prepareToolEdit(base: string, kind: CanvasKind, edits: readonly ArtifactCanvasEdit[], images: ReadonlyMap<string, CanvasAsset>, resources = this.document.resources) {
		const source = { writer: this.store, base, resources: resources === this.document.resources ? undefined : resources };
		const next = canvasEdits(kind, source, edits, images);
		// Reopening a tool candidate allocates new arrays. Preserve the identity used by
		// recordEdits to distinguish an inherited override list from an explicit reset.
		const restore = (shapes: readonly CanvasShape[], previous: readonly CanvasShape[]): readonly CanvasShape[] => mapCanvasSiblings(shapes, (shape, index) => {
			const sibling = previous[index];
			const old = sibling?.id === shape.id ? sibling : this.getShapeEntry(shape.id)?.shape;
			if (old === shape) return shape;
			if ('children' in shape) {
				const children = restore(shape.children, old && 'children' in old ? old.children : []);
				if (children !== shape.children) shape = { ...shape, children };
			} else if (old && structuralEquals(old, shape)) return old;
			if (!old || old.kind !== shape.kind) return shape;
			return old.overrides && structuralEquals(old.overrides, shape.overrides) ? { ...shape, overrides: old.overrides } : shape;
		});
		const shapes = restore(next.shapes, this.document.shapes);
		const assets = structuralEquals(this.document.assets, next.assets) ? this.document.assets : next.assets;
		return this.prepareEdit(base, shapes, assets, resources);
	}

	private prepareEdit(base: string, shapes: readonly CanvasShape[], assets: readonly CanvasAsset[], resources: CanvasResources | undefined): CanvasWrite {
		if (this.version !== base) throw new Error('staleVersion');
		// Skip feature resolution only for position changes on a base whose
		// dependency check passed in Rust. Structural edits use the full path.
		if (!resources && !this.document.resources && assets === this.document.assets && this.store.independentPositions()) {
			const layers: object[] = [];
			if (changedLayers(this.document.shapes, shapes, layers) && layers.every(layer => {
				if (!('id' in layer) || typeof layer.id !== 'string' || !('x' in layer) || !('y' in layer)) return false;
				const old = this.getShapeEntry(layer.id)?.shape;
				return old && !('children' in old) && structuralEquals(layer, { ...old, x: layer.x, y: layer.y });
			})) {
				const next = snapshotCanvasValue({ ...this.document, shapes });
				return this.store.prepareLayers(base, canvasInput(layers), next);
			}
		}
		const layers = this.options.resolveTextChanges?.(shapes, shape => {
			const old = this.getShapeEntry(shape.id)?.shape;
			return old?.kind === 'text' && old.text !== shape.text;
		}) ?? shapes;
		const source = resolveCanvasResources(this.recordEdits(layers), resources);
		// Removing a wire target is derived cleanup, not an explicit instance override.
		const resolved = reconcileInteractionLinks(this.resolveComponents(source, resources, this.document.shapes), this.document.shapes, this.store);
		const { coverFrameId, resources: _previousResources, ...identity } = this.document;
		const next = documentFromShapes(resolved, {
			...identity,
			...(coverFrameId && resolved.some(shape => shape.kind === 'frame' && shape.id === coverFrameId) ? { coverFrameId } : {}),
			...(resources ? { resources } : {}),
		}, assets);
		return this.prepareChanges(base, next);
	}

	private prepareChanges(base: string, next: CanvasDocument): CanvasWrite {
		const { coverFrameId } = this.document;
		const layers: object[] = [];
		if (next.assets === this.document.assets && changedLayers(this.document.shapes, next.shapes, layers)) {
			const delta = next.resources === this.document.resources && next.coverFrameId === coverFrameId ? layers : { header: { ...next, shapes: [] }, layers };
			return this.store.prepareLayers(base, canvasInput(delta), next);
		}
		return this.store.prepare(base, canvasInput(next), next);
	}

	public setCoverFrame(id: string): boolean {
		if (!isPagedCanvasMode(this.document.mode) || this.document.coverFrameId === id) return false;
		if (!this.document.shapes.some(shape => shape.kind === 'frame' && shape.id === id)) return false;
		return this.commit(snapshotCanvasValue({ ...this.document, coverFrameId: id }));
	}

	public setCommentPins(commentPins: CanvasDocument['commentPins']): void {
		this.commit(snapshotCanvasValue({ ...this.document, commentPins }));
	}

	public setBackground(background: string): void {
		this.commit(snapshotCanvasValue({ ...this.document, background }));
	}

	public setTitle(title: string): void {
		this.commit(snapshotCanvasValue({ ...this.document, title }));
	}

	private commit(next: CanvasDocument): boolean {
		using edit = this.store.prepareLayers(this.version, canvasInput({ header: { ...next, shapes: [] }, layers: [] }), next);
		return this.commitEdit(edit);
	}

	public commitEdit(edit: CanvasWrite, undoGroup?: object, beforeNotify?: () => void): boolean {
		this.options.checkWrite?.();
		let group: string | undefined;
		if (undoGroup) {
			group = this.groups.get(undoGroup) ?? generateUuid();
			this.groups.set(undoGroup, group);
		}
		if (!this.store.commit(edit, group)) return false;
		this.publish('edit', beforeNotify);
		return true;
	}
}
