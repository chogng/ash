import { isRecord } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';

export const chatShareId = /^[1-9]\d{12}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export const chatShareMaxBytes = 1024 * 1024;
export const chatShareMaxMessages = 2_000;
export const chatShareCreationWindowMs = 86_400_000;
export const chatShareDurationHeader = 'X-Ash-Share-Duration';
export const chatShareModeHeader = 'X-Ash-Share-Mode';
export const chatShareReaderHeader = 'X-Ash-Share-Reader';
export const chatShareToken = /^[a-f0-9]{64}$/u;
export const defaultChatShareDuration = '30d';
export const chatShareDurationMs = {
	'24h': 86_400_000,
	'7d': 7 * 86_400_000,
	'30d': 30 * 86_400_000,
	permanent: null,
} as const;

export type ChatShareDuration = keyof typeof chatShareDurationMs;

export interface ChatShareLifetime {
	readonly duration: ChatShareDuration;
	readonly expiresAt: number | null;
}

export function isChatShareDuration(value: unknown): value is ChatShareDuration {
	return typeof value === 'string' && Object.hasOwn(chatShareDurationMs, value);
}

export function parseChatShareOrigin(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 320) return undefined;
	try {
		const url = new URL(value);
		if (!url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
			&& (url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1')) return url.origin;
	} catch { /* An invalid URL is not a share origin. */ }
	return undefined;
}

interface PrivateChatShareLink {
	readonly origin: string;
	readonly id: string;
	readonly reader: string;
}

export function isPrivateChatShareLink(uri: URI): boolean {
	return uri.scheme === 'ash' && uri.authority === 'share';
}

export function buildPrivateChatShareLink({ origin, id, reader }: PrivateChatShareLink): URI {
	return URI.from({ scheme: 'ash', authority: 'share', path: `/${id}`, query: new URLSearchParams({ origin }).toString(), fragment: reader });
}

export function parsePrivateChatShareLink(uri: URI): PrivateChatShareLink | undefined {
	if (!isPrivateChatShareLink(uri) || uri.query.length > 512 || !chatShareToken.test(uri.fragment)) return undefined;
	const id = uri.path.slice(1);
	const query = new URLSearchParams(uri.query);
	const origin = query.get('origin');
	if (!chatShareId.test(id) || [...query.keys()].length !== 1 || origin === null || parseChatShareOrigin(origin) !== origin) return undefined;
	return { origin, id, reader: uri.fragment };
}

export interface ChatShareMessage {
	readonly role: 'user' | 'assistant';
	readonly text: string;
}

/** The public snapshot carries dialogue only. Transport and management coordinates live outside it. */
export interface ChatShareSnapshot {
	readonly version: 1;
	readonly title: string;
	readonly messages: readonly ChatShareMessage[];
}

function parseChatShare(value: unknown): ChatShareSnapshot | undefined {
	if (!isRecord(value) || Object.keys(value).length !== 3 || value.version !== 1
		|| typeof value.title !== 'string' || !value.title.trim() || value.title.length > 256
		|| !Array.isArray(value.messages) || !value.messages.length || value.messages.length > chatShareMaxMessages) return undefined;
	const messages: ChatShareMessage[] = [];
	for (const message of value.messages) {
		if (!isRecord(message) || Object.keys(message).length !== 2 || (message.role !== 'user' && message.role !== 'assistant')
			|| typeof message.text !== 'string' || !message.text.trim()) return undefined;
		messages.push({ role: message.role, text: message.text });
	}
	return { version: 1, title: value.title, messages };
}

interface SnapshotStream {
	getReader(): {
		read(): Promise<{ done?: boolean; value?: Uint8Array; }>;
		cancel(): Promise<void>;
		releaseLock(): void;
	};
}

/** Bounds streamed payloads before parsing, regardless of the peer's declared length. */
export async function readChatShareSnapshot(stream: SnapshotStream | null): Promise<ChatShareSnapshot> {
	if (!stream) throw new TypeError('Missing chat share snapshot');
	const reader = stream.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let length = 0;
	let body = '';
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (!value) throw new TypeError('Missing chat share snapshot chunk');
			length += value.byteLength;
			if (length > chatShareMaxBytes) throw new RangeError('Chat share snapshot exceeds its size limit');
			body += decoder.decode(value, { stream: true });
		}
		const snapshot = parseChatShare(JSON.parse(body + decoder.decode()));
		if (!snapshot) throw new TypeError('Invalid chat share snapshot');
		return snapshot;
	} catch (error) {
		void reader.cancel().catch(() => { });
		throw error;
	} finally {
		reader.releaseLock();
	}
}

export function chatSharePageLabels(translations?: Readonly<Record<string, string>>) {
	return {
		snapshot: translations?.['sessions.chat.sharePageTitle'] ?? localize('sessions.chat.sharePageTitle', 'Read-only conversation shared from Ash'),
		user: translations?.['sessions.chat.shareSpeakerUser'] ?? localize('sessions.chat.shareSpeakerUser', 'User'),
		assistant: translations?.['sessions.chat.shareSpeakerAssistant'] ?? localize('sessions.chat.shareSpeakerAssistant', 'Assistant'),
		unavailable: translations?.['sessions.chat.sharePageUnavailable'] ?? localize('sessions.chat.sharePageUnavailable', 'This Ash conversation share is unavailable.'),
	};
}
