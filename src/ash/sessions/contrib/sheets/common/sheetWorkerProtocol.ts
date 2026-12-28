import type { OrderedColumns } from './sheetFormula.js';
import type { Scalar } from './sheetFunctionRuntime.js';
import type { TemplateColumns, TemplateOverrides } from './sheetTemplates.js';
import type { Worksheet } from './worksheet.js';

/** Row and column coordinates use stable cell keys even as the sheet grows. */
export type SheetUpdate = {
	kind: 'open';
	rows: string[][];
	text: string[];
	templates?: TemplateColumns;
	overrides?: TemplateOverrides;
	names: Worksheet['namedRanges'];
	merges: Worksheet['merges'];
} | (OrderedColumns & {
	// A checked row-major rewrite can use the model directly until encoding.
	kind: 'columns';
	rows: string[][];
}) | {
	// A completely filled rectangle needs no per-cell coordinates.
	kind: 'block';
	top: number;
	left: number;
	columns: number;
	values: string[];
} | {
	kind: 'edit';
	height: number;
	width: number;
	// A negative key -(key + 1) marks a text-formatted input, including A1.
	keys: number[];
	values: string[];
};

// The production worker always returns an SHW1 buffer. The JS benchmark also
// uses legacy [height, width, key, value, ...] and mixed object replies.
// Mixed replies preserve strings, booleans, null and removed outputs (undefined).
// Negative result keys distinguish virtual spills from formula anchors.
export type SheetReply = ArrayBuffer | {
	height: number;
	width: number;
	keys: number[];
	values: (Scalar | undefined)[];
};
