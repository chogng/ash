import { isRecord } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';

export const artifactSessionBindingKeyPrefix = 'sessions.artifacts.sessionBindings.';

export function artifactBindingKey(sessionId: string, threadId: string): string {
	return artifactSessionBindingKeyPrefix + JSON.stringify([sessionId, threadId]);
}

export interface SavedArtifactBinding<T extends string> {
	readonly resource: URI;
	readonly kind: T;
	readonly sessionId: string;
	readonly threadId: string;
	readonly creation?: { readonly id: string; readonly title: string; readonly turnId: string; };
	readonly bindingId?: string;
}

export function parseArtifactBindings<T extends string>(serialized: string | undefined, key: string, isKind: (value: unknown) => value is T): SavedArtifactBinding<T>[] {
	if (!serialized) return [];
	try {
		const value: unknown = JSON.parse(serialized);
		return Array.isArray(value) ? value.flatMap(item => parseBinding(item, key, isKind) ?? []) : [];
	} catch { return []; }
}

export function parseBinding<T extends string>(binding: unknown, key: string, isKind: (value: unknown) => value is T): SavedArtifactBinding<T> | undefined {
	try {
		if (!isRecord(binding) || !isKind(binding.kind) || typeof binding.resource !== 'string'
			|| typeof binding.sessionId !== 'string' || !binding.sessionId || typeof binding.threadId !== 'string' || !binding.threadId
			|| key !== artifactBindingKey(binding.sessionId, binding.threadId)) return undefined;
		const resource = URI.parse(binding.resource);
		const creation = binding.creation;
		return {
			...(isRecord(creation) && typeof creation.id === 'string' && typeof creation.title === 'string' && typeof creation.turnId === 'string'
				&& { creation: { id: creation.id, title: creation.title, turnId: creation.turnId } }),
			resource, kind: binding.kind, sessionId: binding.sessionId, threadId: binding.threadId,
			...(typeof binding.bindingId === 'string' && /^[a-zA-Z0-9-]{1,128}$/u.test(binding.bindingId) && { bindingId: binding.bindingId }),
		};
	} catch { return undefined; }
}
