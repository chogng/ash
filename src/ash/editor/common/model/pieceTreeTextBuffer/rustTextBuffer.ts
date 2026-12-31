import { isHighSurrogate } from '../../../../base/common/strings.js';
import { ValidAnnotatedEditOperation, type IIdentifiedSingleEditOperation } from '../../model.js';
import { Range } from '../../core/range.js';
import type { HistoryStore } from '../editStack.js';
import { AppendText } from './appendText.js';
import { lowerBound } from './pieceTreeBase.js';
import { Position } from '../../core/position.js';

// Keep browser-only WebAssembly initialization types out of the common model.
interface Store extends HistoryStore {
	replace_one(start: number, end: number, size: number, lineEnd: number, direction: number): number;
	insert_inline(at: number, size: number): number;
	checked_line_start(line: number, column: number): number | undefined;
	resolve(points: Uint32Array): Uint32Array;
	inspect(ranges: Uint32Array): Uint32Array;
	transact(input: Uint32Array, ends: Uint32Array, direction: number): Uint32Array;
	reset(length: number, ends: Uint32Array): boolean;
	length(): number;
	line_count(): number;
	pieces(): number;
	locate(offset: number): number;
	located_column(): number;
	contiguous(offset: number, length: number): number;
	starts(first: number, count: number): Uint32Array;
	spans(start: number, end: number): Uint32Array;
	free(): void;
}

export type TextKernelFactory = () => Store;

interface Operation {
	readonly rangeOffset: number;
	readonly rangeLength: number;
	readonly text: string;
}

function appendEnds(ends: number[], text: string, base: number): void {
	for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) ends.push(base + i + 1);
}

// Characters stay in immutable JS strings. Only UTF-16 ranges and line ends
// cross the Wasm boundary. A snapshot can outlive both the index and the model.
export class RustTextBuffer {
	private caretOffset = -1;
	private caretLine = 0;
	private caretColumn = 0;
	private captured?: ReturnType<typeof capture>;
	private original = '';
	private added = new AppendText();
	pieceCount = 0;
	nodeCount = 0;
	private pristine = false;
	private first = -1;
	private limit = -1;
	private starts: Uint32Array = new Uint32Array(0);
	private window: string | undefined;
	length = 0;
	lineCount = 1;
	retained = 0;

	constructor(readonly store: Store) { }

	[Symbol.dispose](): void { this.dispose(); }

	dispose(): void {
		this.captured = undefined;
		this.store.free();
		this.original = '';
		this.added = new AppendText();
		this.window = undefined;
	}

	private invalidate(insertion?: { line: number; length: number; }): void {
		this.pristine = false;
		this.caretOffset = -1;
		this.captured = undefined;
		this.window = undefined;
		if (!insertion) {
			this.first = -1;
		} else if (this.first >= 0) {
			// Inline insertions preserve every line boundary. Only starts after
			// the insertion move, including the exclusive end of the window.
			for (let i = Math.max(0, insertion.line - this.first); i < this.starts.length; i++) {
				this.starts[i] = this.starts[i]! + insertion.length;
			}
		}
	}

	snapshot() {
		return this.captured ??= capture(this.store.spans(0, this.length), this.original, this.added.snapshot());
	}

	private refresh(): void {
		this.length = this.store.length();
		this.lineCount = this.store.line_count();
		this.invalidate();
	}

	reset(text: string): void {
		const ends: number[] = [];
		appendEnds(ends, text, 0);
		if (!this.store.reset(text.length, Uint32Array.from(ends))) throw new Error('Invalid line index');
		this.original = text;
		this.added = new AppendText();
		this.pieceCount = this.store.pieces();
		this.nodeCount = 1;
		this.retained = text.length;
		this.refresh();
		// The initial document is a single immutable source until the first edit.
		this.pristine = true;
	}

	resolveLine(operation: IIdentifiedSingleEditOperation): number | undefined {
		if (operation instanceof ValidAnnotatedEditOperation) return undefined;
		const { startLineNumber: line, startColumn: a, endLineNumber, endColumn: b } = operation.range;
		if (line !== endLineNumber || !Number.isSafeInteger(line) || line < 1 || line > this.lineCount
			|| !Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 1 || b < a || b - 1 > this.length) return undefined;
		const start = this.store.checked_line_start(line - 1, b - 1);
		if (start === undefined) return undefined;
		if (a > 1 && this.afterHighSurrogate(this.store.contiguous(start + a - 2, 1))) return undefined;
		if (b > 1 && this.afterHighSurrogate(this.store.contiguous(start + b - 2, 1))) return undefined;
		return start;
	}

	// Unusual coordinates use the normal clamping path. Already validated
	// operations must not undergo surrogate adjustment a second time.
	resolve(operations: readonly IIdentifiedSingleEditOperation[]): Uint32Array | undefined {
		const points = new Uint32Array(operations.length * 4);
		let at = 0;
		for (const operation of operations) {
			if (operation instanceof ValidAnnotatedEditOperation) return undefined;
			const r = Range.lift(operation.range);
			for (const value of [r.startLineNumber, r.startColumn, r.endLineNumber, r.endColumn]) {
				if (!Number.isSafeInteger(value) || value < 1 || value > 0xffffffff) return undefined;
				points[at++] = value - 1;
			}
		}
		const offsets = this.store.resolve(points);
		if (!offsets.length) return undefined;
		for (let i = 0; i < offsets.length; i += 4) {
			const a = offsets[i]!;
			const b = offsets[i + 2]!;
			const inside = this.afterHighSurrogate(offsets[i + 1]!);
			if (inside) offsets[i] = a - 1;
			if (inside && a === b) offsets[i + 2] = b - 1;
			else if (this.afterHighSurrogate(offsets[i + 3]!)) offsets[i + 2] = b + 1;
		}
		return offsets;
	}

	private afterHighSurrogate(source: number): boolean {
		if (source === 0xffffffff) return false;
		const at = source - this.original.length;
		return isHighSurrogate(at < 0 ? this.original.charCodeAt(source) : this.added.charCodeAt(at));
	}

	// Resolve each deleted slice once. The same text participates in no-op
	// detection, flag updates, cursor callbacks and the portable undo payload.
	inspect<T extends { startOffset: number; endOffset: number; }>(edits: readonly T[]): (T & { range: Range; replacedText: string; })[] {
		if (edits.length === 1) {
			const edit = edits[0]!;
			const { startOffset, endOffset } = edit;
			const startLine = this.store.locate(startOffset) + 1;
			const startColumn = this.store.located_column() + 1;
			const replacedText = this.read(startOffset, endOffset);
			// Most history entries remove a short run of typing. Bound the
			// scan so a large deletion still uses the logarithmic line index.
			const inline = replacedText.length <= 128 && !replacedText.includes('\n');
			const endLine = inline ? startLine : this.store.locate(endOffset) + 1;
			const endColumn = inline ? startColumn + replacedText.length : this.store.located_column() + 1;
			return [{ ...edit, range: new Range(startLine, startColumn, endLine, endColumn), replacedText }];
		}
		const input = new Uint32Array(edits.length * 2);
		let at = 0;
		for (const edit of edits) {
			input[at++] = edit.startOffset;
			input[at++] = edit.endOffset;
		}
		const data = this.store.inspect(input);
		at = 0;
		return edits.map(edit => {
			const range = new Range(data[at++]! + 1, data[at++]! + 1, data[at++]! + 1, data[at++]! + 1);
			const words = data[at++]!;
			let replacedText = '';
			if (words) {
				this.visitSpans(data, at, at + words, (s, start, n) => { replacedText += s.slice(start, start + n); });
				at += words;
			}
			return { ...edit, range, replacedText };
		});
	}

	// Only the exact LF insertion endpoint is known to be in bounds. A trailing
	// high surrogate requires the normal validation of the next operation.
	caretAt(line: number, column: number): number | undefined {
		return this.caretOffset >= 0 && this.caretLine === line && this.caretColumn === column
			? this.caretOffset : undefined;
	}

	insertInline(at: number, range: Range, text: string): Range {
		if (this.retained + text.length > 0xffffffff) throw new RangeError('Text index capacity exceeded');
		const nodes = this.store.insert_inline(at, text.length);
		if (!nodes) throw new Error('Invalid inline transaction');
		this.added.append(text);
		this.retained += text.length;
		this.length += text.length;
		this.pieceCount = this.store.pieces();
		this.nodeCount = nodes;
		this.invalidate({ line: range.startLineNumber, length: text.length });
		const column = range.startColumn + text.length;
		if (!isHighSurrogate(text.charCodeAt(text.length - 1))) {
			this.caretOffset = at + text.length;
			this.caretLine = range.startLineNumber;
			this.caretColumn = column;
		}
		return new Range(range.startLineNumber, range.startColumn, range.startLineNumber, column);
	}

	// A lone change preserves its starting position. Compute its inverse
	// directly from the replacement, without reselecting both tree positions.
	replaceOne(change: Operation & { range: Range; }, replay?: 'undo' | 'redo'): Range | undefined {
		const { rangeOffset, rangeLength, range, text } = change;
		const lineEnd = text.indexOf('\n') + 1;
		if (lineEnd && text.includes('\n', lineEnd)) return undefined;
		if (this.retained + text.length > 0xffffffff) throw new RangeError('Text index capacity exceeded');
		const nodes = this.store.replace_one(rangeOffset, rangeOffset + rangeLength, text.length, lineEnd,
			replay === 'undo' ? 1 : replay === 'redo' ? 2 : 0);
		if (!nodes) throw new Error('Invalid single transaction');
		if (nodes > 0 && text.length) {
			this.added.append(text);
			this.retained += text.length;
		}
		this.nodeCount = Math.abs(nodes);
		this.pieceCount = this.store.pieces();
		this.refresh();
		return new Range(range.startLineNumber, range.startColumn,
			range.startLineNumber + Number(lineEnd !== 0),
			lineEnd ? text.length - lineEnd + 1 : range.startColumn + text.length);
	}

	apply(operations: readonly Operation[], replay?: 'undo' | 'redo'): Uint32Array {
		if (!operations.length) return new Uint32Array(0);
		const input = new Uint32Array(operations.length * 3);
		const ends: number[] = [];
		let at = 0;
		let offset = this.retained;
		for (const { rangeOffset, rangeLength, text } of operations) {
			if (offset + text.length > 0xffffffff) throw new RangeError('Text index capacity exceeded');
			input[at++] = rangeOffset;
			input[at++] = rangeOffset + rangeLength;
			input[at++] = text.length;
			appendEnds(ends, text, offset);
			offset += text.length;
		}
		const result = this.store.transact(input, Uint32Array.from(ends), replay === 'undo' ? 1 : replay === 'redo' ? 2 : 0);
		if (!result.length) throw new Error('Invalid text transaction');
		if (result[2] !== this.retained) {
			for (const { text } of operations) this.added.append(text);
		}
		this.length = result[0]!;
		this.lineCount = result[1]!;
		this.retained = result[2]!;
		this.pieceCount = result[3]!;
		this.nodeCount = result[4]!;
		this.invalidate();
		return result;
	}

	// Keep sparse probes cheap. Once two reads are close, cover both ends
	// of the viewport, even when geometry reads them in alternating order.
	lineStart(line: number): number {
		if (this.first < 0 || line < this.first || line >= this.limit) {
			// Whole-document ranges often ask for the final column between
			// two viewport reads. The last line has no following boundary.
			if (line + 1 === this.lineCount) return this.store.checked_line_start(line, 0)!;
			const sequential = this.first >= 0 && line === this.limit && this.limit - this.first > 1;
			const nearby = this.first >= 0 && Math.abs(line - this.first) < 64;
			this.first = nearby && !sequential ? Math.max(0, Math.min(line, this.first) - 32) : line;
			this.limit = Math.min(this.lineCount, this.first + (sequential || nearby ? 128 : this.pristine ? 32 : 1));
			this.starts = this.store.starts(this.first, this.limit - this.first + 1);
			this.window = undefined;
		}
		return this.starts[line - this.first]!;
	}

	lineEnd(line: number, eol: string): number {
		if (line + 1 === this.lineCount) return this.length;
		if (this.first < 0 || line < this.first || line >= this.limit) this.lineStart(line);
		return this.starts[line - this.first + 1]! - eol.length;
	}

	position(offset: number, eol: string): Position {
		if (offset === this.caretOffset) return new Position(this.caretLine, this.caretColumn);
		if (this.first >= 0 && offset >= this.starts[0]! && (this.limit === this.lineCount || offset < this.starts[this.limit - this.first]!)) {
			const index = lowerBound(this.starts, offset + 1) - 1;
			const line = this.first + index;
			const at = eol.length === 2 ? Math.min(offset, this.lineEnd(line, eol)) : offset;
			return new Position(line + 1, at - this.starts[index]! + 1);
		}
		const line = this.store.locate(offset);
		return new Position(line + 1, this.store.located_column() + 1 - Number(eol.length === 2 && offset > this.lineEnd(line, eol)));
	}

	visit(from: number, to: number, visit: (source: string, start: number, length: number) => void): void {
		const spans = this.store.spans(from, to);
		this.visitSpans(spans, 0, spans.length, visit);
	}

	private visitSpans(spans: Uint32Array, first: number, end: number, visit: (source: string, start: number, length: number) => void): void {
		for (let i = first; i < end; i += 2) {
			let offset = spans[i]!;
			let n = spans[i + 1]!;
			if (offset < this.original.length) {
				const count = Math.min(n, this.original.length - offset);
				visit(this.original, offset, count);
				offset += count;
				n -= count;
			}
			if (n) this.added.visit(offset - this.original.length, n, visit);
		}
	}

	read(from: number, to: number): string {
		if (from === to) return '';
		if (this.pristine) return this.original.slice(from, to);
		if (this.first >= 0) {
			const start = this.starts[0]!;
			const end = this.starts[this.limit - this.first] ?? this.length;
			if (from >= start && to <= end && end - start <= 16384) {
				this.window ??= this.slice(start, end);
				return this.window.slice(from - start, to - start);
			}
		}
		return this.slice(from, to);
	}

	private slice(from: number, to: number): string {
		const size = to - from;
		const source = this.store.contiguous(from, size);
		if (source !== 0xffffffff) {
			const start = source - this.original.length;
			if (start >= 0) return this.added.slice(start, start + size);
			if (start + size <= 0) return this.original.slice(source, source + size);
		}
		let result = '';
		this.visit(from, to, (s, at, n) => { result += s.slice(at, at + n); });
		return result;
	}
}

// Keep only JS values in a snapshot so disposing the model also frees the Wasm
// store. Convert lengths to exclusive ends once, on the first nonempty read.
function capture(spans: Uint32Array, original: string, added: Pick<AppendText, 'slice'>) {
	let indexed = false;
	return (start: number, end: number): string => {
		if (start === end) return '';
		if (!indexed) {
			for (let i = 3; i < spans.length; i += 2) spans[i] = spans[i]! + spans[i - 2]!;
			indexed = true;
		}
		let low = 0, high = spans.length / 2;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (spans[2 * mid + 1]! <= start) low = mid + 1;
			else high = mid;
		}
		let text = '';
		for (let i = 2 * low; start < end; i += 2) {
			const offset = spans[i]! + start - (i ? spans[i - 1]! : 0);
			const limit = Math.min(end, spans[i + 1]!);
			const last = offset + limit - start;
			if (offset < original.length) text += original.slice(offset, last);
			if (last > original.length) text += added.slice(Math.max(0, offset - original.length), last - original.length);
			start = limit;
		}
		return text;
	};
}
