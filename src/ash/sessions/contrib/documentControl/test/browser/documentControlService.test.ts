import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { IConnectorService, type DocumentProviderRequest } from '../../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { INativeHostService } from '../../../../../workbench/common/services.js';
import { DocumentControlService } from '../../browser/documentControlService.js';

function installation(id: string, permissions: string[]): ExtensionsInstalledPackage {
	return {
		package: { id, version: '1.0.0', digest: 'a'.repeat(64) },
		state: 'installed', installationId: id, capabilities: [
			{ kind: 'connector', id: 'document-provider', contractVersion: '1', reference: { id }, authenticationProvider: null, permissions: [] },
			{ kind: 'mcp', id: 'live', contractVersion: '1', reference: { id: id + '.mcp' }, authenticationProvider: null, permissions },
		],
	};
}

test('document access requires explicit consent and revokes one app even while another chat is binding', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const changes = lifetime.add(new Emitter<void>());
	const apps = new Map([
		['docs', 'Word.Application'], ['sheets', 'Excel.Application'], ['slides', 'PowerPoint.Application'],
	]);
	const installed = [
		...Array.from(apps, ([id, app]) => installation(id, ['desktop:' + app])),
		installation('other', []), installation('disabled', ['desktop:Disabled.App']),
	];
	services.registerInstance(INativeHostService, {} as import('../../../../../platform/native/common/nativeHost.js').INativeHostApi);
	services.registerInstance(IExtensionManagementService, {
		onDidChangeInstalled: changes.event,
		listInstalled: async () => installed,
		listEditorExtensions: async () => ({ extensions: [{ installationId: 'disabled', enabled: false }] }),
		acquireCapability: async (id: string) => ({
			lease: { id, capability: { id }, installationId: id },
			spec: { kind: 'connector', contractVersion: '1', authenticationProvider: null, mcp: { id: id + '.mcp' } },
		}),
		releaseCapability: async () => { },
	} as unknown as IExtensionManagementService);
	let confirm = false;
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: confirm }) } as unknown as IDialogService);
	const grants = new Map<string, string>();
	const bindings = new Map<string, string[]>();
	const pending = new DeferredPromise<void>();
	const resume = new DeferredPromise<void>();
	let calls = 0, reads = 0, disconnected = 0, failRevoke = true;
	services.registerInstance(IConnectorService, {
		requestChatSession: async ({ serverId }: { serverId: string; }, _digest: string, request: DocumentProviderRequest) => {
			calls++;
			const name = apps.get(serverId.split(':')[1]);
			assert.ok(name);
			switch (request.action) {
				case 'describe': return { kind: 'provider', name: 'Untrusted label', version: 1, scope: 'application', available: true };
				case 'authorize':
					assert.equal(request.application, name);
					grants.set(name, request.id);
					return { kind: 'authorized' };
				case 'checkAccess': return { kind: 'access', enabled: grants.get(name) === request.id };
				case 'revoke':
					assert.equal(grants.get(name), request.id);
					if (failRevoke) throw new Error('offline');
					grants.delete(name);
					return { kind: 'revoked' };
				case 'connect': return { kind: 'application', id: (++reads).toString(16).padStart(64, '0') };
				case 'bind':
					assert.equal(request.grant, grants.get(name));
					bindings.set(name, [...(bindings.get(name) ?? []), request.threadId]);
					if (name === 'Word.Application' && request.threadId === 'slow') {
						await pending.complete();
						await resume.p;
					}
					return { kind: 'bound', tools: ['mcp_test_read_document'] };
				case 'disconnect': disconnected++; return { kind: 'disconnected' };
			}
		},
	} as unknown as IConnectorService);
	const control = lifetime.add(services.createInstance(DocumentControlService));
	const rows = await control.listApplications();
	assert.deepEqual(rows.map(app => app.id), [...apps.values()]);
	assert.equal(calls, 0);
	await rows[0].setEnabled(true, () => true);
	assert.equal(grants.size, 0);
	confirm = true;
	await Promise.all(rows.map(app => app.setEnabled(true, () => true)));
	assert.equal(new Set(grants.values()).size, 3);
	await Promise.all([control.prepareChat('s', 'one'), control.prepareChat('s', 'one')]);
	const binding = control.prepareChat('s', 'slow');
	await pending.p;
	const writer = async () => (await control.listApplications())[0];
	await assert.rejects((await writer()).setEnabled(false, () => true));
	assert.equal((await writer()).revokeFailed, true);
	failRevoke = false;
	const revoke = (await writer()).setEnabled(false, () => true);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(new Set(grants.keys()), new Set(['Excel.Application', 'PowerPoint.Application']));
	for (const name of apps.values()) assert.deepEqual(bindings.get(name), ['one', 'slow']);
	await resume.complete();
	await Promise.all([binding, revoke]);
	assert.equal(disconnected, 2);
	assert.deepEqual((await control.listApplications()).map(app => app.enabled), [false, true, true]);
	const stale = await writer();
	changes.fire();
	await stale.setEnabled(true, () => true);
	assert.equal(grants.has('Word.Application'), false);
	await Promise.all((await control.listApplications()).slice(1).map(app => app.setEnabled(false, () => true)));
	assert.equal(grants.size, 0);
	await (await writer()).setEnabled(true, () => true);
	assert.equal((await writer()).enabled, true);
	grants.clear(); // The replacement backend has no previously granted window IDs.
	assert.equal((await writer()).enabled, false);
});
