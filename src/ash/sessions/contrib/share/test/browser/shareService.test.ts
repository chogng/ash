import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { CloudServerSettingId } from '../../../../../platform/cloud/common/cloud.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { ShareService } from '../../browser/shareService.js';
import type { IShareableItem } from '../../common/share.js';

const item: IShareableItem = {
	resource: URI.file('/example.html'), title: 'Example',
	render: () => assert.fail('Opening Share must not render or publish content'),
};

suite('Share service', () => {
	test('deduplicates a resource per window and releases it when the dialog fails', async () => {
		using configuration = new TestConfigurationService();
		using first = new ShareService(configuration);
		using second = new ShareService(configuration);
		const key = item.resource.toString();
		await assert.rejects(first.withShareProvider(item, async provider => {
			assert.equal(provider.configured, false);
			assert.equal(first.sharingResources.get().has(key), true);
			await first.withShareProvider(item, async () => assert.fail('Duplicate dialog'));
			await second.withShareProvider(item, async () => {
				assert.equal(second.sharingResources.get().has(key), true);
			});
			assert.equal(second.sharingResources.get().size, 0);
			assert.equal(first.sharingResources.get().has(key), true);
			throw new Error('Dialog failed');
		}), /Dialog failed/);
		assert.equal(first.sharingResources.get().size, 0);
	});

	test('invalidates a pending share when the server changes', async () => {
		using configuration = new TestConfigurationService({ source: JSON.stringify({ [CloudServerSettingId]: 'https://one.example.test' }) });
		using service = new ShareService(configuration);
		await service.withShareProvider({ ...item, immutable: true }, async provider => {
			assert.equal(provider.configured, true);
			assert.equal(provider.isCurrent(), true);
			assert.equal(provider.update, undefined);
			await configuration.write(JSON.stringify({ [CloudServerSettingId]: 'https://two.example.test' }));
			assert.equal(provider.isCurrent(), false);
			await assert.rejects(provider.provideShare(3600));
		});
	});
});
