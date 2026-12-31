import { office, openOfficePackage } from '../officePackage.js';
import { Lazy, subscribeCancellation, WebWorkerDescriptor, type IWebWorkerService } from '../../../../sdk/builtin-editor/office.js';
import { parseAddress, parseCellRange } from '../../../../sdk/builtin-editor/cellAddress.js';
import type { ExcelCell, ExcelFormat, ExcelNumberFormat, ExcelWorksheet } from '../../common/excel.js';
import { validSheetNames, worksheet } from './worksheet.js';
import type { XlsImportWorker } from './xlsImportWorker.js';

export const maxExcelBytes = 64 * 1024 * 1024;

export async function openBinaryWorkbook(bytes: Uint8Array, workers: IWebWorkerService, signal: AbortSignal, maxCells: number, maxCharacters: number) {
	signal.throwIfAborted();
	if (bytes.length > maxExcelBytes) throw new RangeError('Workbook exceeds the size limit');
	const worker = workers.createWorkerClient<XlsImportWorker>(new WebWorkerDescriptor({
		label: 'ash-xls-import',
		createWorker: () => new Worker(new URL('./xlsImportWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-xls-import' }),
	}));
	const cancel = subscribeCancellation(signal, () => worker.dispose());
	const dispose = () => { cancel.dispose(); worker.dispose(); };
	try {
		const names = await worker.proxy.$open(bytes);
		if (!validSheetNames(names)) throw new TypeError('Invalid Excel worksheet names');
		async function read(name: string) {
			const result = await worker.proxy.$worksheet(name, maxCells, maxCharacters);
			return 'error' in result ? result : worksheet(result);
		}
		return { names, read, [Symbol.dispose]: dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}

const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const elements = (parent: Document | Element, name: string) => parent.getElementsByTagNameNS(ns, name);
const child = (parent: Element, name: string) => elements(parent, name).item(0);

function richText(item: Element): string {
	return Array.from(elements(item, 't'), t => t.parentElement?.localName === 'rPh' ? '' : t.textContent).join('');
}

function numberFormat(id: string | null): Exclude<ExcelNumberFormat, { kind: 'custom'; }> | undefined {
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
		const pattern = patterns.get(id);
		const fallback = numberFormat(id);
		const format: ExcelNumberFormat | undefined = pattern ? { kind: 'custom', pattern, fallback } : fallback;
		const omitted: ExcelFormat[] = [];
		if (Number(id) && !format) omitted.push('number');
		if (Number(xf.getAttribute('fontId'))) omitted.push('font');
		if (Number(xf.getAttribute('fillId'))) omitted.push('fill');
		if (Number(xf.getAttribute('borderId'))) omitted.push('border');
		if (child(xf, 'alignment')) omitted.push('alignment');
		return { format, omitted };
	});
}

export async function openXmlWorkbook(bytes: Uint8Array, owner: Document, signal: AbortSignal, extension: 'xlsx' | 'xlsm', invalid: () => never) {
	if (bytes.length > maxExcelBytes) return invalid();
	const { document, rels, readPart } = await openOfficePackage(bytes, signal, invalid, { discardVba: extension === 'xlsm', maxBytes: maxExcelBytes })
		.then(pkg => pkg.readMain(owner)).catch(invalid);
	if (document.documentElement.namespaceURI !== ns || document.documentElement.localName !== 'workbook') return invalid();
	const sheets = new Map<string, string>();
	for (const item of elements(document, 'sheet')) {
		const rel = rels.get(item.getAttributeNS(office, 'id') ?? '');
		const label = item.getAttribute('name');
		if (!rel || !label?.trim() || rel.external) return invalid();
		if (sheets.has(label)) return invalid();
		if (rel.type === office + '/worksheet') sheets.set(label, rel.target);
	}
	const part = async (type: string) => {
		const rel = [...rels.values()].find(r => r.type === office + '/' + type);
		if (rel?.external) return invalid();
		return rel && readPart(rel.target, false).catch(invalid);
	};
	// Don't inflate shared strings or styles if the picker is cancelled.
	const resources = new Lazy(async () => {
		const [strings, styles] = await Promise.all([part('sharedStrings'), part('styles')]);
		return { shared: strings ? Array.from(elements(strings, 'si'), richText) : [], styles: formats(styles) };
	});
	const date1904 = /^(1|true)$/u.test(elements(document, 'workbookPr')[0]?.getAttribute('date1904') ?? '');
	async function read(name: string): Promise<ExcelWorksheet> {
		if (!sheets.has(name)) return invalid();
		// Each sheet is read once. Do not retain its XML while reading the next one.
		const [{ shared, styles }, xml] = await Promise.all([resources.value, readPart(sheets.get(name)!, false).catch(invalid)]);
		const data = elements(xml, 'sheetData')[0];
		if (!data || xml.documentElement.localName !== 'worksheet') return invalid();
		const merges = Array.from(elements(xml, 'mergeCell'), cell => parseCellRange(cell.getAttribute('ref') ?? '') ?? invalid());
		const omitted = new Set<ExcelFormat>();
		if (elements(xml, 'conditionalFormatting').length) omitted.add('conditional');
		if (elements(xml, 'col').length) omitted.add('dimensions');
		return worksheet({ date1904, cells: cells(data, shared, styles, omitted, invalid), merges, omitted });
	}
	const names = [...sheets.keys()];
	if (!validSheetNames(names)) return invalid();
	return { names, read };
}

function* cells(data: Element, shared: string[], styles: ReturnType<typeof formats>, omitted: Set<ExcelFormat>, invalid: () => never): Iterable<ExcelCell> {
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
