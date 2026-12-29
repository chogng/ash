import type { IReader } from '../../../../base/common/observable.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import type { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import type { IActiveSessionThread } from '../../../../workbench/services/sessions/common/session.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../../workbench/services/sessions/common/chatWorkspace.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

export function usesChatSelection(contexts: IContextKeyService): boolean {
	return contexts.getValue(AgentWindowModeContext.key) === 'chat' && CommandsRegistry.hasCommand(SHOW_ASH_CHAT_COMMAND);
}

/** A draft in one mode must never expose a conversation retained by the other mode. */
export function getChatDebugSession(sessions: ISessionsService, chat: boolean, reader?: IReader): IActiveSessionThread | undefined {
	if (chat) sessions.chatSelection.read(reader);
	const selection = chat ? sessions.compactPane.selection.read(reader) : sessions.codeHost.selection.read(reader);
	return selection?.kind === 'session' ? selection.active : undefined;
}
