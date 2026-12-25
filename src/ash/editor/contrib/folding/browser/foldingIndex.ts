import type { TextModelChange } from '../../../common/core/textChange.js';
import type { TextModel } from '../../../common/model/textModel.js';
import type { EditorFoldingRange } from './foldingRanges.js';
import { indentRange, readIndentFacts, type EditorIndentFoldingOptions } from './indentRangeProvider.js';

type Bindings = typeof import('../../../../../../.build/folding/web/ash_folding.js');
let bindings: Bindings | undefined;
let loading: Promise<void> | undefined;

export function foldingKernel(): Bindings | undefined {
	loading ??= import('../../../../../../.build/folding/web/ash_folding.js').then(async module => {
		await module.default();
		bindings = module;
	}).catch(() => undefined);
	return bindings;
}

export function unpackRanges(words: Uint32Array, offset: number): EditorFoldingRange[] {
	const ranges: EditorFoldingRange[] = [];
	for (let i = offset; i < words.length; i += 2) ranges.push(indentRange(words[i], words[i + 1]));
	return ranges;
}

/** Accumulate a dirty window across debounced transactions in old and new coordinates. */
export class IndentIndex {
	private readonly index: InstanceType<Bindings['FoldingIndex']>;
	private ranges: readonly EditorFoldingRange[] = [];
	private prefix = 0;
	private suffix = 0;
	private dirty = true;
	private indexedLines = 0;
	private lines = 0;

	constructor(module: Bindings, private readonly options: EditorIndentFoldingOptions, limit: number) {
		this.index = new module.FoldingIndex(limit, !!options.offSide);
	}

	dispose(): void { this.index.free(); }

	change(change: TextModelChange, lines: number): void {
		if (!change.changes.length) return;
		this.dirty = true;
		for (const edit of change.changes) {
			this.prefix = Math.min(this.prefix, edit.range.startLineNumber - 1);
			this.suffix = Math.min(this.suffix, this.lines - edit.range.endLineNumber);
		}
		this.lines = lines;
	}

	compute(model: TextModel): readonly EditorFoldingRange[] {
		const first = this.prefix;
		const count = model.lineCount - first - this.suffix;
		if (this.dirty) {
			const facts = readIndentFacts(model, this.options, first, count);
			const patch = this.index.replace(first, this.indexedLines - first - this.suffix, facts);
			const [at, removed, shift] = patch;
			if (removed || shift || patch.length > 3) {
				const tail = this.ranges.slice(at + removed);
				const delta = shift | 0;
				this.ranges = Object.freeze(this.ranges.slice(0, at).concat(unpackRanges(patch, 3),
					delta ? tail.map(r => indentRange(r.startLineIndex + delta, r.endLineIndex + delta)) : tail));
			}
			this.dirty = false;
			this.lines = this.indexedLines = this.prefix = this.suffix = model.lineCount;
		}
		this.options.report?.(this.index.count());
		return this.ranges;
	}
}
