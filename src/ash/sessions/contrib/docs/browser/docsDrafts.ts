import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';

registerArtifactDraftProvider('docs', {
	create: accessor => accessor.get(ICommandService).executeCommand(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID),
	open: (commands, resource, title) => commands.executeCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID, resource.toString(), title),
});
