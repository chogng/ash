import { CancellationToken } from '../../../base/common/cancellation.js';
import { URI } from '../../../base/common/uri.js';
import { raceCancellationError, timeout } from '../../../base/common/async.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import type { UnavailableOperation } from '../../agentHost/browser/disconnectedAppServer.js';
import type { IConnectorApi } from '../common/connectorApi.js';
import type { IClipboardService } from '../../clipboard/common/clipboardService.js';
import type { IExternalOpener } from '../../opener/common/opener.js';

export interface BrowserConnectorHostServices {
	readonly externalOpener: IExternalOpener;
	readonly clipboardService: IClipboardService;
	readonly callbackHost?: {
		listen(options?: { readonly path: `/mcp-oauth/${string}/callback`; }): Promise<{ readonly id: string; readonly redirectUri: string; }>;
		wait(id: string): Promise<{ readonly state: string; readonly code: string; readonly issuer?: string; }>;
		close(id: string): Promise<void>;
	};
}

export function createDisconnectedConnectorApi(unavailable: UnavailableOperation): IConnectorApi {
	return {
		list: () => unavailable('connectors.list'),
		requestChatSession: () => unavailable('connectors.requestChatSession'),
		connectApiToken: () => unavailable('connectors.connectApiToken'),
		connectOAuth: () => unavailable('connectors.connectOAuth'),
		setEnabled: () => unavailable('connectors.setEnabled'),
		refreshOAuth: () => unavailable('connectors.refreshOAuth'),
		revokeOAuth: () => unavailable('connectors.revokeOAuth'),
	};
}

export function createAppServerConnectorApi(connection: AppServerProtocolClient, hostServices: BrowserConnectorHostServices): IConnectorApi {
	return {
		list: () => appServerRequest(connection, 'connector/list', {}),
		async requestChatSession(serverId, inputJson, signal) {
			// A new account can be visible before its MCP server. Only poll readiness, never replay a turn.
			for (const delay of [0, 100, 250, 500, 1000, 1500]) {
				if (delay) await raceCancellationError(timeout(delay), signal);
				signal.throwIfAborted();
				const catalog = await raceCancellationError(appServerRequest(connection, 'mcp/server/status', {}), signal);
				const server = catalog.servers.find(item => item.id === serverId);
				if (server?.state.status === 'connected') {
					signal.throwIfAborted();
					const result = await raceCancellationError(appServerRequest(connection, 'mcp/chatProvider', {
						serverId, catalogGeneration: server.catalogGeneration, inputJson,
					}), signal);
					return result.outputJson;
				}
				if (server?.state.status === 'unavailable') break;
			}
			throw new Error('Chat connector service is unavailable');
		},
		connectApiToken: params => appServerRequest(connection, 'connector/connect/apiToken', params),
		connectOAuth: async params => {
			const catalog = await appServerRequest(connection, 'connector/list', {});
			const connector = catalog.connectors.find(candidate => candidate.id === params.connectorId);
			if (connector?.oauthMethods.includes('browser') && hostServices.callbackHost) {
				return connectBrowserOAuth(connection, params, hostServices, hostServices.callbackHost);
			}
			if (connector?.oauthMethods.includes('device')) { return connectDeviceOAuth(connection, params, hostServices); }
			throw new Error('Connector OAuth is unavailable in this host');
		},
		setEnabled: params => appServerRequest(connection, 'connector/enablement/set', params),
		refreshOAuth: async connectorId => { await appServerRequest(connection, 'connector/oauth/refresh', { connectorId }); },
		revokeOAuth: params => appServerRequest(connection, 'connector/oauth/revoke', params),
	};
}

async function connectDeviceOAuth(connection: AppServerProtocolClient, params: Parameters<IConnectorApi['connectOAuth']>[0], hostServices: BrowserConnectorHostServices) {
	const catalog = await appServerRequest(connection, 'connector/list', {});
	const connector = catalog.connectors.find(candidate => candidate.id === params.connectorId);
	if (!connector?.oauthMethods.includes('device')) throw new Error('Connector device OAuth is unavailable in this browser host');
	const started = await appServerRequest(connection, 'connector/connect/oauth/device/start', params);
	let completed = false;
	try {
		await hostServices.externalOpener.openExternal(started.verificationUri, { sourceUri: URI.parse(started.verificationUri) }, CancellationToken.None);
		await hostServices.clipboardService.writeText(started.userCode);
		let waitSeconds = started.pollIntervalSeconds;
		for (; ;) {
			await timeout(Math.min(waitSeconds, 30) * 1_000);
			const result = await appServerRequest(connection, 'connector/connect/oauth/device/poll', { flowId: started.flowId });
			if (result.status === 'connected') {
				completed = true;
				return result.command;
			}
			waitSeconds = result.retryAfterSeconds;
		}
	} finally {
		if (!completed) await appServerRequest(connection, 'connector/connect/oauth/device/cancel', { flowId: started.flowId }).catch(() => undefined);
	}
}

async function connectBrowserOAuth(connection: AppServerProtocolClient, params: Parameters<IConnectorApi['connectOAuth']>[0], host: BrowserConnectorHostServices, callbacks: NonNullable<BrowserConnectorHostServices['callbackHost']>) {
	const callback = await callbacks.listen();
	let flowId: string | undefined;
	let completed = false;
	try {
		const started = await appServerRequest(connection, 'connector/connect/oauth/start', { ...params, redirectUri: callback.redirectUri });
		flowId = started.flowId;
		await host.externalOpener.openExternal(started.authorizationUrl, { sourceUri: URI.parse(started.authorizationUrl) }, CancellationToken.None);
		const values = await callbacks.wait(callback.id);
		const result = await appServerRequest(connection, 'connector/connect/oauth/complete', { flowId, state: values.state, authorizationCode: values.code });
		completed = true;
		return result;
	} finally {
		await callbacks.close(callback.id);
		if (flowId && !completed) { await appServerRequest(connection, 'connector/connect/oauth/cancel', { flowId }).catch(() => undefined); }
	}
}
