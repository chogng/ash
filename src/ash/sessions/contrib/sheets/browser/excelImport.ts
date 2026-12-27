import { office, readOfficePackage } from '../../../../base/browser/officePackage.js';
import { localize } from '../../../../nls.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import type { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { excelWorksheet, type ExcelCell, type ExcelFormat, type ExcelResult, type ImportedWorksheet } from '../common/excelWorksheet.js';
import type { CellNumberFormat } from '../common/numberFormats.js';
import { validPattern } from '../common/sheetNumbers.js';
import { parseAddress, parseSheetRange } from '../common/worksheet.js';
import type { XlsImportWorker } from './xlsImportWorker.js';

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const elements = (parent: Document | Element, name: string) => parent.getElementsByTagNameNS(ns, name);
const child = (parent: Element, name: string) => elements(parent, name).item(0);

function invalid(): never {
	throw new Error(localize({ bundle: 'ash.artifacts', key: 'invalidXlsx' }, 'Could not read this workbook. Choose a valid, unencrypted .xlsx, .xlsm or .xls file.'));
}

function resolveWorksheet(name: string, result: ExcelResult) {
	if ('sheet' in result) return result;
	switch (result.error) {
		case 'invalid': return invalid();
		case 'size': throw new Error(localize({ bundle: 'ash.artifacts', key: 'largeXlsx' }, '“{0}” exceeds the limit of 262,144 cells or 4 million characters per worksheet.', name));
		case 'missing': throw new Error(localize({ bundle: 'ash.artifacts', key: 'missingExcelValue' }, 'The formula in {0} has no saved result. Recalculate and save the workbook in Excel, then try again.', name + '!' + result.address));
	}
}

function richText(item: Element): string {
	return Array.from(elements(item, 't'), t => t.parentElement?.localName === 'rPh' ? '' : t.textContent).join('');
}

function numberFormat(id: string | null, pattern: string | null | undefined): CellNumberFormat | undefined {
	if (pattern && validPattern(pattern)) return { kind: 'custom', pattern };
	switch (Number(id)) {
		case 1: case 3: return { kind: 'number', decimals: 0 };
		case 2: case 4: return { kind: 'number', decimals: 2 };
		case 9: case 10: return { kind: 'percent', decimals: id === '9' ? 0 : 2 };
		case 14: case 15: case 16: case 17: return { kind: 'date' };
		case 18: case 19: case 20: case 21: case 45: case 47: return { kind: 'time' };
		case 22: return { kind: 'dateTime' };
		case 46: return { kind: 'duration' };
		case 49: return { kind: 'text' };
		default: return undefined;
	}
}

function formats(styles: Document | undefined) {
	if (!styles) return [];
	const patterns = new Map(Array.from(elements(styles, 'numFmt'), format => [format.getAttribute('numFmtId'), format.getAttribute('formatCode')]));
	return Array.from(elements(styles, 'cellXfs')[0]?.children ?? [], xf => {
		const id = xf.getAttribute('numFmtId');
		const format = numberFormat(id, patterns.get(id));
		const omitted: ExcelFormat[] = [];
		if (Number(id) && !format) omitted.push('number');
		if (Number(xf.getAttribute('fontId'))) omitted.push('font');
		if (Number(xf.getAttribute('fillId'))) omitted.push('fill');
		if (Number(xf.getAttribute('borderId'))) omitted.push('border');
		if (child(xf, 'alignment')) omitted.push('alignment');
		return { format, omitted };
	});
}

export type ExcelSheetPicker = (names: readonly string[]) => Promise<readonly string[] | undefined>;

async function selectWorksheets(names: string[], signal: AbortSignal, choose: ExcelSheetPicker) {
	if (signal.aborted) return [];
	// Excel sheet names cannot contain brackets. Keep file-provided names out of notification link syntax.
	if (!names.length || names.some(name => /[\[\]]/u.test(name)) || new Set(names).size !== names.length) return invalid();
	if (names.length === 1) return names;
	const selected = new Set(await choose(names));
	return signal.aborted ? [] : names.filter(name => selected.has(name));
}

// Stage the entire selection before publishing it. Sparse rectangles and repeated
// shared strings can expand well beyond the size of the source package.
async function readWorksheets(names: string[], signal: AbortSignal, read: (name: string) => ExcelResult | Promise<ExcelResult>) {
	const worksheets: ImportedWorksheet[] = [];
	let cells = 0, characters = 0;
	for (const name of names) {
		if (signal.aborted) return undefined;
		const result = resolveWorksheet(name, await read(name));
		cells += result.sheet.rows.length * result.sheet.rows[0].length;
		characters += result.characters;
		if (cells > 4_000_000 || characters > 64_000_000) {
			throw new Error(localize({ bundle: 'ash.artifacts', key: 'excelSelectionSize' }, 'Import fewer worksheets at a time. The selection exceeds 4 million cells or 64 million characters.'));
		}
		worksheets.push(result);
	}
	return worksheets.length && !signal.aborted ? worksheets : undefined;
}

export async function importXls(bytes: Uint8Array, workers: IWebWorkerService, signal: AbortSignal, choose: ExcelSheetPicker) {
	if (signal.aborted) return undefined;
	using worker = workers.createWorkerClient<XlsImportWorker>(new WebWorkerDescriptor({
		label: 'ash-xls-import',
		createWorker: () => new Worker(new URL('./xlsImportWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-xls-import' }),
	}));
	const abort = () => worker.dispose();
	signal.addEventListener('abort', abort, { once: true });
	try {
		const names = await selectWorksheets(await worker.proxy.$open(bytes).catch(invalid), signal, choose);
		return await readWorksheets(names, signal, name => worker.proxy.$worksheet(name).catch(invalid));
	} finally {
		signal.removeEventListener('abort', abort);
	}
}

export async function importExcel(bytes: Uint8Array, owner: Document, signal: AbortSignal, choose: ExcelSheetPicker, extension: 'xlsx' | 'xlsm' = 'xlsx') {
	const pkg = await readOfficePackage(bytes, owner, signal, invalid, { discardVba: extension === 'xlsm' }).catch(invalid);
	const { document, rels, parse } = pkg;
	if (document.documentElement.namespaceURI !== ns || document.documentElement.localName !== 'workbook') return invalid();
	const sheets = new Map<string, string>();
	for (const item of elements(document, 'sheet')) {
		const rel = rels.get(item.getAttributeNS(office, 'id') ?? '');
		const label = item.getAttribute('name');
		if (!rel || !label?.trim() || rel.external) return invalid();
		if (sheets.has(label)) return invalid();
		if (rel.type === office + '/worksheet') sheets.set(label, rel.target);
	}
	const names = await selectWorksheets([...sheets.keys()], signal, choose);
	if (!names.length) return undefined;
	const part = (type: string) => {
		const rel = [...rels.values()].find(r => r.type === office + '/' + type);
		if (rel?.external) return invalid();
		return rel && parse(rel.target);
	};
	const strings = part('sharedStrings');
	const shared = strings ? Array.from(elements(strings, 'si'), richText) : [];
	const styles = formats(part('styles'));
	const date1904 = /^(1|true)$/u.test(elements(document, 'workbookPr')[0]?.getAttribute('date1904') ?? '');
	return readWorksheets(names, signal, name => {
		// Each sheet is read once. Do not retain its XML while reading the next one.
		const xml = parse(sheets.get(name)!, false);
		const data = elements(xml, 'sheetData')[0];
		if (!data || xml.documentElement.localName !== 'worksheet') return invalid();
		const merges = Array.from(elements(xml, 'mergeCell'), cell => parseSheetRange(cell.getAttribute('ref') ?? '') ?? invalid());
		const omitted = new Set<ExcelFormat>();
		if (elements(xml, 'conditionalFormatting').length) omitted.add('conditional');
		if (elements(xml, 'col').length) omitted.add('dimensions');
		return excelWorksheet(name, date1904, cells(data, shared, styles, omitted), merges, omitted);
	});
}

function* cells(data: Element, shared: string[], styles: ReturnType<typeof formats>, omitted: Set<ExcelFormat>): Iterable<ExcelCell> {
	let nextRow = 0;
	for (const line of elements(data, 'row')) {
		if (line.hasAttribute('ht')) omitted.add('dimensions');
		const row = line.hasAttribute('r') ? Number(line.getAttribute('r')) - 1 : nextRow;
		if (!Number.isInteger(row) || row < nextRow) return invalid();
		nextRow = row + 1;
		let nextColumn = 0;
		for (const cell of elements(line, 'c')) {
			const ref = cell.getAttribute('r');
			const address = ref ? parseAddress(ref) : { row, column: nextColumn };
			if (!address || address.row !== row || address.column < nextColumn) return invalid();
			nextColumn = address.column + 1;
			const style = styles[Number(cell.getAttribute('s'))];
			if (style) for (const kind of style.omitted) omitted.add(kind);
			const type = cell.getAttribute('t') ?? 'n';
			const raw = child(cell, 'v')?.textContent ?? '';
			const formula = child(cell, 'f')?.textContent;
			if (!raw && formula === undefined && type !== 'inlineStr') continue;
			let value = raw;
			if (type === 'inlineStr') value = richText(cell);
			else if (type === 's') {
				if (!/^\d+$/u.test(raw) || shared[Number(raw)] === undefined) return invalid();
				value = shared[Number(raw)];
			} else if (type === 'b' && raw) value = raw === '1' ? 'TRUE' : 'FALSE';
			yield {
				...address, value, formula, format: style?.format,
				type: type === 'n' ? 'number' : type === 'str' || type === 's' || type === 'inlineStr' ? 'text' : 'other',
			};
		}
	}
}
