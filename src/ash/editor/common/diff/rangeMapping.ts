import { LineRange } from '../core/ranges/lineRange.js';
import { Range } from '../core/range.js';

/** Relates one half-open line span in the original document to the modified document. */
export class LineRangeMapping {
	constructor(public readonly original: LineRange, public readonly modified: LineRange) { }

	public flip(): LineRangeMapping {
		return new LineRangeMapping(this.modified, this.original);
	}

	public get changedLineCount(): number {
		return Math.max(this.original.length, this.modified.length);
	}
}

/** One line mapping with its paired character-level edits. */
export class DetailedLineRangeMapping extends LineRangeMapping {
	constructor(original: LineRange, modified: LineRange, public readonly innerChanges: readonly RangeMapping[] | undefined) {
		super(original, modified);
	}

	/** Move both line and character coordinates, retaining unchanged ranges. */
	public delta(original: number, modified: number): DetailedLineRangeMapping {
		if (!original && !modified) return this;
		return new DetailedLineRangeMapping(
			original ? this.original.delta(original) : this.original,
			modified ? this.modified.delta(modified) : this.modified,
			this.innerChanges?.map(change => new RangeMapping(
				original ? change.originalRange.delta(original) : change.originalRange,
				modified ? change.modifiedRange.delta(modified) : change.modifiedRange,
			)),
		);
	}

	public override flip(): DetailedLineRangeMapping {
		return new DetailedLineRangeMapping(this.modified, this.original, this.innerChanges?.map(change => change.flip()));
	}
}

/** Relates one text range in each document. Either side may be empty. */
export class RangeMapping {
	constructor(public readonly originalRange: Range, public readonly modifiedRange: Range) { }

	public flip(): RangeMapping {
		return new RangeMapping(this.modifiedRange, this.originalRange);
	}
}
