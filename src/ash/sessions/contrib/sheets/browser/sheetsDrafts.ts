import { createWorksheet } from '../common/worksheet.js';
import { worksheetEdits } from './tools/worksheetEdits.js';
import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { ISheetsService } from '../common/sheetsService.js';

for (const kind of ['sheet', 'data'] as const) {
	registerArtifactDraftProvider(kind, {
		async create(accessor, content, title) {
			const sheets = accessor.get(ISheetsService);
			if (content.type !== 'blank' && (content.type !== 'table' || !content.rows.some(row => row.some(cell => cell.trim())))) throw new Error('Expected a nonempty range.');
			const rows = content.type === 'blank' ? [['']] : worksheetEdits(createWorksheet(), [{ type: 'cells', row: 1, column: 1, rows: content.rows }], kind === 'sheet').rows;
			const book = await sheets.create(kind, rows, title);
			return { resource: sheets.resource(book), discard: () => sheets.delete(book) };
		},
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.table, resource.toString()),
	});
}
