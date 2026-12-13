import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { IPluginManagementApi } from '../common/pluginManagementApi.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';

export function createDisconnectedPluginManagementApi(unavailable: UnavailableOperation): IPluginManagementApi {
	return {
		list: () => unavailable('plugins.list'),
		installLocal: () => unavailable('plugins.installLocal'),
		installArchive: () => unavailable('plugins.installArchive'),
		exportArchive: () => unavailable('plugins.exportArchive'),
		enable: () => unavailable('plugins.enable'),
		disable: () => unavailable('plugins.disable'),
		grant: () => unavailable('plugins.grant'),
		revokeGrant: () => unavailable('plugins.revokeGrant'),
		uninstall: () => unavailable('plugins.uninstall'),
	};
}

export function createAppServerPluginManagementApi(connection: AppServerProtocolClient): IPluginManagementApi {
	// Reading a large archive and preparing managed runtimes can exceed a normal
	// RPC deadline. A slow file operation should not disconnect the whole window.
	const archiveOptions = { timeoutMs: 180_000, timeoutBehavior: 'rejectRequest' } as const;
	return {
		list: () => appServerRequest(connection, 'plugin/list', {}),
		installLocal: params => appServerRequest(connection, 'plugin/installLocal', params),
		installArchive: params => connection.request(APP_SERVER_METHODS['plugin/installArchive'], params, archiveOptions),
		exportArchive: params => connection.request(APP_SERVER_METHODS['plugin/exportArchive'], params, archiveOptions),
		enable: params => appServerRequest(connection, 'plugin/enable', params),
		disable: params => appServerRequest(connection, 'plugin/disable', params),
		grant: params => appServerRequest(connection, 'plugin/grant', params),
		revokeGrant: params => appServerRequest(connection, 'plugin/revokeGrant', params),
		uninstall: params => appServerRequest(connection, 'plugin/uninstall', params),
	};
}
