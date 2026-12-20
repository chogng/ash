import { chatDebugTitle } from '../../common/chatDebug.js';
import { URI } from '../../../../../base/common/uri.js';
import { isRecord } from '../../../../../base/common/types.js';
import { EditorInputSerializers } from '../../../../services/editor/common/editorInputSerializer.js';
import type { IResourceEditorInput } from '../../../../common/editor.js';
import { localize } from '../../../../../nls.js';

export type ChatDebugView = 'overview' | 'logs' | 'flowchart' | 'cache' | 'wirelog';

export interface ChatDebugLocation {
	readonly sessionId: string;
	readonly viewHint?: ChatDebugView;
	readonly filter?: string;
	readonly threadId?: string;
	readonly turnId?: string;
	readonly eventId?: string;
}

function validateLocation(value: unknown): ChatDebugLocation {
	if (!isRecord(value) || typeof value.sessionId !== 'string' || !value.sessionId.trim() || value.sessionId === 'import') { return invalidLocation(); }
	for (const key of ['sessionId', 'threadId', 'turnId', 'eventId']) {
		const field = value[key];
		if (field !== undefined && (typeof field !== 'string' || !field.trim() || /[\u0000-\u001f\u007f]/.test(field))) { return invalidLocation(); }
	}
	if (value.viewHint !== undefined && (typeof value.viewHint !== 'string' || !['overview', 'logs', 'flowchart', 'cache', 'wirelog'].includes(value.viewHint))) { return invalidLocation(); }
	if (value.filter !== undefined && (typeof value.filter !== 'string' || value.filter.length > 4096 || /[\u0000-\u001f\u007f]/.test(value.filter))) { return invalidLocation(); }
	if ((value.turnId !== undefined || value.eventId !== undefined) && value.threadId === undefined) { return invalidLocation(); }
	return value as unknown as ChatDebugLocation;
}

function invalidLocation(): never {
	throw new Error(localize('chatDebug.invalidLocation', 'Invalid Agent Debug Logs location. A Turn or event requires its Thread ID.'));
}

export type ChatDebugSessionTarget = string | ChatDebugLocation | URI | { readonly sessionResource: URI; };

/** Both windows accept a catalog resource or an explicit saved location. */
export function createChatDebugSessionResource(target?: ChatDebugSessionTarget, filter?: string): URI {
	const resource = target && typeof target === 'object' && 'sessionResource' in target ? target.sessionResource : target;
	const location = URI.isUri(resource) ? readChatDebugLocation(resource) : typeof resource === 'string' ? { sessionId: resource } : resource;
	return createChatDebugResource(location && filter !== undefined ? { ...location, filter, viewHint: 'logs' } : location);
}

/** Live editor links distinguish individual sessions, turns, filters and events. */
export function createChatDebugResource(target?: string | ChatDebugLocation): URI {
	if (target === undefined) { return URI.from({ scheme: 'ash-agent-trace', path: '/import' }); }
	const location = validateLocation(typeof target === 'string' ? { sessionId: target } : target);
	const query: string[] = [];
	for (const key of ['threadId', 'turnId', 'eventId', 'viewHint', 'filter'] as const) {
		if (location[key] !== undefined) { query.push(`${key}=${encodeURIComponent(location[key])}`); }
	}
	return URI.from({ scheme: 'ash-agent-trace', path: `/${location.sessionId}`, query: query.join('&') });
}

export function readChatDebugLocation(resource: URI): ChatDebugLocation | undefined {
	if (resource.scheme !== 'ash-agent-trace' || resource.authority || resource.fragment || !resource.path.startsWith('/')) { return invalidLocation(); }
	if (resource.path === '/import' && !resource.query) { return undefined; }
	const fields: Record<string, string> = { sessionId: resource.path.slice(1) };
	for (const field of resource.query ? resource.query.split('&') : []) {
		const pair = field.split('=');
		if (pair.length !== 2) { return invalidLocation(); }
		let key: string;
		let value: string;
		try { key = decodeURIComponent(pair[0]); value = decodeURIComponent(pair[1]); }
		catch { return invalidLocation(); }
		if (!['threadId', 'turnId', 'eventId', 'viewHint', 'filter'].includes(key) || Object.hasOwn(fields, key)) { return invalidLocation(); }
		fields[key] = value;
	}
	return validateLocation(fields);
}

export const chatDebugEditorId = 'workbench.editor.chatDebug';

export function createChatDebugInput(resource: URI): IResourceEditorInput {
	readChatDebugLocation(resource);
	return { resource, label: chatDebugTitle.value, readOnly: true, showBreadcrumbs: false };
}

// Restore the viewer without persisting the last inspected conversation or imported content.
EditorInputSerializers.registerStatic({
	typeId: chatDebugEditorId,
	canSerialize: input => input.resource.scheme === 'ash-agent-trace',
	serialize: () => '',
	deserialize: () => createChatDebugInput(createChatDebugResource()),
});
