import { basename } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { isChatCreationKind, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { getArtifactSessionBinding, saveArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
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
	const view = accessor.get(ISessionsService);
	const sessions = accessor.get(ISessionsManagementService);
	const select = (id: string) => sessions.setUntitledSessionCreationKind(id, kind);
	if (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
		view.openChatDraft(undefined, select);
		await commands.executeCommand(SHOW_ASH_CHAT_COMMAND);
	} else {
		const draft = view.openNewSession(undefined, { workspace: { type: 'current' }, providerId: LOCAL_AGENT_HOST_PROVIDER_ID });
		select(draft.untitledSessionId);
		await commands.executeCommand('sessions.open.chat');
	}
}

/** Bind before the first turn chooses its tools. Open only after Chat accepts the turn. */
export async function prepareChatArtifact(accessor: ServicesAccessor, kind: ChatCreationKind, sessionId: string, threadId: string): Promise<() => Promise<unknown>> {
	const commands = accessor.get(ICommandService);
	const storage = accessor.get(IStorageService);
	const existing = getArtifactSessionBinding(storage, sessionId, threadId);
	const title = localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
	let resource: URI;
	let open: () => Promise<unknown>;
	switch (kind) {
		case 'docs':
			resource = existing?.resource ?? await commands.executeCommand<URI>(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID);
			open = () => commands.executeCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID, resource.toString(), title);
			break;
		case 'sheet':
		case 'data': {
			const tables = accessor.get(IArtifactTableService);
			resource = existing?.resource ?? tables.resource(await tables.create(kind));
			open = () => commands.executeCommand(openArtifactCommands.table, resource.toString());
			break;
		}
		default: {
			if (existing) resource = existing.resource;
			else {
				const document = accessor.get(IArtifactCanvasEditorService).createArtifactDocument(kind, []);
				if (!await document.flushAutoSave()) throw new Error(document.saveStatus);
				resource = document.resource;
			}
			open = () => commands.executeCommand(openArtifactCommands.canvas, basename(resource));
		}
	}
	if (!existing) await saveArtifactSessionBinding(storage, { resource, kind, sessionId, threadId });
	return open;
}
