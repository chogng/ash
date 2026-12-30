import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { extUri } from '../../../../base/common/resources.js';
import { CancellationError } from '../../../../base/common/errors.js';
import type { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getActiveArtifactBinding, readArtifactSessionBindings, selectArtifactBinding, type ArtifactSessionBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { ASH_CHAT_SOURCE, ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, CHAT_WORKSPACE_ENTRY_REQUEST, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import type { IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';

export function selectedArtifactChat(view: ISessionsService): { sessionId: string; threadId: string; } | undefined {
	if (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
		const selected = view.chatSelection.get();
		return selected?.kind === 'thread' ? selected : undefined;
	}
	const selected = view.codeHost.selection.get();
	return selected?.kind === 'session' ? { sessionId: selected.active.session.sessionId, threadId: selected.active.threadId } : undefined;
}

export interface ArtifactChatTarget {
	readonly resource: URI;
	readonly kind: ChatCreationKind;
	readonly documentId: string;
}

/** An explicit Chat action follows the document. Ordinary tab changes keep the window's current chat. */
export async function selectArtifactChat(accessor: ServicesAccessor, target: ArtifactChatTarget | { readonly resource: URI; }, signal?: AbortSignal): Promise<() => boolean> {
	const view = accessor.get(ISessionsService);
	const storage = accessor.get(IStorageService);
	const entry = boundArtifactSessionEntry(accessor, target.resource);
	if (entry.prepareSession) {
		if (!await entry.prepareSession()) return () => false;
		return () => {
			const current = selectedArtifactChat(view);
			const active = current && getActiveArtifactBinding(storage, current.sessionId, current.threadId);
			return !!active && extUri.isEqual(active.resource, target.resource);
		};
	}
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	if (!('documentId' in target)) {
		// Ordinary files use the Chat source's document association.
		if (compact && signal) {
			const chat = await accessor.get(ICommandService).executeCommand<IAgentWindowEntry>(SHOW_ASH_CHAT_COMMAND, CHAT_WORKSPACE_ENTRY_REQUEST);
			await chat.openDocumentConversation?.(target.resource, signal);
		}
		return () => !signal?.aborted;
	}
	const management = accessor.get(ISessionsManagementService);
	const selection = () => compact ? view.compactPane.selection.get() : view.codeHost.selection.get();
	const owner = management.untitledSessions.find(draft => draft.creationKind === target.kind && draft.creationDocumentId === target.documentId);
	let id = owner?.untitledSessionId;
	if (!id) {
		// Prepare before mounting the composer so its starter opens the existing document.
		id = management.createNewSession('', { type: 'current' }, LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, { mode: 'chat' }).composer!.untitledSessionId;
		if (!management.setUntitledSessionCreationKind(id, target.kind) || !management.setUntitledSessionCreationDocument(id, target.kind, target.documentId)) {
			management.discardUntitledSession(id, { onlyIfParked: true });
			return () => false;
		}
	}
	const selected = () => {
		const current = selection();
		return current?.kind === 'untitled' && current.session.untitledSessionId === id && current.session.creationDocumentId === target.documentId;
	};
	if (!selected()) {
		if (compact) await view.restoreChatSelection({ kind: 'draft', id });
		else await view.openUntitledSession(id);
	}
	return selected;
}

/** A local preview belongs to the current composer until the first turn supplies a durable thread. */
export function draftArtifactSessionEntry(accessor: ServicesAccessor): Partial<IAgentWindowEntry> {
	const view = accessor.get(ISessionsService);
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	const selection = () => compact ? view.compactPane.selection.get() : view.codeHost.selection.get();
	const draft = selection();
	if (draft?.kind !== 'untitled') return {};
	return {
		focus: 'conversation',
		...(compact ? { chatSource: ASH_CHAT_SOURCE } : { conversationKind: 'chat' }),
		prepareSession: async () => {
			const current = selection();
			if (current?.kind !== 'untitled' || current.session.untitledSessionId !== draft.session.untitledSessionId) return false;
			return compact ? ASH_CHAT_SELECTED_CONTEXT : CHAT_SELECTED_CONTEXT;
		},
	};
}

/** Opening a standalone artifact does not select a draft until Chat is explicitly requested. */
export function artifactChatEntry(accessor: ServicesAccessor, target: ArtifactChatTarget | { readonly resource: URI; }, fromChat = false): Partial<IAgentWindowEntry> {
	const services = accessor.get(IInstantiationService);
	const bound = fromChat ? boundArtifactSessionEntry(accessor, target.resource) : undefined;
	const chat = fromChat && !bound?.prepareSession ? draftArtifactSessionEntry(accessor) : bound;
	return {
		...chat,
		sessionsVisibility: chat?.prepareSession ? 'visible' : 'optional',
		openDocumentConversation: async (resource, signal) => {
			if (signal.aborted || !extUri.isEqual(resource, target.resource)) throw new CancellationError();
			const selected = await services.invokeFunction(selectArtifactChat, target, signal);
			if (signal.aborted || !selected()) throw new CancellationError();
		},
	};
}

/** Resolve the current binding only when the user requests its conversation. */
export function boundArtifactSessionEntry(accessor: ServicesAccessor, resource: URI): Partial<IAgentWindowEntry> {
	const storage = accessor.get(IStorageService);
	const binding = readArtifactSessionBindings(storage).find(binding => extUri.isEqual(binding.resource, resource));
	return sessionEntryForBinding(accessor, binding);
}

export function sessionEntryForBinding(accessor: ServicesAccessor, binding: ArtifactSessionBinding | undefined): Partial<IAgentWindowEntry> {
	if (!binding) return {};
	const storage = accessor.get(IStorageService);
	const management = accessor.get(ISessionsManagementService);
	const view = accessor.get(ISessionsService);
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	return {
		focus: 'conversation',
		...(compact ? { chatSource: ASH_CHAT_SOURCE } : { conversationKind: 'chat' }),
		prepareSession: async () => {
			const revision = view.navigationRevision;
			const session = await management.readCatalog(binding.sessionId);
			if (!session || session.isArchived.get() !== false
				|| !session.chats.get().some(chat => chat.threadId === binding.threadId && chat.isArchived.get() === false)) return false;
			if (view.navigationRevision !== revision) return false;
			const current = selectedArtifactChat(view);
			if (current?.sessionId === binding.sessionId && current.threadId === binding.threadId) {
				selectArtifactBinding(storage, binding);
				return compact ? ASH_CHAT_SELECTED_CONTEXT : CHAT_SELECTED_CONTEXT;
			}
			if (compact) {
				await management.prepareThread(binding.sessionId, binding.threadId);
				if (view.navigationRevision !== revision) return false;
				view.selectChatThread(binding.sessionId, binding.threadId);
				selectArtifactBinding(storage, binding);
				return ASH_CHAT_SELECTED_CONTEXT;
			}
			await view.openThread(binding.sessionId, binding.threadId);
			const selected = view.codeHost.selection.get();
			if (selected?.kind !== 'session' || selected.active.session.sessionId !== binding.sessionId || selected.active.threadId !== binding.threadId) return false;
			selectArtifactBinding(storage, binding);
			return CHAT_SELECTED_CONTEXT;
		},
	};
}

/** A draft can offer a content-specific starting point before it has an editor or a saved resource. */
export interface ArtifactStarter extends IDisposable {
	readonly element: HTMLElement;
	readonly instruction: string;
	/** Only a document actually edited in this draft becomes a bound target. */
	readonly resource?: URI;
	/** Resolves after looking up an existing local document on window restore. */
	readonly ready?: Promise<void>;
	openPreview?(): Promise<void>;
}

export interface ArtifactStarterDraft {
	readonly documentId?: string;
	rememberDocument(id: string | undefined): void;
}

type CreateArtifactStarter = (owner: Document, services: IInstantiationService, prompt: (next: string, prefixes: readonly string[]) => void, draft?: ArtifactStarterDraft) => ArtifactStarter;
const starters = new Map<ChatCreationKind, CreateArtifactStarter>();

export function registerArtifactStarter(kind: ChatCreationKind, create: CreateArtifactStarter): void {
	if (starters.has(kind)) throw new Error(`Duplicate artifact starter: ${kind}`);
	starters.set(kind, create);
}

export function getArtifactStarter(kind: ChatCreationKind): CreateArtifactStarter | undefined {
	return starters.get(kind);
}
