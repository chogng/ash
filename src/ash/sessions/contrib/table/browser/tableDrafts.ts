import { createWorksheet } from '../common/worksheet.js';
import { tableEdits } from './tools/tableEdits.js';
import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactTableService } from '../common/artifactTableService.js';

for (const kind of ['sheet', 'data'] as const) {
	registerArtifactDraftProvider(kind, {
		async create(accessor, content, title) {
			const tables = accessor.get(IArtifactTableService);
			if (content.type !== 'blank' && (content.type !== 'table' || !content.rows.some(row => row.some(cell => cell.trim())))) throw new Error('Expected a nonempty table.');
			const rows = content.type === 'blank' ? [['']] : tableEdits(createWorksheet(), [{ type: 'cells', row: 1, column: 1, rows: content.rows }], kind === 'sheet').rows;
			const table = await tables.create(kind, rows, title);
			return { resource: tables.resource(table), discard: () => tables.delete(table) };
		},
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.table, resource.toString()),
	});
}
