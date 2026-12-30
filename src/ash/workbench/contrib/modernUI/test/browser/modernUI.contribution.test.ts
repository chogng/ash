import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { h } from '../../../../../base/browser/dom.js';
import { DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { INativeHostApi } from '../../../../../platform/native/common/nativeHost.js';
import type { AuxiliaryWindowOpenOptions, IAuxiliaryWindow, IAuxiliaryWindowService as IAuxiliaryWindowServiceContract } from '../../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import type { WorkbenchLayoutStyle } from '../../../../common/configuration.js';
import type { Position as PanelPosition, IWorkbenchLayoutService as IWorkbenchLayoutServiceContract } from '../../../../services/layout/browser/layoutService.js';

const browserEnvironment = new JSDOM('<!doctype html><body></body>');
Object.defineProperty(globalThis, 'window', { configurable: true, value: browserEnvironment.window });
Object.defineProperty(globalThis, 'document', { configurable: true, value: browserEnvironment.window.document });

const { Emitter, Event } = await import('../../../../../base/common/event.js');
const { Disposable } = await import('../../../../../base/common/lifecycle.js');
const { IConfigurationService } = await import('../../../../../platform/configuration/common/configuration.js');
const { InstantiationService } = await import('../../../../../platform/instantiation/common/instantiationService.js');
const { NullLoggerService } = await import('../../../../../platform/log/common/log.js');
const { createColorTheme, darkColorTheme } = await import('../../../../../platform/theme/common/colorTheme.js');
const { IThemeService } = await import('../../../../../platform/theme/common/themeService.js');
const { TestThemeService } = await import('../../../../../platform/theme/test/common/testThemeService.js');
const { WorkbenchConfiguration } = await import('../../../../common/configuration.js');
await import('../../../../common/theme.js');
const { WorkbenchContributionsRegistry, WorkbenchPhase } = await import('../../../../common/contributions.js');
const { IAuxiliaryWindowService } = await import('../../../../services/auxiliaryWindow/browser/auxiliaryWindowService.js');
const { TestConfigurationService: WorkbenchConfigurationService } = await import('../../../../services/configuration/test/common/testServices.js');
const { IWorkbenchLayoutService, Position } = await import('../../../../services/layout/browser/layoutService.js');
const { ILifecycleService } = await import('../../../../services/lifecycle/common/lifecycle.js');
const { AbstractLifecycleService } = await import('../../../../services/lifecycle/common/lifecycleService.js');
const { BrowserStorageService } = await import('../../../../services/storage/browser/storageService.js');
const { BrowserLayoutService } = await import('../../../../../platform/layout/browser/layoutService.js');
const { DEFAULT_SCROLLBAR_SIZE, ScrollableElement, setGlobalDefaultScrollbarSize } = await import('../../../../../base/browser/ui/scrollbar/scrollableElement.js');
await import('../../browser/modernUI.contribution.js');

class TestLifecycleService extends AbstractLifecycleService { }

class TestWorkbenchLayoutService extends BrowserLayoutService implements IWorkbenchLayoutServiceContract {
	declare readonly _serviceBrand: undefined;
	public readonly styles: WorkbenchLayoutStyle[] = [];
	public readonly onDidChangePartVisibility = Event.None;
	readonly onDidChangePanelPosition = Event.None;
	getSideBarPosition(): PanelPosition { return Position.LEFT; }
	getPanelPosition(): PanelPosition { return Position.BOTTOM; }
	setPanelPosition(): void { }

	constructor(container: HTMLElement) { super({ root: container }); }
	isPartVisible(): boolean { return false; }
	hasFocus(): boolean { return false; }
	getVisibleNeighborPart(): undefined { return undefined; }
	readonly onDidChangeAuxiliaryBarMaximized = Event.None;
	isAuxiliaryBarMaximized(): boolean { return false; }
	isEditorHiddenByChat(): boolean { return false; }
	setEditorHiddenByChat(): void { }
	toggleMaximizedAuxiliaryBar(): void { }
	setAuxiliaryBarMaximized(): boolean { return false; }
	isPanelMaximized(): boolean { return false; }
	toggleMaximizedPanel(): void { }
	showPart(): void { }
	hidePart(): void { }
	getPartSize() { return { width: 0, height: 0 }; }
	setPartSize(): void { }

	public setLayoutStyle(style: WorkbenchLayoutStyle): void {
		if (this.styles.at(-1) !== style) this.styles.push(style);
	}
}

class TestAuxiliaryWindowService extends Disposable implements IAuxiliaryWindowServiceContract {
	declare readonly _serviceBrand: undefined;
	private readonly openEmitter = this._register(new Emitter<IAuxiliaryWindow>());
	public readonly onDidOpenWindow = this.openEmitter.event;

	public publish(window: IAuxiliaryWindow): void {
		this.openEmitter.fire(window);
	}

	public open(_options?: AuxiliaryWindowOpenOptions): Promise<IAuxiliaryWindow> {
		throw new Error('Not implemented');
	}

	public getWindow(_id: number): IAuxiliaryWindow | undefined {
		return undefined;
	}
}

test('Modern UI contribution starts at restore and owns live window layout style', () => exerciseLayoutStyle('open'));
test('Modern UI leaves window styles alone during shutdown', () => exerciseLayoutStyle('close'));
test('Modern UI applies settings received while a failed shutdown was pending', () => exerciseLayoutStyle('recover'));

async function exerciseLayoutStyle(lifetime: 'open' | 'close' | 'recover'): Promise<void> {
	const dom = new JSDOM('<!doctype html><body><aside></aside></body>', { url: 'https://ash.test/' });
	const auxiliaryContainer = dom.window.document.querySelector('aside');
	assert.ok(auxiliaryContainer);
	using configuration = new WorkbenchConfigurationService();
	using auxiliaryWindows = new TestAuxiliaryWindowService();
	using layout = new TestWorkbenchLayoutService(h(dom.window.document, 'main'));
	using storage = new BrowserStorageService({ ownerWindow: dom.window as unknown as Window, workspaceId: 'modern-ui', flushInterval: 0 });
	using lifecycle = new TestLifecycleService(undefined, new NullLoggerService(), storage);
	using themes = new TestThemeService(darkColorTheme);
	dom.window.document.body.append(layout.mainContainer);
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IWorkbenchLayoutService, layout);
	services.registerInstance(IAuxiliaryWindowService, auxiliaryWindows);
	services.registerInstance(ILifecycleService, lifecycle);
	services.registerInstance(IThemeService, themes);
	using closeEmitter = new Emitter<void>();
	const auxiliaryWindow = {
		id: 1,
		window: dom.window,
		container: auxiliaryContainer,
		onDidLayout: Event.None,
		onBeforeUnload: Event.None,
		onDidClose: closeEmitter.event,
		layout(): void { },
		dispose(): void { closeEmitter.fire(); },
		[Symbol.dispose](): void { closeEmitter.fire(); },
	} as unknown as IAuxiliaryWindow;

	using host = WorkbenchContributionsRegistry.createHost(services);
	host.advance(WorkbenchPhase.BlockStartup);
	assert.deepEqual(layout.styles, []);

	host.advance(WorkbenchPhase.BlockRestore);
	assert.deepEqual(layout.styles, ['modern']);
	assert.equal(layout.mainContainer.dataset.layoutStyle, 'modern');
	assert.equal(layout.mainContainer.classList.contains('modern-ui'), true);
	auxiliaryWindows.publish(auxiliaryWindow);
	assert.equal(auxiliaryContainer.dataset.layoutStyle, 'modern');
	assert.equal(auxiliaryContainer.classList.contains('modern-ui'), true);
	for (const container of [layout.mainContainer, auxiliaryContainer]) {
		assert.equal(container.classList.contains('ash-connected-pane-tabs'), true);
		assert.equal(container.classList.contains('ash-uppercase-view-headers'), false);
	}
	await configuration.updateValue(WorkbenchConfiguration.modernUIDensity, 'compact');
	await configuration.updateValue(WorkbenchConfiguration.modernUIUppercaseViewHeaders, true);
	for (const container of [layout.mainContainer, auxiliaryContainer]) {
		assert.equal(container.classList.contains('modern-ui-compact'), true);
		assert.equal(container.classList.contains('ash-uppercase-view-headers'), true);
	}
	using scrollable = new ScrollableElement(layout.mainContainer, { direction: 'vertical' });
	using auxiliaryScrollable = new ScrollableElement(auxiliaryContainer, { direction: 'vertical' });
	using explicit = new ScrollableElement(auxiliaryContainer, { direction: 'vertical', scrollbarSize: 14 });
	assert.equal(scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '8px');
	const sidebarColor = () => layout.mainContainer.style.getPropertyValue('--ash-modern-sideBar-surface');
	assert.equal(sidebarColor(), '');
	themes.setColorTheme(createColorTheme({
		id: 'sidebar-customization', label: 'Sidebar customization', colorScheme: darkColorTheme.colorScheme,
		colorOverrides: { 'sideBar.background': '#000000', 'modernSideBar.background': '#ffffff80' },
	}));
	assert.equal(sidebarColor(), '#808080');

	await configuration.updateValue(WorkbenchConfiguration.modernUI, false);
	assert.deepEqual(layout.styles, ['modern', 'flat']);
	assert.equal(layout.mainContainer.dataset.layoutStyle, 'flat');
	assert.equal(layout.mainContainer.classList.contains('modern-ui'), false);
	assert.equal(auxiliaryContainer.dataset.layoutStyle, 'flat');
	assert.equal(auxiliaryContainer.classList.contains('modern-ui'), false);
	for (const container of [layout.mainContainer, auxiliaryContainer]) {
		assert.equal(container.classList.contains('modern-ui-compact'), false);
		assert.equal(container.classList.contains('ash-uppercase-view-headers'), false);
	}
	assert.equal(sidebarColor(), '');
	assert.equal(scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '10px');
	assert.equal(auxiliaryScrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '10px');
	assert.equal(explicit.element.style.getPropertyValue('--ash-scrollbar-size'), '14px');
	await configuration.updateValue(WorkbenchConfiguration.modernUI, true);
	assert.equal(sidebarColor(), '#808080');
	assert.equal(scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '8px');
	assert.equal(auxiliaryScrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '8px');

	try {
		if (lifetime === 'recover') {
			using listener = lifecycle.onWillShutdown(event => event.join(async () => {
				await configuration.updateValue(WorkbenchConfiguration.modernUI, false);
				assert.equal(layout.mainContainer.dataset.layoutStyle, 'modern');
				throw new Error('Test shutdown failure');
			}, 'Test shutdown participant'));
			await assert.rejects(lifecycle.shutdown('windowClose'));
			assert.deepEqual(layout.styles, ['modern', 'flat', 'modern', 'flat']);
			assert.equal(layout.mainContainer.dataset.layoutStyle, 'flat');
			assert.equal(auxiliaryContainer.dataset.layoutStyle, 'flat');
			assert.equal(sidebarColor(), '');
		}
		const shuttingDown = lifetime === 'close';
		if (shuttingDown) {
			await lifecycle.shutdown('windowClose');
			await configuration.updateValue(WorkbenchConfiguration.modernUI, false);
			themes.setColorTheme(darkColorTheme);
			assert.deepEqual(layout.styles, ['modern', 'flat', 'modern']);
		}
		host.dispose();
		assert.equal(sidebarColor(), shuttingDown ? '#808080' : '');
		assert.equal(scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), shuttingDown ? '8px' : '10px');
		for (const container of [layout.mainContainer, auxiliaryContainer]) {
			assert.equal(container.dataset.layoutStyle, shuttingDown ? 'modern' : undefined);
			assert.equal(container.classList.contains('modern-ui'), shuttingDown);
		}
	} finally {
		setGlobalDefaultScrollbarSize(DEFAULT_SCROLLBAR_SIZE);
		dom.window.close();
	}
}

async function createFrostedGlassFixture(store: DisposableStore, isSessionsWindow: boolean) {
	const { FrostedGlassContribution } = await import('../../electron-browser/frostedGlass.contribution.js');
	const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
	const { AccessibilityService } = await import('../../../../../platform/accessibility/browser/accessibilityService.js');
	const { IsSessionsWindowContext } = await import('../../../../common/contextkeys.js');
	const root = document.createElement('main');
	const configuration = store.add(new WorkbenchConfigurationService());
	const windows = store.add(new TestAuxiliaryWindowService());
	const layout = store.add(new TestWorkbenchLayoutService(root));
	const themes = store.add(new TestThemeService(darkColorTheme));
	const contexts = store.add(new ContextKeyService());
	IsSessionsWindowContext.bindTo(contexts).set(isSessionsWindow);
	const accessibility = store.add(new AccessibilityService({ root, contextKeyService: contexts, configurationService: configuration }));
	const log = store.add(new NullLoggerService());
	const changes = store.add(new Emitter<boolean>());
	const host = {
		isGPUCompositingEnabled: async () => false,
		onDidChangeGPUCompositing: changes.event,
	} as unknown as import('../../../../../platform/native/common/nativeHost.js').INativeHostApi;
	const createGlass = () => store.add(new FrostedGlassContribution(host, layout, windows, configuration, contexts, themes, accessibility, log));
	const opacity = () => root.style.getPropertyValue('--ash-glass-opacity');
	return { root, configuration, themes, changes, createGlass, opacity };
}

test('frosted glass prioritizes live GPU updates and respects theme and transparency preferences', async () => {
	const { highContrastDarkColorTheme } = await import('../../../../../platform/theme/common/colorTheme.js');
	using store = new DisposableStore();
	const { configuration, themes, changes, createGlass, opacity } = await createFrostedGlassFixture(store, false);
	createGlass();
	assert.equal(opacity(), '');
	changes.fire(true);
	await Promise.resolve();
	assert.equal(opacity(), '80%');
	await configuration.updateValue(WorkbenchConfiguration.modernUIFrostedGlassOpacity, 65);
	assert.equal(opacity(), '65%');
	themes.setColorTheme(highContrastDarkColorTheme);
	assert.equal(opacity(), '');
	themes.setColorTheme(darkColorTheme);
	await configuration.updateValue('workbench.reduceTransparency', 'on');
	assert.equal(opacity(), '');
	await configuration.updateValue('workbench.reduceTransparency', 'off');
	assert.equal(opacity(), '65%');
	await configuration.updateValue(WorkbenchConfiguration.modernUI, false);
	assert.equal(opacity(), '');
	await configuration.updateValue(WorkbenchConfiguration.modernUI, true);
	assert.equal(opacity(), '65%');
});

test('Agents window frosted glass ignores Modern UI changes and follows its own settings', async () => {
	using store = new DisposableStore();
	const { root, configuration, changes, createGlass, opacity } = await createFrostedGlassFixture(store, true);
	await configuration.updateValue(WorkbenchConfiguration.modernUI, false);
	const glass = createGlass();
	changes.fire(true);
	assert.equal(opacity(), '80%');
	const setProperty = mock.method(root.style, 'setProperty');
	store.add(toDisposable(() => setProperty.mock.restore()));
	await configuration.updateValue(WorkbenchConfiguration.modernUI, true);
	await configuration.updateValue(WorkbenchConfiguration.modernUI, false);
	assert.equal(setProperty.mock.callCount(), 0);
	assert.equal(opacity(), '80%');
	await configuration.updateValue(WorkbenchConfiguration.modernUIFrostedGlassOpacity, 75);
	assert.equal(opacity(), '75%');
	await configuration.updateValue(WorkbenchConfiguration.modernUIFrostedGlass, false);
	assert.equal(opacity(), '');
	await configuration.updateValue(WorkbenchConfiguration.modernUIFrostedGlass, true);
	assert.equal(opacity(), '75%');
	glass.dispose();
	assert.equal(opacity(), '');
	assert.equal(root.classList.contains('ash-frosted-glass'), false);
});

async function createWindowMaterialFixture(store: DisposableStore, setWindowMaterial: INativeHostApi['setWindowMaterial']) {
	const { WindowMaterialContribution } = await import('../../electron-browser/windowMaterial.contribution.js');
	const { ContextKeyService } = await import('../../../../../platform/contextkey/browser/contextKeyService.js');
	const { AccessibilityService } = await import('../../../../../platform/accessibility/browser/accessibilityService.js');
	const { lightColorTheme } = await import('../../../../../platform/theme/common/colorTheme.js');
	const { SessionsConfiguration } = await import('../../../../services/sessions/common/configuration.js');
	const dom = new JSDOM('<main><div data-window-material-sidebar></div></main>');
	store.add(toDisposable(() => dom.window.close()));
	const doc = dom.window.document;
	const root = doc.querySelector('main')!;
	const frame = root.firstElementChild!;
	let resize: ((width: number) => void) | undefined;
	Object.defineProperty(dom.window, 'ResizeObserver', {
		value: class {
			constructor(private readonly callback: (entries: unknown[]) => void) { }
			observe(element: Element): void {
				if (element === frame) resize = width => this.callback([{ borderBoxSize: [{ inlineSize: width, blockSize: 600 }] }]);
			}
			disconnect(): void { resize = undefined; }
		}
	});
	const config = store.add(new WorkbenchConfigurationService());
	const layout = store.add(new TestWorkbenchLayoutService(root));
	const themes = store.add(new TestThemeService(lightColorTheme));
	const contexts = store.add(new ContextKeyService());
	const accessibility = store.add(new AccessibilityService({ root, contextKeyService: contexts, configurationService: config }));
	const log = store.add(new NullLoggerService());
	const zoom = store.add(new Emitter<number>());
	const host = { _serviceBrand: undefined, setWindowMaterial, onDidChangeZoomLevel: zoom.event };
	const setting = SessionsConfiguration.sidebarMica;
	const material = store.add(new WindowMaterialContribution(setting, host, layout, config, themes, accessibility, log));
	const active = () => doc.documentElement.dataset.windowMaterial;
	return { dom, doc, config, themes, zoom, setting, material, active, get resize() { return resize; } };
}

test('window material follows the docked frame, theme, zoom and accessibility and ignores stale replies', async () => {
	const { highContrastDarkColorTheme, lightColorTheme } = await import('../../../../../platform/theme/common/colorTheme.js');
	const { DeferredPromise } = await import('../../../../../base/common/async.js');
	using store = new DisposableStore();
	const calls: unknown[] = [];
	const first = new DeferredPromise<'appkit-sidebar'>();
	const fixture = await createWindowMaterialFixture(store, async options => {
		calls.push(options);
		if (calls.length === 1) return first.p;
		return options ? 'appkit-sidebar' : 'none';
	});
	const { dom, doc, config, themes, zoom, setting, material, active } = fixture;
	assert.equal(calls.length, 0);
	await config.updateValue(setting, true);
	fixture.resize!(300);
	assert.equal(active(), undefined);
	assert.deepEqual(calls[0], { sidebarWidth: 300, dark: false });
	await config.updateValue(setting, false);
	await first.complete('appkit-sidebar');
	await Promise.resolve();
	assert.equal(active(), undefined);
	assert.equal(calls.at(-1), null);
	await config.updateValue(setting, true);
	fixture.resize!(240);
	await Promise.resolve();
	assert.equal(active(), 'appkit-sidebar');
	const mutations = new dom.window.MutationObserver(() => { });
	mutations.observe(doc.documentElement, { attributeFilter: ['data-window-material'] });
	themes.setColorTheme(darkColorTheme);
	fixture.resize!(280);
	zoom.fire(1);
	await Promise.resolve();
	assert.equal(mutations.takeRecords().length, 0);
	mutations.disconnect();
	assert.deepEqual(calls.slice(-3), [
		{ sidebarWidth: 240, dark: true },
		{ sidebarWidth: 280, dark: true },
		{ sidebarWidth: 280, dark: true },
	]);
	fixture.resize!(0);
	assert.equal(active(), undefined);
	assert.equal(calls.at(-1), null);
	fixture.resize!(260);
	await Promise.resolve();
	assert.equal(active(), 'appkit-sidebar');
	themes.setColorTheme(highContrastDarkColorTheme);
	assert.equal(active(), undefined);
	themes.setColorTheme(lightColorTheme);
	fixture.resize!(280);
	await config.updateValue('workbench.reduceTransparency', 'on');
	assert.equal(active(), undefined);
	assert.equal(calls.at(-1), null);
	await config.updateValue('workbench.reduceTransparency', 'off');
	fixture.resize!(280);
	await Promise.resolve();
	assert.equal(active(), 'appkit-sidebar');
	material.dispose();
	assert.equal(calls.at(-1), null);
	assert.equal(active(), undefined);
	assert.equal(fixture.resize, undefined);
});

test('Mica stays behind the opaque sidebar until paint and a quick re-enable cancels removal', async () => {
	using store = new DisposableStore();
	const calls: string[] = [];
	const fixture = await createWindowMaterialFixture(store, async options => {
		const material = options ? 'mica' : 'none';
		calls.push(material);
		return material;
	});
	const { dom, config, setting, active, material } = fixture;
	const frames: FrameRequestCallback[] = [];
	dom.window.requestAnimationFrame = callback => frames.push(callback);
	const enable = async () => {
		await config.updateValue(setting, true);
		fixture.resize!(300);
		await Promise.resolve();
	};
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		await enable();
		assert.equal(active(), 'mica');
		await config.updateValue(setting, false);
		assert.equal(active(), undefined);
		assert.deepEqual(calls, ['mica']);
		frames.shift()!(0);
		assert.deepEqual(calls, ['mica']);
		await enable();
		mock.timers.tick(1000);
		assert.equal(active(), 'mica');
		assert.deepEqual(calls, ['mica', 'mica']);

		await config.updateValue(setting, false);
		frames.shift()!(0);
		mock.timers.tick(1000);
		assert.equal(active(), undefined);
		assert.deepEqual(calls, ['mica', 'mica', 'none']);

		await enable();
		assert.equal(active(), 'mica');
		await config.updateValue(setting, false);
		material.dispose();
		assert.equal(calls.at(-1), 'none');
		frames.shift()!(0);
		mock.timers.tick(1000);
		assert.deepEqual(calls.slice(3), ['mica', 'none']);
	} finally {
		mock.timers.reset();
	}
});
