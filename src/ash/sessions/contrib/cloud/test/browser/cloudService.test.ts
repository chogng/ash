import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { suite, test } from 'mocha';
import { BrowserCloudHostService } from '../../../../../platform/cloud/browser/browserCloudHostService.js';
import { CloudServerSettingId } from '../../../../../platform/cloud/common/cloud.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { CloudClient } from '../../browser/cloudClient.js';
import { CloudService } from '../../browser/cloudService.js';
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
