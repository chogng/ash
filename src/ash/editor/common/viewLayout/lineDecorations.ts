import { InlineDecorationType, type InlineDecoration } from '../viewModel/inlineDecorations.js';

/** One one-based source span after line decorations have been clipped. */
export class LineDecoration {
	_lineDecorationBrand: void = undefined;
	public constructor(
		public readonly startColumn: number,
		public readonly endColumn: number,
		public readonly className: string,
		public readonly type: InlineDecorationType,
	) {
		if (!Number.isSafeInteger(startColumn) || !Number.isSafeInteger(endColumn) || startColumn < 0 || endColumn < startColumn) {
			throw new RangeError('Line decoration columns must be ordered non-negative safe integers');
		}
		if (typeof className !== 'string' || className.trim().length === 0) throw new TypeError('Line decoration class name must be non-empty');
	}

	public static equalsArr(left: readonly LineDecoration[], right: readonly LineDecoration[]): boolean {
		if (left.length !== right.length) return false;
		return left.every((decoration, index) => {
			const other = right[index]!;
			return decoration.startColumn === other.startColumn && decoration.endColumn === other.endColumn &&
				decoration.className === other.className && decoration.type === other.type;
		});
	}

	private static _equals(left: LineDecoration, right: LineDecoration): boolean {
		return left.startColumn === right.startColumn && left.endColumn === right.endColumn && left.className === right.className && left.type === right.type;
	}

	public static extractWrapped(decorations: LineDecoration[], startOffset: number, endOffset: number): LineDecoration[] {
		if (!Number.isSafeInteger(startOffset) || !Number.isSafeInteger(endOffset) || startOffset < 0 || endOffset < startOffset) {
			throw new RangeError('Wrapped line offsets must be ordered non-negative safe integers');
		}
		const wrappedStartColumn = startOffset + 1;
		const wrappedEndColumn = endOffset + 1;
		return decorations.flatMap(decoration => {
			if (decoration.endColumn <= wrappedStartColumn || decoration.startColumn >= wrappedEndColumn) return [];
			const startColumn = Math.max(1, decoration.startColumn - wrappedStartColumn + 1);
			const endColumn = Math.min(endOffset - startOffset + 1, decoration.endColumn - wrappedStartColumn + 1);
			return endColumn >= startColumn
				? [new LineDecoration(startColumn, endColumn, decoration.className, decoration.type)]
				: [];
		});
	}

	public static filter(
		decorations: InlineDecoration[],
		lineNumber: number,
		minColumn: number,
		maxColumn: number,
	): LineDecoration[] {
		if (!Number.isSafeInteger(lineNumber) || lineNumber < 1 || !Number.isSafeInteger(minColumn) || !Number.isSafeInteger(maxColumn) || minColumn < 0 || maxColumn < minColumn) {
			throw new RangeError('Line decoration filter coordinates are invalid');
		}
		return decorations.flatMap(decoration => {
			if (decoration.range.endLineNumber < lineNumber || decoration.range.startLineNumber > lineNumber) return [];
			if (decoration.range.isEmpty() && (decoration.type === InlineDecorationType.Regular || decoration.type === InlineDecorationType.RegularAffectingLetterSpacing)) return [];
			const startColumn = decoration.range.startLineNumber === lineNumber ? decoration.range.startColumn : minColumn;
			const endColumn = decoration.range.endLineNumber === lineNumber ? decoration.range.endColumn : maxColumn;
			const clippedStartColumn = Math.max(minColumn, startColumn);
			const clippedEndColumn = Math.min(maxColumn, endColumn);
			if (clippedEndColumn < clippedStartColumn) return [];
			if (clippedEndColumn === clippedStartColumn && (decoration.type === InlineDecorationType.Regular || decoration.type === InlineDecorationType.RegularAffectingLetterSpacing)) return [];
			return [new LineDecoration(clippedStartColumn, clippedEndColumn, decoration.inlineClassName, decoration.type)];
		});
	}

	public static compare(left: LineDecoration, right: LineDecoration): number {
		if (left.startColumn !== right.startColumn) return left.startColumn - right.startColumn;
		if (left.endColumn !== right.endColumn) return left.endColumn - right.endColumn;
		return LineDecoration._typeCompare(left.type, right.type) || (left.className < right.className ? -1 : left.className > right.className ? 1 : 0);
	}

	private static _typeCompare(left: InlineDecorationType, right: InlineDecorationType): number {
		const order = [3, 1, 2, 4, 0];
		return order[left]! - order[right]!;
	}
}
