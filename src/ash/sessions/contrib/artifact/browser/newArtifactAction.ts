import { discardUntitledArtifact } from '../../../common/untitledArtifact.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { readPendingCreationKind, writePendingCreationKind } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import type { CreateArtifactOperation } from '../../../services/appTools/common/artifactTools.js';
import { isArtifactName } from '../common/artifactWorkspace.js';
import { extUri } from '../../../../base/common/resources.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { isChatCreationKind, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { getActiveArtifactBinding, getThreadArtifactBindings, removeArtifactSessionBindings, saveArtifactSessionBinding, type ArtifactSessionBinding } from '../../../common/artifactSessionBinding.js';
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
	create(accessor: ServicesAccessor, content: CreateArtifactOperation['content'], title?: string): Promise<{ resource: URI; discard(): Promise<void>; }>;
	open(commands: ICommandService, resource: URI, title: string): Promise<unknown>;
}

const drafts = new Map<ChatCreationKind, ArtifactDraftProvider>();

export function registerArtifactDraftProvider(kind: ChatCreationKind, provider: ArtifactDraftProvider): void {
	if (drafts.has(kind)) throw new Error(`Duplicate artifact draft provider: ${kind}`);
	drafts.set(kind, provider);
}

function providerFor(kind: ChatCreationKind): ArtifactDraftProvider {
	const provider = drafts.get(kind);
	if (!provider) throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.'));
	return provider;
}

export async function openChatArtifact(accessor: ServicesAccessor, sessionId: string, threadId: string, id: string): Promise<unknown> {
	const binding = getThreadArtifactBindings(accessor.get(IStorageService), sessionId, threadId).find(item => item.creation?.id === id);
	if (!binding?.creation) throw new Error(localize('sessions.artifacts.linkUnavailable', 'This artifact is unavailable.'));
	return providerFor(binding.kind).open(accessor.get(ICommandService), binding.resource, binding.creation.title);
}

/** A creation request is local to this thread and remains pending across clarification turns. */
export async function createChatArtifact(accessor: ServicesAccessor, request: CreateArtifactOperation, sessionId: string, threadId: string, turnId: string, signal: AbortSignal): Promise<ArtifactSessionBinding> {
	const storage = accessor.get(IStorageService);
	const contexts = accessor.get(IContextKeyService);
	const view = accessor.get(ISessionsService);
	const commands = accessor.get(ICommandService);
	const { kind, content, title } = request;
	const target = { session: { sessionId }, threadId };
	const eligible = () => readPendingCreationKind(storage, target) === kind && !getActiveArtifactBinding(storage, sessionId, threadId);
	signal.throwIfAborted();
	if (!eligible() || !isArtifactName(title)) throw new Error(localize('sessions.artifacts.invalidCreation', 'Check the selected artifact type and title before creating it.'));
	const provider = providerFor(kind);
	const draft = await provider.create(accessor, content, title);
	const binding: ArtifactSessionBinding = { resource: draft.resource, kind, sessionId, threadId, owner: 'chat', creation: { id: generateUuid(), title, turnId } };
	try {
		signal.throwIfAborted();
		if (!eligible()) throw new Error(localize('sessions.artifacts.creationChanged', 'The selected artifact changed.'));
		await saveArtifactSessionBinding(storage, binding);
	} catch (error) {
		removeArtifactSessionBindings(storage, sessionId, new Set([draft.resource.toString()]));
		await draft.discard();
		throw error;
	}
	writePendingCreationKind(storage, target, undefined);
	const active = selectedArtifactChat(view);
	const chatContext = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND) ? ASH_CHAT_SELECTED_CONTEXT : CHAT_SELECTED_CONTEXT;
	if (!signal.aborted && active?.sessionId === sessionId && active.threadId === threadId && contexts.getValue(chatContext) === true) {
		// A failed reveal cannot invalidate a persisted artifact or cause a duplicate on retry.
		await provider.open(commands, draft.resource, title).catch(onUnexpectedError);
	}
	return binding;
}

/** The tab menu adds a distinct resource even when the same type is already open. */
export async function addArtifactToChat(accessor: ServicesAccessor, kind: ChatCreationKind): Promise<void> {
	const resource = accessor.get(IEditorService).activeEditor?.resource;
	const active = selectedArtifactChat(accessor.get(ISessionsService));
	if (!resource || !active) return createArtifactSession(accessor, kind);
	const binding = getActiveArtifactBinding(accessor.get(IStorageService), active.sessionId, active.threadId);
	if (!binding || !extUri.isEqual(binding.resource, resource)) return createArtifactSession(accessor, kind);
	const commands = accessor.get(ICommandService);
	const storage = accessor.get(IStorageService);
	const title = localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
	const provider = providerFor(kind);
	const draft = await provider.create(accessor, { type: 'blank' });
	try {
		await saveArtifactSessionBinding(storage, { resource: draft.resource, kind, sessionId: active.sessionId, threadId: active.threadId, owner: 'chat' });
		await provider.open(commands, draft.resource, title);
	} catch (error) {
		discardUntitledArtifact(storage, draft.resource);
		throw error;
	}
}
