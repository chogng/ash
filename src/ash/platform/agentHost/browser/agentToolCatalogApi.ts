import type { AppServerProtocolClient } from './appServerProtocolClient.js';
import { appServerRequest } from './appServerRequest.js';
import type { IAgentToolCatalogApi } from '../common/agentToolCatalogApi.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import { Event } from '../../../base/common/event.js';

export function createAppServerAgentToolCatalogApi(connection: AppServerProtocolClient): IAgentToolCatalogApi {
	return {
		_serviceBrand: undefined,
		isAvailable: true,
		onDidChangeTools: (listener, thisArgs, disposables) => {
			const subscription = connection.onNotification(event => {
				if (event.method === 'agent/tools/changed') listener.call(thisArgs, event.params.sessionId);
			});
			if (Array.isArray(disposables)) disposables.push(subscription);
			else disposables?.add(subscription);
			return subscription;
		},
		read: async (sessionId, target) => {
			const { tools, toolSets, sourceGroups, profiles } = await appServerRequest(connection, 'agent/tools/read', {
				...(sessionId && { sessionId }),
				...(target && { turn: { threadId: target.threadId, artifact: target.artifact } }),
			});
			return { tools: tools.map(tool => ({ ...tool, category: tool.category ?? undefined })), toolSets, sourceGroups, profiles };
		},
	};
}

export function createDisconnectedAgentToolCatalogApi(unavailable: UnavailableOperation): IAgentToolCatalogApi {
	return { _serviceBrand: undefined, isAvailable: false, onDidChangeTools: Event.None, read: () => unavailable('agentToolCatalog.read') };
}
