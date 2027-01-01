import { IHostService } from '../../services/host/browser/host.js';
import { TestHostService } from '../../services/host/test/browser/testHostService.js';
import { mainWindow } from '../../../base/browser/window.js';
import { ICommandService } from '../../../platform/commands/common/commands.js';
import { StandaloneCommandService } from '../../../editor/standalone/browser/standaloneServices.js';
import { initializeTestLocalization } from '../../services/localization/test/common/localizationTestUtils.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter } from '../../../base/common/event.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { InMemoryConfigurationService } from '../../../platform/configuration/common/inMemoryConfigurationService.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IOpenerService } from '../../../platform/opener/common/opener.js';
import { OpenerService } from '../../../editor/browser/services/openerService.js';
import { ICodeEditorService } from '../../../editor/browser/services/codeEditorService.js';
import { StandaloneCodeEditorService } from '../../../editor/standalone/browser/standaloneCodeEditorService.js';
import type { INativeHostApi } from '../../../platform/native/common/nativeHost.js';
import type { IThemeService } from '../../../platform/theme/common/themeService.js';
import { WINDOW_ZOOM_LEVEL_SETTING, WINDOW_ZOOM_PER_WINDOW_SETTING } from '../../../platform/window/common/window.js';
import '../desktop.contribution.js';
import { NativeWindow } from '../window.js';
import { bindWindowControlTheme } from '../parts/titlebar/titlebarPart.js';
import { Event } from '../../../base/common/event.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IMainProcessService } from '../../../platform/ipc/common/mainProcessService.js';
import { INativeHostService } from '../../common/services.js';
import { IIntegrityService } from '../../services/integrity/common/integrity.js';
import { IntegrityService } from '../../services/integrity/electron-browser/integrityService.js';
import { ITitleService } from '../../services/title/browser/titleService.js';
import type { ITitleProperties } from '../../browser/parts/titlebar/titlebarPart.js';
import { INotificationService } from '../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../services/notification/test/common/testNotificationService.js';
import { ILogService } from '../../../platform/log/common/log.js';
import { IEditorService } from '../../services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../services/editor/common/editorGroupsService.js';
import { ElectronWindow } from '../window.js';
import { JSDOM } from 'jsdom';
import type { CodeWindow } from '../../../base/browser/window.js';
import type { IWindowClientSize } from '../../../platform/window/common/window.js';
import { validateWindowClientSize } from '../../../platform/window/common/window.js';
import { URI } from '../../../base/common/uri.js';

test('desktop initialization reads privileges and installation proofs through injected services', async () => {
	using services = new InstantiationService();
	using notifications = new TestNotificationService();
	let reply: unknown = { isBuilt: false, proof: [] };
	const requests: string[] = [];
	services.registerInstance(IMainProcessService, {
		_serviceBrand: undefined,
		getChannel: name => {
			assert.equal(name, 'checksum');
			return { call: async <T>(command: string) => { requests.push(command); return reply as T; }, listen: () => Event.None };
		},
		registerChannel: () => { throw new Error('Unexpected channel registration'); },
	});
	const integrity = services.createInstance(IntegrityService);
	services.registerInstance(IIntegrityService, integrity);
	services.registerInstance(INativeHostService, { isAdmin: async () => true } as INativeHostApi);
	services.registerInstance(INotificationService, notifications);
	const errors: unknown[][] = [];
	services.registerInstance(ILogService, { _serviceBrand: undefined, trace() { }, debug() { }, info() { }, warn() { }, error: (...args: unknown[]) => { errors.push(args); } });
	services.registerInstance(IEditorService, {} as import('../../services/editor/common/editorService.js').IEditorService);
	services.registerInstance(IEditorGroupsService, { onDidChangeGroups: Event.None } as import('../../services/editor/common/editorGroupsService.js').IEditorGroupsService);
	const properties: ITitleProperties[] = [];
	let updated!: () => void;
	services.registerInstance(ITitleService, { updateProperties: (value: ITitleProperties) => { properties.push(value); if ('isPure' in value) { updated(); } } } as unknown as import('../../services/title/browser/titleService.js').ITitleService);
	const responses: unknown[] = [];
	const ipc = {
		invoke: async <T>(_channel: string, response?: unknown) => { responses.push(response); return undefined as T; },
		subscribe: () => ({ dispose() { } }),
	};
	const development = new Promise<void>(resolve => { updated = resolve; });
	services.registerInstance(IOpenerService, { open: async () => assert.fail('Unexpected URI open') } as unknown as IOpenerService);
	using desktop = services.createInstance(ElectronWindow, ipc);
	const restored = new DeferredPromise<void>();
	await desktop.initialize(restored.p);
	assert.deepEqual(responses, [{ kind: 'ready' }]);
	assert.deepEqual(properties, []);
	await restored.complete();
	await development;
	assert.deepEqual({ properties, warnings: notifications.model.getNotifications().length }, { properties: [{ isAdmin: true }, { isPure: undefined }], warnings: 0 });

	reply = { isBuilt: true, proof: [{ uri: URI.file('/installation/dist/main.js').toJSON(), expected: '0'.repeat(64), actual: null }] };
	const warning = new Promise<string>(resolve => {
		const subscription = notifications.model.onDidAdd(item => { subscription.dispose(); resolve(item.message); });
	});
	using packaged = services.createInstance(ElectronWindow, ipc);
	await packaged.initialize(Promise.resolve());
	assert.match(await warning, /installation files have changed or are missing/);
	assert.deepEqual(properties.slice(-2), [{ isAdmin: true }, { isPure: false }]);
	assert.deepEqual(requests, ['getApplicationChecksums', 'getApplicationChecksums']);
	assert.equal((await integrity.isPure()).proof[0]!.uri.fsPath, URI.file('/installation/dist/main.js').fsPath);
	assert.equal(errors.length, 0);
	initializeTestLocalization('zh-CN');
	try {
		const translated = new Promise<string>(resolve => {
			const subscription = notifications.model.onDidAdd(item => { subscription.dispose(); resolve(item.message); });
		});
		using chinese = services.createInstance(ElectronWindow, ipc);
		await chinese.initialize(Promise.resolve());
		assert.equal(await translated, 'Ash 的安装文件已被修改或缺失，请重新安装 Ash 以恢复发布时的文件。');
		reply = { isBuilt: true, proof: [] };
		const failed = new Promise<string>(resolve => {
			const subscription = notifications.model.onDidAdd(item => { subscription.dispose(); resolve(item.message); });
		});
		using invalid = services.createInstance(ElectronWindow, ipc);
		await invalid.initialize(Promise.resolve());
		assert.equal(await failed, 'Ash 无法验证桌面运行环境，请查看日志了解详情。');
		assert.equal(errors.length, 1);
	} finally {
		initializeTestLocalization('en');
	}
	for (const malformed of [{ isBuilt: true, proof: [] }, { isBuilt: false, proof: [{ uri: {}, expected: 42 }] }]) {
		reply = malformed;
		await assert.rejects(integrity.isPure(), /checksum/);
	}
});

test('desktop disposal prevents pending environment reads from updating titles', async () => {
	using services = new InstantiationService();
	let finish!: (value: boolean) => void;
	services.registerInstance(INativeHostService, { isAdmin: () => new Promise<boolean>(resolve => { finish = resolve; }) } as INativeHostApi);
	services.registerInstance(IIntegrityService, { _serviceBrand: undefined, isPure: async () => { assert.fail('Disposed window must not start an installation scan'); } });
	services.registerInstance(ITitleService, { updateProperties: () => assert.fail('Disposed window must not update titles') } as unknown as import('../../services/title/browser/titleService.js').ITitleService);
	using notifications = new TestNotificationService();
	services.registerInstance(INotificationService, notifications);
	services.registerInstance(ILogService, { _serviceBrand: undefined, trace() { }, debug() { }, info() { }, warn() { }, error() { } });
	services.registerInstance(IEditorService, {} as import('../../services/editor/common/editorService.js').IEditorService);
	services.registerInstance(IEditorGroupsService, { onDidChangeGroups: Event.None } as import('../../services/editor/common/editorGroupsService.js').IEditorGroupsService);
	services.registerInstance(IOpenerService, { open: async () => assert.fail('Unexpected URI open') } as unknown as IOpenerService);
	using desktop = services.createInstance(ElectronWindow, { invoke: async <T>() => undefined as T, subscribe: () => ({ dispose() { } }) });
	await desktop.initialize(Promise.resolve());
	desktop.dispose();
	finish(true);
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.equal(notifications.model.getNotifications().length, 0);
});

test('desktop zoom follows the profile setting and persists a shared window zoom change', async () => {
	const dom = new JSDOM();
	using browser = toDisposable(() => dom.window.close());
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(WINDOW_ZOOM_PER_WINDOW_SETTING, false);
	await configuration.updateValue(WINDOW_ZOOM_LEVEL_SETTING, 2);
	let zoom = 0;
	let changed: ((level: number) => void) | undefined;
	let applied!: (level: number) => void;
	const firstApplied = new Promise<number>(resolve => { applied = resolve; });
	const host = {
		getZoomLevel: async () => zoom,
		setZoomLevel: async (level: number) => { zoom = level; changed?.(level); applied(level); },
		onDidChangeAuxiliaryWindowState: () => ({ dispose() { } }),
		onDidChangeZoomLevel: (listener: (level: number) => void) => { changed = listener; return { dispose: () => { changed = undefined; } }; },
		onDidRequestOpenExternalUri: () => ({ dispose() { } }),
	} as unknown as INativeHostApi;
	using services = new InstantiationService();
	using codeEditors = new StandaloneCodeEditorService();
	services.registerInstance(ICodeEditorService, codeEditors);
	services.registerSingleton(ICommandService, () => services.createInstance(StandaloneCommandService));
	using opener = services.createInstance(OpenerService);
	services.registerInstance(IOpenerService, opener);
	services.registerInstance(INativeHostService, host);
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IHostService, new TestHostService());
	using window = services.createInstance(NativeWindow, dom.window as unknown as CodeWindow);
	assert.equal(await firstApplied, 2);
	await new Promise<void>(resolve => setImmediate(resolve));
	const persisted = new Promise<void>(resolve => {
		const subscription = configuration.onDidChangeConfiguration(() => {
			if (configuration.getValue<number>(WINDOW_ZOOM_LEVEL_SETTING) === 3) {
				subscription.dispose();
				resolve();
			}
		});
	});
	zoom = 3;
	changed?.(3);
	await persisted;
	assert.equal(configuration.getValue<number>(WINDOW_ZOOM_LEVEL_SETTING), 3);
});

test('desktop root uses client pixels at the current scale and rejects a stale initial size', async () => {
	const dom = new JSDOM('<!doctype html><main></main>', { pretendToBeVisual: true });
	try {
		const root = dom.window.document.querySelector('main')!;
		root.style.maxHeight = '95%';
		let scale = 1.25;
		Object.defineProperty(dom.window, 'devicePixelRatio', { get: () => scale });
		let frame: FrameRequestCallback | undefined;
		dom.window.requestAnimationFrame = callback => { frame = callback; return 1; };
		dom.window.cancelAnimationFrame = () => { frame = undefined; };
		const render = (): void => { const callback = frame; frame = undefined; callback?.(0); };
		using changes = new Emitter<IWindowClientSize | undefined>();
		let finish!: (size: IWindowClientSize) => void;
		const initial = new Promise<IWindowClientSize>(resolve => { finish = resolve; });
		const host = {
			getWindowClientSize: () => initial,
			onDidChangeWindowClientSize: changes.event,
			getZoomLevel: async () => 0,
			setZoomLevel: async () => { },
			onDidChangeAuxiliaryWindowState: Event.None,
			onDidChangeZoomLevel: Event.None,
			onDidRequestOpenExternalUri: Event.None,
		} as unknown as INativeHostApi;
		using configuration = new InMemoryConfigurationService();
		await configuration.updateValue(WINDOW_ZOOM_LEVEL_SETTING, 0);
		using services = new InstantiationService();
		services.registerInstance(INativeHostService, host);
		services.registerInstance(IConfigurationService, configuration);
		services.registerInstance(IOpenerService, { open: async () => true } as unknown as IOpenerService);
		services.registerInstance(IHostService, new TestHostService());
		using window = services.createInstance(NativeWindow, dom.window as unknown as CodeWindow);
		const initialized = window.initialize(root);
		changes.fire({ width: 1500, height: 999 });
		render();
		assert.equal(root.style.maxHeight, 'max(799.2px, calc(100% - 0.8px))');
		assert.equal(root.style.maxWidth, 'max(1200px, calc(100% - 0.8px))');
		finish({ width: 1400, height: 998 });
		await initialized;
		render();
		assert.equal(root.style.maxHeight, 'max(799.2px, calc(100% - 0.8px))');
		scale = 2;
		dom.window.dispatchEvent(new dom.window.Event('resize'));
		render();
		assert.equal(root.style.maxHeight, 'max(499.5px, calc(100% - 0.5px))');
		changes.fire({ width: 1500, height: 1000 });
		render();
		assert.equal(root.style.maxHeight, 'max(500px, calc(100% - 0.5px))');
		changes.fire(undefined);
		render();
		assert.equal(root.style.maxHeight, '95%');
		changes.fire({ width: 1500, height: 997 });
		window.dispose();
		assert.equal(frame, undefined);
		assert.equal(changes.hasListeners(), false);
		assert.equal(root.style.maxHeight, '95%');
		assert.equal(root.style.maxWidth, '');
	} finally { dom.window.close(); }
});

test('native client size IPC accepts physical pixels and rejects malformed dimensions', () => {
	assert.deepEqual(validateWindowClientSize({ width: 1500, height: 999 }), { width: 1500, height: 999 });
	assert.equal(validateWindowClientSize(undefined), undefined);
	for (const value of [null, { width: 1.5, height: 999 }, { width: 1500, height: 0 }, { width: NaN, height: 999 }, { width: 1500, height: 999, inset: 1 }]) {
		assert.throws(() => validateWindowClientSize(value), /Invalid window client size/);
	}
});

test('window controls follow theme and background changes until disposed', () => {
	using changes = new Emitter<never>();
	using backgroundChanges = new Emitter<void>();
	let color = '#ffffff';
	let background: string | undefined;
	const themes: unknown[] = [];
	const themeService = {
		getColorTheme: () => ({ id: 'test', getColorCss: () => color }),
		onDidColorThemeChange: changes.event,
	} as unknown as IThemeService;
	const host = { updateWindowControls: async (options: unknown) => { themes.push(options); } } as INativeHostApi;
	const binding = bindWindowControlTheme(themeService, host, () => background ?? color, backgroundChanges.event);
	assert.deepEqual(themes, [{ backgroundColor: '#ffffff', foregroundColor: '#ffffff', backdropColor: '#ffffff' }]);
	color = '#000000';
	changes.fire(undefined as never);
	assert.deepEqual(themes[1], { backgroundColor: '#000000', foregroundColor: '#000000', backdropColor: '#000000' });
	background = '#252526';
	backgroundChanges.fire();
	assert.deepEqual(themes[2], { backgroundColor: '#252526', foregroundColor: '#000000', backdropColor: '#000000' });
	binding.dispose();
	changes.fire(undefined as never);
	backgroundChanges.fire();
	assert.equal(themes.length, 3);
});

test('NativeHostService forwards window dimming only for the main window', async () => {
	const dimmed: boolean[] = [];
	const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const originalAsh = Object.getOwnPropertyDescriptor(globalThis, 'ash');
	Object.defineProperty(globalThis, 'window', { configurable: true, value: mainWindow });
	if (!originalAsh) {
		Object.defineProperty(globalThis, 'ash', {
			configurable: true,
			value: {
				ipcRenderer: { send() { }, on: () => ({ dispose() { } }), invoke: async () => undefined },
				ipcMessagePort: { acquire: () => ({ dispose() { } }) },
				process: { platform: process.platform, arch: process.arch, isBuilt: false },
				webUtils: { getPathForFile: () => '' },
			},
		});
	}
	try {
		const { NativeHostService } = await import('../../services/host/electron-browser/nativeHostService.js');
		using hostService = new NativeHostService(
			{ updateWindowControls: async (options: { dimmed?: boolean; }) => { if (options.dimmed !== undefined) dimmed.push(options.dimmed); } } as unknown as INativeHostApi,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
		);
		await hostService.setWindowDimmed({} as Window, true);
		await hostService.setWindowDimmed(mainWindow, true);
		await hostService.setWindowDimmed(mainWindow, false);
		assert.deepEqual(dimmed, [true, false]);
	} finally {
		if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
		else Reflect.deleteProperty(globalThis, 'window');
		if (originalAsh) Object.defineProperty(globalThis, 'ash', originalAsh);
		else Reflect.deleteProperty(globalThis, 'ash');
	}
});
