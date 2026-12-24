import { binarySearch2 } from '../../../../base/common/arrays.js';
import { type FontInfo } from '../../../common/config/fontInfo.js';
import type { HideUnchangedRegionsOptions } from '../../../common/config/diffEditor.js';
import { WrappingIndent } from '../../../common/config/editorOptions.js';
import type { PatchGap } from '../../../common/diff/reviewSnapshot.js';
import { type DiffModel } from '../../../common/diff/diffModel.js';
import { MonospaceLineBreaksComputerFactory } from '../../../common/viewModel/monospaceLineBreaksComputer.js';

export interface DiffRowLayout {
	readonly height: number;
	getOffset(rowIndex: number, side?: 'original' | 'modified'): number;
}

export interface DiffPreviewRow {
	readonly original?: boolean;
	readonly rowIndex: number;
	readonly top: number;
	readonly height: number;
	/** A disclosure row replaces this many unchanged rows. */
	readonly hiddenCount: number;
}

export interface DiffPreviewLayout extends DiffRowLayout {
	readonly inline: boolean;
	/** Returns the scroll correction above the first visible row, or undefined for an unchanged layout. */
	measure?(rows: readonly DiffPreviewRow[], height: (row: DiffPreviewRow) => number, scrollTop: number): number | undefined;
	getVisibleRows(top: number, height: number): readonly DiffPreviewRow[];
}

/** Sparse, fixed-height review projection; source row identities never become screen coordinates. */
export function computeDiffPreviewLayout(model: Pick<DiffModel, 'diff'> & { readonly patchGaps?: readonly PatchGap[]; }, lineHeight: number, options: HideUnchangedRegionsOptions, expanded: ReadonlySet<number>, inline = false, wrap = false): DiffPreviewLayout {
	const diff = model.diff;
	const length = diff?.rows.length ?? 0;
	const segments: { start: number; end: number; top: number; hidden: boolean; original?: number[]; modified?: number[]; }[] = [];
	let next = 0;
	let height = 0;
	const add = (start: number, end: number, hidden: boolean): void => {
		if (start >= end) return;
		segments.push({ start, end, top: height, hidden });
		// Match the existing diff disclosure's 40px extent in the outer scroll surface.
		height += hidden ? 40 : (end - start) * lineHeight;
	};
	let gapIndex = 0;
	const unchanged = (start: number, end: number): void => {
		if (model.patchGaps) {
			// Only a patch's actual context is available until the source is loaded.
			while (gapIndex < model.patchGaps.length && model.patchGaps[gapIndex]!.start < end) {
				const gap = model.patchGaps[gapIndex++]!;
				add(start, gap.start, false);
				add(gap.start, gap.end, true);
				start = gap.end;
			}
			add(start, end, false);
			return;
		}
		const from = start + (start === 0 ? 0 : options.contextLineCount);
		const to = end - (end === length ? 0 : options.contextLineCount);
		if (!options.enabled || !diff?.hunks.length || to - from < options.minimumLineCount || expanded.has(from)) {
			add(start, end, false);
			return;
		}
		add(start, from, false);
		add(from, to, true);
		add(to, end, false);
	};
	for (const hunk of diff?.hunks ?? []) {
		const { rowStart: start, rowEnd: end } = hunk;
		unchanged(next, start);
		if (inline && diff) {
			// Inner changes can leave gaps on either side of the aligned rows.
			const original: number[] = [];
			const modified: number[] = [];
			for (let index = start; index < end; index++) {
				const row = diff.rows.get(index)!;
				if (row.originalLineIndex !== undefined) original.push(index);
				if (row.modifiedLineIndex !== undefined) modified.push(index);
			}
			segments.push({ start, end, top: height, hidden: false, original, modified });
			height += (original.length + modified.length) * lineHeight;
		} else add(start, end, false);
		next = end;
	}
	unchanged(next, length);
	const layout: DiffPreviewLayout = {
		inline, height,
		getOffset: (row, side) => {
			let low = 0;
			let high = segments.length;
			while (low < high) {
				const middle = (low + high) >>> 1;
				if (segments[middle]!.end <= row) low = middle + 1;
				else high = middle;
			}
			const segment = segments[low];
			if (segment?.original && segment.modified) {
				const { original, modified } = segment;
				const left = binarySearch2(original.length, i => original[i]! - row);
				const right = binarySearch2(modified.length, i => modified[i]! - row);
				const offset = left < 0 || (side === 'modified' && right >= 0) ? original.length + right : left;
				return segment.top + offset * lineHeight;
			}
			return segment ? segment.top + (segment.hidden ? 0 : Math.max(0, row - segment.start) * lineHeight) : height;
		},
		getVisibleRows: (top, viewportHeight) => {
			const result: DiffPreviewRow[] = [];
			const bottom = top + viewportHeight;
			let low = 0;
			let high = segments.length;
			while (low < high) {
				const middle = (low + high) >>> 1;
				if (segments[middle]!.top <= top) low = middle + 1;
				else high = middle;
			}
			for (let i = Math.max(0, low - 1); i < segments.length; i++) {
				const segment = segments[i]!;
				if (segment.top >= bottom) break;
				if (segment.hidden) {
					if (segment.top + 40 > top) result.push({ rowIndex: segment.start, top: segment.top, height: 40, hiddenCount: segment.end - segment.start });
				} else if (segment.original && segment.modified) {
					const start = Math.max(0, Math.floor((top - segment.top) / lineHeight));
					const end = Math.min(segment.original.length + segment.modified.length, Math.ceil((bottom - segment.top) / lineHeight));
					for (let n = start; n < end; n++) {
						const original = n < segment.original.length;
						const rowIndex = original ? segment.original[n]! : segment.modified[n - segment.original.length]!;
						result.push({ rowIndex, original, top: segment.top + n * lineHeight, height: lineHeight, hiddenCount: 0 });
					}
				} else {
					const start = Math.max(segment.start, segment.start + Math.floor((top - segment.top) / lineHeight));
					const end = Math.min(segment.end, segment.start + Math.ceil((bottom - segment.top) / lineHeight));
					for (let row = start; row < end; row++) result.push({ rowIndex: row, top: segment.top + (row - segment.start) * lineHeight, height: lineHeight, hiddenCount: 0 });
				}
			}
			return result;
		},
	};
	return wrap ? wrappedPreview(layout, lineHeight) : layout;
}

/**
 * The unwrapped projection supplies stable positions even for split replacements and
 * folded regions. Index only measured exceptions, keyed by that position. Unseen
 * text never needs to be fetched or scanned to determine the scrollbar extent.
 */
function wrappedPreview(base: DiffPreviewLayout, lineHeight: number): DiffPreviewLayout {
	const entries: { top: number; extra: number; cumulative: number; }[] = [];
	function indexAt(top: number): number {
		const i = binarySearch2(entries.length, i => entries[i]!.top - top);
		return i < 0 ? ~i : i;
	}
	function offset(top: number): number {
		return top + (entries[indexAt(top) - 1]?.cumulative ?? 0);
	}
	function unproject(y: number): number {
		// Pixels inside an extension belong to the last pixel of its base row.
		const i = binarySearch2(entries.length, i => {
			const entry = entries[i]!;
			return entry.top + lineHeight + entry.cumulative - y;
		});
		const next = i < 0 ? ~i : i + 1;
		const top = y - (entries[next - 1]?.cumulative ?? 0);
		return next < entries.length ? Math.min(top, entries[next]!.top + lineHeight - 1) : top;
	}
	return {
		inline: base.inline,
		get height() { return base.height + (entries.at(-1)?.cumulative ?? 0); },
		getOffset: (row, side) => offset(base.getOffset(row, side)),
		getVisibleRows(top, height) {
			const from = unproject(top);
			return base.getVisibleRows(from, unproject(top + height) - from + 1).map(row => {
				const index = indexAt(row.top);
				const extra = entries[index]?.top === row.top ? entries[index]!.extra : 0;
				return { ...row, top: row.top + (entries[index - 1]?.cumulative ?? 0), height: row.height + extra };
			});
		},
		measure(rows, measureHeight, scrollTop) {
			let first = Infinity;
			let correction = 0;
			for (const row of rows) {
				if (row.hiddenCount) continue;
				const height = Math.max(lineHeight, measureHeight(row));
				if (height === row.height) continue;
				const top = base.getOffset(row.rowIndex, row.original ? 'original' : 'modified');
				const index = indexAt(top);
				const count = entries[index]?.top === top ? 1 : 0;
				if (height > lineHeight) entries.splice(index, count, { top, extra: height - lineHeight, cumulative: 0 });
				else entries.splice(index, count);
				first = Math.min(index, first);
				if (row.top + row.height <= scrollTop) correction += height - row.height;
			}
			if (first === Infinity) return undefined;
			for (let i = first; i < entries.length; i++) {
				entries[i]!.cumulative = (entries[i - 1]?.cumulative ?? 0) + entries[i]!.extra;
			}
			return correction;
		},
	};
}

/** Retains only wrapping exceptions; unwrapped offsets are constant-time arithmetic. */
export function computeDiffRowLayout(model: DiffModel, lineHeight: number, wrapping?: { readonly fontInfo: FontInfo; readonly column: number; }): DiffRowLayout {
	const rows = model.diff?.rows;
	const length = rows?.length ?? 0;
	if (!wrapping || !rows) return { height: length * lineHeight, getOffset: index => index * lineHeight };
	const factory = new MonospaceLineBreaksComputerFactory('([{', ' \t})]?|/&.,;!?:');
	const wrappedRows: number[] = [];
	const extraHeights: number[] = [];
	let extraHeight = 0;
	// Bound temporary line-break requests even when a comparison has millions of lines.
	for (let start = 0; start < length; start += 256) {
		const end = Math.min(length, start + 256);
		const batch = Array.from({ length: end - start }, (_, offset) => rows.get(start + offset)!);
		const compute = (source: typeof model.original, side: 'originalLineIndex' | 'modifiedLineIndex'): number[] => {
			const computer = factory.createLineBreaksComputer({
				getLineContent: line => source.getLineContent(line), getLineInjectedText: () => null,
			}, wrapping.fontInfo, source.getOptions().tabSize, wrapping.column, WrappingIndent.None, 'normal', false);
			for (const row of batch) if (row[side] !== undefined) computer.addRequest(row[side]! + 1, null);
			const breaks = computer.finalize();
			let next = 0;
			return batch.map(row => row[side] === undefined ? 1 : breaks[next++]?.breakOffsets.length ?? 1);
		};
		const original = compute(model.original, 'originalLineIndex');
		const modified = compute(model.modified, 'modifiedLineIndex');
		for (let offset = 0; offset < batch.length; offset++) {
			const extra = (Math.max(original[offset]!, modified[offset]!) - 1) * lineHeight;
			if (!extra) continue;
			extraHeight += extra;
			wrappedRows.push(start + offset);
			extraHeights.push(extraHeight);
		}
	}
	return {
		height: length * lineHeight + extraHeight,
		getOffset: index => {
			let low = 0;
			let high = wrappedRows.length;
			while (low < high) {
				const middle = (low + high) >>> 1;
				if (wrappedRows[middle]! < index) low = middle + 1;
				else high = middle;
			}
			return index * lineHeight + (extraHeights[low - 1] ?? 0);
		},
	};
}

export interface ICompressedVirtualizedItemRange {
	readonly top: number;
	readonly height: number;
}

/** Keeps the same file and intra-file position visible when item heights change. */
export function mapScrollAnchor(
	oldItems: readonly ICompressedVirtualizedItemRange[],
	newItems: readonly ICompressedVirtualizedItemRange[],
	scrollTop: number,
): number {
	if (oldItems.length !== newItems.length) throw new RangeError('Scroll anchoring requires stable file order');
	if (oldItems.length === 0 || scrollTop <= oldItems[0]!.top) return scrollTop;

	let low = 0;
	let high = oldItems.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		const item = oldItems[middle]!;
		if (item.top + item.height < scrollTop) low = middle + 1;
		else high = middle;
	}
	const index = Math.min(low, oldItems.length - 1);
	const before = oldItems[index]!;
	const after = newItems[index]!;
	const offset = Math.max(0, Math.min(before.height, scrollTop - before.top));
	return after.top + Math.min(offset, after.height);
}
