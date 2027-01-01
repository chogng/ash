import assert from 'node:assert/strict';
import { suiteTeardown, test } from 'mocha';
import { JSDOM } from 'jsdom';
import { Dimension } from '../../../base/browser/dom.js';
import { getWindowId } from '../../../base/browser/window.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { DisposableTracker, installDisposableTracker } from '../../../base/common/lifecycle.js';
import { isMacintosh } from '../../../base/common/platform.js';
import { IMenuService } from '../../../platform/actions/common/actions.js';
import { MenuService } from '../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService } from '../../../platform/contextview/browser/contextView.js';
import { ContextViewService } from '../../../platform/contextview/browser/contextViewService.js';
import { HoverService, IHoverService } from '../../../platform/hover/browser/hoverService.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import type { INativeHostApi, IWindowControlsOptions } from '../../../platform/native/common/nativeHost.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { lightColorTheme } from '../../../platform/theme/common/colorTheme.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';
import { TestThemeService } from '../../../platform/theme/test/common/testThemeService.js';
import { getMacOSWindowControlsPosition } from '../../../platform/window/common/window.js';
import { WorkbenchConfiguration } from '../../../workbench/common/configuration.js';
import { INativeHostService } from '../../../workbench/common/services.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { TestConfigurationService } from '../../../workbench/services/configuration/test/common/testServices.js';
import { IWorkbenchEnvironmentService } from '../../../workbench/services/environment/common/environmentService.js';
import { BrowserStorageService } from '../../../workbench/services/storage/browser/storageService.js';
import { registerTestComponentServices } from '../../../workbench/test/common/testEditorServices.js';
import { registerTestTitlebarServices } from '../../../workbench/test/common/testTitlebarServices.js';

const environment = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
const previous = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
	window: environment.window,
	document: environment.window.document,
	Node: environment.window.Node,
	Element: environment.window.Element,
	HTMLElement: environment.window.HTMLElement,
	navigator: environment.window.navigator,
})) {
	previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
	Object.defineProperty(globalThis, name, { configurable: true, value });
}
suiteTeardown(() => {
	environment.window.close();
	for (const [name, descriptor] of previous) {
		if (descriptor) Object.defineProperty(globalThis, name, descriptor);
		else Reflect.deleteProperty(globalThis, name);
	}
});

const { SessionsNativeTitlebarPart } = await import('../../electron-browser/titleService.js');
getWindowId(environment.window as unknown as Window);

for (const osRelease of ['24.0.0', '25.0.0']) {
	test(`SessionsNativeTitlebarPart aligns window controls across densities and zoom levels (Darwin ${osRelease})`, async () => {
		const tracker = new DisposableTracker();
		using tracking = installDisposableTracker(tracker);
		{
			using services = new InstantiationService();
			using themes = new TestThemeService(lightColorTheme);
			using configuration = new TestConfigurationService({
				[WorkbenchConfiguration.modernUIDensity]: 'default',
			});
			using commands = new CommandService(services);
			using contextKeys = new ContextKeyService();
			using storage = new BrowserStorageService({ ownerWindow: environment.window as unknown as Window, workspaceId: 'sessions-titlebar-test', flushInterval: 0 });
			using zoomChanges = new Emitter<number>();
			const updates: IWindowControlsOptions[] = [];
			let zoomLevel = 0;

			services.registerInstance(IThemeService, themes);
			services.registerInstance(IConfigurationService, configuration);
			services.registerInstance(IStorageService, storage);
			services.registerInstance(IContextKeyService, contextKeys);
			services.registerInstance(ICommandService, commands);
			services.registerInstance(IMenuService, new MenuService(commands, contextKeys));
			const contextMenus: IContextMenuService = {
				_serviceBrand: undefined,
				contextMenuStyle: 'custom',
				onDidShowContextMenu: Event.None,
				onDidHideContextMenu: Event.None,
				showContextMenu() { },
				hideContextMenu() { },
			};
			services.registerInstance(IContextMenuService, contextMenus);
			using views = new ContextViewService(environment.window.document.body);
			using hover = new HoverService(configuration, views, contextMenus);
			services.registerInstance(IHoverService, hover);
			services.registerInstance(IWorkbenchEnvironmentService, {
				_serviceBrand: undefined,
				isBuilt: false,
				osRelease,
				webviewExternalEndpoint: '',
				argvResource: undefined as never,
			});
			services.registerInstance(INativeHostService, {
				getZoomLevel: async () => zoomLevel,
				onDidChangeZoomLevel: (listener: (level: number) => void) => zoomChanges.event(listener),
				onDidChangeAuxiliaryWindowState: () => ({ dispose() { } }),
				updateWindowControls: async (options: IWindowControlsOptions) => { updates.push(options); },
			} as unknown as INativeHostApi);
			registerTestComponentServices(services, environment.window.document);
			registerTestTitlebarServices(services);

			const container = environment.window.document.createElement('div');
			environment.window.document.body.append(container);
			try {
				using titlebar = services.createInstance(SessionsNativeTitlebarPart, container, isMacintosh ? 'actions-only' : 'application-menu');
				const heightUpdates = () => updates.filter(entry => entry.height !== undefined);

				const observed = [];
				for (const level of [0, 1, -1]) {
					zoomLevel = level;
					zoomChanges.fire(level);
					for (const density of ['default', 'compact', 'default'] as const) {
						await configuration.updateValue(WorkbenchConfiguration.modernUIDensity, density);
						titlebar.layout(new Dimension(1000, titlebar.minimumHeight));
						const latest = heightUpdates().at(-1);
						assert.ok(latest?.height !== undefined);
						const beforeDuplicate = heightUpdates().length;
						titlebar.layout(new Dimension(1000, titlebar.minimumHeight));
						observed.push({
							height: latest.height,
							position: isMacintosh
								? getMacOSWindowControlsPosition(latest.height, osRelease, latest.horizontalInset)
								: undefined,
							redundantUpdates: heightUpdates().length - beforeDuplicate,
						});
					}
				}

				if (isMacintosh) {
					const x = osRelease === '24.0.0' ? 10 : 11;
					const y = osRelease === '24.0.0' ? 14 : 15;
					const xZoomIn = osRelease === '24.0.0' ? 14 : 15;
					const yZoomIn = osRelease === '24.0.0' ? 18 : 19;
					const xZoomOut = osRelease === '24.0.0' ? 7 : 8;
					const yZoomOut = osRelease === '24.0.0' ? 10 : 11;
					assert.deepEqual(observed, [
						{ height: 44, position: { x, y }, redundantUpdates: 0 },
						{ height: 35, position: { x, y: y - 5 }, redundantUpdates: 0 },
						{ height: 44, position: { x, y }, redundantUpdates: 0 },
						{ height: 53, position: { x: xZoomIn, y: yZoomIn }, redundantUpdates: 0 },
						{ height: 42, position: { x: xZoomIn, y: yZoomIn - 5 }, redundantUpdates: 0 },
						{ height: 53, position: { x: xZoomIn, y: yZoomIn }, redundantUpdates: 0 },
						{ height: 37, position: { x: xZoomOut, y: yZoomOut }, redundantUpdates: 0 },
						{ height: 29, position: { x: xZoomOut, y: yZoomOut - 4 }, redundantUpdates: 0 },
						{ height: 37, position: { x: xZoomOut, y: yZoomOut }, redundantUpdates: 0 },
					]);
				} else {
					assert.deepEqual(observed.map(entry => [entry.height, entry.redundantUpdates]), [
						[44, 0], [35, 0], [44, 0],
						[53, 0], [42, 0], [53, 0],
						[37, 0], [29, 0], [37, 0],
					]);
				}
			} finally {
				container.remove();
			}
		}
		tracker.assertNoLeaks();
	});
}
