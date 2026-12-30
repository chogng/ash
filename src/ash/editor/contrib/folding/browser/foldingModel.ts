import { Emitter, type Event } from '../../../../base/common/event.js';
import { hash } from '../../../../base/common/hash.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Position } from '../../../common/core/position.js';
import { Range } from '../../../common/core/range.js';
import { type TextModel } from '../../../common/model/textModel.js';
import { type TrackedRange } from '../../../common/model/trackedRange.js';
import { EditorFoldingRangeSource, editorFoldingRangeKey, normalizeEditorFoldingRanges, validateEditorFoldingLineIndex, type EditorFoldingRange, type EditorFoldingRegion } from './foldingRanges.js';
import { TrackedRangeStickiness } from '../../../common/model.js';
import type { IModelDecorationOptions, IModelDecorationsChangeAccessor } from '../../../common/model.js';

export interface IDecorationProvider {
	getDecorationOption(isCollapsed: boolean, isHidden: boolean, isManual: boolean): IModelDecorationOptions;
	changeDecorations<T>(callback: (changeAccessor: IModelDecorationsChangeAccessor) => T): T | null;
	removeDecorations(decorationIds: string[]): void;
}

interface EditorFoldingRegionRecord {
	readonly range: TrackedRange;
	collapsed: boolean;
	readonly source: EditorFoldingRangeSource;
}

export interface FoldingLineMemento {
	readonly startLineNumber: number;
	readonly endLineNumber: number;
	readonly isCollapsed: boolean;
	readonly source: EditorFoldingRangeSource;
	readonly checksum: number;
}

export type CollapseMemento = readonly FoldingLineMemento[];

/**
 * Owns one editor's fold state independently from text and browser presentation.
 *
 * Ranges include their header and final physical lines. Collapsing a range hides
 * only the lines after its header. Callers replace provider ranges when language
 * analysis changes; the model retains manual ranges until their tracked text span
 * is deleted.
 */
export class EditorFoldingModel extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly changeEmitter = this._register(new Emitter<void>());
	private readonly willChangeFoldState = this._register(new Emitter<void>());
	private records: readonly EditorFoldingRegionRecord[] = Object.freeze([]);

	readonly onDidChange: Event<void> = this.changeEmitter.event;
	/** Lets the range source flush pending local folds before an explicit user action. */
	readonly onWillChangeFoldState: Event<void> = this.willChangeFoldState.event;

	constructor(private readonly textModel: TextModel) {
		super();
		this._register(toDisposable(() => disposeRecords(this.records)));
		this._register(textModel.onDidChangeContent(change => {
			// Column-only edits cannot reorder, cross or remove physical-line folds.
			// Their tracked offsets already follow the model's transaction.
			if (change.changes.some(edit => edit.range.startLineNumber !== edit.range.endLineNumber || /[\r\n]/u.test(edit.text))) this.reconcileTrackedRanges();
		}));
	}

	get model(): TextModel {
		return this.textModel;
	}

	private snapshot: readonly EditorFoldingRegion[] | undefined;
	private snapshotVersion = -1;

	private notifyChange(coordinatesChanged = false): void {
		// Folding commands change only flags. Reuse the previous coordinates
		// until an edit or replacement invalidates their tracked positions.
		if (!coordinatesChanged && this.snapshot && this.snapshotVersion === this.textModel.version) {
			this.snapshot = Object.freeze(this.snapshot.map((region, i) => region.collapsed === this.records[i].collapsed
				? region : Object.freeze({ ...region, collapsed: this.records[i].collapsed })));
		} else {
			this.snapshot = undefined;
		}
		this.changeEmitter.fire();
	}

	/** Share the immutable tracked ranges across gutter and sticky scroll reads. */
	get regions(): readonly EditorFoldingRegion[] {
		if (!this.snapshot || this.snapshotVersion !== this.textModel.version) {
			this.snapshot = Object.freeze(this.records.map(record => this.toRegion(record)));
			this.snapshotVersion = this.textModel.version;
		}
		return this.snapshot;
	}

	/** Stores collapsed and manually created ranges for the editor view state. */
	getMemento(): CollapseMemento | undefined {
		const ranges = this.records
			.filter(record => record.collapsed || record.source === EditorFoldingRangeSource.Manual)
			.map(record => this.toRegion(record))
			.map(region => ({
				startLineNumber: region.startLineIndex + 1,
				endLineNumber: region.endLineIndex + 1,
				isCollapsed: region.collapsed,
				source: region.source,
				checksum: this.getLinesChecksum(region.startLineIndex + 1, region.endLineIndex + 1),
			}));
		return ranges.length ? ranges : undefined;
	}

	/** Restores saved ranges before or after language providers finish computing. */
	applyMemento(state: CollapseMemento): void {
		if (!Array.isArray(state)) return;
		const next = this.regions.map(region => ({ ...region }));
		let changed = false;
		for (const saved of state) {
			if (!Number.isSafeInteger(saved.startLineNumber) || !Number.isSafeInteger(saved.endLineNumber)
				|| saved.startLineNumber < 1 || saved.endLineNumber > this.textModel.lineCount
				|| saved.startLineNumber >= saved.endLineNumber
				|| saved.checksum !== this.getLinesChecksum(saved.startLineNumber, saved.endLineNumber)) continue;
			const range = {
				startLineIndex: saved.startLineNumber - 1,
				endLineIndex: saved.endLineNumber - 1,
				collapsed: saved.isCollapsed,
				source: saved.source,
			};
			const index = next.findIndex(current => editorFoldingRangeKey(current) === editorFoldingRangeKey(range));
			if (index >= 0) {
				next[index] = range;
				changed = true;
			} else if (next.every(current => current.endLineIndex < range.startLineIndex
				|| range.endLineIndex < current.startLineIndex
				|| current.startLineIndex <= range.startLineIndex && range.endLineIndex <= current.endLineIndex
				|| range.startLineIndex <= current.startLineIndex && current.endLineIndex <= range.endLineIndex)) {
				next.push(range);
				changed = true;
			}
		}
		if (changed) this.setRanges(next);
	}

	private getLinesChecksum(startLineNumber: number, endLineNumber: number): number {
		return hash(this.textModel.getLineContent(startLineNumber + 1) + this.textModel.getLineContent(endLineNumber)) % 1_000_000;
	}

	/** Replaces all known ranges after validating non-crossing physical-line spans. */
	setRanges(ranges: readonly EditorFoldingRange[]): void {
		const normalized = normalizeEditorFoldingRanges(this.textModel, ranges);
		const next = normalized.map(range => ({
			range: this.textModel.trackRange(
				Range.fromPositions(
					new Position((range.startLineIndex) + 1, (0) + 1),
					new Position((range.endLineIndex) + 1, (this.textModel.getLineContent((range.endLineIndex) + 1).length) + 1),
				),
				TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
			),
			collapsed: range.collapsed,
			source: range.source,
		}));
		const previous = this.records;
		this.records = Object.freeze(next);
		disposeRecords(previous);
		this.notifyChange(true);
	}

	/** Replaces provider ranges while retaining manual ranges and matching collapsed state. */
	setProviderRanges(ranges: readonly EditorFoldingRange[], selections: readonly Range[] = [], recoverMissing = true): void {
		if (!Array.isArray(ranges)) throw new TypeError('Folding ranges must be an array');
		const current = this.regions;
		const providers = current.filter(region => region.source === EditorFoldingRangeSource.Provider);
		// Most edits change syntax inside existing folds. Preserve their tracked
		// handles, manual ranges and collapse state without rebuilding decorations.
		if (!current.some(region => region.source === EditorFoldingRangeSource.Recovered) && providers.length === ranges.length && providers.every((range, index) => range.startLineIndex === ranges[index].startLineIndex && range.endLineIndex === ranges[index].endLineIndex)) return;
		const previous = new Map(current.map(region => [region.startLineIndex, region]));
		const manual = current.filter(region => region.source === EditorFoldingRangeSource.Manual);
		const candidates: EditorFoldingRange[] = [...manual];
		for (const range of ranges) {
			const prior = previous.get(range.startLineIndex);
			previous.delete(range.startLineIndex);
			if (prior?.source === EditorFoldingRangeSource.Manual || manual.some(other => crosses(range, other))) continue;
			const preserve = prior?.endLineIndex === range.endLineIndex || !selections.some(selection =>
				selection.startLineNumber > range.startLineIndex + 1 && selection.startLineNumber <= range.endLineIndex + 1);
			candidates.push({ ...range, collapsed: preserve && (prior?.collapsed ?? range.collapsed ?? false), source: EditorFoldingRangeSource.Provider });
		}
		for (const region of previous.values()) {
			if (recoverMissing && region.source !== EditorFoldingRangeSource.Manual && region.collapsed) {
				candidates.push({ ...region, source: EditorFoldingRangeSource.Recovered });
			}
		}
		// A temporarily missing fold survives until expanded. A crossing result
		// cannot displace an earlier enclosing range.
		candidates.sort((a, b) => a.startLineIndex - b.startLineIndex);
		const ends: number[] = [];
		this.setRanges(candidates.filter(range => {
			while (ends.length && ends[ends.length - 1] < range.startLineIndex) ends.pop();
			if (ends.length && range.endLineIndex > ends[ends.length - 1]) return false;
			ends.push(range.endLineIndex);
			return true;
		}));
	}

	/** Toggles the innermost fold whose header is exactly `lineIndex`. */
	toggleAtLine(lineIndex: number): EditorFoldingRegion | undefined {
		validateEditorFoldingLineIndex(this.textModel, lineIndex);
		this.willChangeFoldState.fire();
		const record = this.findRecord(candidate => candidate.range.range.startLineNumber - 1 === lineIndex);
		if (!record) return undefined;
		record.collapsed = !record.collapsed;
		const region = this.toRegion(record);
		this.notifyChange();
		return region;
	}

	/** Toggles the innermost fold containing `lineIndex`, as used by editor fold chords. */
	toggleContainingLine(lineIndex: number): EditorFoldingRegion | undefined {
		validateEditorFoldingLineIndex(this.textModel, lineIndex);
		this.willChangeFoldState.fire();
		const record = this.findRecord(candidate => {
			const range = candidate.range.range;
			return lineIndex >= range.startLineNumber - 1 && lineIndex <= range.endLineNumber - 1;
		});
		if (!record) return undefined;
		record.collapsed = !record.collapsed;
		const region = this.toRegion(record);
		this.notifyChange();
		return region;
	}

	/** Resolves all selected scopes before changing state, so repeated cursors fold a scope only once. */
	setContainingLinesCollapsed(
		lineIndexes: readonly number[],
		collapsed: boolean,
		options?: { levels: number; direction: 'up' | 'down'; },
	): void {
		if (typeof collapsed !== 'boolean') throw new TypeError('Folding collapse state must be boolean');
		this.willChangeFoldState.fire();
		const targets = new Set<EditorFoldingRegionRecord>();
		const levels = options?.levels ?? 1;
		const depths = options?.direction === 'down' && levels > 1
			? this.nestingDepths()
			: undefined;
		if (lineIndexes.length === 0 && depths) {
			for (const [record, depth] of depths) {
				if (depth < levels && record.collapsed !== collapsed) {
					targets.add(record);
				}
			}
		}
		for (const lineIndex of lineIndexes) {
			const containing = this.records.filter(candidate => {
				const range = candidate.range.range;
				return lineIndex >= range.startLineNumber - 1 && lineIndex <= range.endLineNumber - 1;
			}).reverse();
			if (!options) {
				const record = containing.find(candidate => !collapsed || !candidate.collapsed);
				if (record && record.collapsed !== collapsed) {
					targets.add(record);
				}
			} else if (options.direction === 'up') {
				for (let index = 0; index < containing.length && index + 1 <= levels; index++) {
					const record = containing[index]!;
					if (record.collapsed !== collapsed) {
						targets.add(record);
					}
				}
			} else {
				const record = containing[0];
				if (!record) {
					continue;
				}
				if (record.collapsed !== collapsed) {
					targets.add(record);
				}
				if (!depths) {
					continue;
				}
				const root = record.range.range;
				const rootDepth = depths.get(record)!;
				for (const [candidate, depth] of depths) {
					const range = candidate.range.range;
					if (range.startLineNumber >= root.startLineNumber && range.endLineNumber <= root.endLineNumber
						&& depth - rootDepth < levels && candidate.collapsed !== collapsed) {
						targets.add(candidate);
					}
				}
			}
		}
		for (const record of targets) record.collapsed = collapsed;
		if (targets.size > 0) this.notifyChange();
	}

	/** Collapses the innermost containing fold together with every nested descendant. */
	collapseContainingRegionRecursively(lineIndex: number): EditorFoldingRegion | undefined {
		return this.setContainingRegionRecursively(lineIndex, true);
	}

	/** Expands the innermost containing fold together with every nested descendant. */
	expandContainingRegionRecursively(lineIndex: number): EditorFoldingRegion | undefined {
		return this.setContainingRegionRecursively(lineIndex, false);
	}

	/** Creates one persistent manual range when it is nested within or disjoint from existing folds. */
	addManualRange(startLineIndex: number, endLineIndex: number): EditorFoldingRegion | undefined {
		validateEditorFoldingLineIndex(this.textModel, startLineIndex);
		validateEditorFoldingLineIndex(this.textModel, endLineIndex);
		this.willChangeFoldState.fire();
		if (endLineIndex <= startLineIndex || !this.canAddManualRange(startLineIndex, endLineIndex)) return undefined;
		const existingManual = this.records.find(record => {
			const range = record.range.range;
			return record.source === EditorFoldingRangeSource.Manual && range.startLineNumber - 1 === startLineIndex && range.endLineNumber - 1 === endLineIndex;
		});
		if (existingManual) {
			if (!existingManual.collapsed) {
				existingManual.collapsed = true;
				this.notifyChange();
			}
			return this.toRegion(existingManual);
		}
		const ranges = this.regions
			.filter(region => region.startLineIndex !== startLineIndex || region.endLineIndex !== endLineIndex)
			.map(region => ({ ...region }));
		ranges.push({ startLineIndex, endLineIndex, collapsed: true, source: EditorFoldingRangeSource.Manual });
		this.setRanges(ranges);
		return this.regions.find(region => region.source === EditorFoldingRangeSource.Manual && region.startLineIndex === startLineIndex && region.endLineIndex === endLineIndex);
	}

	/** Removes selected manual folds; an empty selection outside them removes all manual folds. */
	removeManualRanges(selections: readonly Range[]): void {
		const manual = this.records.filter(record => record.source === EditorFoldingRangeSource.Manual);
		const removed = new Set<EditorFoldingRegionRecord>();
		for (const selection of selections) {
			if (selection.isEmpty()) {
				const containing = this.findRecord(record => record.source === EditorFoldingRangeSource.Manual
					&& record.range.range.startLineNumber <= selection.startLineNumber
					&& record.range.range.endLineNumber >= selection.startLineNumber);
				if (containing) removed.add(containing);
				else for (const record of manual) removed.add(record);
			} else {
				for (const record of manual) {
					const range = record.range.range;
					if (range.startLineNumber <= selection.endLineNumber && range.endLineNumber >= selection.startLineNumber) {
						removed.add(record);
					}
				}
			}
		}
		if (removed.size === 0) return;
		this.records = Object.freeze(this.records.filter(record => !removed.has(record)));
		for (const record of removed) record.range.dispose();
		this.notifyChange(true);
	}

	/** Sets the collapse state of every current range. */
	setAllCollapsed(collapsed: boolean): boolean {
		if (typeof collapsed !== 'boolean') throw new TypeError('Folding collapse state must be boolean');
		this.willChangeFoldState.fire();
		let changed = false;
		for (const record of this.records) {
			if (record.collapsed === collapsed) continue;
			record.collapsed = collapsed;
			changed = true;
		}
		if (changed) this.notifyChange();
		return changed;
	}

	/** Collapses one nesting level, preserving other levels and ranges containing a selected line. */
	collapseToLevel(level: number, selectedLineIndexes: readonly number[] = []): boolean {
		if (!Number.isSafeInteger(level) || level < 1) throw new RangeError('Folding level must be a positive safe integer');
		this.willChangeFoldState.fire();
		let changed = false;
		for (const [record, depth] of this.nestingDepths()) {
			if (record.collapsed || depth !== level) continue;
			const range = record.range.range;
			if (selectedLineIndexes.some(line => line >= range.startLineNumber - 1 && line <= range.endLineNumber - 1)) continue;
			record.collapsed = true;
			changed = true;
		}
		if (changed) this.notifyChange();
		return changed;
	}

	private reconcileTrackedRanges(): void {
		const retained = this.records.filter(record => {
			const range = record.range.range;
			return range.getStartPosition().lineNumber < range.getEndPosition().lineNumber;
		});
		const normalized = normalizeRecords(retained);
		if (recordsEqual(this.records, normalized)) return;
		const removed = this.records.filter(record => !normalized.includes(record));
		this.records = Object.freeze(normalized);
		disposeRecords(removed);
		this.notifyChange(true);
	}

	private setContainingRegionRecursively(lineIndex: number, collapsed: boolean): EditorFoldingRegion | undefined {
		validateEditorFoldingLineIndex(this.textModel, lineIndex);
		this.willChangeFoldState.fire();
		const target = this.findRecord(candidate => {
			const range = candidate.range.range;
			return lineIndex >= range.startLineNumber - 1 && lineIndex <= range.endLineNumber - 1;
		});
		if (!target) return undefined;
		const targetRange = target.range.range;
		let changed = false;
		for (const candidate of this.records) {
			const range = candidate.range.range;
			if (range.getStartPosition().lineNumber < targetRange.getStartPosition().lineNumber || range.getEndPosition().lineNumber > targetRange.getEndPosition().lineNumber) continue;
			if (candidate.collapsed === collapsed) continue;
			candidate.collapsed = collapsed;
			changed = true;
		}
		if (changed) this.notifyChange();
		return this.toRegion(target);
	}

	private canAddManualRange(startLineIndex: number, endLineIndex: number): boolean {
		return this.records.every(record => {
			const range = record.range.range;
			const rangeStartLineIndex = range.startLineNumber - 1;
			const rangeEndLineIndex = range.endLineNumber - 1;
			const disjoint = endLineIndex < rangeStartLineIndex || startLineIndex > rangeEndLineIndex;
			const contains = startLineIndex <= rangeStartLineIndex && endLineIndex >= rangeEndLineIndex;
			const containedBy = startLineIndex >= rangeStartLineIndex && endLineIndex <= rangeEndLineIndex;
			return disjoint || contains || containedBy;
		});
	}

	private nestingDepths(): Map<EditorFoldingRegionRecord, number> {
		const depths = new Map<EditorFoldingRegionRecord, number>();
		const ends: number[] = [];
		for (const record of this.records) {
			const range = record.range.range;
			while (ends.length && ends[ends.length - 1] < range.startLineNumber) ends.pop();
			ends.push(range.endLineNumber);
			depths.set(record, ends.length);
		}
		return depths;
	}

	private toRegion(record: EditorFoldingRegionRecord): EditorFoldingRegion {
		const range = record.range.range;
		return Object.freeze({
			startLineIndex: range.startLineNumber - 1,
			endLineIndex: range.endLineNumber - 1,
			collapsed: record.collapsed,
			source: record.source,
		});
	}

	private findRecord(predicate: (candidate: EditorFoldingRegionRecord) => boolean): EditorFoldingRegionRecord | undefined {
		return this.records
			.filter(predicate)
			.sort((left, right) => {
				const leftRange = left.range.range;
				const rightRange = right.range.range;
				return leftRange.getEndPosition().lineNumber - leftRange.getStartPosition().lineNumber - (rightRange.getEndPosition().lineNumber - rightRange.getStartPosition().lineNumber);
			})[0];
	}
}

function normalizeRecords(records: readonly EditorFoldingRegionRecord[]): readonly EditorFoldingRegionRecord[] {
	const sorted = [...records].sort((left, right) => {
		const leftRange = left.range.range;
		const rightRange = right.range.range;
		return leftRange.getStartPosition().lineNumber - rightRange.getStartPosition().lineNumber || rightRange.getEndPosition().lineNumber - leftRange.getEndPosition().lineNumber;
	});
	const normalized: EditorFoldingRegionRecord[] = [];
	for (const record of sorted) {
		const previous = normalized.at(-1);
		if (previous) {
			const previousRange = previous.range.range;
			const range = record.range.range;
			if (range.getStartPosition().lineNumber <= previousRange.getEndPosition().lineNumber && range.getEndPosition().lineNumber > previousRange.getEndPosition().lineNumber) {
				record.range.dispose();
				continue;
			}
			if (range.getStartPosition().lineNumber === previousRange.getStartPosition().lineNumber && range.getEndPosition().lineNumber === previousRange.getEndPosition().lineNumber) {
				record.range.dispose();
				continue;
			}
		}
		normalized.push(record);
	}
	return normalized;
}

function recordsEqual(left: readonly EditorFoldingRegionRecord[], right: readonly EditorFoldingRegionRecord[]): boolean {
	return left.length === right.length && left.every((record, index) => record === right[index]);
}

function disposeRecords(records: readonly EditorFoldingRegionRecord[]): void {
	for (const record of records) record.range.dispose();
}

function crosses(a: EditorFoldingRange, b: EditorFoldingRange): boolean {
	return a.startLineIndex < b.startLineIndex
		? b.startLineIndex <= a.endLineIndex && a.endLineIndex < b.endLineIndex
		: a.startLineIndex <= b.endLineIndex && b.endLineIndex < a.endLineIndex;
}
