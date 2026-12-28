import { csvExport } from '../../../common/delimitedText.js';
import { worksheetEdits } from './tools/worksheetEdits.js';
import { sheetShareSource } from './sheetShare.js';
import { shareDraft } from '../../artifact/browser/artifactDraftCatalog.js';
import { resolveDraftForEdit } from '../../artifact/browser/artifactDraftService.js';
import { localize } from '../../../../nls.js';
import { WorkbookJournal } from '../common/workbookJournal.js';
import { WorkbookModel } from '../common/workbookModel.js';
import { isSheetRows, maxSheetCells, isWorkbook } from '../common/worksheet.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactDraftService, mismatchedEdit, registerArtifactDraftProvider, registerDraftCodec } from '../../artifact/common/artifactDraftService.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly sheet: WorkbookModel; }
}

export const sheetEditorId = 'sessions.editor.sheets';

registerDraftCodec('sheet', {
	exportFormat: csvExport,
	directory: 'sheets', restoreCommand: 'sessions.restore.artifactsSheets',
	editorId: sheetEditorId, entryId: 'artifacts.sheets.sheet', paneClass: 'ash-sheets-editor-pane',
	read: (file, snapshot) => snapshot === undefined ? file.workbook ?? file.rows : WorkbookJournal.read(file.layout, snapshot),
	prepare: book => book.prepareSave(),
	create(id, content = [['']], revision, save, title, createdAt) {
		if (!(content instanceof WorkbookJournal) && !isSheetRows(content) && !isWorkbook(content)) throw new TypeError('Invalid workbook');
		return new WorkbookModel(id, 'sheet', content, revision, save, title, createdAt);
	},
});

registerArtifactDraftProvider('sheet', {
	async create(accessor, content, title) {
		const store = accessor.get(IArtifactDraftService);
		if (content.type !== 'blank' && (content.type !== 'sheet' || !content.rows.some(row => row.some(cell => cell.trim())))) throw new Error('Expected a nonempty worksheet.');
		const rows = content.type === 'blank' ? [['']] : content.rows;
		if (!isSheetRows(rows) || rows.length * rows[0].length > maxSheetCells) throw new Error(localize('sessions.artifacts.invalidWorksheetEdit', 'Use a valid rectangular cell range and leave at least one row and column.'));
		const book = await store.create('sheet', rows.map(row => [...row]), title);
		return { resource: store.resource(book), discard: () => store.delete(book) };
	},
	async withContent(accessor, context, run) {
		const { book, check, save } = await resolveDraftForEdit(accessor.get(IArtifactDraftService), 'sheet', context);
		const snapshot = () => ({ content: JSON.stringify(book.rows), version: JSON.stringify([book.activeSheet, book.sheet.name, book.version.get()]) });
		return run({
			...snapshot(), format: 'sheet-rows-json',
			readOnly: book.sheet.protected,
			commit: async edit => {
				check();
				if (edit.type !== 'editBoundSheet') throw mismatchedEdit();
				if (book.sheet.protected) throw new Error(localize({ bundle: 'ash.artifacts', key: 'sheetReadOnly' }, 'This sheet is protected. Unprotect it to edit cells.'));
				const sheet = worksheetEdits(book.sheet, edit.edits, true);
				return save(() => book.replaceSheet(sheet), snapshot);
			},
		});
	},
	open: (commands, resource) => commands.executeCommand(openArtifactCommands.sheet, resource.toString()),
	share: shareDraft('sheet', sheetShareSource),
});
