import { isRecord } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';

export const chatShareMaxBytes = 1024 * 1024;
export const chatShareMaxMessages = 2_000;
export const chatShareMediaType = 'application/vnd.ash.chat+json';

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
		snapshot: translations?.['sessions.chat.sharePageTitle'] ?? localize('sessions.chat.sharePageTitle', 'Read-only chat shared from Ash'),
		user: translations?.['sessions.chat.shareSpeakerUser'] ?? localize('sessions.chat.shareSpeakerUser', 'User'),
		assistant: translations?.['sessions.chat.shareSpeakerAssistant'] ?? localize('sessions.chat.shareSpeakerAssistant', 'Assistant'),
		unavailable: translations?.['sessions.chat.sharePageUnavailable'] ?? localize('sessions.chat.sharePageUnavailable', 'This Ash chat share is unavailable.'),
	};
}
