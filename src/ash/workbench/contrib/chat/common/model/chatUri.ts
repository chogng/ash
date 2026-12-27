import { URI } from '../../../../../base/common/uri.js';

/** A Chat resource carries both durable IDs; it never depends on the selected window. */
export namespace LocalChatSessionUri {
	export const scheme = 'ash-chat-session';

	export function forDraft(providerId?: string): URI {
		return URI.from({ scheme, path: '/draft', query: providerId });
	}

	export function forSession(sessionId: string, threadId: string): URI {
		return URI.from({ scheme, path: `/${encodeURIComponent(sessionId)}/${encodeURIComponent(threadId)}` });
	}

	export function parse(resource: URI): { readonly sessionId: string; readonly threadId: string; } | undefined {
		if (resource.scheme !== scheme || resource.authority || resource.query || resource.fragment) return undefined;
		const segments = resource.path.split('/');
		if (segments.length !== 3) return undefined;
		try {
			const sessionId = decodeURIComponent(segments[1]!);
			const threadId = decodeURIComponent(segments[2]!);
			return sessionId.trim() && threadId.trim() ? { sessionId, threadId } : undefined;
		} catch { return undefined; }
	}
}

/** Keep opaque IDs in a prefixed segment so "." and ".." survive URL normalization. */
export namespace ContributedChatSessionUri {
	export function forSession(scheme: string, id: string): URI {
		return URI.from({ scheme, path: '/session-' + encodeURIComponent(id) });
	}

	export function forDraft(scheme: string, draftId: string): URI {
		return URI.from({ scheme, path: '/draft-' + draftId });
	}

	export function sessionId(resource: URI): string | undefined {
		return resource.path.startsWith('/session-') ? decodeURIComponent(resource.path.slice('/session-'.length)) : undefined;
	}
}
