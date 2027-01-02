import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { CloudService } from '../../../cloud/browser/cloudService.js';
import { BrowserCloudHostService } from '../../../../../platform/cloud/browser/browserCloudHostService.js';
import { CloudServerSettingId } from '../../../../../platform/cloud/common/cloud.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { ShareLinkService } from '../../browser/shareLinkService.js';
import type { IShareSession, IShareSource } from '../../browser/share.js';

const item: IShareSource = {
	resource: URI.file('/example.html'), title: 'Example',
	render: () => assert.fail('Opening Share must not render or publish content'),
};

suite('Share link service', () => {
	test('a pending account share cannot be published after changing users on the same host', async () => {
		using configuration = new TestConfigurationService({ source: JSON.stringify({ [CloudServerSettingId]: 'auto' }) });
		let accountId = 'alice';
		const host = Object.assign(new BrowserCloudHostService(), {
			personal: async () => ({ accountId, email: accountId + '@example.test', origin: 'https://cloud.example.test', token: 'b'.repeat(64) }),
		});
		const cloud = new CloudService(configuration, host);
		using service = new ShareLinkService(cloud);
		await service.withShareSource(item, async request => {
			const session = service.getShareSession(request)!;
			assert.equal(session.isCurrent(), true);
			accountId = 'bob';
			await cloud.resolveOrigin();
			assert.equal(session.isCurrent(), false);
			await assert.rejects(session.createLink(3600));
		});
	});


	test('deduplicates a resource per window and releases it when the dialog fails', async () => {
		using configuration = new TestConfigurationService();
		using first = new ShareLinkService(new CloudService(configuration, new BrowserCloudHostService()));
		using second = new ShareLinkService(new CloudService(configuration, new BrowserCloudHostService()));
		const key = item.resource.toString();
		await assert.rejects(first.withShareSource(item, async request => {
			assert.deepEqual(request, { resourceUri: item.resource });
			assert.equal(second.getShareSession(request), undefined);
			assert.equal(first.getShareSession({ ...request }), undefined);
			const links = first.getShareSession(request)!;
			assert.equal(links.configured, false);
			assert.equal(first.sharingResources.get().has(key), true);
			await first.withShareSource(item, async () => assert.fail('Duplicate dialog'));
			await second.withShareSource(item, async () => {
				assert.equal(second.sharingResources.get().has(key), true);
			});
			assert.equal(second.sharingResources.get().size, 0);
			assert.equal(first.sharingResources.get().has(key), true);
			throw new Error('Dialog failed');
		}), /Dialog failed/);
		assert.equal(first.sharingResources.get().size, 0);
	});

	test('releases the preview and blocks late writes after the provider returns', async () => {
		using configuration = new TestConfigurationService({ source: JSON.stringify({ [CloudServerSettingId]: 'https://one.example.test' }) });
		using service = new ShareLinkService(new CloudService(configuration, new BrowserCloudHostService()));
		let session: IShareSession | undefined;
		await service.withShareSource(item, async request => { session = service.getShareSession(request); });
		assert.ok(session);
		assert.equal(session.isCurrent(), false);
		const link = { id: 'test', url: '', version: 'one', title: 'Example' };
		await assert.rejects(session.createLink(3600), /unavailable/);
		await assert.rejects(session.setExpiration(link, 3600), /changed/);
		await assert.rejects(session.stopSharing(link), /changed/);
		assert.equal(await session.update!(link), undefined);
	});

	test('invalidates a pending share when the server changes', async () => {
		using configuration = new TestConfigurationService({ source: JSON.stringify({ [CloudServerSettingId]: 'https://one.example.test' }) });
		using service = new ShareLinkService(new CloudService(configuration, new BrowserCloudHostService()));
		await service.withShareSource({ ...item, immutable: true }, async request => {
			const links = service.getShareSession(request)!;
			assert.equal(links.configured, true);
			assert.equal(links.isCurrent(), true);
			assert.equal(links.update, undefined);
			await configuration.write(JSON.stringify({ [CloudServerSettingId]: 'https://two.example.test' }));
			assert.equal(links.isCurrent(), false);
			await assert.rejects(links.createLink(3600));
		});
	});
});
