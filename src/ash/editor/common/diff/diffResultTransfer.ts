import { LineRange } from '../core/ranges/lineRange.js';
import { Range } from '../core/range.js';
import { type DiffComputationRequest, isIndex, isRecord } from './diffComputationService.js';
import { decodeSnapshot, readChanges, writeChanges } from './diffSnapshotTransfer.js';
import type { DiffLineStatistics } from './documentDiffProvider.js';
import { type DiffLineIndex, verifyLinesDiff } from './verifyLinesDiff.js';
import { LinesDiff, MovedText } from './linesDiffComputer.js';
import { DetailedLineRangeMapping, LineRangeMapping, RangeMapping } from './rangeMapping.js';

export function readDiffStatistics(value: unknown): DiffLineStatistics | undefined {
	if (value === null) return undefined;
	if (!isRecord(value) || !isIndex(value.additions) || !isIndex(value.deletions)) throw new TypeError('Invalid diff line statistics');
	return { additions: value.additions, deletions: value.deletions };
}

function indexText(text: string): DiffLineIndex {
	const lines = text.split('\n');
	return { lineCount: lines.length, getLineLength: line => lines[line - 1]!.length };
}

/** One complete, acknowledged result. The input may advance without a reply on cancellation. */
export interface DiffResultBase {
	readonly id: number;
	readonly changes: readonly DetailedLineRangeMapping[];
}

const maxCachedHunks = 256;
const maxInnerChanges = 1024;

export function cacheDiffResult(id: number, result: LinesDiff): DiffResultBase | undefined {
	if (result.hitTimeout || result.moves.length || !result.changes.length || result.changes.length > maxCachedHunks) return undefined;
	let remaining = maxInnerChanges;
	for (const change of result.changes) {
		remaining -= change.innerChanges?.length ?? 0;
		if (remaining < 0) return undefined;
	}
	return { id, changes: result.changes };
}

function sameRange(a: Range, b: Range, offset: number): boolean {
	return a.startLineNumber + offset === b.startLineNumber && a.startColumn === b.startColumn
		&& a.endLineNumber + offset === b.endLineNumber && a.endColumn === b.endColumn;
}

function sameChange(a: DetailedLineRangeMapping, b: DetailedLineRangeMapping, original = 0, modified = 0): boolean {
	if (a === b) return !original && !modified;
	if (a.original.startLineNumber + original !== b.original.startLineNumber || a.original.length !== b.original.length
		|| a.modified.startLineNumber + modified !== b.modified.startLineNumber || a.modified.length !== b.modified.length) return false;
	if (!a.innerChanges || !b.innerChanges) return a.innerChanges === b.innerChanges;
	return a.innerChanges.length === b.innerChanges.length && a.innerChanges.every((change, i) => {
		const other = b.innerChanges![i]!;
		return sameRange(change.originalRange, other.originalRange, original) && sameRange(change.modifiedRange, other.modifiedRange, modified);
	});
}

// Splices address the acknowledged result, independent of preceding splices.
type DiffSplice = [index: number, remove: number, insert: number[]];
type TailShift = [count: number, originalOffset: number, modifiedOffset: number];

export function diffResultDelta(previous: DiffResultBase, next: DiffResultBase) {
	const before = previous.changes;
	const after = next.changes;
	const splices: DiffSplice[] = [];
	let left = 0;
	while (left < before.length && left < after.length && sameChange(before[left]!, after[left]!)) left++;
	let right = left;
	const splice = (until: number, nextUntil: number) => {
		if (left === until && right === nextUntil) return true;
		const insert: number[] = [];
		if (!writeChanges(insert, after, right, nextUntil)) return false;
		splices.push([left, until - left, insert]);
		return true;
	};
	let end = before.length;
	let nextEnd = after.length;
	// Inserting a line shifts the coordinates of every later change. Verify
	// the entire suffix, including columns, before sending a single offset.
	const original = after[nextEnd - 1]!.original.startLineNumber - before[end - 1]!.original.startLineNumber;
	const modified = after[nextEnd - 1]!.modified.startLineNumber - before[end - 1]!.modified.startLineNumber;
	if (original || modified) {
		while (end > left && nextEnd > right && sameChange(before[end - 1]!, after[nextEnd - 1]!, original, modified)) {
			end--;
			nextEnd--;
		}
	}
	let index = left;
	for (let i = right; i < nextEnd && index < end; i++) {
		const change = after[i]!;
		while (index < end && before[index]!.original.startLineNumber < change.original.startLineNumber) index++;
		if (index === end || !sameChange(before[index]!, change)) continue;
		if (!splice(index, i)) return undefined;
		left = ++index;
		right = i + 1;
	}
	if (!splice(end, nextEnd)) return undefined;
	const result: { resultBase: number; splices: DiffSplice[]; shift?: TailShift; } = { resultBase: previous.id, splices };
	if (end < before.length) result.shift = [before.length - end, original, modified];
	return result;
}

function applyResultDelta(value: Record<string, unknown>, base: DiffResultBase | undefined, read: (item: unknown) => DetailedLineRangeMapping) {
	if (!base || value.resultBase !== base.id || !Array.isArray(value.splices) || value.splices.length > maxCachedHunks) {
		throw new TypeError('Invalid diff result base');
	}
	let end = base.changes.length;
	const shift = value.shift;
	if (shift !== undefined) {
		if (!Array.isArray(shift) || shift.length !== 3 || !isIndex(shift[0]) || !shift[0] || shift[0] > end
			|| !Number.isSafeInteger(shift[1]) || !Number.isSafeInteger(shift[2]) || !shift[1] && !shift[2]) {
			throw new RangeError('Invalid diff result shift');
		}
		end -= shift[0];
	} else if (value.splices.length === 0) return base.changes;
	const changes: DetailedLineRangeMapping[] = [];
	let cursor = 0;
	let remaining = 5 * maxCachedHunks + 6 * maxInnerChanges;
	for (const splice of value.splices) {
		if (!Array.isArray(splice) || splice.length !== 3) throw new TypeError('Invalid diff result splice');
		const [index, remove, insert] = splice;
		if (!isIndex(index) || !isIndex(remove) || !Array.isArray(insert) || index < cursor || index + remove > end
			|| (!remove && !insert.length) || insert.length > remaining) {
			throw new RangeError('Invalid diff result splice');
		}
		while (cursor < index) changes.push(base.changes[cursor++]!);
		remaining -= insert.length;
		for (const item of readChanges(insert)) changes.push(read(item));
		cursor += remove;
	}
	while (cursor < end) changes.push(base.changes[cursor++]!);
	if (shift) {
		while (cursor < base.changes.length) changes.push(base.changes[cursor++]!.delta(shift[1], shift[2]));
	}
	if (!changes.length || changes.length > maxCachedHunks) throw new RangeError('Invalid diff result size');
	return changes;
}

/** Validate new Worker coordinates and assemble the document result from immutable mappings. */
export function readDiffResult(value: unknown, request: DiffComputationRequest,
	original: DiffLineIndex = indexText(request.original.text), modified: DiffLineIndex = indexText(request.modified.text), base?: DiffResultBase): LinesDiff {
	if (value instanceof ArrayBuffer) value = decodeSnapshot(value);
	if (!isRecord(value)) throw new TypeError('Invalid editor diff result');
	const originalCount = original.lineCount;
	const modifiedCount = modified.lineCount;
	const read = (item: unknown): DetailedLineRangeMapping => {
		if (!isRecord(item)) throw new TypeError('Invalid editor diff change');
		const left = readLineRange(item.original, originalCount);
		const right = readLineRange(item.modified, modifiedCount);
		const innerChanges = item.innerChanges === undefined ? undefined : readRangeMappings(item.innerChanges, original, modified, left, right);
		return new DetailedLineRangeMapping(left, right, innerChanges);
	};
	if (value.resultBase !== undefined) {
		const changes = applyResultDelta(value, base, read);
		verifyLinesDiff(changes, original, modified, true);
		return new LinesDiff(changes, [], false);
	}
	if (!Array.isArray(value.changes) || !Array.isArray(value.moves) || typeof value.hitTimeout !== 'boolean') {
		throw new TypeError('Invalid editor diff result');
	}
	const changes = value.changes.map(read);
	verifyLinesDiff(changes, original, modified);
	const moves = value.moves.map((item): MovedText => {
		if (!isRecord(item) || !isRecord(item.lineRangeMapping) || !Array.isArray(item.changes)) {
			throw new TypeError('Invalid editor diff move');
		}
		const left = readLineRange(item.lineRangeMapping.original, originalCount);
		const right = readLineRange(item.lineRangeMapping.modified, modifiedCount);
		const moveChanges = item.changes.map((change): DetailedLineRangeMapping => {
			if (!isRecord(change)) throw new TypeError('Invalid editor diff move change');
			const changeLeft = readLineRange(change.original, originalCount);
			const changeRight = readLineRange(change.modified, modifiedCount);
			if (!left.containsRange(changeLeft) || !right.containsRange(changeRight)) {
				throw new RangeError('Invalid editor diff move change range');
			}
			return new DetailedLineRangeMapping(changeLeft, changeRight,
				change.innerChanges === undefined ? undefined : readRangeMappings(change.innerChanges, original, modified, changeLeft, changeRight));
		});
		return new MovedText(new LineRangeMapping(left, right), moveChanges);
	});
	return new LinesDiff(changes, moves, value.hitTimeout);
}

function readLineRange(value: unknown, lineCount: number): LineRange {
	if (!isRecord(value) || !isIndex(value.startLineNumber) || !isIndex(value.endLineNumberExclusive)
		|| value.startLineNumber < 1 || value.startLineNumber > value.endLineNumberExclusive
		|| value.endLineNumberExclusive > lineCount + 1) {
		throw new RangeError('Invalid editor diff line range');
	}
	return new LineRange(value.startLineNumber, value.endLineNumberExclusive);
}

function readRangeMappings(value: unknown, original: DiffLineIndex, modified: DiffLineIndex, left: LineRange, right: LineRange): RangeMapping[] {
	if (!Array.isArray(value)) throw new TypeError('Invalid editor diff inner changes');
	let previousOriginal: Range | undefined;
	let previousModified: Range | undefined;
	return value.map((item): RangeMapping => {
		if (!isRecord(item)) throw new TypeError('Invalid editor diff inner change');
		const originalRange = readRange(item.originalRange, original, left);
		const modifiedRange = readRange(item.modifiedRange, modified, right);
		if ((previousOriginal && startsBeforeEnd(originalRange, previousOriginal))
			|| (previousModified && startsBeforeEnd(modifiedRange, previousModified))) {
			throw new RangeError('Invalid editor diff inner change order');
		}
		previousOriginal = originalRange;
		previousModified = modifiedRange;
		return new RangeMapping(originalRange, modifiedRange);
	});
}

function startsBeforeEnd(next: Range, previous: Range): boolean {
	return next.startLineNumber < previous.endLineNumber
		|| (next.startLineNumber === previous.endLineNumber && next.startColumn < previous.endColumn);
}

function readRange(value: unknown, lines: DiffLineIndex, parent: LineRange): Range {
	if (!isRecord(value) || !isIndex(value.startLineNumber) || !isIndex(value.endLineNumber)
		|| !isIndex(value.startColumn) || !isIndex(value.endColumn)
		|| value.startLineNumber !== value.endLineNumber
		|| !parent.contains(value.startLineNumber)
		|| value.startColumn < 1 || value.startColumn > value.endColumn
		|| value.endColumn > lines.getLineLength(value.startLineNumber) + 1) {
		throw new RangeError('Invalid editor diff text range');
	}
	return new Range(value.startLineNumber, value.startColumn, value.endLineNumber, value.endColumn);
}
