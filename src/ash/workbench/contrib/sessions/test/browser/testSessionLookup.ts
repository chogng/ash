import type { URI } from '../../../../../base/common/uri.js';
import type { ISession } from '../../../../services/sessions/common/session.js';
import { LocalChatSessionUri } from '../../../chat/common/model/chatUri.js';

/** Supply catalog lookups for fixtures whose sessions are in-memory models. */
export const testSessionLookup = {
	getSession(this: { readonly sessions: readonly ISession[]; }, id: URI | string) {
		return this.sessions.find(session => typeof id === 'string' ? session.sessionId === id : session.resource.toString() === id.toString());
	},
	getSessionForChatResource(this: { getSession(id: string): ISession | undefined; }, resource: URI) {
		const target = LocalChatSessionUri.parse(resource);
		const session = target && this.getSession(target.sessionId);
		const chat = target && session?.getChat(target.threadId);
		if (session && chat && chat.resource.toString() === resource.toString()) return { session, chat };
		return undefined;
	},
};
