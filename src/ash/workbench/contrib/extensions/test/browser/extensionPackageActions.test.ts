import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../../../base/common/event.js';
import type { ConnectorView } from '../../../../../platform/connectors/common/connectorService.js';
import type { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ExtensionUiTarget, type ExtensionsInstalledPackage, type ExtensionsPackageDetails, type IExtensionManagementService } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { changeExtensionPackage, confirmExtensionUpdate, offerOptionalSignIn } from '../../browser/extensionPackageActions.js';

const release = (permissions: string[]): ExtensionsPackageDetails => ({
	package: { id: 'demo@test', version: '2.0.0', digest: 'next' },
	packageType: 'plugin', displayName: 'Demo', description: '', license: '', source: 'official', upstream: null,
	capabilities: [{ kind: 'mcp', id: 'search', contractVersion: '1', authenticationProvider: null, permissions }],
});
const installed: ExtensionsInstalledPackage = {
	installationId: 'demo', state: 'installed', package: { id: 'demo@test', version: '1.0.0', digest: 'previous' },
	capabilities: [{ ...release(['process:server/search', 'api.example.org']).capabilities[0]!, reference: { id: 'search' } }],
};

test('marketplace updates only prompt for new or undisclosed permissions', async () => {
	const prompts: string[] = [];
	const dialogs: Pick<IDialogService, 'confirm'> = {
		confirm: async options => { prompts.push(options.detail ?? ''); return { confirmed: false }; },
	};
	assert.equal(await confirmExtensionUpdate(dialogs, release(['api.example.org']), installed), true);
	assert.equal(prompts.length, 0);
	assert.equal(await confirmExtensionUpdate(dialogs, release(['process:server/new', 'api.example.org', 'directory:write']), installed), false);
	assert.match(prompts[0]!, /server\/new/);
	assert.doesNotMatch(prompts[0]!, /api\.example\.org/);
	assert.equal(await confirmExtensionUpdate(dialogs, release([]), installed), false);
	assert.equal(prompts.length, 2);
});

test('new desktop access requires review and names the application', async () => {
	let detail = '';
	const dialogs: Pick<IDialogService, 'confirm'> = {
		confirm: async options => { detail = options.detail ?? ''; return { confirmed: false }; },
	};
	assert.equal(await confirmExtensionUpdate(dialogs, release(['desktop:Example.App']), installed), false);
	assert.match(detail, /desktop application Example\.App/);
});

test('declining new MCP permissions cancels both agent installs and updates', async () => {
	let reviews = 0;
	const dialogs: Pick<IDialogService, 'confirm'> = { confirm: async () => { reviews++; return { confirmed: false }; } };
	for (const operation of ['install', 'update'] as const) {
		const result = await changeExtensionPackage({} as IExtensionManagementService, dialogs, {} as INotificationService,
			operation, release(['other.example.org']), operation === 'update' ? installed : undefined, ExtensionUiTarget.Agents);
		assert.equal(result, undefined);
	}
	assert.equal(reviews, 2);
});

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
