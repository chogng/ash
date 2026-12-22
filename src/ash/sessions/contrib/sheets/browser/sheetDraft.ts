import { localize } from '../../../../nls.js';
import { WorkbookModel } from '../common/workbookModel.js';
import { isSheetRows, maxSheetCells, isWorkbook } from '../common/worksheet.js';
import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactDraftService, registerDraftCodec } from '../../artifact/common/artifactDraftService.js';

declare module '../../artifact/common/artifactDraftService.js' {
	interface ArtifactDraftModels { readonly sheet: WorkbookModel; }
}

export const sheetEditorId = 'sessions.editor.sheets';

registerDraftCodec('sheet', {
	directory: 'sheets', restoreCommand: 'sessions.restore.artifactsSheets',
	editorId: sheetEditorId, entryId: 'artifacts.sheets.sheet', paneClass: 'ash-sheets-editor-pane',
	read: file => file.workbook ?? file.rows,
	create(id, content = [['']], revision, save, title, createdAt) {
		if (!isSheetRows(content) && !isWorkbook(content)) throw new TypeError('Invalid workbook');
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
	open: (commands, resource) => commands.executeCommand(openArtifactCommands.sheet, resource.toString()),
});
