import { setArtifactTableCells } from '../../table/common/artifactTableModel.js';
import { maxDropdownOptions, validDropdowns, validOptionName, type DropdownOption, type SheetDropdown } from '../../table/common/sheetDropdowns.js';
import type { SheetRange } from '../../table/common/sheetRanges.js';
import { cellName, maxTableCells, type CellAddress, type Worksheet } from '../../table/common/worksheet.js';
import { parseSheetText } from './sheetImport.js';

export type DropdownError = 'conflict' | 'formula' | 'invalid' | 'limit' | 'name' | 'duplicate';

export function dropdownValues(list: SheetDropdown, raw: string): string[] {
	if (!raw) return [];
	if (!list.multiple || list.options.some(option => option.label === raw)) return [raw];
	const values = parseSheetText(raw, ',');
	return values?.length === 1 ? values[0].map(value => value.trim()) : [raw];
}

/** Store plain cell text. Quote commas and quotes only when representing several labels. */
export function joinDropdownValues(values: readonly string[]): string {
	if (values.length === 1) return values[0];
	return values.map(label => /[",]/u.test(label) ? '"' + label.replaceAll('"', '""') + '"' : label).join(',');
}

export function dropdownProblem(sheet: Worksheet, next: SheetDropdown, current?: SheetDropdown): DropdownError | undefined {
	const names = new Set<string>();
	for (const { label } of next.options) {
		if (!validOptionName(label)) return 'name';
		if (names.has(label.toLowerCase())) return 'duplicate';
		names.add(label.toLowerCase());
	}
	const { top, bottom, left, right } = next.range;
	const others = sheet.dropdowns?.filter(list => list !== current) ?? [];
	if (others.some(({ range }) => range.top <= bottom && range.bottom >= top && range.left <= right && range.right >= left)) return 'conflict';
	if (!validDropdowns([...others, next], maxTableCells)) return 'invalid';
	for (let row = top + (next.header ? 1 : 0); row <= bottom && row < sheet.rows.length; row++) {
		for (let col = left; col <= right && col < sheet.rows[row].length; col++) {
			if (sheet.rows[row][col].startsWith('=') && sheet.numberFormats?.[cellName({ row, column: col })]?.kind !== 'text') return 'formula';
		}
	}
	return undefined;
}

export function createDropdown(sheet: Worksheet, range: SheetRange, presets: readonly (readonly DropdownOption[])[]): SheetDropdown | DropdownError {
	const base = { range, options: presets[0] };
	const error = dropdownProblem(sheet, base);
	if (error) return error;
	const labels = new Map<string, string>();
	for (let row = range.top; row <= range.bottom && row < sheet.rows.length; row++) {
		for (let column = range.left; column <= range.right && column < sheet.rows[row].length; column++) {
			const label = sheet.rows[row][column].trim();
			if (!label) continue;
			if (!validOptionName(label)) return 'name';
			if (!labels.has(label.toLowerCase())) labels.set(label.toLowerCase(), label);
			if (labels.size > maxDropdownOptions) return 'limit';
		}
	}
	const options = presets.find(set => [...labels.values()].every(label => set.some(option => option.label === label)));
	return { range, options: options ?? Array.from(labels.values(), (label, i) => ({ label, color: base.options[i % base.options.length].color })) };
}

/** Update the list and any affected values together so a single undo restores both. */
export function editDropdown(sheet: Worksheet, current?: SheetDropdown, next?: SheetDropdown,
	renamed?: ReadonlyMap<string, string>, pick?: { cell: CellAddress; value: string; },
): Worksheet {
	const dropdowns = [...sheet.dropdowns ?? []];
	const index = current ? dropdowns.indexOf(current) : dropdowns.length;
	if (index < 0) return sheet;
	if (next) dropdowns[index] = next;
	else dropdowns.splice(index, 1);
	let rows = sheet.rows;
	const write = (row: number, column: number, value: string) => {
		if (rows === sheet.rows) rows = rows.slice();
		if (rows[row] && rows[row] === sheet.rows[row]) rows[row] = rows[row].slice();
		if (rows[row]?.[column] !== undefined) rows[row][column] = value;
		else {
			if (column >= rows[0].length) rows = rows.map(line => line.slice());
			setArtifactTableCells(rows, row, column, [[value]]);
		}
	};
	if (current && next && renamed?.size) {
		const top = Math.max(current.range.top + (current.header ? 1 : 0), next.range.top + (next.header ? 1 : 0));
		const bottom = Math.min(current.range.bottom, next.range.bottom);
		const left = Math.max(current.range.left, next.range.left);
		const right = Math.min(current.range.right, next.range.right);
		for (let row = top; row <= bottom && row < rows.length; row++) {
			for (let column = left; column <= right && column < rows[row].length; column++) {
				const raw = rows[row][column];
				if (!raw || raw.startsWith('=')) continue;
				const values = dropdownValues(current, raw);
				if (values.some(value => renamed.has(value))) write(row, column, joinDropdownValues(values.map(value => renamed.get(value) ?? value)));
			}
		}
	}
	if (pick) write(pick.cell.row, pick.cell.column, pick.value);
	return { ...sheet, rows, dropdowns };
}
