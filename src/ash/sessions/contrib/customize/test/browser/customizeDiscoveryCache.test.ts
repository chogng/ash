import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'mocha';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { getNLSLanguage } from '../../../../../nls.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { CustomizeDiscoveryCache } from '../../browser/customizeDiscoveryCache.js';
import type { CustomizeSectionContribution } from '../../browser/customizeSectionRegistry.js';

test('Discover retains only localized display data when a page has a continuation or a refresh fails', () => {
	const browser = new JSDOM('', { url: 'https://customize.test' });
	using window = toDisposable(() => browser.window.close());
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'test', flushInterval: 0 });
	using configuration = new TestConfigurationService();
	using services = new InstantiationService();
	services.registerInstance(IStorageService, storage);
	assert.throws(() => services.createInstance(CustomizeDiscoveryCache), /configurationService/);
	services.registerInstance(IConfigurationService, configuration);
	const cache = services.createInstance(CustomizeDiscoveryCache);
	const section: CustomizeSectionContribution = {
		id: 'plugins', label: 'Plugins', icon: Lxicon.extensions, title: '', description: '',
		cacheDiscovery: true, create: () => assert.fail('unexpected section creation'),
	};
	const label = { id: 'example', name: 'Example', description: 'Tools' };
	const live = { ...label, verified: true, installTarget: { id: 'example', version: '1' }, getInput: () => assert.fail('unexpected open') };
	cache.remember(section, { items: [live], cursor: { token: 'temporary' } });
	assert.equal(cache.get(section), undefined);
	cache.remember(section, { items: [], note: 'offline' });
	const [key] = storage.keys(StorageScope.PROFILE, StorageTarget.MACHINE);
	assert.deepEqual(JSON.parse(storage.get(key!, StorageScope.PROFILE)!), { language: getNLSLanguage(), items: [label] });
	const preview = () => cache.preview(section, Promise.resolve({ items: [live] }), CancellationToken.None);
	assert.equal(preview()?.items[0]?.name, label.name);
	for (const invalid of ['{', JSON.stringify({ language: 'other', items: [label] }), JSON.stringify({ language: getNLSLanguage(), items: [label, label] })]) {
		storage.store(key!, invalid, StorageScope.PROFILE, StorageTarget.MACHINE);
		assert.equal(preview(), undefined);
	}
	cache.remember(section, { items: [live] }, 'first');
	assert.equal(cache.get(section, 'first')?.page.items[0], live);
	assert.equal(cache.get(section, 'second'), undefined);
	cache.clear([section]);
	assert.equal(cache.get(section, 'first'), undefined);
	assert.equal(preview(), undefined);
});
