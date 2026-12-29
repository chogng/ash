import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { getWindows } from '../../../../../base/browser/window.js';
import { Event } from '../../../../../base/common/event.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { BrowserStorageService } from '../../../../services/storage/browser/storageService.js';
import { OnboardingScenarioService } from '../../browser/onboardingService.js';
import { registerOnboardingTargetProvider } from '../../browser/spotlight/onboardingTarget.js';
import { registerOnboardingScenario } from '../../common/onboardingRegistry.js';

suite('OnboardingScenarioService', () => {
	test('remembers completed inline hints across workspaces and resets only guide state in the current profile', () => {
		const dom = new JSDOM('<!doctype html><body><main></main></body>', { url: 'https://ash.invalid/' });
		try {
			const options = { ownerWindow: dom.window as unknown as Window, workspaceId: 'first', flushInterval: 0 };
			using services = new InstantiationService();
			using context = new ContextKeyService();
			using storage = new BrowserStorageService(options);
			services.registerInstance(IConfigurationService, { getValue: () => true, onDidChangeConfiguration: Event.None } as unknown as IConfigurationService);
			services.registerInstance(IContextKeyService, context);
			services.registerInstance(ILayoutService, { mainContainer: dom.window.document.querySelector('main')! } as ILayoutService);
			services.registerInstance(IStorageService, storage);
			using service = services.createInstance(OnboardingScenarioService);
			const id = 'test.inline';
			const changes: boolean[] = [];
			using listener = service.onDidChangeNudges(() => changes.push(service.shouldShowNudge(id)));
			assert.equal(service.shouldShowNudge(id), false);
			service.start();
			assert.equal(service.shouldShowNudge(id), true);
			service.markShown(id);
			assert.equal(service.shouldShowNudge(id), false);
			using restored = new BrowserStorageService({ ...options, workspaceId: 'second' });
			using other = new BrowserStorageService({ ...options, profileId: 'other' });
			assert.equal(restored.getBoolean('onboarding.shown.test.inline', StorageScope.PROFILE), true);
			assert.equal(other.getBoolean('onboarding.shown.test.inline', StorageScope.PROFILE), undefined);
			storage.store('unrelated', true, StorageScope.PROFILE, StorageTarget.USER);
			service.resetAll();
			assert.equal(storage.getBoolean('unrelated', StorageScope.PROFILE), true);
			assert.equal(service.shouldShowNudge(id), true);
			assert.deepEqual(changes, [true, false, true]);
		} finally {
			dom.window.close();
		}
	});

	test('starts a pending guide when its owned target appears', async () => {
		const dom = new JSDOM('<!doctype html><body><main><button id="target">Target</button></main></body>', { url: 'https://ash.invalid/' });
		const previousWindow = globalThis.window;
		const previousHTMLElement = globalThis.HTMLElement;
		Object.assign(globalThis, { window: dom.window, HTMLElement: dom.window.HTMLElement });
		getWindows();
		try {
			const container = dom.window.document.querySelector('main')!;
			using services = new InstantiationService();
			using context = new ContextKeyService();
			services.registerInstance(IConfigurationService, { getValue: () => true, onDidChangeConfiguration: Event.None } as unknown as IConfigurationService);
			services.registerInstance(IContextKeyService, context);
			services.registerInstance(ILayoutService, { mainContainer: container } as ILayoutService);
			using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'late', flushInterval: 0 });
			services.registerInstance(IStorageService, storage);
			using scenario = registerOnboardingScenario({ id: 'test.lateTarget', steps: [{ target: 'test.lateTarget.control', title: 'Late target', description: 'Appeared after startup' }] });
			using service = services.createInstance(OnboardingScenarioService);
			service.start();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(container.querySelector('[role="dialog"]'), null);
			using provider = registerOnboardingTargetProvider('test.lateTarget.control', () => dom.window.document.querySelector<HTMLElement>('#target')!);
			await new Promise<void>(resolve => {
				const observer = new dom.window.MutationObserver(() => {
					if (!container.querySelector('[role="dialog"]')) return;
					observer.disconnect();
					resolve();
				});
				observer.observe(container, { childList: true, subtree: true });
			});
			assert.equal(container.querySelector('[role="dialog"] h2')?.textContent, 'Late target');
			container.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click();
			await new Promise<void>(resolve => setImmediate(resolve));
		} finally {
			Object.assign(globalThis, { window: previousWindow, HTMLElement: previousHTMLElement });
			dom.window.close();
		}
	});

	test('shows an eligible guide once and saves its shown state', async () => {
		const dom = new JSDOM('<!doctype html><body><main><button id="target">Target</button></main></body>', { url: 'https://ash.invalid/' });
		const previousWindow = globalThis.window;
		const previousHTMLElement = globalThis.HTMLElement;
		Object.assign(globalThis, { window: dom.window, HTMLElement: dom.window.HTMLElement });
		getWindows();
		try {
			const container = dom.window.document.querySelector('main')!;
			const target = dom.window.document.querySelector<HTMLButtonElement>('#target')!;
			using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'automatic', flushInterval: 0 });
			using services = new InstantiationService();
			using context = new ContextKeyService();
			services.registerInstance(IConfigurationService, {
				getValue: () => true,
				onDidChangeConfiguration: Event.None,
			} as unknown as IConfigurationService);
			services.registerInstance(IContextKeyService, context);
			services.registerInstance(ILayoutService, { mainContainer: container } as ILayoutService);
			services.registerInstance(IStorageService, storage);
			using scenario = registerOnboardingScenario({
				id: 'test.automatic',
				steps: [{ target: 'test.automatic.target', title: 'Automatic', description: 'Follow this guide' }],
			});
			using targetProvider = registerOnboardingTargetProvider('test.automatic.target', () => target);
			using service = services.createInstance(OnboardingScenarioService);
			service.start();
			await new Promise<void>(resolve => {
				const observer = new dom.window.MutationObserver(() => {
					if (!container.querySelector('[role="dialog"]')) return;
					observer.disconnect();
					resolve();
				});
				observer.observe(container, { childList: true, subtree: true });
			});
			assert.equal(container.querySelector('[role="dialog"] h2')?.textContent, 'Automatic');
			assert.equal(service.shouldShowNudge('test.inline'), false);
			container.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click();
			await new Promise<void>(resolve => setImmediate(resolve));
			assert.equal(service.shouldShowNudge('test.inline'), true);
			assert.equal(service.hasBeenShown('test.automatic'), true);
			assert.equal(container.querySelectorAll('[role="dialog"]').length, 0);
		} finally {
			Object.assign(globalThis, { window: previousWindow, HTMLElement: previousHTMLElement });
			dom.window.close();
		}
	});
});
