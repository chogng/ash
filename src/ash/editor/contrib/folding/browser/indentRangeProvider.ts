import { EditorFoldingRangeSource, type EditorFoldingRange } from './foldingRanges.js';
import { type TextModel } from '../../../common/model/textModel.js';
import type { FoldingMarkers } from '../../../common/languages/languageConfiguration.js';

export interface EditorIndentFoldingOptions {
	readonly tabSize?: number;
	readonly offSide?: boolean;
	readonly markers?: FoldingMarkers;
	readonly limit?: number;
	readonly report?: (total: number) => void;
}

// One word per line, shared with crates/folding. Regexes stay in the JS realm.
const blank = 0xffffffff;
const open = 0x40000000;
const close = 0x80000000;
const mask = open - 1;

export function readIndentFacts(model: TextModel, options: EditorIndentFoldingOptions, first: number, count: number): Uint32Array {
	const tabSize = options.tabSize ?? model.getOptions().tabSize;
	if (!Number.isSafeInteger(tabSize) || tabSize < 1 || tabSize > 64) throw new RangeError('Indent folding tab size must be an integer from 1 through 64');
	const start = options.markers && new RegExp(options.markers.start);
	const end = options.markers && new RegExp(options.markers.end);
	const facts = new Uint32Array(count);
	// Avoid one piece-tree lookup per line on an initial scan. Bound the
	// temporary string for fragmented documents and keep edits line-local.
	const bulk = first === 0 && count === model.lineCount && count >= 256 && model.getValueLength() <= 8 * 1024 * 1024
		? model.createVersionedSnapshot().getText() : undefined;
	let offset = 0;
	for (let i = 0; i < count; i++) {
		const text = bulk ?? model.getLineContent(first + i + 1);
		const from = offset;
		let until = text.length;
		if (bulk !== undefined && i + 1 < count) {
			until = text.indexOf('\n', from);
			offset = until + 1;
			if (text.charCodeAt(until - 1) === 13) until--;
		}
		let indent = 0;
		let column = from;
		while (column < until) {
			const code = text.charCodeAt(column);
			if (code === 32) indent++;
			else if (code === 9) indent += tabSize - indent % tabSize;
			else break;
			column++;
		}
		if (column === until) {
			facts[i] = blank;
			continue;
		}
		if (start && end) {
			start.lastIndex = end.lastIndex = 0;
			const line = text.slice(from, until);
			if (start.test(line)) indent |= open;
			else if (end.test(line)) indent |= close;
		}
		facts[i] = indent;
	}
	return facts;
}

export function indentRange(startLineIndex: number, endLineIndex: number): EditorFoldingRange {
	return Object.freeze({ startLineIndex, endLineIndex, collapsed: false, source: EditorFoldingRangeSource.Provider });
}

/** Synchronous fallback while the browser module loads or when Wasm is unavailable. */
export function computeEditorIndentFoldingRanges(model: TextModel, options: EditorIndentFoldingOptions = {}): readonly EditorFoldingRange[] {
	const facts = readIndentFacts(model, options, 0, model.lineCount);
	const pairs = new Map<number, number>();
	const starts: number[] = [];
	if (options.markers) {
		for (let i = 0; i < facts.length; i++) {
			if (facts[i] === blank) continue;
			if (facts[i] & open) starts.push(i);
			if (facts[i] & close && starts.length) pairs.set(starts.pop()!, i);
		}
	}
	const ranges: EditorFoldingRange[] = [];
	const headers: number[] = [];
	const scopes: number[] = [];
	let last = -1;
	let pending = false;
	for (let i = 0; i <= facts.length; i++) {
		const fact = facts[i] ?? 0;
		if (fact === blank) continue;
		const closing = (fact & close) !== 0;
		const indent = fact & mask;
		const floor = scopes[scopes.length - 1] ?? 0;
		while (headers.length > floor && (closing || (facts[headers[headers.length - 1]] & mask) >= indent)) {
			ranges.push(indentRange(headers.pop()!, options.offSide ? last : i - 1));
		}
		if (pending && !closing && indent > (facts[last] & mask)) headers.push(last);
		const end = pairs.get(i);
		if (closing) scopes.pop();
		if (end !== undefined) {
			scopes.push(headers.length);
			ranges.push(indentRange(i, end));
		}
		pending = !closing && end === undefined;
		last = i;
	}
	options.report?.(ranges.length);
	if (options.limit !== undefined && ranges.length > options.limit) {
		ranges.sort((a, b) => (facts[a.startLineIndex] & mask) - (facts[b.startLineIndex] & mask) || a.startLineIndex - b.startLineIndex);
		ranges.length = options.limit;
	}
	return Object.freeze(ranges);
}
