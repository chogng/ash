import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { openArtifactCommands } from '../../artifact/common/artifactWorkspace.js';
import { IArtifactTableService } from '../common/artifactTableService.js';

for (const kind of ['sheet', 'data'] as const) {
	registerArtifactDraftProvider(kind, {
		async create(accessor) {
			const tables = accessor.get(IArtifactTableService);
			return tables.resource(await tables.create(kind));
		},
		open: (commands, resource) => commands.executeCommand(openArtifactCommands.table, resource.toString()),
	});
}
