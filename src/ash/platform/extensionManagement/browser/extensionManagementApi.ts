import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest, voidResult } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { IExtensionManagementApi } from '../common/extensionManagementApi.js';
import { localize } from '../../../nls.js';
import { APP_SERVER_METHODS } from '../../../../../.build/protocol/typescript/index.js';

// Installing a managed plugin may also download and verify its interpreters and
// dependencies. Match the agent runtime update budget.
const packageTransfer = { timeoutMs: 660_000 };
// GlobalSharedRead snapshots queue behind an exclusive install or update. A slow
// registry must not reconnect the editor or invalidate its open PDF documents.
const installedSnapshot = { ...packageTransfer, timeoutBehavior: 'rejectRequest' } as const;

export function createDisconnectedExtensionsApi(unavailable: UnavailableOperation): IExtensionManagementApi {
	return { updates: () => unavailable('extensions.updates'), setUpdatePolicy: () => unavailable('extensions.setUpdatePolicy'), checkForUpdates: () => unavailable('extensions.checkForUpdates'), recommendationEnvironment: () => unavailable('extensionManagement.recommendationEnvironment'), searchPage: () => unavailable('extensionManagement.searchPage'), builtInProviders: () => unavailable('extensions.builtInProviders'), toolDetails: () => unavailable('extensions.toolDetails'), setToolPermission: () => unavailable('extensions.setToolPermission'), setBuiltInProviderEnablement: () => unavailable('extensions.setBuiltInProviderEnablement'), sources: () => unavailable('extensions.sources'), addSource: () => unavailable('extensions.addSource'), setSourceEnabled: () => unavailable('extensions.setSourceEnabled'), lookup: () => unavailable('extensionManagement.lookup'), search: () => unavailable('extensionManagement.search'), icon: () => unavailable('extensionManagement.icon'), get: () => unavailable('extensionManagement.get'), download: () => unavailable('extensionManagement.download'), install: () => unavailable('extensionManagement.install'), update: () => unavailable('extensionManagement.update'), uninstall: () => unavailable('extensionManagement.uninstall'), listInstalled: () => unavailable('extensionManagement.listInstalled'), editorExtensions: () => unavailable('extensionManagement.editorExtensions'), setEditorExtensionPolicy: () => unavailable('extensionManagement.setEditorExtensionPolicy'), acquireCapability: () => unavailable('extensionManagement.acquireCapability'), releaseCapability: () => unavailable('extensionManagement.releaseCapability'), openResource: () => unavailable('extensionManagement.openResource') };
}

export function createAppServerExtensionManagementApi(connection: AppServerProtocolClient): IExtensionManagementApi {
	const requireUpdates = (): void => {
		if (connection.capabilities?.contracts.extensionUpdates?.version !== 1) {
			throw new Error(localize({ bundle: 'ash.extensions', key: 'updatesUnsupported' }, 'This App Server does not support extension update settings. Update the App Server.'));
		}
	};
	return {
		updates: async () => { requireUpdates(); return appServerRequest(connection, 'extensions/updates/read', {}); },
		setUpdatePolicy: async params => { requireUpdates(); return appServerRequest(connection, 'extensions/updates/setPolicy', params); },
		checkForUpdates: async () => { requireUpdates(); return appServerRequest(connection, 'extensions/updates/check', {}); },
		recommendationEnvironment: () => connection.capabilities?.contracts.extensionRecommendations?.version === 1
			? appServerRequest(connection, 'extensions/recommendations/environment', {})
			: Promise.resolve({ platform: 'other', executables: [] }),
		searchPage: params => {
			if (connection.capabilities?.contracts.extensionsPaging?.version !== 1) {
				return Promise.reject(new Error(localize({ bundle: 'ash.extensions', key: 'marketplacePagingUnsupported' }, 'This App Server does not support paged extension catalogs. Update the App Server.')));
			}
			return connection.request(APP_SERVER_METHODS['extensions/searchPage'], params, { timeoutBehavior: 'rejectRequest' });
		},
		builtInProviders: () => connection.request(APP_SERVER_METHODS['extensions/builtInProviders'], {}, installedSnapshot),
		toolDetails: params => connection.request(APP_SERVER_METHODS['extensions/toolDetails'], params, installedSnapshot),
		setToolPermission: params => appServerRequest(connection, 'extensions/setToolPermission', params),
		setBuiltInProviderEnablement: params => appServerRequest(connection, 'extensions/setBuiltInProviderEnablement', params),
		sources: () => appServerRequest(connection, 'extensions/sources/list', {}),
		addSource: params => appServerRequest(connection, 'extensions/sources/add', params),
		setSourceEnabled: params => appServerRequest(connection, 'extensions/sources/setEnabled', params),
		lookup: async params => {
			if (connection.capabilities?.contracts.extensionsLookup?.version !== 1) {
				return { packages: [], unavailableSources: [] };
			}
			return connection.request(APP_SERVER_METHODS['extensions/lookup'], params, { timeoutBehavior: 'rejectRequest' });
		},
		search: async params => {
			if ((params.capabilityKind || params.languageId) && connection.capabilities?.contracts.extensionsSearch?.version !== 1) {
				throw new Error('This App Server does not support Extensions capability and language filters. Update the App Server to search with these filters.');
			}
			return connection.request(APP_SERVER_METHODS['extensions/search'], params, { timeoutBehavior: 'rejectRequest' });
		},
		// Optional catalog reads can wait on external sources. Report their deadline
		// without reconnecting the editor and replaying every open document.
		icon: params => connection.request(APP_SERVER_METHODS['extensions/icon'], params, { timeoutBehavior: 'rejectRequest' }),
		get: params => connection.request(APP_SERVER_METHODS['extensions/get'], params, { timeoutBehavior: 'rejectRequest' }),
		download: params => connection.request(APP_SERVER_METHODS['extensions/download'], params, packageTransfer),
		install: params => connection.request(APP_SERVER_METHODS['extensions/install'], params, packageTransfer),
		update: params => connection.request(APP_SERVER_METHODS['extensions/update'], params, packageTransfer),
		uninstall: params => voidResult(appServerRequest(connection, 'extensions/uninstall', params)),
		listInstalled: () => connection.request(APP_SERVER_METHODS['extensions/listInstalled'], {}, installedSnapshot),
		editorExtensions: () => connection.request(APP_SERVER_METHODS['extensions/editorExtensions'], {}, installedSnapshot),
		setEditorExtensionPolicy: params => appServerRequest(connection, 'extensions/setEditorExtensionPolicy', params),
		acquireCapability: params => appServerRequest(connection, 'extensions/acquireCapability', params),
		releaseCapability: params => voidResult(appServerRequest(connection, 'extensions/releaseCapability', params)),
		openResource: params => appServerRequest(connection, 'extensions/openResource', params),
	};
}
