import { localize } from '../../../../../nls.js';
import type { ConnectorView } from '../../../../../platform/connectors/common/connectorService.js';

export type ConnectorAuthorizationMethod = 'oauth' | 'token';
export type ConnectorRowAction = 'enable' | 'disconnect' | 'connect' | 'reconnect' | 'retry' | 'token';
export type ConnectorDetailAction = ConnectorAuthorizationMethod | 'refresh' | 'revoke';

interface IConnectorRowPresentation {
	readonly statusLabel: string;
	readonly checked: boolean;
	readonly action?: ConnectorRowAction;
	readonly actionLabel: string;
	readonly authorizationMethods: readonly ConnectorAuthorizationMethod[];
	readonly detailActions: readonly ConnectorDetailAction[];
}

export function getConnectorStatusLabel({ state, enabled }: ConnectorView): string {
	// Disconnecting keeps the account available for the next connection.
	if (state.status === 'disconnected' || (state.status === 'connected' && !enabled)) {
		return localize({ bundle: 'ash.extensions', key: 'mcpDisconnected' }, 'Disconnected');
	}
	switch (state.status) {
		case 'connected': return localize({ bundle: 'ash.extensions', key: 'connectorAccountConnected' }, 'Connected · {0}', state.account.displayName);
		case 'connecting': return localize({ bundle: 'ash.extensions', key: 'connectorConnecting' }, 'Connecting');
		case 'unavailable': return localize({ bundle: 'ash.extensions', key: 'mcpUnavailable' }, 'Unavailable');
		case 'reauthorizationRequired': return localize({ bundle: 'ash.extensions', key: 'connectorReauthorization' }, 'Sign in again · {0}', state.account.displayName);
	}
}

export function getConnectorActionLabel(action: ConnectorRowAction | ConnectorDetailAction): string {
	switch (action) {
		case 'enable':
		case 'connect': return localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect');
		case 'disconnect': return localize({ bundle: 'ash.extensions', key: 'mcpDisconnect' }, 'Disconnect');
		case 'reconnect': return localize({ bundle: 'ash.extensions', key: 'pluginReconnect' }, 'Reconnect');
		case 'retry': return localize({ bundle: 'ash.extensions', key: 'pluginRetry' }, 'Retry');
		case 'oauth': return localize({ bundle: 'ash.extensions', key: 'mcpSignIn' }, 'Sign in');
		case 'token': return localize({ bundle: 'ash.extensions', key: 'connectorConnectToken' }, 'Connect with API token');
		case 'refresh': return localize({ bundle: 'ash.extensions', key: 'refresh' }, 'Refresh');
		case 'revoke': return localize({ bundle: 'ash.extensions', key: 'mcpSignOut' }, 'Sign out');
	}
}

export function getConnectorRowPresentation(connector: ConnectorView): IConnectorRowPresentation {
	const { status } = connector.state;
	const authorizationMethods: ConnectorAuthorizationMethod[] = [];
	if (status !== 'connecting') {
		if (connector.canConnectOAuth) { authorizationMethods.push('oauth'); }
		if (connector.canConnectApiToken) { authorizationMethods.push('token'); }
	}
	const detailActions: ConnectorDetailAction[] = [...authorizationMethods];
	if (connector.canRefreshOAuth) { detailActions.push('refresh'); }
	if (connector.canRevokeOAuth) { detailActions.push('revoke'); }

	let action: ConnectorRowAction | undefined;
	if (status === 'connected') {
		action = connector.enabled ? 'disconnect' : 'enable';
	} else if (authorizationMethods.length) {
		if (status === 'reauthorizationRequired') { action = 'reconnect'; }
		else if (status === 'unavailable') { action = 'retry'; }
		else { action = connector.canConnectOAuth ? 'connect' : 'token'; }
	}
	return {
		statusLabel: getConnectorStatusLabel(connector),
		checked: connector.enabled && (status === 'connected' || status === 'connecting'),
		action, actionLabel: getConnectorActionLabel(action ?? 'connect'),
		authorizationMethods, detailActions,
	};
}
