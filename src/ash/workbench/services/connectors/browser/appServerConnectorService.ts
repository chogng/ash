import { validateJsonValue, type JsonValue } from '../../../../base/common/jsonValue.js';
import type { ConnectorConnectionStateDto, ConnectorDto } from '../../../../../../.build/protocol/typescript/index.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import type { IServerEventApi } from '../../../../platform/agentHost/common/appServerApi.js';
import type { IConnectorApi } from '../../../../platform/connectors/common/connectorApi.js';
import type { DocumentProviderRequest, ChatArchiveRequest, ChatSessionTarget, ConnectorCatalogView, ConnectorChatRequest, ConnectorState, ConnectorView, IConnectorService } from '../../../../platform/connectors/common/connectorService.js';

export class AppServerConnectorService extends Disposable implements IConnectorService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidChange = this._register(new Emitter<number>());
	readonly onDidChange = this._onDidChange.event;

	constructor(private readonly api: IConnectorApi, events: IServerEventApi) {
		super();
		const subscription = events.subscribe(event => {
			if (event.method === 'connector/changed') this._onDidChange.fire(event.params.generation);
		});
		this._register(toDisposable(() => subscription.dispose()));
	}

	async list(): Promise<ConnectorCatalogView> {
		const result = await this.api.list();
		return {
			generation: result.generation,
			connectors: result.connectors.map(connectorView),
			packageIssues: new Map(Object.entries(result.packageIssues)),
		};
	}

	async requestChatSession(target: ChatSessionTarget, packageDigest: string, request: ConnectorChatRequest | ChatArchiveRequest | DocumentProviderRequest, signal: AbortSignal): Promise<JsonValue> {
		signal.throwIfAborted();
		const connector = 'connector' in target ? target.connector : undefined;
		if (connector && ('transferId' in request || 'id' in request || request.action === 'connect' || request.action === 'describe')) throw new Error('This operation requires a local provider');
		const serverId = 'serverId' in target ? target.serverId : target.connector.mcpServerId;
		if (!serverId || connector && (!connector.enabled || connector.state.status !== 'connected')) throw new Error('Chat connector is disconnected');
		const input = {
			...(connector && { connectorId: connector.id, connectionGeneration: connector.connectionGeneration }),
			packageDigest, request,
		};
		const result = await this.api.requestChatSession(serverId, input, signal);
		signal.throwIfAborted();
		return validateJsonValue(JSON.parse(result), { maxDepth: 8, maxCollectionSize: 4096, maxNodes: 32768, maxStringLength: 262144 });
	}

	async connectApiToken(connector: ConnectorView, catalogGeneration: number, input: { readonly accountId: string; readonly accountDisplayName: string; readonly token: string; }): Promise<void> {
		await this.api.connectApiToken({
			commandId: `desktop-connector-connect-${crypto.randomUUID()}`,
			expectedGeneration: catalogGeneration,
			connectorId: connector.id,
			connectionGeneration: connector.connectionGeneration + 1,
			accountId: input.accountId,
			accountDisplayName: input.accountDisplayName,
			apiToken: input.token,
		});
	}

	async connectOAuth(connector: ConnectorView, catalogGeneration: number): Promise<void> {
		await this.api.connectOAuth({
			commandId: `desktop-connector-oauth-${crypto.randomUUID()}`,
			expectedGeneration: catalogGeneration,
			connectorId: connector.id,
			connectionGeneration: connector.connectionGeneration + 1,
		});
	}

	async setEnabled(connector: ConnectorView, catalogGeneration: number, enabled: boolean): Promise<void> {
		await this.api.setEnabled({
			enabled,
			commandId: `desktop-connector-enablement-${crypto.randomUUID()}`,
			expectedGeneration: catalogGeneration,
			connectorId: connector.id,
		});
	}

	async refreshOAuth(connector: ConnectorView): Promise<void> {
		await this.api.refreshOAuth(connector.id);
	}

	async revokeOAuth(connector: ConnectorView, catalogGeneration: number): Promise<void> {
		await this.api.revokeOAuth({
			commandId: `desktop-connector-oauth-revoke-${crypto.randomUUID()}`,
			expectedGeneration: catalogGeneration,
			connectorId: connector.id,
		});
	}
}

function connectorView(connector: ConnectorDto): ConnectorView {
	return {
		id: connector.id,
		displayName: connector.displayName,
		description: connector.description,
		mcpDeclarationId: connector.runtimeServerId,
		mcpServerId: connector.mcpServerId,
		connectionGeneration: connector.connectionGeneration,
		enabled: connector.enabled,
		state: connectorState(connector.state),
		oauthMethods: connector.oauthMethods,
		canConnectApiToken: connector.availableActions.includes('connectApiToken') || connector.availableActions.includes('reauthorizeApiToken'),
		canConnectOAuth: connector.availableActions.includes('connectOAuth') || connector.availableActions.includes('reauthorizeOAuth'),
		canDisconnect: connector.availableActions.includes('disconnect'),
		canRefreshOAuth: connector.availableActions.includes('refreshOAuth'),
		canRevokeOAuth: connector.availableActions.includes('revokeOAuth'),
	};
}

function connectorState(state: ConnectorConnectionStateDto): ConnectorState {
	switch (state.status) {
		case 'disconnected': return { status: 'disconnected' };
		case 'connecting': return { status: 'connecting' };
		case 'connected': return { status: 'connected', account: { ...state.account } };
		case 'unavailable': return { status: 'unavailable', reason: state.reason };
		case 'reauthorizationRequired': return { status: 'reauthorizationRequired', account: { ...state.account } };
	}
}
