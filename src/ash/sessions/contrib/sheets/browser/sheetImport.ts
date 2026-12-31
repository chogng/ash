import { loadSheetRuntime } from './sheetRuntime.js';
import { Lazy } from '../../../../base/common/lazy.js';
import { subscribeCancellation } from '../../../../base/common/cancellation.js';
import { office, openOfficePackage } from '../../../../base/browser/officePackage.js';
import { localize, getNLSLanguage } from '../../../../nls.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { excelWorksheet, type ExcelCell, type ExcelFormat, type ExcelResult, type ImportedWorksheet } from '../common/excelWorksheet.js';
import { type CellNumberFormat, validPattern } from '../common/sheetFormats.js';
import { parseAddress, parseSheetRange } from '../common/sheetCells.js';
import type { XlsImportWorker } from './xlsImportWorker.js';
import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Severity, type INotification } from '../../../../platform/notification/common/notification.js';
import { defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { maxImportSize, parseTableText } from '../../../common/delimitedText.js';
import { showSheetDialog } from './sheetForm.js';

const extensions = { excel: ['xlsx', 'xlsm', 'xls'], csv: ['csv'] } as const;
const maxExcelBytes = 64 * 1024 * 1024;
export type SheetImportSource = keyof typeof extensions;

async function chooseWorksheets(accessor: ServicesAccessor, owner: Document, signal: AbortSignal, names: readonly string[]) {
	using store = new DisposableStore();
	const form = h(owner, 'form', { className: 'ash-sheet-import' });
	const header = h(owner, 'div', { className: 'ash-sheet-import-header' });
	const list = h(owner, 'div', { className: 'ash-sheet-import-list' });
	form.append(header, list);
	const all = store.add(new Checkbox(header, {
		...defaultCheckboxStyles, label: localize({ bundle: 'ash.artifacts', key: 'selectAllSheets' }, 'Select all'), checked: true,
		onChange: checked => {
			for (const box of boxes) box.checked = checked;
		},
	}));
	const count = h(owner, 'span', { attributes: { role: 'status' } });
	header.append(count);
	const boxes = names.map(label => store.add(new Checkbox(list, { ...defaultCheckboxStyles, label, checked: true })));
	return await showSheetDialog(accessor, form, {
		title: localize({ bundle: 'ash.artifacts', key: 'pickExcelSheets' }, 'Choose worksheets to import'),
		apply: localize({ bundle: 'ash.artifacts', key: 'importSelectedSheets' }, 'Import'),
		signal,
		onShow(submit) {
			const update = () => {
				const selected = boxes.filter(box => box.checked).length;
				all.checked = selected === names.length;
				all.input.indeterminate = selected > 0 && !all.checked;
				count.textContent = localize({ bundle: 'ash.artifacts', key: 'selectedSheetCount' }, '{0} of {1} selected', selected, names.length);
				submit.enabled = selected > 0;
			};
			store.add(addDisposableListener(form, 'change', update));
			update();
			all.focus();
		},
		read: () => names.filter((_, index) => boxes[index].checked),
	});
}

export async function pickWorksheets(accessor: ServicesAccessor, owner: Document, signal: AbortSignal, source: SheetImportSource) {
	const files = accessor.get(IFileService);
	const instantiation = accessor.get(IInstantiationService);
	const workers = accessor.get(IWebWorkerService);
	const excel = source === 'excel';
	const title = excel ? localize({ bundle: 'ash.artifacts', key: 'importExcel' }, 'Import from Excel')
		: localize({ bundle: 'ash.artifacts', key: 'importSheetCsv' }, 'Import CSV');
	const resource = (await accessor.get(IFileDialogService).showOpenDialog({
		title, canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
		filters: [{ name: excel ? 'Excel' : 'CSV', extensions: extensions[source] }],
	}))?.[0];
	if (!resource || signal.aborted) return undefined;
	const path = resource.path.toLowerCase();
	const extension = extensions[source].find(ext => path.endsWith('.' + ext));
	const invalidCsv = () => new Error(localize({ bundle: 'ash.artifacts', key: 'invalidCsv' }, 'Choose a valid, non-empty UTF-8 CSV file up to 4 MB and 262,144 cells.'));
	if (!extension) {
		if (!excel) throw invalidCsv();
		throw new Error(localize({ bundle: 'ash.artifacts', key: 'sheetFileType' }, 'Choose an .xlsx, .xlsm or .xls file.'));
	}
	const { bytes } = await files.readFileBytes(resource, { size: excel ? maxExcelBytes : maxImportSize }).catch(error => {
		if (toFileSystemProviderErrorCode(error) !== FileSystemProviderErrorCode.FileTooLarge) throw error;
		if (!excel) throw invalidCsv();
		throw new Error(localize({ bundle: 'ash.artifacts', key: 'xlsxFileSize' }, 'Choose an Excel workbook up to 64 MB.'));
	});
	if (signal.aborted) return undefined;
	if (extension !== 'csv') {
		const choose: ExcelSheetPicker = names => instantiation.invokeFunction(chooseWorksheets, owner, signal, names);
		const worksheets = extension === 'xls' ? await importXls(bytes, workers, signal, choose)
			: await importExcel(bytes, owner, signal, choose, extension);
		return worksheets && { worksheets, extension };
	}
	let csv: string;
	try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
	catch { throw invalidCsv(); }
	const rows = parseTableText(csv, ',');
	if (!rows?.some(row => row.some(cell => cell.trim()))) throw invalidCsv();
	return { rows };
}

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

type ExcelSheetPicker = (names: readonly string[]) => Promise<readonly string[] | undefined>;

// Stage the entire selection before publishing it. Sparse rectangles and repeated
// shared strings can expand well beyond the size of the source package.
async function readWorksheets(names: string[], signal: AbortSignal, choose: ExcelSheetPicker, read: (name: string) => ExcelResult | Promise<ExcelResult>) {
	if (signal.aborted) return undefined;
	// Excel sheet names cannot contain brackets. Keep file-provided names out of notification link syntax.
	if (!names.length || names.some(name => /[\[\]]/u.test(name)) || new Set(names).size !== names.length) return invalid();
	const selected = names.length === 1 ? undefined : new Set(await choose(names));
	const worksheets: ImportedWorksheet[] = [];
	let cells = 0, characters = 0;
	for (const name of names) {
		if (signal.aborted) return undefined;
		if (selected && !selected.has(name)) continue;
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

async function importXls(bytes: Uint8Array, workers: IWebWorkerService, signal: AbortSignal, choose: ExcelSheetPicker) {
	if (signal.aborted) return undefined;
	using worker = workers.createWorkerClient<XlsImportWorker>(new WebWorkerDescriptor({
		label: 'ash-xls-import',
		createWorker: () => new Worker(new URL('./xlsImportWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-xls-import' }),
	}));
	using cancel = subscribeCancellation(signal, () => worker.dispose());
	const names = await worker.proxy.$open(bytes, await loadSheetRuntime()).catch(invalid);
	return await readWorksheets(names, signal, choose, name => worker.proxy.$worksheet(name).catch(invalid));
}

export async function importExcel(bytes: Uint8Array, owner: Document, signal: AbortSignal, choose: ExcelSheetPicker, extension: 'xlsx' | 'xlsm' = 'xlsx') {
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
		const [strings, styles] = await Promise.all([part('sharedStrings'), part('styles'), loadSheetRuntime()]);
		return { shared: strings ? Array.from(elements(strings, 'si'), richText) : [], styles: formats(styles) };
	});
	const date1904 = /^(1|true)$/u.test(elements(document, 'workbookPr')[0]?.getAttribute('date1904') ?? '');
	return readWorksheets([...sheets.keys()], signal, choose, async name => {
		// Each sheet is read once. Do not retain its XML while reading the next one.
		const [{ shared, styles }, xml] = await Promise.all([resources.value, readPart(sheets.get(name)!, false).catch(invalid)]);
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

const formatLabels: Record<ExcelFormat, string> = {
	number: localize({ bundle: 'ash.artifacts', key: 'excelNumbers' }, 'number formats'),
	font: localize({ bundle: 'ash.artifacts', key: 'excelFonts' }, 'fonts'),
	fill: localize({ bundle: 'ash.artifacts', key: 'excelFills' }, 'fills'),
	border: localize({ bundle: 'ash.artifacts', key: 'excelBorders' }, 'borders'),
	alignment: localize({ bundle: 'ash.artifacts', key: 'excelAlignment' }, 'alignment'),
	conditional: localize({ bundle: 'ash.artifacts', key: 'excelConditional' }, 'conditional formatting'),
	dimensions: localize({ bundle: 'ash.artifacts', key: 'excelDimensions' }, 'row heights or column widths'),
};

export function excelImportNotice(worksheets: readonly ImportedWorksheet[], extension: string): INotification {
	const messages = [worksheets.length === 1
		? localize({ bundle: 'ash.artifacts', key: 'excelImportedOne' }, 'Imported worksheet “{0}”.', worksheets[0].sheet.name)
		: localize({ bundle: 'ash.artifacts', key: 'excelImportedMany' }, 'Imported {0} worksheets.', worksheets.length)];
	const list = new Intl.ListFormat(getNLSLanguage());
	const frozen = worksheets.reduce((sum, item) => sum + item.frozen, 0);
	const omitted = new Set(worksheets.flatMap(item => item.omitted));
	if (frozen) {
		const examples = worksheets.flatMap(item => item.examples.map(address => item.sheet.name + '!' + address)).slice(0, 3);
		const addresses = list.format(examples) + (frozen > examples.length ? '…' : '');
		messages.push(frozen === 1
			? localize({ bundle: 'ash.artifacts', key: 'excelFrozenOne' }, 'Used the saved value for the unsupported formula in {0}.', addresses)
			: localize({ bundle: 'ash.artifacts', key: 'excelFrozen' }, 'Used saved values for {0} unsupported formulas ({1}).', frozen, addresses));
	}
	if (omitted.size) {
		messages.push(localize({ bundle: 'ash.artifacts', key: 'excelOmitted' }, 'Some formatting was dropped ({0}).', list.format([...omitted].map(kind => formatLabels[kind]))));
	}
	if (extension === 'xlsm') messages.push(localize({ bundle: 'ash.artifacts', key: 'excelMacros' }, 'Macros are never imported or run.'));
	const success = !frozen && !omitted.size;
	return { severity: success ? Severity.Info : Severity.Warning, success, message: messages.join(' ') };
}
