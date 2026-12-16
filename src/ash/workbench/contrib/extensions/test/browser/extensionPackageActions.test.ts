import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import type { ConnectorView } from '../../../../../platform/connectors/common/connectorService.js';
import { offerOptionalSignIn } from '../../browser/extensionPackageActions.js';

const connector: ConnectorView = {
	id: 'marketplace:ash.openalex@ash:connector:openalex', displayName: 'OpenAlex', description: 'Search',
	mcpDeclarationId: 'marketplace:ash.openalex@ash:mcp:openalex', mcpServerId: null,
	connectionGeneration: 1, enabled: false, state: { status: 'disconnected' },
	oauthMethods: ['browser'], canConnectOAuth: true, canConnectApiToken: false,
	canDisconnect: false, canRefreshOAuth: false, canRevokeOAuth: false,
};

async function offer(confirmed: boolean, entries: readonly ConnectorView[], initiallyMissing = false) {
	const calls: string[] = [];
	using updates = new Emitter<number>();
	let first = true;
	await offerOptionalSignIn({
		onDidChange: updates.event,
		list: async () => {
			updates.fire(27);
			const visible = initiallyMissing && first ? [] : entries;
			first = false;
			return { connectors: visible, packageIssues: new Map(), generation: 27 };
		},
		connectOAuth: async (account, generation) => {
			assert.equal(account, connector);
			assert.equal(generation, 27);
			calls.push('login');
		},
	}, {
		confirm: async options => {
			assert.ok(options.cancelButton);
			calls.push('prompt');
			return { confirmed };
		},
	}, connector.id, connector.mcpDeclarationId!);
	return calls;
}

test('an optional login starts browser OAuth only on explicit acceptance', async () => {
	assert.deepEqual(await offer(true, [connector], true), ['prompt', 'login']);
	assert.deepEqual(await offer(false, [connector]), ['prompt']);
	assert.deepEqual(await offer(true, [connector]), ['prompt', 'login']);
});

test('missing, mismatched or active services do not interrupt installation', async () => {
	assert.deepEqual(await offer(true, []), []);
	for (const change of [
		{ id: 'other' }, { mcpDeclarationId: 'other' }, { canConnectOAuth: false },
		{ oauthMethods: [] }, { state: { status: 'connecting' as const } },
		{ state: { status: 'connected' as const, account: { id: 'user', displayName: 'User' } } },
	]) {
		assert.deepEqual(await offer(true, [{ ...connector, ...change }]), []);
	}
});
