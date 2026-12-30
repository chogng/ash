import { isRecord } from '../../../../base/common/types.js';
import { parseDisplayNumber } from './sheetCells.js';
import { validCellCondition, type CellCondition, SheetRules } from './conditionalFormats.js';
import { SheetCalculation } from './sheetFormula.js';
import { SheetMerges } from './sheetRanges.js';
import type { Worksheet } from './worksheet.js';

export interface SheetFilter extends CellCondition {
	readonly column: number;
}

export interface SheetFilterView {
	readonly name: string;
	readonly query?: string;
	readonly header: boolean;
	readonly filters: readonly SheetFilter[];
	readonly sort?: { column: number; descending: boolean; };
}

export function isFilterView(value: unknown): value is SheetFilterView {
	const column = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
	return isRecord(value) && typeof value.name === 'string' && !!value.name.trim() && typeof value.header === 'boolean'
		&& (value.query === undefined || typeof value.query === 'string')
		&& Array.isArray(value.filters) && value.filters.every((filter: unknown) =>
			isRecord(filter) && column(filter.column) && validCellCondition(filter))
		&& (value.sort === undefined || isRecord(value.sort) && column(value.sort.column) && typeof value.sort.descending === 'boolean');
}

/** Only the index is reordered. Formula references and formatting always use worksheet coordinates. */
export function filterRows(sheet: Worksheet, view: SheetFilterView, locale: string, calculation = SheetCalculation.forSheet(sheet)): readonly number[] {
	const height = sheet.rows.length;
	const width = sheet.rows[0].length;
	const merges = new SheetMerges(sheet.merges, width);
	const display = (row: number, column: number) => merges.covered(row, column) ? '' : calculation.display(row, column);
	const rules = new SheetRules([], { display }, height, width);
	const top = view.header ? 1 : 0;
	const filters = view.filters.map(filter => ({
		...filter, range: { top, bottom: height - 1, left: filter.column, right: filter.column },
	}));
	const rows: number[] = [];
	const query = view.query?.trim().toLowerCase();
	for (let row = top; row < height; row++) {
		if (query && !sheet.rows[row].some((_, column) => display(row, column).toLowerCase().includes(query))) continue;
		if (filters.every(filter => rules.matches(filter, display(row, filter.column)))) rows.push(row);
	}
	if (view.sort) {
		const { column, descending } = view.sort;
		const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
		const keys = rows.map(row => {
			const text = display(row, column);
			return { row, text, number: parseDisplayNumber(text) };
		});
		keys.sort((a, b) => {
			if (!a.text || !b.text) return Number(!a.text) - Number(!b.text);
			const order = a.number === undefined && b.number === undefined ? collator.compare(a.text, b.text)
				: a.number === undefined ? 1 : b.number === undefined ? -1 : a.number - b.number;
			return descending ? -order : order;
		});
		for (const [index, key] of keys.entries()) rows[index] = key.row;
	}
	if (view.header) rows.unshift(0);
	return rows;
}
