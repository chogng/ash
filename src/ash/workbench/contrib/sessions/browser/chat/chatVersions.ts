import type { IReader } from '../../../../../base/common/observable.js';
import { isInlineFollowUp, type IChat, type ISession } from '../../../../services/sessions/common/session.js';

export interface ChatVersions {
	readonly source: IChat;
	readonly versions: readonly IChat[];
}

/** A rewind belongs to its source conversation. A fork starts its own version history. */
export function chatVersionGroups(session: ISession, reader?: IReader): ChatVersions[] {
	const chats = session.chats.read(reader);
	if (chats.length === 1) {
		const [source] = chats;
		return source.isArchived.read(reader) === false && !isInlineFollowUp(source.origin.read(reader)) ? [{ source, versions: chats }] : [];
	}
	const byId = new Map(chats.map(chat => [chat.threadId, chat]));
	const sources = new Map<IChat, IChat>();
	const groups = new Map<IChat, IChat[]>();
	for (const chat of chats) {
		if (chat.isArchived.read(reader) !== false || isInlineFollowUp(chat.origin.read(reader))) continue;
		// Follow archived ancestors too. An archived revision must not split a live history.
		let source = chat;
		const path = new Set<IChat>();
		while (!sources.has(source) && !path.has(source)) {
			path.add(source);
			const origin = source.origin.read(reader);
			const parent = origin.type === 'rewind' ? byId.get(origin.parentThreadId) : undefined;
			if (!parent) break;
			source = parent;
		}
		source = sources.get(source) ?? source;
		for (const ancestor of path) sources.set(ancestor, source);
		const versions = groups.get(source);
		if (versions) versions.push(chat);
		else groups.set(source, [chat]);
	}
	return Array.from(groups, ([source, versions]) => {
		versions.sort((a, b) => {
			if (a === b) return 0;
			if (a === source || b === source) return a === source ? -1 : 1;
			return (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0);
		});
		return { source, versions };
	});
}

export function chatVersionStorageKey(sessionId: string, source: IChat): string {
	return 'sessions.chat.version.' + JSON.stringify([sessionId, source.threadId]);
}
