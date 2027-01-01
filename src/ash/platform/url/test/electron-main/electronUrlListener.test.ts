import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { EnvironmentMainService, IEnvironmentMainService } from '../../../environment/electron-main/environmentMainService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ILogService, NullLoggerService } from '../../../log/common/log.js';
import { IURLService } from '../../common/url.js';
import { NativeURLService } from '../../common/urlService.js';
import { ElectronURLListener } from '../../electron-main/electronUrlListener.js';
import { parseProtocolUrl } from '../../electron-main/url.js';

function createServices() {
	const services = new InstantiationService();
	const urlService = new NativeURLService('ash');
	const environment = new EnvironmentMainService({
		appRoot: '/repo/ash',
		isBuilt: false,
		userDataPath: '/tmp/ash-user-data',
		profileRoot: '/tmp/ash-profile',
		rendererRoot: '/repo/ash/.build/desktop/renderer/ash',
		developmentLauncher: false,
	});
	services.registerInstance(IURLService, urlService);
	services.registerInstance(IEnvironmentMainService, environment);
	services.registerInstance(ILogService, new NullLoggerService());
	return {
		services,
		urlService,
		[Symbol.dispose]() {
			urlService.dispose();
			services.dispose();
		},
	};
}

suite('ElectronURLListener', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('buffers initial and early open-url events until flushed, retries unhandled URLs, and cleans up listeners', async () => {
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			using fixture = createServices();
			const appHost = new EventEmitter();
			const handled: string[] = [];
			let acceptUrls = false;
			using handler = fixture.urlService.registerHandler({
				handleURL: async (_uri, options) => {
					if (!acceptUrls) return false;
					handled.push(options?.originalUrl ?? '');
					return true;
				},
			});
			const initial = parseProtocolUrl('ash://publisher.ext/initial?code=1')!;
			using listener = fixture.services.createInstance(ElectronURLListener, {
				initialProtocolUrls: [initial],
				appHost,
				retryDelayMs: 100,
			});

			let prevented = 0;
			appHost.emit('open-url', { preventDefault: () => { prevented++; } }, 'ash://publisher.ext/early?code=2');
			appHost.emit('open-url', { preventDefault: () => { prevented++; } }, '://malformed');
			assert.equal(prevented, 2);
			assert.deepEqual(handled, []);

			await listener.flush();
			assert.deepEqual(handled, []);

			acceptUrls = true;
			mock.timers.tick(100);
			await new Promise(resolve => setImmediate(resolve));
			assert.deepEqual(handled, ['ash://publisher.ext/initial?code=1', 'ash://publisher.ext/early?code=2']);

			appHost.emit('open-url', { preventDefault: () => { prevented++; } }, 'ash://publisher.ext/live?code=3');
			await new Promise(resolve => setImmediate(resolve));
			assert.deepEqual(handled, [
				'ash://publisher.ext/initial?code=1',
				'ash://publisher.ext/early?code=2',
				'ash://publisher.ext/live?code=3',
			]);

			listener.dispose();
			assert.equal(appHost.listenerCount('open-url'), 0);
		} finally {
			mock.timers.reset();
		}
	});

	test('reports URL handler rejections through onError without throwing', async () => {
		using fixture = createServices();
		const appHost = new EventEmitter();
		const errors: unknown[] = [];
		using handler = fixture.urlService.registerHandler({
			handleURL: async () => { throw new Error('url boom'); },
		});
		using listener = fixture.services.createInstance(ElectronURLListener, {
			initialProtocolUrls: [parseProtocolUrl('ash://publisher.ext/fail')!],
			appHost,
			onError: error => errors.push(error),
		});

		await listener.flush();
		appHost.emit('open-url', { preventDefault: () => { } }, 'ash://publisher.ext/live-fail');
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(errors.length, 2);
		assert.match(String(errors[0]), /url boom/);
		assert.match(String(errors[1]), /url boom/);
	});
});
