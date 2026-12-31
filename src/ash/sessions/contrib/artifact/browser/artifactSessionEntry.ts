import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService, type ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { extUri } from '../../../../base/common/resources.js';
import { CancellationError } from '../../../../base/common/errors.js';
import type { URI } from '../../../../base/common/uri.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { getThreadArtifactBindings, readArtifactSessionBindings, selectArtifactBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { IChatSessionNavigationService } from '../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ASH_CHAT_SOURCE, ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, CHAT_WORKSPACE_ENTRY_REQUEST, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import type { ChatCreationKind } from '../../../../workbench/services/sessions/common/session.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { resolveArtifactChat } from './artifactChatResolver.js';

export function selectedArtifactChat(view: ISessionsService): { sessionId: string; threadId: string; } | undefined {
	if (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
		const selected = view.chatSelection.get();
		return selected?.kind === 'thread' ? selected : undefined;
	}
	const selected = view.codeHost.selection.get();
	return selected?.kind === 'session' ? { sessionId: selected.active.session.sessionId, threadId: selected.active.threadId } : undefined;
}

/** A standalone tab can acquire its first conversation while the window reveals Chat. */
export async function revealArtifactChat(accessor: ServicesAccessor, isSourceCurrent: () => boolean, preserveFocus = false): Promise<boolean> {
	const config = accessor.get(IConfigurationService);
	const isCurrent = () => isSourceCurrent() && !config.getValue<boolean>(ChatAIDisabledSettingId);
	if (!isCurrent()) return false;
	const window = accessor.get(IAgentWindowService);
	const editors = accessor.get(IEditorService);
	const chats = accessor.get(IChatSessionNavigationService);
	const editor = editors.activeEditor;
	const owner = window.activeArtifactOwner;
	const target = chats.getActiveConversation();
	const revision = chats.revision;
	await window.setConversationVisible(true, { preserveFocus });
	if (!isCurrent() || editor !== editors.activeEditor) return false;
	const current = window.activeArtifactOwner;
	if (owner && owner !== current) return false;
	if (owner === current && revision !== chats.revision) return false;
	if (!current) {
		const active = chats.getActiveConversation();
		if (target?.sessionId !== active?.sessionId || target?.threadId !== active?.threadId) return false;
	}
	return true;
}

interface ArtifactChatTarget {
	readonly resource: URI;
	readonly kind: ChatCreationKind;
	readonly documentId: string;
}

/** An explicit Chat action follows the document. Ordinary tab changes keep the window's current chat. */
async function selectArtifactChat(services: IInstantiationService, target: ArtifactChatTarget | { readonly resource: URI; }, signal: AbortSignal): Promise<boolean> {
	const selectedChat = await selectBoundArtifactChat(services, target.resource, signal);
	if (selectedChat !== undefined) return selectedChat;
	if (signal.aborted) return false;
	const view = services.get(ISessionsService);
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	if (!('documentId' in target)) {
		// Ordinary files use the Chat source's document association.
		if (compact) {
			const chat = await services.get(ICommandService).executeCommand<IAgentWindowEntry>(SHOW_ASH_CHAT_COMMAND, CHAT_WORKSPACE_ENTRY_REQUEST);
			await chat.openDocumentConversation?.(target.resource, signal);
		}
		return !signal.aborted;
	}
	const management = services.get(ISessionsManagementService);
	const selection = () => compact ? view.compactPane.selection.get() : view.codeHost.selection.get();
	const owner = management.untitledSessions.find(draft => draft.creationKind === target.kind && draft.creationDocumentId === target.documentId);
	let id = owner?.untitledSessionId;
	if (!id) {
		// Prepare before mounting the composer so its starter opens the existing document.
		id = management.createNewSession('', { type: 'current' }, LOCAL_AGENT_HOST_PROVIDER_ID, false, undefined, { mode: 'chat' }).composer!.untitledSessionId;
		if (!management.setUntitledSessionCreationKind(id, target.kind) || !management.setUntitledSessionCreationDocument(id, target.kind, target.documentId)) {
			management.discardUntitledSession(id, { onlyIfParked: true });
			return false;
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
	return selected();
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
	const bound = fromChat && readArtifactSessionBindings(services.get(IStorageService)).some(binding => extUri.isEqual(binding.resource, target.resource));
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	const chat: Partial<IAgentWindowEntry> | undefined = bound ? {
		focus: 'conversation',
		...(compact ? { chatSource: ASH_CHAT_SOURCE } : { conversationKind: 'chat' }),
		prepareSession: async () => await selectBoundArtifactChat(services, target.resource)
			? compact ? ASH_CHAT_SELECTED_CONTEXT : CHAT_SELECTED_CONTEXT
			: false,
	} : fromChat ? draftArtifactSessionEntry(accessor) : undefined;
	return {
		...chat,
		sessionsVisibility: chat?.prepareSession ? 'visible' : 'optional',
		openDocumentConversation: async (resource, signal) => {
			if (signal.aborted || !extUri.isEqual(resource, target.resource)) throw new CancellationError();
			const selected = await selectArtifactChat(services, target, signal);
			if (signal.aborted || !selected) throw new CancellationError();
		},
	};
}

/** Only a confirmed absence permits a draft. A superseded navigation must stop instead. */
async function selectBoundArtifactChat(services: IInstantiationService, resource: URI, signal?: AbortSignal): Promise<boolean | undefined> {
	const storage = services.get(IStorageService);
	const view = services.get(ISessionsService);
	const revision = view.navigationRevision;
	const current = selectedArtifactChat(view);
	const binding = await resolveArtifactChat(services, resource, current, signal);
	if (signal?.aborted || view.navigationRevision !== revision) return false;
	if (!binding) return undefined;
	const { sessionId, threadId } = binding;
	const linked = () => getThreadArtifactBindings(storage, sessionId, threadId).some(item => item.bindingId === binding.bindingId);
	if (!linked()) return false;
	if (current?.sessionId !== sessionId || current.threadId !== threadId) {
		if (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
			await services.get(ISessionsManagementService).prepareThread(sessionId, threadId);
			if (signal?.aborted || view.navigationRevision !== revision || !linked()) return false;
			view.selectChatThread(sessionId, threadId);
		} else {
			await view.openThread(sessionId, threadId);
		}
		const selected = selectedArtifactChat(view);
		if (signal?.aborted || selected?.sessionId !== sessionId || selected.threadId !== threadId || !linked()) return false;
	}
	selectArtifactBinding(storage, binding);
	return true;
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
