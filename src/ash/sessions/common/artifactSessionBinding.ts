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
		.flatMap(key => readBinding(storage, key) ?? []);
}

export function getArtifactSessionBinding(storage: IStorageService, sessionId: string, threadId: string): ArtifactSessionBinding | undefined {
	const binding = readBinding(storage, artifactSessionBindingKeyPrefix + threadId);
	return binding?.sessionId === sessionId ? binding : undefined;
}

function readBinding(storage: IStorageService, key: string): ArtifactSessionBinding | undefined {
	const serialized = storage.get(key, StorageScope.WORKSPACE);
	if (!serialized) return undefined;
	try {
		const binding: unknown = JSON.parse(serialized);
		if (!isRecord(binding) || !isChatCreationKind(binding.kind) || typeof binding.resource !== 'string'
			|| typeof binding.sessionId !== 'string' || !binding.sessionId || typeof binding.threadId !== 'string' || !binding.threadId
			|| key !== artifactSessionBindingKeyPrefix + binding.threadId) return undefined;
		const resource = URI.parse(binding.resource);
		return {
			resource, kind: binding.kind, sessionId: binding.sessionId, threadId: binding.threadId,
			...(resource.scheme === EXTERNAL_DOCUMENT_SCHEME && isDocumentToolList(binding.documentTools) && { documentTools: binding.documentTools }),
		};
	} catch { return undefined; }
}

export async function saveArtifactSessionBinding(storage: IStorageService, binding: ArtifactSessionBinding): Promise<void> {
	storage.store(artifactSessionBindingKeyPrefix + binding.threadId, JSON.stringify({
		...binding, resource: binding.resource.toString(),
	}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	await storage.flush();
}
