import { isFiniteNumber, isNonNegativeSafeInteger } from '../../../../base/common/numbers.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isCodeEditorViewState, type CodeEditorViewState } from '../codeEditor/codeEditorWidget.js';
import { type DiffEditorItemViewState } from './diffEditorItemTemplate.js';
import { Range } from '../../../common/core/range.js';

export interface MultiDiffEditorLocation {
	readonly itemId: string;
	readonly rowIndex: number;
}

export interface MultiDiffEditorViewState {
	readonly scrollTop: number;
	readonly scrollAnchor?: { readonly itemId: string; readonly offset: number; };
	readonly activeItemId?: string;
	readonly activeChange?: MultiDiffEditorLocation;
	readonly collapsedItemIds: readonly string[];
	readonly itemViewStates: readonly {
		readonly id: string;
		readonly original: CodeEditorViewState | null;
		readonly modified: CodeEditorViewState | null;
		readonly previewScrollLeft?: number;
		readonly preview?: DiffEditorItemViewState['preview'];
	}[];
}

/** Keeps file state independent from the lifetime of visible DOM templates. */
export class MultiDiffEditorViewModel extends Disposable {
	private readonly collapseStateChanged = this._register(new Emitter<void>());
	public readonly onDidChangeCollapseState = this.collapseStateChanged.event;
	private itemIds: ReadonlySet<string>;
	private readonly collapsedItemIds = new Set<string>();
	private readonly itemViewStates = new Map<string, DiffEditorItemViewState>();
	private selectedChange: MultiDiffEditorLocation | undefined;
	public activeItemId: string | undefined;

	constructor(items: readonly { readonly id: string; }[]) {
		super();
		this.itemIds = new Set(items.map(item => item.id));
	}

	public get allCollapsed(): boolean {
		return this.itemIds.size > 0 && this.collapsedItemIds.size === this.itemIds.size;
	}

	public setItems(items: readonly { readonly id: string; }[]): void {
		this.itemIds = new Set(items.map(item => item.id));
		for (const id of this.collapsedItemIds) if (!this.itemIds.has(id)) this.collapsedItemIds.delete(id);
		for (const id of this.itemViewStates.keys()) if (!this.itemIds.has(id)) this.itemViewStates.delete(id);
		if (this.selectedChange && !this.itemIds.has(this.selectedChange.itemId)) this.selectedChange = undefined;
		if (this.activeItemId && !this.itemIds.has(this.activeItemId)) this.activeItemId = undefined;
		this.collapseStateChanged.fire();
	}

	public get activeChange(): MultiDiffEditorLocation | undefined {
		return this.selectedChange;
	}

	public set activeChange(value: MultiDiffEditorLocation | undefined) {
		this.selectedChange = value;
	}

	public isCollapsed(itemId: string): boolean {
		return this.collapsedItemIds.has(itemId);
	}

	public toggleItem(itemId: string): boolean {
		if (!this.itemIds.has(itemId)) throw new RangeError(`Unknown multi-diff item '${itemId}'`);
		if (this.collapsedItemIds.has(itemId)) this.collapsedItemIds.delete(itemId);
		else this.collapsedItemIds.add(itemId);
		this.collapseStateChanged.fire();
		return this.collapsedItemIds.has(itemId);
	}

	public expand(itemId: string): boolean {
		const changed = this.collapsedItemIds.delete(itemId);
		if (changed) { this.collapseStateChanged.fire(); }
		return changed;
	}

	public collapseAll(): boolean {
		const changed = this.collapsedItemIds.size !== this.itemIds.size;
		for (const id of this.itemIds) this.collapsedItemIds.add(id);
		if (changed) { this.collapseStateChanged.fire(); }
		return changed;
	}

	public expandAll(): boolean {
		if (this.collapsedItemIds.size === 0) return false;
		this.collapsedItemIds.clear();
		this.collapseStateChanged.fire();
		return true;
	}

	public saveItemViewState(itemId: string, state: DiffEditorItemViewState): void {
		this.itemViewStates.set(itemId, state);
	}

	public getItemViewState(itemId: string): DiffEditorItemViewState | undefined {
		return this.itemViewStates.get(itemId);
	}

	public saveViewState(scrollTop: number): MultiDiffEditorViewState {
		return {
			scrollTop,
			...(this.activeItemId ? { activeItemId: this.activeItemId } : {}),
			...(this.selectedChange ? { activeChange: this.selectedChange } : {}),
			collapsedItemIds: [...this.collapsedItemIds],
			itemViewStates: [...this.itemViewStates].flatMap(([id, state]) =>
				state.original || state.modified || state.preview || state.previewScrollLeft ? [{ id, ...state }] : []),
		};
	}

	public restoreViewState(value: unknown): number {
		if (!isMultiDiffEditorViewState(value)) throw new TypeError('Invalid multi-diff editor view state');
		this.collapsedItemIds.clear();
		for (const id of value.collapsedItemIds) if (this.itemIds.has(id)) this.collapsedItemIds.add(id);
		this.itemViewStates.clear();
		for (const state of value.itemViewStates) {
			if (this.itemIds.has(state.id)) this.itemViewStates.set(state.id, {
				...state, ...(state.preview ? { preview: { ...state.preview, range: Range.lift(state.preview.range) } } : {}),
			});
		}
		this.selectedChange = value.activeChange && this.itemIds.has(value.activeChange.itemId) ? { ...value.activeChange } : undefined;
		this.activeItemId = value.activeItemId && this.itemIds.has(value.activeItemId) ? value.activeItemId : undefined;
		this.collapseStateChanged.fire();
		return value.scrollTop;
	}
}

function isMultiDiffEditorViewState(value: unknown): value is MultiDiffEditorViewState {
	if (!value || typeof value !== 'object') return false;
	const state = value as Partial<MultiDiffEditorViewState>;
	return isFiniteNumber(state.scrollTop) && state.scrollTop >= 0
		&& (state.scrollAnchor === undefined || state.scrollAnchor !== null && typeof state.scrollAnchor === 'object'
			&& typeof state.scrollAnchor.itemId === 'string' && isFiniteNumber(state.scrollAnchor.offset) && state.scrollAnchor.offset >= 0)
		&& (state.activeItemId === undefined || typeof state.activeItemId === 'string')
		&& (state.activeChange === undefined || state.activeChange !== null && typeof state.activeChange === 'object'
			&& typeof state.activeChange.itemId === 'string' && isNonNegativeSafeInteger(state.activeChange.rowIndex))
		&& Array.isArray(state.collapsedItemIds) && state.collapsedItemIds.every((id: unknown) => typeof id === 'string')
		&& Array.isArray(state.itemViewStates) && state.itemViewStates.every((item: unknown) => {
			if (!item || typeof item !== 'object') return false;
			const entry = item as MultiDiffEditorViewState['itemViewStates'][number];
			return typeof entry.id === 'string'
				&& (entry.original === null || isCodeEditorViewState(entry.original))
				&& (entry.modified === null || isCodeEditorViewState(entry.modified))
				&& (entry.previewScrollLeft === undefined || isFiniteNumber(entry.previewScrollLeft) && entry.previewScrollLeft >= 0)
				&& (entry.preview === undefined || (entry.preview.side === 'original' || entry.preview.side === 'modified')
					&& Range.isIRange(entry.preview.range)
					&& [entry.preview.range.startLineNumber, entry.preview.range.startColumn, entry.preview.range.endLineNumber, entry.preview.range.endColumn].every(value => Number.isSafeInteger(value) && value > 0));
		});
}
