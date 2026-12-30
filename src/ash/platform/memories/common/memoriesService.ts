import type { Event } from '../../../base/common/event.js';
import { decodeBase64 } from '../../../base/common/buffer.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type MemoryNamespace = 'chat' | 'code';

export type MemoryScope = { readonly type: 'profile'; } | { readonly type: 'project'; readonly projectId: string; } | { readonly type: 'chatProject'; readonly projectId: string; } | { readonly type: 'team'; readonly teamId: string; } | { readonly type: 'dir'; readonly dirId: string; };
export interface MemoryPolicy {
	readonly scope: MemoryScope;
	readonly revision: number;
	readonly reading: boolean;
	readonly saving: boolean;
}
export interface MemoryScopeEntry { readonly label: string; readonly policy: MemoryPolicy; }
export interface MemoryConversationSource {
	readonly sessionId: string;
	readonly threadId: string;
	readonly turnId: string;
}
export interface MemoryTurnSource extends MemoryConversationSource {
	readonly itemId: string;
}
export interface MemorySummary {
	readonly id: string;
	readonly scope: MemoryScope;
	readonly revision: number;
	readonly title: string;
	readonly source: 'user' | 'model';
	readonly origin?: MemoryConversationSource;
}
export interface Memory extends MemorySummary { readonly body: string; }
export interface MemoryPage { readonly memories: readonly MemorySummary[]; readonly cursor: string | undefined; }
export interface MemoryReference {
	readonly title: string;
	readonly body: string;
	readonly revision: number;
	readonly origin?: MemoryConversationSource;
}

export function parseMemoryReference(reference: string, namespace: MemoryNamespace): object | undefined {
	if (!reference.startsWith('memory:') || reference.length > 4096) { return undefined; }
	try {
		const bytes = decodeBase64(reference.slice('memory:'.length)).buffer;
		const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
		if (!value || typeof value !== 'object' || !('namespace' in value)) return undefined;
		if (value.namespace === namespace) return value;
		// A shared project may cite records from either mode. The server verifies the
		// full citation and access before returning any content.
		if (!('scope' in value) || !value.scope || typeof value.scope !== 'object' || !('type' in value.scope)) return undefined;
		return (value.namespace === 'chat' && value.scope.type === 'chatProject')
			|| (value.namespace === 'code' && value.scope.type === 'project') ? value : undefined;
	} catch {
		return undefined;
	}
}

export interface IMemoriesService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readModelMemoryEnabled(): Promise<Readonly<Record<MemoryNamespace, boolean>>>;
	setModelMemoryEnabled(namespace: MemoryNamespace, enabled: boolean): Promise<void>;
	scopes(threadId?: string): Promise<readonly MemoryScopeEntry[]>;
	list(scope: MemoryScope, query?: string, cursor?: string): Promise<MemoryPage>;
	read(memory: MemorySummary): Promise<Memory>;
	add(scope: MemoryScope, title: string, body: string, commandId: string, origin?: MemoryTurnSource): Promise<Memory>;
	update(memory: MemorySummary, title: string, body: string, commandId: string): Promise<Memory>;
	delete(memory: MemorySummary, commandId: string): Promise<void>;
	setPolicy(policy: MemoryPolicy, reading: boolean, saving: boolean): Promise<MemoryPolicy>;
	readReference(reference: string, namespace: MemoryNamespace): Promise<MemoryReference>;
}
export const IMemoriesService = createServiceIdentifier<IMemoriesService>('memoriesService');
