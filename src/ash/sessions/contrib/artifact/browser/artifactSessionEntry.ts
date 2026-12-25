import { extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { readArtifactSessionBindings, selectArtifactBinding } from '../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { ASH_CHAT_SOURCE, ASH_CHAT_SELECTED_CONTEXT, CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import type { IAgentWindowEntry } from '../../../../workbench/services/sessions/common/agentWindowService.js';

export function selectedArtifactChat(view: ISessionsService): { sessionId: string; threadId: string; } | undefined {
	if (CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND)) {
		const selected = view.chatSelection.get();
		return selected?.kind === 'thread' ? selected : undefined;
	}
	const selected = view.codeHost.selection.get();
	return selected?.kind === 'session' ? { sessionId: selected.active.session.sessionId, threadId: selected.active.threadId } : undefined;
}

/** Reopening an editor must resolve its association before the conversation pane mounts. */
export function boundArtifactSessionEntry(accessor: ServicesAccessor, resource: URI): Partial<IAgentWindowEntry> {
	const storage = accessor.get(IStorageService);
	const binding = readArtifactSessionBindings(storage).find(binding => extUri.isEqual(binding.resource, resource));
	if (!binding) return {};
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
