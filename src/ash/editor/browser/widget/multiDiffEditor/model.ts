import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { type DiffModel } from '../../../common/diff/diffModel.js';
import type { URI } from '../../../../base/common/uri.js';

import { ReviewSnapshot, type ReviewModel } from '../../../common/diff/reviewSnapshot.js';

export interface IDocumentDiffItem {
	readonly originalUri?: URI;
	readonly modifiedUri?: URI;
	readonly id: string;
	readonly label: string;
	readonly originalLabel?: string;
	readonly modifiedLabel?: string;
	readonly readOnly?: boolean;
	readonly binary?: boolean;
	readonly unavailableMessage?: string;
	readonly model: DiffModel | undefined;
	readonly snapshot?: ReviewSnapshot;
	resolvePreview?(): Promise<ReviewModel | undefined>;
	readonly state: 'unresolved' | 'loading' | 'ready' | 'error';
	readonly error: Error | undefined;
	readonly onDidChange: Event<void>;
	resolve(): Promise<DiffModel | undefined>;
	/** Pins a comparison while a viewport or asynchronous navigation uses it. */
	retain?(): IDisposable;
}

export interface IMultiDiffEditorModel {
	readonly items: readonly IDocumentDiffItem[];
	readonly onDidChangeItems: Event<readonly IDocumentDiffItem[]>;
}

/** Owns the ordered comparison list; individual items remain caller-owned. */
export class MultiDiffEditorModel extends Disposable implements IMultiDiffEditorModel {
	private readonly itemsEmitter = this._register(new Emitter<readonly IDocumentDiffItem[]>());
	private currentItems: readonly IDocumentDiffItem[];
	public readonly onDidChangeItems: Event<readonly IDocumentDiffItem[]> = this.itemsEmitter.event;

	constructor(items: readonly IDocumentDiffItem[]) {
		super();
		validateDocumentDiffItems(items);
		this.currentItems = Object.freeze([...items]);
	}

	public get items(): readonly IDocumentDiffItem[] {
		return this.currentItems;
	}

	public setItems(items: readonly IDocumentDiffItem[]): void {
		this.assertNotDisposed();
		validateDocumentDiffItems(items);
		if (items.length === this.currentItems.length && items.every((item, index) => item === this.currentItems[index])) return;
		this.currentItems = Object.freeze([...items]);
		this.itemsEmitter.fire(this.currentItems);
	}
}

export function validateDocumentDiffItems(items: readonly IDocumentDiffItem[]): void {
	if (!Array.isArray(items)) throw new TypeError('Multi-diff editor items must be an array');
	const ids = new Set<string>();
	for (const item of items) {
		if (!item || typeof item !== 'object' || typeof item.id !== 'string' || item.id.length === 0 || typeof item.label !== 'string' || item.label.trim().length === 0 || typeof item.resolve !== 'function' || typeof item.onDidChange !== 'function') {
			throw new TypeError('Multi-diff editor items require a unique ID, label, and resolvable model');
		}
		if (ids.has(item.id)) throw new TypeError(`Duplicate multi-diff item ID '${item.id}'`);
		ids.add(item.id);
		if (item.readOnly !== undefined && typeof item.readOnly !== 'boolean') throw new TypeError('Multi-diff item read-only state must be boolean');
	}
}

export interface DocumentDiffItemDescriptor {
	readonly loadPreview?: () => Promise<ReviewSnapshot | undefined>;
	readonly originalUri?: URI;
	readonly modifiedUri?: URI;
	readonly id: string;
	readonly label: string;
	readonly originalLabel?: string;
	readonly modifiedLabel?: string;
	readonly readOnly?: boolean;
	readonly binary?: boolean;
	readonly unavailableMessage?: string;
}

/** Resolves comparisons on demand; source models and reload resources remain caller-owned. */
export class DocumentDiffItem extends Disposable implements IDocumentDiffItem {
	private readonly changeEmitter = this._register(new Emitter<void>());
	private readonly load: () => Promise<DiffModel | undefined>;
	private resolvedModel: DiffModel | undefined;
	private preview: ReviewSnapshot | undefined;
	private previewGeneration = 0;
	private pending: Promise<ReviewModel | undefined> | undefined;
	private currentState: IDocumentDiffItem['state'];
	private loadError: Error | undefined;
	private resolvedBinary = false;
	private users = 0;
	readonly onDidChange: Event<void> = this.changeEmitter.event;

	constructor(
		private readonly descriptor: DocumentDiffItemDescriptor,
		model: DiffModel | (() => Promise<DiffModel | undefined>) | undefined,
		private readonly retention?: {
			readonly onDidChange: (item: DocumentDiffItem) => void;
			readonly release: () => void;
		},
	) {
		super();
		if (!model && !descriptor.binary && !descriptor.unavailableMessage) throw new TypeError('Text comparisons require a model loader');
		if (typeof model === 'function') {
			this.load = model;
			this.currentState = 'unresolved';
		} else {
			this.resolvedModel = model;
			this.load = async () => model;
			this.currentState = 'ready';
		}
	}

	public get id(): string { return this.descriptor.id; }
	public get originalUri(): URI | undefined { return this.descriptor.originalUri; }
	public get modifiedUri(): URI | undefined { return this.descriptor.modifiedUri; }
	public get label(): string { return this.descriptor.label; }
	public get originalLabel(): string | undefined { return this.descriptor.originalLabel; }
	public get modifiedLabel(): string | undefined { return this.descriptor.modifiedLabel; }
	public get readOnly(): boolean | undefined { return this.descriptor.readOnly; }
	public get binary(): boolean { return this.descriptor.binary === true || this.resolvedBinary; }
	public get unavailableMessage(): string | undefined { return this.descriptor.unavailableMessage; }
	public get snapshot(): ReviewSnapshot | undefined { return this.preview; }
	public get model(): DiffModel | undefined { return this.resolvedModel; }
	public get state(): IDocumentDiffItem['state'] { return this.currentState; }
	public get error(): Error | undefined { return this.loadError; }

	public get isInUse(): boolean { return this.users > 0; }

	public retain(): IDisposable {
		this.users++;
		this.retention?.onDidChange(this);
		return toDisposable(() => {
			this.users--;
			if (!this.isDisposed) this.retention?.onDidChange(this);
		});
	}

	/** Only a caller with a reloadable loader may release an unused comparison. */
	public release(): boolean {
		if (!this.retention || this.isInUse || this.pending || (!this.resolvedModel && !this.preview)) return false;
		this.resolvedModel = undefined;
		this.preview = undefined;
		this.currentState = 'unresolved';
		this.retention.release();
		this.changeEmitter.fire();
		return true;
	}

	public invalidatePreview(): void {
		this.previewGeneration++;
		if (!this.preview || this.pending || this.release()) return;
		this.preview = undefined;
		this.currentState = 'unresolved';
		this.changeEmitter.fire();
	}

	public async resolve(): Promise<DiffModel | undefined> {
		const result = await this.resolveComparison(false);
		// Switching out of preview may race a snapshot already in flight.
		return result instanceof ReviewSnapshot ? this.resolve() : result;
	}

	public resolvePreview(): Promise<ReviewModel | undefined> {
		return this.resolveComparison(true);
	}

	private resolveComparison(preview: boolean): Promise<ReviewModel | undefined> {
		if (this.isDisposed) return Promise.reject(new Error(`Comparison '${this.id}' has been disposed`));
		if (this.binary || this.unavailableMessage) return Promise.resolve(undefined);
		if (this.resolvedModel) return Promise.resolve(this.resolvedModel);
		if (this.pending) return this.pending;
		if (preview && this.preview) return Promise.resolve(this.preview);
		this.currentState = 'loading';
		this.pending = this.loadOnce(preview);
		this.changeEmitter.fire();
		return this.pending;
	}

	private async loadOnce(preview: boolean): Promise<ReviewModel | undefined> {
		try {
			// Let resolve() publish the pending promise before the loader can change state.
			await Promise.resolve();
			let snapshot: ReviewSnapshot | undefined;
			if (preview && this.readOnly && this.descriptor.loadPreview) {
				let generation: number;
				do {
					generation = this.previewGeneration;
					snapshot = await this.descriptor.loadPreview();
				} while (!this.isDisposed && generation !== this.previewGeneration);
			}
			const model = snapshot ?? await this.load();
			if (this.isDisposed) throw new Error(`Comparison '${this.id}' was disposed while loading`);
			this.preview = snapshot;
			this.resolvedModel = model instanceof ReviewSnapshot ? undefined : model;
			this.resolvedBinary = model === undefined;
			this.currentState = 'ready';
			this.changeEmitter.fire();
			return model;
		} catch (error) {
			if (this.isDisposed) throw error;
			this.loadError = error instanceof Error ? error : new Error(String(error));
			this.currentState = 'error';
			this.changeEmitter.fire();
			throw this.loadError;
		} finally {
			// A settled promise otherwise keeps its resolved DiffModel alive after eviction.
			this.pending = undefined;
			if (!this.isDisposed) this.retention?.onDidChange(this);
		}
	}
}
