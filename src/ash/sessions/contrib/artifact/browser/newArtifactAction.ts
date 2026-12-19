import { extUri } from '../../../../base/common/resources.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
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
import { getActiveArtifactBinding, saveArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import type { URI } from '../../../../base/common/uri.js';
import { selectedArtifactChat } from './artifactSessionEntry.js';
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

interface ArtifactDraftProvider {
	create(accessor: ServicesAccessor): Promise<URI>;
	open(commands: ICommandService, resource: URI, title: string): Promise<unknown>;
}

const drafts = new Map<ChatCreationKind, ArtifactDraftProvider>();

export function registerArtifactDraftProvider(kind: ChatCreationKind, provider: ArtifactDraftProvider): void {
	if (drafts.has(kind)) throw new Error(`Duplicate artifact draft provider: ${kind}`);
	drafts.set(kind, provider);
}

/** Bind before the first turn chooses its tools. Open only after Chat accepts the turn. */
export async function prepareChatArtifact(accessor: ServicesAccessor, kind: ChatCreationKind, sessionId: string, threadId: string): Promise<() => Promise<unknown>> {
	const active = getActiveArtifactBinding(accessor.get(IStorageService), sessionId, threadId);
	return prepareArtifact(accessor, kind, sessionId, threadId, active?.kind === kind ? active.resource : undefined);
}

/** The tab menu adds a distinct resource even when the same type is already open. */
export async function addArtifactToChat(accessor: ServicesAccessor, kind: ChatCreationKind): Promise<void> {
	const resource = accessor.get(IEditorService).activeEditor?.resource;
	const active = selectedArtifactChat(accessor.get(ISessionsService));
	if (!resource || !active) return createArtifactSession(accessor, kind);
	const binding = getActiveArtifactBinding(accessor.get(IStorageService), active.sessionId, active.threadId);
	if (!binding || !extUri.isEqual(binding.resource, resource)) return createArtifactSession(accessor, kind);
	const open = await prepareArtifact(accessor, kind, active.sessionId, active.threadId);
	await open();
}

async function prepareArtifact(accessor: ServicesAccessor, kind: ChatCreationKind, sessionId: string, threadId: string, existing?: URI): Promise<() => Promise<unknown>> {
	const commands = accessor.get(ICommandService);
	const storage = accessor.get(IStorageService);
	const title = localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
	const provider = drafts.get(kind);
	if (!provider) throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.'));
	const resource = existing ?? await provider.create(accessor);
	if (!existing) await saveArtifactSessionBinding(storage, { resource, kind, sessionId, threadId, owner: 'chat' });
	return () => provider.open(commands, resource, title);
}
