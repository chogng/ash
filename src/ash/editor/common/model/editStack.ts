import type { LineIds } from './lineIds.js';
import { type OffsetTextEdit } from './historyCoalescing.js';
import { Selection } from '../core/selection.js';
import { TextChange } from '../core/textChange.js';
import { EndOfLineSequence } from '../model.js';
import { UndoRedoGroup } from '../../../platform/undoRedo/common/undoRedo.js';

export interface TextModelHistoryEntry {
	readonly edits: readonly OffsetTextEdit[];
	readonly textChanges: readonly TextChange[];
	readonly textUnits: number;
	readonly transactionId: number;
	readonly alternativeVersionId: number;
	readonly editsEOL: EndOfLineSequence;
	readonly eol: EndOfLineSequence;
	readonly historyGroup: UndoRedoGroup | undefined;
	readonly lineIds: LineIds | undefined;
	readonly beforeCursorState: Selection[] | null;
	readonly afterCursorState: Selection[] | null;
}

export interface TextModelHistorySnapshot {
	readonly undo: readonly TextModelHistoryEntry[];
	readonly redo: readonly TextModelHistoryEntry[];
	readonly textUnits: number;
}

/** A document owns exactly one pair of history stacks. Rust retains host
 * objects by reference so selections and extension groups keep their identity. */
export interface HistoryStore {
	history_len(redo: boolean): number;
	history_units(): number;
	history_entry(redo: boolean, index: number): TextModelHistoryEntry | undefined;
	history_pop(redo: boolean): TextModelHistoryEntry | undefined;
	history_clear(redo: boolean): void;
	history_push(redo: boolean, entry: TextModelHistoryEntry, units: number, group: number, replace: boolean, capture: boolean): void;
	history_trim(count: number, units: number, protectedId: number): void;
}

class LocalHistory implements HistoryStore {
	private readonly undo: TextModelHistoryEntry[] = [];
	private readonly redo: TextModelHistoryEntry[] = [];
	private units = 0;

	private stack(redo: boolean) { return redo ? this.redo : this.undo; }
	history_len(redo: boolean) { return this.stack(redo).length; }
	history_units() { return this.units; }
	history_entry(redo: boolean, index: number) { return this.stack(redo)[index]; }

	history_pop(redo: boolean) {
		const entry = this.stack(redo).pop();
		if (entry) this.units -= entry.textUnits;
		return entry;
	}

	history_clear(redo: boolean): void {
		const stack = this.stack(redo);
		for (const entry of stack) this.units -= entry.textUnits;
		stack.length = 0;
	}

	history_push(redo: boolean, entry: TextModelHistoryEntry, units: number, _group: number, replace: boolean): void {
		if (replace) this.history_pop(redo);
		this.stack(redo).push(entry);
		this.units += units;
	}

	history_trim(count: number, units: number, protectedId: number): void {
		while (this.undo.length + this.redo.length > count || this.units > units) {
			if (this.undo.length === 1 && this.undo[0]!.historyGroup?.id === protectedId) break;
			const removed = (this.undo.length ? this.undo : this.redo).shift()!;
			this.units -= removed.textUnits;
		}
	}
}

export class TextModelHistory {
	private protectedGroup: UndoRedoGroup | undefined;
	private stackElementOpen = false;

	constructor(
		private readonly transactionLimit: number,
		private readonly textUnitLimit: number,
		private store: HistoryStore = new LocalHistory(),
	) { }

	get canUndo(): boolean {
		return this.store.history_len(false) > 0;
	}

	get canRedo(): boolean {
		return this.store.history_len(true) > 0;
	}

	createSnapshot(): TextModelHistorySnapshot | undefined {
		if (this.protectedGroup) return undefined;
		return Object.freeze({
			undo: Object.freeze(this.entries(false).map(cloneEntry)),
			redo: Object.freeze(this.entries(true).map(cloneEntry)),
			textUnits: this.store.history_units(),
		});
	}

	restoreSnapshot(snapshot: TextModelHistorySnapshot): void {
		if (this.protectedGroup) throw new Error('Cannot restore undo and redo while a history revision is active');
		this.reset();
		for (const entry of snapshot.undo) this.append(false, cloneEntry(entry), false, false);
		for (const entry of snapshot.redo) this.append(true, cloneEntry(entry), false, false);
		this.stackElementOpen = false;
		this.trim();
	}

	pushStackElement(): void {
		this.stackElementOpen = false;
	}

	popStackElement(): void {
		this.stackElementOpen = this.store.history_len(false) > 0 && this.store.history_len(true) === 0;
	}

	isRevisionActive(historyGroup: UndoRedoGroup): boolean {
		return this.protectedGroup === historyGroup;
	}

	prepareForEdit(historyGroup: UndoRedoGroup | undefined): void {
		if (this.protectedGroup && this.protectedGroup !== historyGroup) {
			this.protectedGroup = undefined;
			this.trim();
		}
	}

	beginRevision(historyGroup: UndoRedoGroup): void {
		if (this.protectedGroup) {
			throw new Error('A history revision is already active');
		}
		this.protectedGroup = historyGroup;
	}

	finishRevision(historyGroup: UndoRedoGroup): boolean {
		this.assertProtectedGroup(historyGroup);
		this.protectedGroup = undefined;
		this.trim();
		return this.entries(false).some(
			entry => entry.historyGroup === historyGroup,
		);
	}

	getRevisionEntry(
		historyGroup: UndoRedoGroup,
	): TextModelHistoryEntry | undefined {
		this.assertProtectedGroup(historyGroup);
		const entry = this.peek(false);
		return entry?.historyGroup === historyGroup ? entry : undefined;
	}

	discardRevision(historyGroup: UndoRedoGroup): void {
		this.cancelRevision(historyGroup);
	}

	cancelRevision(
		historyGroup: UndoRedoGroup,
	): TextModelHistoryEntry | undefined {
		this.assertProtectedGroup(historyGroup);
		this.protectedGroup = undefined;
		const entry = this.peek(false);
		if (!entry) return undefined;
		if (entry.historyGroup !== historyGroup) {
			throw new Error('The active history revision is not the latest undo step');
		}
		return this.takeUndo();
	}

	findUndoEntry(
		historyGroup: UndoRedoGroup | undefined,
		accepts: (entry: TextModelHistoryEntry) => boolean,
	): TextModelHistoryEntry | undefined {
		if (!this.stackElementOpen || this.canRedo) return undefined;
		const previous = this.peek(false);
		const canAppend = this.stackElementOpen && (
			historyGroup === undefined || previous?.historyGroup === historyGroup
		);
		return previous && canAppend && accepts(previous)
			? previous
			: undefined;
	}

	replaceUndoEntry(
		previous: TextModelHistoryEntry,
		edits: readonly OffsetTextEdit[],
		textChanges: readonly TextChange[],
		afterCursorState: Selection[] | null = previous.afterCursorState,
	): void {
		if (this.peek(false) !== previous) {
			throw new Error('Only the latest undo entry can be replaced');
		}
		const replacement = createEntry(
			edits,
			previous.transactionId,
			previous.alternativeVersionId,
			previous.editsEOL,
			previous.eol,
			previous.historyGroup,
			previous.lineIds,
			previous.beforeCursorState,
			afterCursorState,
			textChanges,
		);
		this.append(false, replacement, true);
		this.trim();
	}

	pushUndo(
		edits: readonly OffsetTextEdit[],
		transactionId: number,
		alternativeVersionId: number,
		editsEOL: EndOfLineSequence,
		eol: EndOfLineSequence,
		historyGroup: UndoRedoGroup | undefined,
		lineIds?: LineIds,
		beforeCursorState: Selection[] | null = null,
		afterCursorState: Selection[] | null = null,
		textChanges: readonly TextChange[] = [],
	): void {
		this.append(false, createEntry(edits, transactionId, alternativeVersionId, editsEOL, eol, historyGroup, lineIds, beforeCursorState, afterCursorState, textChanges));
		this.stackElementOpen = true;
		this.trim();
	}

	pushRedo(
		edits: readonly OffsetTextEdit[],
		transactionId: number,
		alternativeVersionId: number,
		editsEOL: EndOfLineSequence,
		eol: EndOfLineSequence,
		historyGroup: UndoRedoGroup | undefined,
		lineIds?: LineIds,
		beforeCursorState: Selection[] | null = null,
		afterCursorState: Selection[] | null = null,
		textChanges: readonly TextChange[] = [],
	): void {
		this.append(true, createEntry(edits, transactionId, alternativeVersionId, editsEOL, eol, historyGroup, lineIds, beforeCursorState, afterCursorState, textChanges));
		this.stackElementOpen = false;
		this.trim();
	}

	takeUndo(): TextModelHistoryEntry | undefined {
		return this.take(false);
	}

	takeRedo(): TextModelHistoryEntry | undefined {
		return this.take(true);
	}

	clearRedo(): void {
		if (this.canRedo) this.store.history_clear(true);
	}

	reset(store?: HistoryStore): void {
		this.store.history_clear(false);
		this.store.history_clear(true);
		if (store) this.store = store;
		this.protectedGroup = undefined;
		this.stackElementOpen = false;
	}

	dispose(): void {
		this.reset();
	}

	peek(redo: boolean): TextModelHistoryEntry | undefined {
		const length = this.store.history_len(redo);
		return length ? this.store.history_entry(redo, length - 1) : undefined;
	}

	private entries(redo: boolean): TextModelHistoryEntry[] {
		return Array.from({ length: this.store.history_len(redo) }, (_, i) => this.store.history_entry(redo, i)!);
	}

	private append(redo: boolean, entry: TextModelHistoryEntry, replace = false, capture = true): void {
		this.store.history_push(redo, entry, entry.textUnits, entry.historyGroup?.id ?? -1, replace, capture && !entry.historyGroup && entry.edits.length > 0);
	}

	private take(redo: boolean): TextModelHistoryEntry | undefined {
		const entry = this.store.history_pop(redo);
		if (entry) this.stackElementOpen = false;
		return entry;
	}

	private trim(): void {
		this.store.history_trim(this.transactionLimit, this.textUnitLimit, this.protectedGroup?.id ?? -1);
	}

	private assertProtectedGroup(historyGroup: UndoRedoGroup): void {
		if (this.protectedGroup !== historyGroup) {
			throw new Error('The history revision is no longer active');
		}
	}
}

function createEntry(
	edits: readonly OffsetTextEdit[],
	transactionId: number,
	alternativeVersionId: number,
	editsEOL: EndOfLineSequence,
	eol: EndOfLineSequence,
	historyGroup: UndoRedoGroup | undefined,
	lineIds?: LineIds,
	beforeCursorState: Selection[] | null = null,
	afterCursorState: Selection[] | null = null,
	textChanges: readonly TextChange[] = [],
): TextModelHistoryEntry {
	return Object.freeze({
		edits: Object.freeze(edits.map(edit => Object.freeze({ ...edit }))),
		textChanges: Object.freeze(textChanges.map(change => new TextChange(change.oldPosition, change.oldText, change.newPosition, change.newText))),
		textUnits: edits.reduce(
			(total, edit) => total + edit.text.length,
			0,
		),
		transactionId,
		alternativeVersionId,
		editsEOL,
		eol,
		historyGroup,
		// Model-owned identity sequences are immutable and can be shared by history
		// entries. Copy only inputs whose caller still owns a mutable array.
		lineIds: lineIds === undefined || Object.isFrozen(lineIds) ? lineIds : Object.freeze([...lineIds]),
		beforeCursorState: cloneSelections(beforeCursorState),
		afterCursorState: cloneSelections(afterCursorState),
	});
}

function cloneEntry(entry: TextModelHistoryEntry): TextModelHistoryEntry {
	return createEntry(entry.edits, entry.transactionId, entry.alternativeVersionId, entry.editsEOL, entry.eol, entry.historyGroup, entry.lineIds, entry.beforeCursorState, entry.afterCursorState, entry.textChanges);
}

function cloneSelections(selections: Selection[] | null): Selection[] | null {
	return selections?.map(Selection.liftSelection) ?? null;
}
