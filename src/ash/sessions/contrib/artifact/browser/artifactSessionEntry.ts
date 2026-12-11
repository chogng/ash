import { extUri } from '../../../../base/common/resources.js';
import type { URI } from '../../../../base/common/uri.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { readArtifactSessionBindings } from '../../../common/artifactSessionBinding.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../common/chatWorkspace.js';
import type { IAgentWindowEntry } from '../../../services/agentWindow/common/agentWindowService.js';

/** Reopening an editor must resolve its association before the conversation pane mounts. */
export function boundArtifactSessionEntry(accessor: ServicesAccessor, resource: URI): Partial<IAgentWindowEntry> {
	const binding = readArtifactSessionBindings(accessor.get(IStorageService)).find(binding => extUri.isEqual(binding.resource, resource));
	if (!binding) return {};
	const management = accessor.get(ISessionsManagementService);
	const view = accessor.get(ISessionsService);
	const compact = CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
	return {
		focus: 'conversation',
		...(compact ? { chatSource: 'ashChat' } : { conversationKind: 'chat' }),
		prepareSession: async () => {
			const revision = view.navigationRevision;
			const session = await management.readCatalog(binding.sessionId);
			if (session?.kind !== 'chat' || session.status !== 'active'
				|| !session.chats.some(chat => chat.threadId === binding.threadId && chat.status === 'active')) return false;
			if (view.navigationRevision !== revision) return false;
			if (compact) {
				await management.prepareThread(binding.sessionId, binding.threadId);
				if (view.navigationRevision !== revision) return false;
				view.selectChatThread(binding.sessionId, binding.threadId);
				return true;
			}
			await view.openThread(binding.sessionId, binding.threadId);
			const selected = view.activeSelection;
			return selected?.kind === 'session' && selected.active.session.sessionId === binding.sessionId && selected.active.threadId === binding.threadId;
		},
	};
}
