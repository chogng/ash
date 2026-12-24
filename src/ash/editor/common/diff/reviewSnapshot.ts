import { Event } from '../../../base/common/event.js';
import { commonPrefixLength, commonSuffixLength, isHighSurrogate, isLowSurrogate } from '../../../base/common/strings.js';
import { Range } from '../core/range.js';
import { LineRange } from '../core/ranges/lineRange.js';
import { StringText } from '../core/text/abstractText.js';
import type { LanguageToken, LanguageTokenResult } from '../tokens/languageTokens.js';
import type { DiffModel, DiffModelReadyState } from './diffModel.js';
import type { DiffSnapshotAlignment, IDocumentDiff, IDocumentDiffProvider, IDocumentDiffProviderOptions } from './documentDiffProvider.js';
import { toLineDiff } from './lineDiff.js';
import { DetailedLineRangeMapping, RangeMapping } from './rangeMapping.js';

export type ReviewModel = DiffModel | ReviewSnapshot;
export type ReviewHighlighter = (side: 'original' | 'modified', text: string, signal: AbortSignal) => Promise<LanguageTokenResult>;

/** Immutable, line-addressable source without history, decorations or per-line identities. */
export class ReviewText extends StringText {
	readonly version = 1;
	constructor(text: string) { super(text.replace(/\r\n?/g, '\n')); }
	get lineCount(): number { return this.length.lineCount + 1; }
	getValueLength(): number { return this.value.length; }
	getLineContent(line: number): string { return this.getLineAt(line); }
	getLineMaxColumn(line: number): number { return this.getTransformer().getLineLength(line) + 1; }
	getValueInRange(range: Range): string { return this.getValueOfRange(range); }
	getFullModelRange(): Range { return this.length.toRange(); }
	validateRange(range: Range): Range {
		const transformer = this.getTransformer();
		return transformer.getRange(transformer.getOffsetRange(range));
	}
}

/** A patch contains no text for the gaps between hunks. Keep real line numbers,
 * even when the first known line occurs far into a file. */
class PatchText {
	readonly version = 1;
	readonly lines = new Map<number, string>();
	private size = 0;
	lineCount = 0;

	add(line: number, text: string): void {
		this.lines.set(line, text);
		this.size += text.length + 1;
		this.lineCount = line;
	}

	getValueLength(): number { return this.size; }
	getLineContent(line: number): string { return this.lines.get(line) ?? ''; }
	getLineMaxColumn(line: number): number { return this.getLineContent(line).length + 1; }
	// A selection of the whole source must include the unknown tail. The full
	// model clamps this sentinel when it takes over the selection.
	getFullModelRange(): Range { return new Range(1, 1, Number.MAX_SAFE_INTEGER, 1); }
	hasRange(range: Range): boolean {
		if (range.endLineNumber > this.lineCount) return false;
		for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
			if (!this.lines.has(line)) return false;
		}
		return true;
	}
	validateRange(range: Range): Range { return range; }

	getValueInRange(range: Range): string {
		const result: string[] = [];
		for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
			const text = this.lines.get(line);
			if (text === undefined) return '';
			result.push(text.slice(line === range.startLineNumber ? range.startColumn - 1 : 0, line === range.endLineNumber ? range.endColumn - 1 : undefined));
		}
		return result.join('\n');
	}
}

type Source = ReviewText | PatchText;
type PatchSource = Pick<ReviewText, 'lineCount' | 'getLineContent' | 'getLineMaxColumn' | 'getValueInRange'>;
export interface PatchGap { readonly start: number; readonly end: number; }

export class ReviewSnapshot {
	readonly onDidChange = Event.None;
	readonly state: DiffModelReadyState;
	get diff() { return this.state.diff; }

	private constructor(readonly original: Source, readonly modified: Source, result: IDocumentDiff,
		readonly highlight?: ReviewHighlighter, readonly patchGaps?: readonly PatchGap[]) {
		this.state = {
			kind: 'ready', originalVersion: 1, modifiedVersion: 1,
			identical: result.identical, quitEarly: result.quitEarly,
			diff: toLineDiff(result, original.lineCount, modified.lineCount),
		};
	}

	/** Token requests are owned by a mounted preview. Statistics never start highlighting. */
	async getTokens(side: 'original' | 'modified', signal: AbortSignal): Promise<Map<number, LanguageToken[]>> {
		const source = this[side];
		const rows = new Map<number, LanguageToken[]>();
		if (!this.highlight) return rows;
		const lines = source instanceof PatchText ? [...source.lines.keys()] : undefined;
		const text = source instanceof PatchText ? [...source.lines.values()].join('\n') : source.value;
		const result = await this.highlight(side, text, signal);
		signal.throwIfAborted();
		for (const token of result.tokens) {
			const index = token.range.startLineNumber - 1;
			const line = lines ? lines[index] : index + 1;
			if (line === undefined) continue;
			let tokens = rows.get(line);
			if (!tokens) rows.set(line, tokens = []);
			tokens.push(token);
		}
		return rows;
	}

	/** Only for a complete, single-file patch tied to an immutable revision. */
	static fromPatch(patch: string, options: IDocumentDiffProviderOptions, highlight?: ReviewHighlighter): ReviewSnapshot | undefined {
		if (options.computeMoves) return undefined;
		const original = new PatchText();
		const modified = new PatchText();
		const gaps: PatchGap[] = [];
		const result = parsePatch(patch, original, modified, options.ignoreTrimWhitespace, gaps);
		return result && new ReviewSnapshot(original, modified, result, highlight, gaps);
	}

	static async create(before: string, after: string, patch: string | undefined, provider: IDocumentDiffProvider,
		options: IDocumentDiffProviderOptions, signal: AbortSignal, highlight?: ReviewHighlighter, alignment?: DiffSnapshotAlignment): Promise<ReviewSnapshot | undefined> {
		signal.throwIfAborted();
		const original = new ReviewText(before);
		const modified = new ReviewText(after);
		const result = (patch && !options.computeMoves ? readReviewPatch(patch, original, modified, options.ignoreTrimWhitespace) : undefined)
			?? await provider.computeSnapshotDiff?.(original, modified, options, signal, alignment);
		signal.throwIfAborted();
		return result && new ReviewSnapshot(original, modified, result, highlight);
	}
}

/**
 * Consume one unified patch. Verify both sides, including gaps outside hunks, so a
 * truncated or stale patch cannot hide changes. Ambiguous input uses the normal
 * diff provider. Git numbers a zero-length range by the line preceding it.
 */
export function readReviewPatch(patch: string, original: PatchSource, modified: PatchSource, ignoreTrimWhitespace = false): IDocumentDiff | undefined {
	return parsePatch(patch, original, modified, ignoreTrimWhitespace);
}

function parsePatch(patch: string, original: PatchSource, modified: PatchSource, ignoreTrimWhitespace: boolean, gaps?: PatchGap[]): IDocumentDiff | undefined {
	const lines = patch.split(/\r?\n/);
	if (lines.at(-1) === '') lines.pop();
	const changes: DetailedLineRangeMapping[] = [];
	let left = 1;
	let right = 1;
	let i = 0;
	let row = 0;
	const consume = (source: PatchSource, line: number, text: string): boolean => {
		if (!(source instanceof PatchText)) return source.getLineContent(line) === text;
		source.add(line, text);
		return true;
	};
	const gap = (end: number, other: number): boolean => {
		if (end < left || end - left !== other - right) return false;
		if (gaps) {
			if (end > left) gaps.push({ start: row, end: row + end - left });
			row += end - left;
			return true;
		}
		if (end > original.lineCount + 1 || other > modified.lineCount + 1) return false;
		if (end === left) return true;
		const value = (source: PatchSource, start: number, stop: number) => source.getValueInRange(stop <= source.lineCount
			? new Range(start, 1, stop, 1)
			: new Range(start, 1, source.lineCount, source.getLineMaxColumn(source.lineCount)));
		return value(original, left, end) === value(modified, right, other);
	};
	while (i < lines.length && !lines[i]!.startsWith('@@')) {
		if (i > 0 && lines[i]!.startsWith('diff --git ')) return undefined;
		i++;
	}
	while (i < lines.length) {
		const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*|)$/.exec(lines[i++]!);
		if (!match) return undefined;
		const oldCount = Number(match[2] ?? 1);
		const newCount = Number(match[4] ?? 1);
		const start = Number(match[1]) + (oldCount === 0 ? 1 : 0);
		const other = Number(match[3]) + (newCount === 0 ? 1 : 0);
		if (start + oldCount > 0x7fffffff || other + newCount > 0x7fffffff || !gap(start, other)) return undefined;
		if (!gaps && (start + oldCount > original.lineCount + 1 || other + newCount > modified.lineCount + 1)) return undefined;
		left = start;
		right = other;
		while (left < start + oldCount || right < other + newCount) {
			const from = left;
			const to = right;
			const context = lines[i]?.startsWith(' ');
			do {
				const line = lines[i++];
				if (!line || ![' ', '-', '+'].includes(line[0]!)) return undefined;
				const text = line.slice(1);
				if (line[0] !== '+' && (left >= start + oldCount || !consume(original, left++, text))) return undefined;
				if (line[0] !== '-' && (right >= other + newCount || !consume(modified, right++, text))) return undefined;
				if (lines[i] === '\\ No newline at end of file') i++;
			} while (!context && (lines[i]?.startsWith('+') || lines[i]?.startsWith('-')));
			row += Math.max(left - from, right - to);
			if (context) continue;
			let inner: RangeMapping[] | undefined;
			if (left === from + 1 && right === to + 1) {
				const a = original.getLineContent(from);
				const b = modified.getLineContent(to);
				if (ignoreTrimWhitespace && a.trim() === b.trim()) continue;
				let prefix = commonPrefixLength(a, b);
				if (prefix && isHighSurrogate(a.charCodeAt(prefix - 1))) prefix--;
				let suffix = Math.min(commonSuffixLength(a, b), Math.min(a.length, b.length) - prefix);
				if (suffix && isLowSurrogate(a.charCodeAt(a.length - suffix))) suffix--;
				inner = [new RangeMapping(new Range(from, prefix + 1, from, a.length - suffix + 1),
					new Range(to, prefix + 1, to, b.length - suffix + 1))];
			} else if (ignoreTrimWhitespace && left !== from && right !== to) {
				// Whitespace can turn replacements into context. Only recompute if a
				// trimmed line could match on the other side of this block.
				const removed = new Set<string>();
				for (let line = from; line < left; line++) removed.add(original.getLineContent(line).trim());
				for (let line = to; line < right; line++) {
					if (removed.has(modified.getLineContent(line).trim())) return undefined;
				}
			}
			changes.push(new DetailedLineRangeMapping(new LineRange(from, left), new LineRange(to, right), inner));
		}
	}
	if (!changes.length || (!gaps && !gap(original.lineCount + 1, modified.lineCount + 1))) return undefined;
	return { identical: false, quitEarly: false, changes, moves: [] };
}
