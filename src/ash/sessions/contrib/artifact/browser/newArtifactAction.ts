import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { discardUntitledArtifact } from '../../../../workbench/contrib/sessions/common/untitledArtifact.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { readPendingCreationKind, writePendingCreationKind } from '../../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { artifactDraftProvider, artifactUnavailable } from '../common/artifactDraftService.js';
import type { ArtifactCaller, CreateArtifactOperation } from '../../../../platform/agentHost/common/appServerApi.js';
import { isArtifactName } from '../common/artifactWorkspace.js';
import { extUri } from '../../../../base/common/resources.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { isChatCreationKind, type ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { getActiveArtifactBinding, getThreadArtifactBindings, removeArtifactSessionBindings, saveArtifactSessionBinding, type ArtifactSessionBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { openChatDraftWith } from '../../chat/browser/chatDraftContext.js';
import { libraryDraftTarget } from './artifactsWidget.js';
import type { URI } from '../../../../base/common/uri.js';
import { selectedArtifactChat } from './artifactSessionEntry.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';

export async function createArtifactSession(accessor: ServicesAccessor, kind: unknown): Promise<void> {
	if (!isChatCreationKind(kind)) throw new TypeError(localize('sessions.artifacts.invalidMode', 'Invalid Artifacts document mode.'));
	await openChatDraftWith(accessor, { creationKind: kind }, libraryDraftTarget(accessor));
}

export async function runChatArtifactAction(accessor: ServicesAccessor, action: 'open' | 'share', sessionId: string, threadId: string, id: string): Promise<unknown> {
	const storage = accessor.get(IStorageService);
	const lookup = () => getThreadArtifactBindings(storage, sessionId, threadId).find(item => item.creation?.id === id);
	const binding = lookup();
	if (!binding?.creation) throw artifactUnavailable();
	const provider = artifactDraftProvider(binding.kind);
	const { resource, creation } = binding;
	if (action === 'open') return provider.open(accessor.get(ICommandService), resource, creation.title, 'chat');
	return provider.share(accessor, resource, creation.title, () => {
		const current = lookup();
		return current?.bindingId === binding.bindingId && current.kind === binding.kind && extUri.isEqual(current.resource, resource);
	});
}

/** A creation request is local to this thread and remains pending across clarification turns. */
export async function createChatArtifact(accessor: ServicesAccessor, request: CreateArtifactOperation, sessionId: string, threadId: string, turnId: string, signal: AbortSignal, caller?: ArtifactCaller): Promise<ArtifactSessionBinding> {
	const storage = accessor.get(IStorageService);
	const contexts = accessor.get(IContextKeyService);
	const view = accessor.get(ISessionsService);
	const commands = accessor.get(ICommandService);
	const { kind, content, title } = request;
	const target = { session: { sessionId }, threadId };
	const eligible = () => readPendingCreationKind(storage, target) === kind && !getActiveArtifactBinding(storage, sessionId, threadId);
	signal.throwIfAborted();
	if (!eligible() || !isArtifactName(title)) throw new Error(localize('sessions.artifacts.invalidCreation', 'Check the selected artifact type and title before creating it.'));
	const provider = artifactDraftProvider(kind);
	const draft = await provider.create(accessor, content, title, caller);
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
		await provider.open(commands, draft.resource, title, 'chat').catch(onUnexpectedError);
	}
	return binding;
}

/** The tab menu adds a distinct resource even when the same type is already open. */
export async function addArtifactToChat(accessor: ServicesAccessor, kind: ChatCreationKind): Promise<void> {
	const editors = accessor.get(IEditorService);
	const editor = editors.activeEditor;
	if (!editor) return;
	const window = accessor.get(IAgentWindowService);
	const active = window.activeArtifactOwner;
	const commands = accessor.get(ICommandService);
	const storage = accessor.get(IStorageService);
	const title = localize('sessions.artifacts.untitled', 'Untitled {0}', getArtifactTitle(kind));
	const provider = artifactDraftProvider(kind);
	const draft = await provider.create(accessor, { type: 'blank' });
	try {
		const current = () => editors.activeEditor === editor && window.activeArtifactOwner === active;
		if (current() && active && 'sessionId' in active) {
			await saveArtifactSessionBinding(storage, { resource: draft.resource, kind, sessionId: active.sessionId, threadId: active.threadId, owner: 'chat' });
		}
		if (!current() || await provider.open(commands, draft.resource, title, active ? 'chat' : undefined) === false) {
			discardUntitledArtifact(storage, draft.resource);
		}
	} catch (error) {
		discardUntitledArtifact(storage, draft.resource);
		throw error;
	}
}
