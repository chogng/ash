import type { JsonValue } from '../../../../../base/common/jsonValue.js';
import { localize } from '../../../../../nls.js';
import type { ChatSessionCatalog, ChatSessionMessage } from '../../common/chatSessionsService.js';

export function invalid(): TypeError {
	return new TypeError(localize('chat.sessions.invalidData', 'The extension returned invalid chat session data.'));
}

export function record(value: JsonValue): Record<string, JsonValue> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
	return value as Record<string, JsonValue>;
}

export function text(value: JsonValue | undefined, max = 512, whitespace = false): string {
	if (typeof value !== 'string' || !value.length || !whitespace && !value.trim() || value.length > max || value.includes('\0')) throw invalid();
	return value;
}

function items<T>(value: JsonValue | undefined, max: number, parse: (item: Record<string, JsonValue>, id: string) => T): T[] {
	if (!Array.isArray(value) || value.length > max) throw invalid();
	const ids = new Set<string>();
	return value.map(entry => {
		const item = record(entry);
		const id = text(item.id);
		if (ids.has(id)) throw invalid();
		ids.add(id);
		return parse(item, id);
	});
}

export interface ChatSessionData extends Pick<ChatSessionCatalog, 'projects' | 'models' | 'sync'> {
	readonly sessions: readonly {
		readonly id: string;
		readonly title: string;
		readonly projectId?: string;
		readonly updatedAt?: number;
	}[];
}

export function catalog(value: JsonValue): ChatSessionData {
	const data = record(value);
	const named = (item: Record<string, JsonValue>, id: string) => ({ id, title: text(item.title, 4096) });
	const projects = items(data.projects === undefined ? [] : data.projects, 1024, named);
	const models = items(data.models === undefined ? [] : data.models, 256, named);
	const projectIds = new Set(projects.map(project => project.id));
	const sessions = items(data.sessions, 4096, (item, id) => {
		const projectId = item.projectId === undefined ? undefined : text(item.projectId);
		if (projectId && !projectIds.has(projectId)) throw invalid();
		const updatedAt = item.updatedAt;
		if (updatedAt !== undefined && (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0 || updatedAt > 8640000000000000)) throw invalid();
		return { ...named(item, id), projectId, updatedAt };
	});
	return { sessions, projects, models };
}

export function messages(value: JsonValue): ChatSessionMessage[] {
	return items(value, 4096, (item, id) => {
		if (item.role !== 'user' && item.role !== 'assistant') throw invalid();
		return { id, role: item.role, text: text(item.text, 1048576, true) };
	});
}

export function parseChatSessionReply(value: JsonValue, expectedId: string | undefined) {
	const reply = record(value);
	const sessionId = text(reply.sessionId);
	if (expectedId && expectedId !== sessionId) throw invalid();
	return { sessionId, text: text(reply.text, 1048576, true) };
}
