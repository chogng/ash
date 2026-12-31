import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { DeferredPromise } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { DesktopMobileAccess } from '../../node/desktopMobileAccess.js';

suite('Desktop mobile access', () => {
	const host = { root: '/unused', createRoot: false, attach: async () => assert.fail('Unexpected Web attachment') };

	test('the renderer cannot supply certificates, a listener on all interfaces or a workspace', async () => {
		using access = new DesktopMobileAccess('/unused', () => { throw new Error('Unexpected host lookup'); }, {});
		await assert.rejects(access.call('window:1', 'start', { workspace: '/' }), TypeError);
		await assert.rejects(access.call('window:1', 'startHttps', { cert: '/cert', key: '/key' }), TypeError);
		for (const origin of ['http://127.0.0.1:5175', 'https://0.0.0.0', 'https://[::]', 'https://host/path']) {
			await assert.rejects(access.call('window:1', 'startHttps', origin), /HTTPS/);
			await assert.rejects(access.call('window:1', 'startTunnel', { origin, relay: 'ssh' }), /HTTPS/);
		}
	});

	test('hosted access needs a release endpoint and native consent and accepts no renderer settings', async () => {
		const origin = 'https://phone.example.test';
		using disabled = new DesktopMobileAccess('/unused', () => assert.fail('Missing release configuration'), { ASH_CLOUD_MOBILE_ORIGIN: origin });
		await assert.rejects(disabled.call('window:1', 'startCloud'), /unavailable/);
		assert.deepEqual(await disabled.call('window:1', 'status'), { state: 'inactive', configured: false });
		let prompts = 0;
		using access = new DesktopMobileAccess('/unused', () => ({
			...host, onDidRetire: Event.None,
			confirm: async (url, relay) => {
				prompts++;
				assert.equal(url, origin);
				assert.equal(relay, 'cloud');
				return false;
			},
			selectCertificate: async () => assert.fail('Unexpected certificate picker'),
		}), {}, undefined, origin);
		await assert.rejects(access.call('window:1', 'startCloud', 'https://other.example.test'), TypeError);
		assert.deepEqual(await access.call('window:1', 'startCloud'), { state: 'inactive', cloud: true, configured: false });
		assert.equal(prompts, 1);
	});

	test('only a validated proxy and relay pair reaches native consent', async () => {
		const origin = 'https://phone.example.test';
		let prompts = 0;
		using access = new DesktopMobileAccess('/unused', () => ({
			...host, onDidRetire: Event.None,
			confirm: async (url, relay) => {
				prompts++;
				assert.equal(url, origin);
				assert.deepEqual(relay, { alias: 'home', port: 5478 });
				return false;
			},
			selectCertificate: async () => assert.fail('The proxy owns its TLS certificate'),
		}), {}, { connectMobileTunnel: async () => assert.fail('Missing consent') });
		for (const input of [{ origin, relay: '-proxy' }, { origin, relay: 'home', gatewayPort: 3000 }, { origin, relay: 'home', ssh: '/bin/other' }]) {
			await assert.rejects(access.call('window:1', 'startTunnel', input), TypeError);
		}
		assert.deepEqual(await access.call('window:1', 'startTunnel', { origin, relay: 'Home:5478' }), { state: 'inactive', configured: false });
		assert.equal(prompts, 1);
	});

	test('a retired window cannot publish after delayed native consent or cancel another lease', async () => {
		using retired = new Emitter<void>();
		const firstConsent = new DeferredPromise<boolean>();
		const secondConsent = new DeferredPromise<boolean>();
		using access = new DesktopMobileAccess('/unused', context => ({
			...host, onDidRetire: retired.event, confirm: () => context === 'window:1' ? firstConsent.p : secondConsent.p,
			selectCertificate: async () => assert.fail('Stale consent'),
		}), {});
		const first = access.call('window:1', 'startHttps', 'https://desktop.test');
		assert.deepEqual(await access.call('window:2', 'stop'), { state: 'otherWindow' });
		assert.deepEqual(await access.call('window:1', 'status'), { state: 'starting' });
		retired.fire();
		assert.deepEqual(await access.call('window:1', 'status'), { state: 'inactive', configured: false });
		const second = access.call('window:2', 'start');
		await firstConsent.complete(true);
		await first;
		assert.deepEqual(await access.call('window:2', 'status'), { state: 'starting' });
		await secondConsent.complete(false);
		await second;
		assert.deepEqual(await access.call('window:2', 'status'), { state: 'inactive', configured: false });
	});

	test('canceling either picker never starts a listener', async () => {
		for (const cancel of ['cert', 'key']) {
			const selected: string[] = [];
			using access = new DesktopMobileAccess('/unused', () => ({
				...host, onDidRetire: Event.None, confirm: async () => true,
				selectCertificate: async kind => { selected.push(kind); return kind === cancel ? undefined : 'unused'; },
			}), {});
			assert.deepEqual(await access.call('window:1', 'startHttps', 'https://desktop.test'), { state: 'inactive', configured: false });
			assert.deepEqual(selected, cancel === 'cert' ? ['cert'] : ['cert', 'key']);
		}
	});
});
