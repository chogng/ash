import type { CellAddress, SheetRange } from '../../../sdk/builtin-editor/cellAddress.js';

type BuiltinNumberFormat =
	| { readonly kind: 'number' | 'percent'; readonly decimals: number; }
	| { readonly kind: 'date' | 'time' | 'dateTime' | 'duration' | 'text'; };

export type ExcelNumberFormat = BuiltinNumberFormat | { readonly kind: 'custom'; readonly pattern: string; readonly fallback?: BuiltinNumberFormat; };

export interface ExcelCell extends CellAddress {
	readonly value: string;
	readonly formula?: string;
	readonly type: 'number' | 'text' | 'other';
	readonly format?: ExcelNumberFormat;
}

export type ExcelFormat = 'number' | 'font' | 'fill' | 'border' | 'alignment' | 'conditional' | 'dimensions';

/** The caller identifies calendar dates using the number formats supported by its grid. */
export interface ExcelWorksheet {
	readonly calendarSerial?: (value: number) => number;
	readonly cells: Iterable<ExcelCell>;
	readonly merges: readonly SheetRange[];
	/** Includes all skipped formats once the caller has iterated the cells. */
	readonly omitted: ReadonlySet<ExcelFormat>;
}
