import type { ArtifactIntent, ChatToolSource } from './agent.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';
import type { Event } from '../../../base/common/event.js';

export type ToolCategory = 'read' | 'edit' | 'search' | 'execute' | 'browser' | 'web' | 'agent' | 'plan' | 'workbench' | 'sessions' | 'projects' | 'automations' | 'app' | 'memory' | 'skills' | 'image';

export interface AgentToolCatalogEntry {
	readonly category?: ToolCategory;
	readonly name: string;
	readonly description: string;
	readonly source: 'environment' | 'dynamic' | 'extension' | 'host' | 'local' | 'mcp';
	readonly sourceChain: readonly ChatToolSource[];
	readonly exposure: 'direct' | 'deferred' | 'modelOnly' | 'hidden';
	readonly authority: 'directoryRead' | 'directoryWrite' | 'processExecution' | 'productService' | 'providerDefined';
}

export interface ToolProductProfile {
	readonly id: string;
	readonly sets: readonly string[];
	readonly status: 'ready' | 'planned';
}

/** Frontend catalog snapshot; registration and policy remain backend-owned. */
export interface AgentToolCatalog {
	readonly tools: readonly AgentToolCatalogEntry[];
	readonly sourceGroups: readonly {
		readonly id: string;
		readonly source: AgentToolCatalogEntry['source'];
		readonly sourceId: string;
		readonly tools: readonly string[];
	}[];
	readonly toolSets: readonly { readonly id: string; readonly tools: readonly string[]; }[];
	readonly profiles: readonly ToolProductProfile[];
}

/** Catalog adapter contract. Tool consumers use ILanguageModelToolsService. */
export interface IAgentToolCatalogApi {
	readonly _serviceBrand: undefined;
	readonly isAvailable: boolean;
	/** A Session ID limits invalidation to that Session; an absent ID invalidates all views. */
	readonly onDidChangeTools: Event<string | void>;
	read(sessionId?: string, target?: { readonly threadId?: string; readonly artifact?: ArtifactIntent; }): Promise<AgentToolCatalog>;
}

export const IAgentToolCatalogApi = createServiceIdentifier<IAgentToolCatalogApi>('agentToolCatalogApi');
