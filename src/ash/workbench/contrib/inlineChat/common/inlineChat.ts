import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';

export const INLINE_CHAT_ID = 'editor.contrib.inlineChatController';
export const ACTION_START = 'inlineChat.start';
export const ACTION_ASK_IN_CHAT = 'inlineChat.askInChat';
export const CTX_INLINE_CHAT_VISIBLE = new RawContextKey<boolean>('inlineChatVisible', false);
export const CTX_INLINE_CHAT_REQUEST_IN_PROGRESS = new RawContextKey<boolean>('inlineChatRequestInProgress', false);
export const CTX_INLINE_CHAT_HAS_PROPOSAL = new RawContextKey<boolean>('inlineChatHasProposal', false);

export interface InlineChatThread {
	readonly sessionId: string;
	readonly threadId: string;
}

export interface InlineChatRequest {
	readonly file: string;
	readonly before: string;
	readonly selection: string;
	readonly after: string;
	readonly prompt: string;
}

export type InlineChatReply = { readonly answer: string; } | { readonly replacement: string; };

export interface IInlineChatSessionService {
	readonly _serviceBrand: undefined;
	request(input: InlineChatRequest, thread: InlineChatThread | undefined, token: CancellationToken, onThread: (thread: InlineChatThread) => void): Promise<InlineChatReply>;
	open(thread: InlineChatThread): Promise<void>;
	askInChat(input: InlineChatRequest): Promise<void>;
}

export const IInlineChatSessionService = createServiceIdentifier<IInlineChatSessionService>('inlineChatSessionService');
