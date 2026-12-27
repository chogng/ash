import { isWeb } from '../../../../base/common/platform.js';
import type { ISessionComposerState } from './session.js';

/** Commands and navigation identifiers shared by the Chat workspace and its conversation sources. */
export const ASH_CHAT_SOURCE = 'ashChat';
export const SHOW_ASH_CHAT_COMMAND = 'sessions.show.ashChat';
export const SHOW_CHAT_WORKSPACE_COMMAND = 'sessions.show.chatWorkspace';

/** Asks a Chat entry command to prepare its normal view without navigating to it. */
export const CHAT_WORKSPACE_ENTRY_REQUEST = 'resolveEntry';

export const CHAT_WORKSPACE_NAVIGATION_ID = 'sessions.chat.navigation';
export const CHAT_SELECTED_CONTEXT = 'sessions.activity.chatSelected';
export const ASH_CHAT_SELECTED_CONTEXT = 'sessions.activity.ashChatSelected';

/** Compact Chat scopes both untitled and promoted input separately from the Code grid. */
export function sessionDraftInputId(draft: Pick<ISessionComposerState, 'mode' | 'untitledSessionId'>, threadId?: string): string {
	const identity = threadId ?? `untitled:${draft.untitledSessionId}`;
	return !isWeb && draft.mode === 'chat' ? `ash-chat:${identity}` : identity;
}

export const SIDE_CHAT_EDITOR_INPUT_ID = 'sessions.editorInput.sideChat';
