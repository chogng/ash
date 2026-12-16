import { CancellationToken } from '../../../base/common/cancellation.js';
import { URI } from '../../../base/common/uri.js';
import { raceCancellationError, timeout } from '../../../base/common/async.js';
import type { AppServerProtocolClient } from '../../agentHost/browser/appServerProtocolClient.js';
import { appServerRequest } from '../../agentHost/browser/appServerRequest.js';
import { AppServerRemoteError } from '../../agentHost/common/appServerError.js';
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
		async list() {
			const catalog = await appServerRequest(connection, 'connector/list', {});
			if (hostServices.callbackHost) { return catalog; }
			return {
				...catalog, connectors: catalog.connectors.map(item => ({
					...item, oauthMethods: item.oauthMethods.filter(method => method !== 'browser'),
				}))
			};
		},
		async requestChatSession(serverId, input, signal) {
			const inputJson = JSON.stringify(input);
			const status = async () => {
				signal.throwIfAborted();
				const catalog = await raceCancellationError(appServerRequest(connection, 'mcp/server/status', {}), signal);
				return catalog.servers.find(item => item.id === serverId);
			};
			const invoke = async (catalogGeneration: number) => {
				signal.throwIfAborted();
				const result = await raceCancellationError(appServerRequest(connection, 'mcp/chatProvider', {
					serverId, catalogGeneration, inputJson,
				}), signal);
				return result.outputJson;
			};
			// The first document provider may wait for bundled interpreters to be
			// verified and extracted before its MCP server enters the catalog.
			const setup = input.request.action === 'describe' || input.request.action === 'connect';
			const delays = [0, 100, 250, 500, 1000, 1500];
			const discoveryDeadline = Date.now() + 30_000;
			for (let attempt = 0; ; attempt++) {
				if (attempt >= delays.length && (input.request.action !== 'describe' || Date.now() >= discoveryDeadline)) break;
				const delay = delays[attempt] ?? 2000;
				if (delay) await raceCancellationError(timeout(delay), signal);
				const server = await status();
				if (server?.state.status === 'connected') {
					try {
						return await invoke(server.catalogGeneration);
					} catch (error) {
						// Installing a second plugin can retire the provider during discovery or
						// before confirmation. Only these two steps can start on a new instance.
						if (!setup || !(error instanceof AppServerRemoteError) || error.errorName !== 'McpRuntimeUnavailable') throw error;
						const current = await status();
						if (current?.state.status !== 'connected' || current.catalogGeneration === server.catalogGeneration) throw error;
						return invoke(current.catalogGeneration);
					}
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
		const opened = await host.externalOpener.openExternal(started.authorizationUrl, { sourceUri: URI.parse(started.authorizationUrl) }, CancellationToken.None);
		if (!opened) { throw new Error('Could not open the sign-in page'); }
		const values = await callbacks.wait(callback.id);
		const result = await appServerRequest(connection, 'connector/connect/oauth/complete', { flowId, state: values.state, authorizationCode: values.code, issuer: values.issuer });
		completed = true;
		return result;
	} finally {
		await callbacks.close(callback.id).catch(() => undefined);
		if (flowId && !completed) { await appServerRequest(connection, 'connector/connect/oauth/cancel', { flowId }).catch(() => undefined); }
	}
}
