import type { JsonValue } from '../../../base/common/jsonValue.js';
import type { Event } from '../../../base/common/event.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export type ConnectorAccount = { readonly id: string; readonly displayName: string; };

export type ConnectorState =
	| { readonly status: 'disconnected'; }
	| { readonly status: 'connecting'; }
	| { readonly status: 'connected'; readonly account: ConnectorAccount; }
	| { readonly status: 'unavailable'; readonly reason: string; }
	| { readonly status: 'reauthorizationRequired'; readonly account: ConnectorAccount; };

export interface ConnectorView {
	readonly id: string;
	readonly displayName: string;
	readonly description: string;
	/** Both identities are absent for a provider-managed account without a tool server. */
	readonly mcpDeclarationId: string | null;
	readonly mcpServerId: string | null;
	readonly connectionGeneration: number;
	/** Saved connection intent; account authorization and credentials survive disconnection. */
	readonly enabled: boolean;
	readonly state: ConnectorState;
	readonly oauthMethods: readonly ('browser' | 'device')[];
	readonly canConnectApiToken: boolean;
	readonly canConnectOAuth: boolean;
	readonly canDisconnect: boolean;
	readonly canRefreshOAuth: boolean;
	readonly canRevokeOAuth: boolean;
}

export type ConnectorPackageIssue = 'packageUnavailable' | 'invalidDeclaration' | 'unsupportedConnection' | 'missingService';

export interface ConnectorCatalogView {
	readonly packageIssues: ReadonlyMap<string, ConnectorPackageIssue>;
	readonly generation: number;
	readonly connectors: readonly ConnectorView[];
}

export interface ConnectorApiTokenInput {
	readonly accountId: string;
	readonly accountDisplayName: string;
	readonly token: string;
}

export type ChatSessionTarget =
	| { readonly connector: ConnectorView; }
	| { readonly serverId: string; };

export type ChatArchiveRequest =
	| { readonly action: 'describe'; }
	| { readonly action: 'append'; readonly transferId: string; readonly index: number; readonly data: string; readonly final: boolean; }
	| { readonly action: 'read'; readonly transferId: string; readonly index: number; }
	| { readonly action: 'discard'; readonly transferId: string; };

export type DocumentProviderRequest =
	| { readonly action: 'describe' | 'connect'; }
	| { readonly action: 'disconnect'; readonly id: string; }
	| { readonly action: 'read'; readonly id: string; readonly offset: number; readonly revision?: string; }
	| { readonly action: 'apply'; readonly id: string; readonly revision: string; readonly name: string; readonly input: Readonly<Record<string, JsonValue>>; }
	| { readonly action: 'edit'; readonly id: string; readonly revision: string; readonly changes: readonly { readonly start: number; readonly end: number; readonly text: string; }[]; };

export type ConnectorChatRequest =
	| { readonly action: 'list'; }
	| { readonly action: 'read'; readonly sessionId: string; }
	| { readonly action: 'respond'; readonly text: string; readonly sessionId?: string; readonly projectId?: string; readonly modelId?: string; };

/** Frontend-owned projection of external-service connection state. */
export interface IConnectorService {
	readonly onDidChange: Event<number>;
	list(): Promise<ConnectorCatalogView>;
	requestChatSession(target: ChatSessionTarget, packageDigest: string, request: ConnectorChatRequest | ChatArchiveRequest | DocumentProviderRequest, signal: AbortSignal): Promise<JsonValue>;
	connectApiToken(connector: ConnectorView, catalogGeneration: number, input: ConnectorApiTokenInput): Promise<void>;
	connectOAuth(connector: ConnectorView, catalogGeneration: number): Promise<void>;
	setEnabled(connector: ConnectorView, catalogGeneration: number, enabled: boolean): Promise<void>;
	refreshOAuth(connector: ConnectorView): Promise<void>;
	revokeOAuth(connector: ConnectorView, catalogGeneration: number): Promise<void>;
}

export const IConnectorService = createServiceIdentifier<IConnectorService>('connectorService');
