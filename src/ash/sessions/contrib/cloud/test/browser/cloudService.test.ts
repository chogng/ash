import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { suite, test } from 'mocha';
import { BrowserCloudHostService } from '../../../../../platform/cloud/browser/browserCloudHostService.js';
import { CloudServerSettingId } from '../../../../../platform/cloud/common/cloud.js';
import type { AccountRequest } from '../../../../../platform/cloud/common/cloudHost.js';
import type { ICommandService } from '../../../../../platform/commands/common/commands.js';
import type { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { IInputOptions, IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import '../../browser/cloud.contribution.js';
import { CloudClient } from '../../browser/cloudClient.js';
import { CloudService } from '../../browser/cloudService.js';
import { CloudSettings } from '../../browser/cloudSettings.js';
import { collectSiteFiles } from '../../browser/cloudUploads.js';

const origin = 'https://one.example.test:8876';
const token = 'b'.repeat(64);

suite('Cloud management', () => {
	test('checks the selected server again after a picker and keeps web credentials in one window', async () => {
		using configuration = new TestConfigurationService({ source: JSON.stringify({ [CloudServerSettingId]: origin }) });
		const host = new BrowserCloudHostService();
		const service = new CloudService(configuration, host);
		const requests: string[] = [];
		const network = mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
			requests.push(url.href);
			const authorization = new Headers(init.headers).get('Authorization');
			if (url.pathname === '/health') {
				assert.equal(authorization, null);
				return new Response(null, { headers: { 'X-Ash-Cloud-Protocol': '1', 'X-Ash-Share-Protocol': '1' } });
			}
			assert.equal(authorization, 'Bearer ' + token);
			assert.equal(url.pathname, '/v1/info');
			return Response.json({ protocol: 1, capabilities: ['sites', 'files'] });
		});
		try {
			await service.authorize(origin, token);
			assert.equal(service.temporary, true);
			assert.equal(await new BrowserCloudHostService().load(origin), undefined);
			const client = await service.getManagement();
			assert.ok(client);
			await configuration.write(JSON.stringify({ [CloudServerSettingId]: 'https://two.example.test' }));
			await assert.rejects(client.listSites());
			await configuration.write(JSON.stringify({ [CloudServerSettingId]: origin }));
			await service.authorize(origin, '');
			await assert.rejects(client.listFiles());
			assert.deepEqual(requests, [origin + '/health', origin + '/v1/info', origin + '/health', origin + '/v1/info']);
		} finally { network.mock.restore(); }
	});

	test('checks site versions, file routes and returned links at the client boundary', async () => {
		const client = new CloudClient(origin, async () => token);
		const id = '12345678-1234-4123-8123-123456789abc';
		const requests: string[] = [];
		const network = mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
			requests.push(init.method + ' ' + url.pathname + url.search);
			if (url.pathname === '/v1/sites') {
				return Response.json([{ name: 'demo', url: 'https://one.example.test:18080/', active: 2, versions: [{ version: 1, createdAt: 1000 }] }]);
			}
			if (url.pathname === '/v1/files') return Response.json([{ id, name: 'demo.txt', bytes: 10, url: null, expiresAt: null }]);
			if (url.pathname.endsWith('/link') && init.method === 'POST') return Response.json({ url: 'https://other.example.test/f/' + 'a'.repeat(32) });
			return new Response(null, { status: 204 });
		});
		try {
			const [site] = await client.listSites();
			await client.rollbackSite(site.name, site.versions[0].version);
			await client.unpublishSite(site.name);
			const [file] = await client.listFiles();
			await assert.rejects(client.createFileLink(file.id, 3600), /unexpected link/);
			await client.revokeFileLink(file.id);
			await assert.rejects(client.deleteSite('../files'));
			await assert.rejects(client.deleteFile('invalid'));
			assert.deepEqual(requests, [
				'GET /v1/sites', 'POST /v1/sites/demo/rollback/1', 'POST /v1/sites/demo/unpublish',
				'GET /v1/files', 'POST /v1/files/' + id + '/link?ttl=3600', 'DELETE /v1/files/' + id + '/link',
			]);
		} finally { network.mock.restore(); }
	});

	test('prepares the same site file set for confirmation and upload', () => {
		const file = (path: string) => Object.assign(new File(['sample'], path.split('/').at(-1)!), { webkitRelativePath: 'site/' + path });
		const files = [file('index.html'), file('assets/main.css'), file('.env'), file('assets/.git/info'), file('node_modules/module.js')];
		assert.deepEqual([...collectSiteFiles(files, true).keys()], ['index.html', 'assets/main.css']);
		assert.throws(() => collectSiteFiles([files[0], files[0]], true));
		assert.throws(() => collectSiteFiles([files[1]], true));
	});
});

suite('Personal space', () => {
	test('offers administrator sign-in and recovery without public registration', async () => {
		using configuration = new TestConfigurationService();
		const requests: AccountRequest[] = [];
		const host = Object.assign(new BrowserCloudHostService(), {
			accountDirectory: async () => origin,
			account: async (request: AccountRequest) => {
				requests.push(request);
				if (request.kind === 'login' && !request.code) return { status: 428 };
				return { status: 200, registrationOpen: false, mailReady: true };
			},
			personal: async () => undefined,
		});
		const prompts: IInputOptions[] = [];
		const code = '00123456';
		const notices: string[] = [];
		const email = 'test@example.org';
		const password = 'a test passphrase';
		const input = { input: async (options: IInputOptions) => {
			prompts.push(options);
			if (options.placeHolder?.includes('8-digit')) return code;
			return options.password ? password : email;
		} } as IQuickInputService;
		using model = new CloudSettings(new CloudService(configuration, host), configuration, {} as ICommandService, input, { info: async (message: string) => { notices.push(message); } } as IDialogService, {} as IInstantiationService);
		assert.ok(!model.fields.some(field => field.id === 'register'));
		const login = model.fields.find(field => field.id === 'login');
		assert.ok(login?.kind === 'action');
		await login.run();
		assert.deepEqual(prompts.map(option => !!option.password), [false, true, true]);
		assert.deepEqual(requests.at(-1), { kind: 'login', directory: origin, email, password, code });
		const forgot = model.fields.find(field => field.id === 'forgot');
		assert.ok(forgot?.kind === 'action');
		await forgot.run();
		assert.deepEqual(requests.slice(-2), [
			{ kind: 'code', directory: origin, email, purpose: 'reset' },
			{ kind: 'reset', directory: origin, email, password, code },
		]);
		assert.equal(notices.length, 1);
	});


	test('an interrupted connection check cannot resume as a different account', async () => {
		using configuration = new TestConfigurationService();
		const first = { origin, token, email: 'first@example.test', accountId: 'a'.repeat(32) };
		const second = { origin, token: 'b'.repeat(64), email: 'second@example.test', accountId: 'b'.repeat(32) };
		const host = Object.assign(new BrowserCloudHostService(), {
			personal: async (refresh: boolean) => refresh ? second : first,
		});
		using cloud = new CloudService(configuration, host);
		const network = mock.method(globalThis, 'fetch', async (url: URL) => url.pathname === '/health'
			? new Response(null, { headers: { 'X-Ash-Cloud-Protocol': '1', 'X-Ash-Share-Protocol': '1' } })
			: new Response(null, { status: 401 }));
		try {
			assert.equal(await cloud.getManagement(), undefined);
			assert.equal(cloud.email, second.email);
			assert.equal(network.mock.callCount(), 2);
		} finally { network.mock.restore(); }
	});

	test('waits for login and rejects stale file pickers after account changes on the same server', async () => {
		using configuration = new TestConfigurationService();
		let user: string | undefined;
		const login = { kind: 'login', directory: origin, email: 'a@example.test', password: 'a long test password' } as const;
		const host = Object.assign(new BrowserCloudHostService(), {
			account: async (input: AccountRequest) => {
				if (input.kind === 'login') user = input.email;
				if (input.kind === 'logout') user = undefined;
				return { status: 200 };
			},
			personal: async () => user ? { origin, token, email: user, accountId: user } : undefined,
		});
		const cloud = new CloudService(configuration, host);
		const network = mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
			assert.equal(url.origin, origin);
			if (url.pathname === '/health') return new Response(null, { headers: { 'X-Ash-Cloud-Protocol': '1', 'X-Ash-Share-Protocol': '1' } });
			assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + token);
			if (url.pathname === '/v1/info') return Response.json({ protocol: 1, personal: true, capabilities: ['share', 'files'] });
			assert.equal(url.pathname, '/v1/files');
			return Response.json([]);
		});
		try {
			assert.equal(await cloud.resolveOrigin(), undefined);
			assert.equal(await cloud.getManagement(), undefined);
			await cloud.account(login);
			assert.equal(await cloud.resolveOrigin(), origin);
			assert.equal(cloud.email, login.email);
			const client = await cloud.getManagement();
			assert.ok(client);
			assert.deepEqual(await client.listFiles(), []);
			assert.equal(await cloud.shareToken(origin, login.email), token);
			await assert.rejects(cloud.shareToken('https://replacement.example.test', login.email));
			await cloud.account({ kind: 'logout', accountId: login.email });
			assert.equal(await cloud.resolveOrigin(), undefined);
			await assert.rejects(client.listFiles());
			await cloud.account({ ...login, email: 'b@example.test' });
			await assert.rejects(client.listFiles());
			await assert.rejects(cloud.shareToken(origin, login.email));
			await configuration.write(JSON.stringify({ [CloudServerSettingId]: 'https://self.example.test' }));
			assert.equal(await cloud.resolveOrigin(), 'https://self.example.test');
			await assert.rejects(client.listFiles());
		} finally { network.mock.restore(); }
	});
});
