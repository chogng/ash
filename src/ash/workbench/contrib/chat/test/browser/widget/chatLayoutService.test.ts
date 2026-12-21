import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { autorun } from '../../../../../../base/common/observable.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ConfigurationRegistry } from '../../../../../../platform/configuration/common/configurationRegistry.js';
import { InMemoryConfigurationService } from '../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { getSingletonServiceDescriptors } from '../../../../../../platform/instantiation/common/extensions.js';
import { InstantiationService } from '../../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../../platform/instantiation/common/serviceCollection.js';
import { TestConfigurationService } from '../../../../../services/configuration/test/common/testServices.js';
import { IChatLayoutService } from '../../../common/widget/chatLayoutService.js';
import { ChatLayoutService } from '../../../browser/widget/chatLayoutService.js';
import '../../../browser/chat.shared.contribution.js';

suite('ChatLayoutService', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('max content width follows custom values, fill, and reset', async () => {
		using configuration = new TestConfigurationService();
		using layout = new ChatLayoutService(configuration);
		const widths: number[] = [];
		using binding = autorun(reader => { widths.push(layout.maxContentWidth.read(reader)); });
		await configuration.updateValue('chat.maxContentWidth', 840.5);
		await configuration.updateValue('chat.maxContentWidth', 0);
		assert.equal(JSON.parse((await configuration.read()).source)['chat.maxContentWidth'], 0);
		for (const invalid of [-1, '960', Number.NaN, Number.POSITIVE_INFINITY]) {
			await assert.rejects(configuration.updateValue('chat.maxContentWidth', invalid));
		}
		await configuration.updateValue('chat.maxContentWidth', undefined);
		assert.deepEqual(widths, [768, 840.5, Number.POSITIVE_INFINITY, 768]);
	});

	test('raw non-positive widths lift the cap while malformed values use the default', async () => {
		// Exercise layout independently of the settings editor's non-negative validation.
		const registry = new ConfigurationRegistry();
		registry.registerConfiguration<unknown>({ key: 'chat.maxContentWidth', defaultValue: 768, parse: value => value });
		using configuration = new InMemoryConfigurationService(registry);
		using layout = new ChatLayoutService(configuration);
		for (const [value, expected] of [[-1, Infinity], [0, Infinity], [420.5, 420.5], ['wide', 768], [NaN, 768]] as const) {
			await configuration.updateValue('chat.maxContentWidth', value);
			assert.equal(layout.maxContentWidth.get(), expected);
		}
	});

	test('the registered service requires configuration and follows persisted edits and resets', async () => {
		using store = new DisposableStore();
		const descriptor = getSingletonServiceDescriptors().find(([id]) => id === IChatLayoutService)!;
		assert.equal(descriptor[1].ctor, ChatLayoutService);
		const services = store.add(new InstantiationService(new ServiceCollection(descriptor)));
		assert.throws(() => services.get(IChatLayoutService), /configurationService/);
		const configuration = store.add(new TestConfigurationService({ source: '{ "chat.fontFamily": "serif", "chat.fontSize": 18, "unrelated": true }' }));
		services.registerInstance(IConfigurationService, configuration);
		const layout = services.get(IChatLayoutService);
		let current: readonly [string | null, number] | undefined;
		const binding = store.add(autorun(reader => { current = [layout.fontFamily.read(reader), layout.fontSize.read(reader)]; }));
		assert.deepEqual(current, ['serif', 18]);
		await configuration.updateValue('chat.fontSize', 21.5);
		assert.deepEqual(current, ['serif', 21.5]);
		assert.equal(JSON.parse((await configuration.read()).source)['chat.fontSize'], 21.5);
		await configuration.write('{ "chat.fontFamily": "Arial, sans-serif", "chat.fontSize": 24, "unrelated": true }');
		assert.deepEqual(current, ['Arial, sans-serif', 24]);
		for (const [key, value] of [['chat.fontFamily', 'serif\nmonospace'], ['chat.fontSize', 5], ['chat.fontSize', 101], ['chat.fontSize', '18']] as const) {
			await assert.rejects(configuration.updateValue(key, value));
			assert.deepEqual(current, ['Arial, sans-serif', 24]);
		}
		await configuration.updateValue('chat.fontFamily', undefined);
		await configuration.updateValue('chat.fontSize', undefined);
		assert.deepEqual(current, [null, 13]);
		assert.equal(JSON.parse((await configuration.read()).source).unrelated, true);
		binding.dispose();
		await configuration.updateValue('chat.fontSize', 22);
		assert.deepEqual(current, [null, 13]);
	});
});
