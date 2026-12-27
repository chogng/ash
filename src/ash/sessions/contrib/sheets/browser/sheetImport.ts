import { addDisposableListener, getWindow, h } from '../../../../base/browser/dom.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { getNLSLanguage, localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { FileSystemProviderErrorCode, IFileService, toFileSystemProviderErrorCode } from '../../../../platform/files/common/files.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { Severity, type INotification } from '../../../../platform/notification/common/notification.js';
import { defaultCheckboxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { createWorkbenchDialogOptions } from '../../../../workbench/browser/parts/dialogs/dialog.js';
import { IHostService } from '../../../../workbench/services/host/browser/host.js';
import { maxImportSize, parseTableText } from '../../../common/delimitedText.js';
import type { ExcelFormat, ImportedWorksheet } from '../common/excelWorksheet.js';
import { importExcel, importXls, type ExcelSheetPicker } from './excelImport.js';

const extensions = { excel: ['xlsx', 'xlsm', 'xls'], csv: ['csv'] } as const;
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
	const dialog = store.add(new Dialog(accessor.get(ILayoutService).getContainer(getWindow(owner)),
		localize({ bundle: 'ash.artifacts', key: 'pickExcelSheets' }, 'Choose worksheets to import'),
		[localize({ bundle: 'ash.artifacts', key: 'importSelectedSheets' }, 'Import'), localize('dialog.cancel', 'Cancel')],
		createWorkbenchDialogOptions({
			form, cancelId: 1,
		}, accessor.get(IHostService))));
	const submit = dialog.getButton(0);
	const update = () => {
		const selected = boxes.filter(box => box.checked).length;
		all.checked = selected === names.length;
		all.input.indeterminate = selected > 0 && !all.checked;
		count.textContent = localize({ bundle: 'ash.artifacts', key: 'selectedSheetCount' }, '{0} of {1} selected', selected, names.length);
		submit.enabled = selected > 0;
	};
	let result: string[] | undefined;
	store.add(addDisposableListener(form, 'change', update));
	store.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		if (!submit.enabled) return;
		result = names.filter((_, index) => boxes[index].checked);
		dialog.dispose();
	}));
	store.add(addDisposableListener(signal, 'abort', () => dialog.dispose()));
	update();
	const shown = dialog.show();
	all.focus();
	await shown;
	return result;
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
	const { bytes } = await files.readFileBytes(resource, { size: excel ? 64 * 1024 * 1024 : maxImportSize }).catch(error => {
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
