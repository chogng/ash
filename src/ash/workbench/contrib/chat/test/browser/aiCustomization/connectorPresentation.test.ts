import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import type { ConnectorView } from '../../../../../../platform/connectors/common/connectorService.js';
import { getConnectorRowPresentation, getConnectorStatusLabel } from '../../../browser/aiCustomization/connectorPresentation.js';

const account = { id: 'user', displayName: 'Ada' };
const connector: ConnectorView = {
	id: 'library', displayName: 'Library', description: '', mcpDeclarationId: null, mcpServerId: null,
	connectionGeneration: 3, enabled: false, state: { status: 'disconnected' }, oauthMethods: ['browser'],
	canConnectOAuth: false, canConnectApiToken: false, canRefreshOAuth: false, canRevokeOAuth: false, canDisconnect: false,
};

suite('Connector presentation', () => {
	test('a retained account toggles the connection without requesting fresh authorization', () => {
		const connected: ConnectorView = {
			...connector, enabled: true, state: { status: 'connected', account },
			canDisconnect: true, canRefreshOAuth: true, canRevokeOAuth: true,
		};
		const active = getConnectorRowPresentation(connected);
		assert.equal(active.statusLabel, 'Connected · Ada');
		assert.equal(active.checked, true);
		assert.equal(active.action, 'disconnect');
		assert.deepEqual(active.detailActions, ['refresh', 'revoke']);
		const inactive = getConnectorRowPresentation({ ...connected, enabled: false });
		assert.equal(inactive.statusLabel, 'Disconnected');
		assert.equal(inactive.checked, false);
		assert.equal(inactive.action, 'enable');
		assert.equal(inactive.actionLabel, 'Connect');
		assert.deepEqual(inactive.authorizationMethods, []);
	});

	test('only advertised methods are offered and a pending connection cannot start another login', () => {
		assert.equal(getConnectorRowPresentation(connector).action, undefined);
		const token = getConnectorRowPresentation({ ...connector, canConnectApiToken: true });
		assert.equal(token.actionLabel, 'Connect with API token');
		assert.deepEqual(token.authorizationMethods, ['token']);
		const both = { ...connector, canConnectApiToken: true, canConnectOAuth: true };
		assert.deepEqual(getConnectorRowPresentation(both).authorizationMethods, ['oauth', 'token']);
		const pending = getConnectorRowPresentation({ ...both, enabled: true, state: { status: 'connecting' } });
		assert.equal(pending.statusLabel, 'Connecting');
		assert.equal(pending.checked, true);
		assert.equal(pending.action, undefined);
		assert.deepEqual(pending.detailActions, []);
	});

	test('expired and unavailable accounts expose recovery only when allowed', () => {
		const expired: ConnectorView = { ...connector, state: { status: 'reauthorizationRequired', account } };
		assert.equal(getConnectorStatusLabel(expired), 'Sign in again · Ada');
		assert.equal(getConnectorRowPresentation(expired).action, undefined);
		assert.equal(getConnectorRowPresentation({ ...expired, canConnectOAuth: true }).actionLabel, 'Reconnect');
		const unavailable: ConnectorView = { ...connector, state: { status: 'unavailable', reason: 'Offline' } };
		assert.equal(getConnectorStatusLabel(unavailable), 'Unavailable');
		assert.equal(getConnectorRowPresentation(unavailable).action, undefined);
		assert.equal(getConnectorRowPresentation({ ...unavailable, canConnectApiToken: true }).actionLabel, 'Retry');
	});
});
