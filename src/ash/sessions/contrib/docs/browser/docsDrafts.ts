import { IFileService } from '../../../../platform/files/common/files.js';
import { dirname } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { registerArtifactDraftProvider } from '../../artifact/browser/newArtifactAction.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';

registerArtifactDraftProvider('docs', {
	async create(accessor, content) {
		if (content.type !== 'blank' && (content.type !== 'document' || !content.text.trim())) throw new Error('Expected a nonempty document.');
		const files = accessor.get(IFileService);
		const resource = await accessor.get(ICommandService).executeCommand<URI>(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, content.type === 'blank' ? '' : content.text);
		return { resource, discard: () => files.delete(dirname(resource), 'ignore', 'recursive') };
	},
	open: (commands, resource, title) => commands.executeCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID, resource.toString(), title),
});
