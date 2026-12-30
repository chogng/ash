import type { AgentCapabilitiesReadResult, AgentToolCapabilityDto } from '../../../../../../../../.build/protocol/typescript/index.js';
import { createDisconnectedAppServerApi } from '../../../../../../platform/agentHost/browser/appServerApi.js';
import { unavailableOperation } from '../../../../../../platform/agentHost/browser/disconnectedAppServer.js';
import { LanguageModelToolsService } from '../../../browser/tools/languageModelToolsService.js';
import { Event } from '../../../../../../base/common/event.js';

/** Test wire data keeps UI fixtures readable while exercising the production catalog adapter. */
export interface ToolCatalogFixture {
	readonly tools: readonly (Omit<AgentToolCapabilityDto, 'sourceChain'> & { readonly sourceDetails: readonly string[]; })[];
	readonly sourceGroups: AgentCapabilitiesReadResult['sourceGroups'];
	readonly toolSets?: AgentCapabilitiesReadResult['toolSets'];
}

/** The caller or a singleton registration owns the returned service. */
export function createTestLanguageModelToolsService(api: { readonly isAvailable: boolean; readonly onDidChangeTools?: Event<void>; read(sessionId?: string): Promise<ToolCatalogFixture>; } = {
	isAvailable: false, read: async () => ({ tools: [], sourceGroups: [] }),
}): LanguageModelToolsService {
	return new LanguageModelToolsService({
		_serviceBrand: undefined,
		isAvailable: api.isAvailable,
		onDidChangeTools: api.onDidChangeTools ?? Event.None,
		read: async sessionId => {
			const catalog = await api.read(sessionId);
			return {
				tools: catalog.tools.map(({ sourceDetails, ...tool }) => ({ ...tool, category: tool.category ?? undefined, sourceChain: sourceDetails.map(id => ({ type: 'system' as const, id })) })),
				sourceGroups: catalog.sourceGroups,
				toolSets: catalog.toolSets ?? [],
				profiles: [],
			};
		},
	}, createDisconnectedAppServerApi(unavailableOperation));
}
