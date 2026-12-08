import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { h } from '../../../../../base/browser/dom.js';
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
		this.styles.push(style);
	}
}

class TestAuxiliaryWindowService extends Disposable implements IAuxiliaryWindowServiceContract {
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

	await configuration.updateValue(WorkbenchConfiguration.layoutStyle, 'flat');
	assert.deepEqual(layout.styles, ['modern', 'flat']);
	assert.equal(layout.mainContainer.dataset.layoutStyle, 'flat');
	assert.equal(layout.mainContainer.classList.contains('modern-ui'), false);
	assert.equal(auxiliaryContainer.dataset.layoutStyle, 'flat');
	assert.equal(auxiliaryContainer.classList.contains('modern-ui'), false);
	assert.equal(sidebarColor(), '');
	assert.equal(scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '10px');
	assert.equal(auxiliaryScrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '10px');
	assert.equal(explicit.element.style.getPropertyValue('--ash-scrollbar-size'), '14px');
	await configuration.updateValue(WorkbenchConfiguration.layoutStyle, 'modern');
	assert.equal(sidebarColor(), '#808080');
	assert.equal(scrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '8px');
	assert.equal(auxiliaryScrollable.element.style.getPropertyValue('--ash-scrollbar-size'), '8px');

	try {
		if (lifetime === 'recover') {
			using listener = lifecycle.onWillShutdown(event => event.join(async () => {
				await configuration.updateValue(WorkbenchConfiguration.layoutStyle, 'flat');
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
			await configuration.updateValue(WorkbenchConfiguration.layoutStyle, 'flat');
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
