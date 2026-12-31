import { containsCell, formulaReference, formulaAddress, isNumeric, type CellAddress, type SheetRange, cellName, parseAddress, rangeLabel } from './sheetCells.js';
import { formulaCopies } from './sheetFill.js';
import { replaceFormulaNames, SheetCalculation, type SheetValues } from './sheetFormula.js';
import { createWorksheet, type Worksheet } from './worksheet.js';

export function isResult(sheet: Worksheet, at: CellAddress): boolean {
	return !!sheet.rows[at.row]?.[at.column]?.startsWith('=') && sheet.numberFormats?.[cellName(at)]?.kind !== 'text';
}

/** Keep formulas local to the snapshot. References outside the selection become their calculated result. */
export function dynamicSnapshot(source: Worksheet, area: SheetRange, focus: CellAddress, name: string, calculation: SheetValues = SheetCalculation.forSheet(source)): Worksheet {
	const { top, left, bottom, right } = area;
	const inside = ({ row, column }: CellAddress) => containsCell(area, row, column);
	const sheet = createWorksheet([], name);
	const names = new Map(source.namedRanges?.map(item => [item.name.toUpperCase(), rangeLabel(item.range)]));
	const copied = source.namedRanges?.flatMap(({ name, range }) => {
		if (range.top < top || range.bottom > bottom || range.left < left || range.right > right) return [];
		return [{ name, range: { top: range.top - top, bottom: range.bottom - top, left: range.left - left, right: range.right - left } }];
	});
	if (copied?.length) sheet.namedRanges = copied;
	for (let row = top; row <= bottom; row++) {
		const line: string[] = [];
		for (let column = left; column <= right; column++) {
			const at = { row, column };
			const from = cellName(at), to = cellName({ row: row - top, column: column - left });
			const raw = source.rows[row]?.[column] ?? '';
			const number = source.numberFormats?.[from];
			if (number) (sheet.numberFormats ??= {})[to] = number;
			if (source.formats[from]) sheet.formats[to] = source.formats[from];
			if (!isResult(source, at)) line.push(raw);
			else {
				const refs = Array.from(replaceFormulaNames(raw, names).matchAll(formulaReference));
				const local = refs.every(([, start, end]) => (!start || inside(formulaAddress(start))) && (!end || inside(formulaAddress(end))));
				// Rebase the coordinate system, including anchored cells. Retain the locks for later fills.
				line.push(local ? formulaCopies(raw, 'rebase')?.(-top, -left) ?? raw : calculation.display(row, column));
			}
		}
		sheet.rows.push(line);
	}
	sheet.dynamic = { inputs: {} };
	if (inside(focus)) sheet.dynamic.result = cellName({ row: focus.row - top, column: focus.column - left });
	updateDynamic(sheet);
	return sheet;
}

/** User and agent edits use the same formula interpreter to discover numeric inputs, including nested ranges. */
export function updateDynamic(sheet: Worksheet): string | undefined {
	const dynamic = sheet.dynamic;
	if (!dynamic) return;
	let result = dynamic.result && parseAddress(dynamic.result);
	if (!result || !isResult(sheet, result)) {
		result = undefined;
		for (const [row, line] of sheet.rows.entries()) {
			const column = line.findIndex((value, i) => value.startsWith('=') && isResult(sheet, { row, column: i }));
			if (column >= 0) {
				result = { row, column };
				break;
			}
		}
	}
	const inputs: Record<string, string> = {};
	let output: string | undefined;
	if (result) {
		using calculation = SheetCalculation.forSheet(sheet, (at, value) => {
			const key = cellName(at);
			inputs[key] = dynamic.inputs[key] ?? value;
			return value;
		});
		output = calculation.display(result.row, result.column);
	}
	dynamic.result = result ? cellName(result) : undefined;
	dynamic.inputs = inputs;
	return output;
}

export function parameterLabel(sheet: Worksheet, at: CellAddress): string {
	const address = cellName(at);
	const heading = [sheet.rows[0]?.[at.column], sheet.rows[at.row]?.[0]].find(value => value && !value.startsWith('=') && !isNumeric(value));
	return heading ? heading + ' · ' + address : address;
}

export function sliderRange(baseline: string) {
	const value = Number(baseline);
	const span = Math.abs(value) || 1;
	const step = Number.isInteger(value) && value !== 0 ? 1 : 10 ** (Math.floor(Math.log10(span)) - 2);
	return { min: Math.max(-Number.MAX_VALUE, value - span), max: Math.min(Number.MAX_VALUE, value + span), step: step || Number.MIN_VALUE };
}
