import { extUri } from '../../base/common/resources.js';
import { URI } from '../../base/common/uri.js';
import { isRecord } from '../../base/common/types.js';
import { StorageScope, StorageTarget, type IStorageService } from '../../platform/storage/common/storage.js';
import { isChatCreationKind, type ChatCreationKind } from '../../workbench/services/sessions/common/session.js';

export const artifactSessionBindingKeyPrefix = 'sessions.artifacts.sessionBindings.';
export const EXTERNAL_DOCUMENT_SCHEME = 'ash-external-document';

export interface ArtifactSessionBinding {
	readonly resource: URI;
	readonly kind: ChatCreationKind;
	readonly sessionId: string;
	readonly threadId: string;
	readonly documentTools?: readonly string[];
}

export function isDocumentToolList(value: unknown): value is string[] {
	return Array.isArray(value) && value.length > 0 && value.length <= 128
		&& value.every(name => typeof name === 'string' && /^mcp_[a-zA-Z0-9_-]{1,60}$/u.test(name))
		&& new Set(value).size === value.length;
}

/** Workspace-local associations. The editor owners retain all content and history. */
export function readArtifactSessionBindings(storage: IStorageService): readonly ArtifactSessionBinding[] {
	return storage.keys(StorageScope.WORKSPACE, StorageTarget.MACHINE)
		.filter(key => key.startsWith(artifactSessionBindingKeyPrefix))
		.flatMap(key => readThreadBindings(storage, key));
}

function bindingKey(sessionId: string, threadId: string): string {
	return artifactSessionBindingKeyPrefix + JSON.stringify([sessionId, threadId]);
}

function selectionKey(sessionId: string, threadId: string): string {
	return 'sessions.artifacts.activeResource.' + JSON.stringify([sessionId, threadId]);
}

export function getThreadArtifactBindings(storage: IStorageService, sessionId: string, threadId: string): readonly ArtifactSessionBinding[] {
	return readThreadBindings(storage, bindingKey(sessionId, threadId));
}

export function getActiveArtifactBinding(storage: IStorageService, sessionId: string, threadId: string): ArtifactSessionBinding | undefined {
	const bindings = getThreadArtifactBindings(storage, sessionId, threadId);
	const selected = storage.get(selectionKey(sessionId, threadId), StorageScope.WORKSPACE);
	return bindings.find(binding => binding.resource.toString() === selected) ?? bindings.at(-1);
}

export function selectArtifactBinding(storage: IStorageService, binding: ArtifactSessionBinding): void {
	storage.store(selectionKey(binding.sessionId, binding.threadId), binding.resource.toString(), StorageScope.WORKSPACE, StorageTarget.MACHINE);
}

function readThreadBindings(storage: IStorageService, key: string): ArtifactSessionBinding[] {
	const serialized = storage.get(key, StorageScope.WORKSPACE);
	if (!serialized) return [];
	try {
		const value: unknown = JSON.parse(serialized);
		return Array.isArray(value) ? value.flatMap(item => parseBinding(item, key) ?? []) : [];
	} catch { return []; }
}

function parseBinding(binding: unknown, key: string): ArtifactSessionBinding | undefined {
	try {
		if (!isRecord(binding) || !isChatCreationKind(binding.kind) || typeof binding.resource !== 'string'
			|| typeof binding.sessionId !== 'string' || !binding.sessionId || typeof binding.threadId !== 'string' || !binding.threadId
			|| key !== bindingKey(binding.sessionId, binding.threadId)) return undefined;
		const resource = URI.parse(binding.resource);
		return {
			resource, kind: binding.kind, sessionId: binding.sessionId, threadId: binding.threadId,
			...(resource.scheme === EXTERNAL_DOCUMENT_SCHEME && isDocumentToolList(binding.documentTools) && { documentTools: binding.documentTools }),
		};
	} catch { return undefined; }
}

export async function saveArtifactSessionBinding(storage: IStorageService, binding: ArtifactSessionBinding): Promise<void> {
	const key = bindingKey(binding.sessionId, binding.threadId);
	const bindings = readThreadBindings(storage, key).filter(item => !extUri.isEqual(item.resource, binding.resource));
	bindings.push(binding);
	storage.store(key, JSON.stringify(bindings.map(item => ({
		...item, resource: item.resource.toString(),
	}))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	selectArtifactBinding(storage, binding);
	await storage.flush();
}
