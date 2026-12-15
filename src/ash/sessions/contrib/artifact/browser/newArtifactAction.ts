import { CancellationToken } from '../../../../base/common/cancellation.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { writePendingCreationKind } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { isChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { saveArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import { CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../common/sessionCommands.js';
import type { URI } from '../../../../base/common/uri.js';
import { IArtifactTableService } from '../common/artifactTableService.js';
import { openArtifactCommands } from '../common/artifactWorkspace.js';
import { IArtifactCanvasEditorService } from './artifactCanvasEditorService.js';
import { getArtifactTitle } from './artifactKindPresentation.js';

export async function createArtifactSession(accessor: ServicesAccessor, kind: unknown): Promise<void> {
	if (!isChatCreationKind(kind)) throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.'));
	if (accessor.get(IContextKeyService).getValue(AgentWindowModeContext.key) === 'code') return;
	const commands = accessor.get(ICommandService);
	const instantiation = accessor.get(IInstantiationService);
	const sessions = accessor.get(ISessionsManagementService);
	const storage = accessor.get(IStorageService);
	const title = localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
	const artifact = await instantiation.invokeFunction(async accessor => {
		switch (kind) {
			case 'docs': {
				const resource = await commands.executeCommand<URI>(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID);
				return { resource, open: () => commands.executeCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID, resource.toString(), title) };
			}
			case 'sheet':
			case 'data': {
				const tables = accessor.get(IArtifactTableService);
				const draft = await tables.create(kind);
				const resource = tables.resource(draft);
				return { resource, open: () => commands.executeCommand(openArtifactCommands.table, resource.toString()) };
			}
			default: {
				const document = accessor.get(IArtifactCanvasEditorService).createArtifactDocument(kind, []);
				if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
				return { resource: document.resource, open: () => commands.executeCommand(openArtifactCommands.canvas, document.model.value.documentId) };
			}
		}
	});
	const active = await sessions.startNewSession(title, {
		workspace: { type: 'current' },
		providerId: LOCAL_AGENT_HOST_PROVIDER_ID,
		creation: { kind: 'chat', catalogOnly: true, token: CancellationToken.None },
	});
	// Seed the first message before opening the editor mounts the conversation.
	// Removing the draft choice leaves the editor's thread binding intact.
	writePendingCreationKind(storage, active, kind);
	await saveArtifactSessionBinding(storage, { resource: artifact.resource, kind, sessionId: active.session.sessionId, threadId: active.threadId });
	await artifact.open();
}
