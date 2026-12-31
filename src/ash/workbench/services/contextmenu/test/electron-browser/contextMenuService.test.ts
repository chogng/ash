import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../../../platform/telemetry/common/telemetryUtils.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { isMacintosh } from '../../../../../base/common/platform.js';
import { registerWindowDragRegions } from '../../../../../base/browser/window.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../base/common/lifecycle.js';
import { promiseWithResolvers } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ContextViewService } from '../../../../../platform/contextview/browser/contextViewService.js';
import { CommandService } from '../../../commands/common/commandService.js';
import { TestNotificationService } from '../../../notification/test/common/testNotificationService.js';
import { ElectronContextMenuService } from '../../electron-browser/contextMenuService.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { JSDOM } from 'jsdom';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableTracker, installDisposableTracker } from '../../../../../base/common/lifecycle.js';
import { AnchorAlignment, AnchorAxisAlignment, ContextViewHideReason, type ContextViewOptions } from '../../../../../base/browser/ui/contextview/contextview.js';
import type { IContextMenuWindowPresentation, INativeContextMenuApi, INativeContextMenuRequest, INativeContextMenuResult } from '../../../../../base/parts/contextmenu/common/contextmenu.js';
import { IMenuService, MenuId, MenuRegistry } from '../../../../../platform/actions/common/actions.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { KeybindingRegistry } from '../../../../../platform/keybinding/common/keybindingsRegistry.js';
import { KeybindingResolver } from '../../../../../platform/keybinding/common/keybindingResolver.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { parseKeybinding } from '../../../../../base/common/keybindingParser.js';
import { getKeybindingLabel } from '../../../../../base/common/keybindingLabels.js';
import { resolveKeybinding } from '../../../../../base/common/keybindings.js';
import { toElectronAccelerator } from '../../../../../platform/keybinding/common/electronAccelerator.js';
import { ModifierKeyEmitter } from '../../../../../base/browser/dom.js';
import { contextMenuTargetClass, type IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';

test('system menus retain scoped shortcut hints, chord labels and delegate overrides', async () => {
	const environment = new JSDOM('<!doctype html><body></body>');
	using lifetime = new DisposableStore();
	lifetime.add(toDisposable(() => environment.window.close()));
	const contexts = lifetime.add(new ContextKeyService());
	const registry = new KeybindingRegistry();
	const resolver = new KeybindingResolver({ registry });
	const single = parseKeybinding('ctrl+c')!;
	const chord = parseKeybinding('ctrl+k ctrl+c')!;
	for (const [command, keybinding] of [['copy', single], ['copyPath', chord]] as const) {
		lifetime.add(registry.registerKeybindingRule({ command, keybinding, when: ContextKeyExpr.has('explorerFocus') }));
	}
	const keybindings = {
		_serviceBrand: undefined,
		inChordMode: false, onDidUpdateKeybindings: Event.None,
		getKeybindings: () => [], enableKeybindingHoldMode: () => undefined,
		registerSchemaContribution: () => Disposable.None,
		resolveKeybinding, resolveUserBinding: () => undefined,
		lookupKeybindings: command => resolver.lookupKeybindings(command, contexts),
		lookupKeybinding: command => resolver.lookupKeybinding(command, contexts),
	} satisfies IKeybindingService;
	const requests: INativeContextMenuRequest[] = [];
	const closed = promiseWithResolvers<void>();
	const api: INativeContextMenuApi = {
		async presentWindow() { return true; },
		async popup(request) { requests.push(request); return {}; },
		async close() { },
	};
	const services = lifetime.add(new InstantiationService());
	services.registerInstance(IMenuService, { _serviceBrand: undefined } as IMenuService);
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(IKeybindingService, keybindings);
	services.registerInstance(ITelemetryService, NullTelemetryService);
	services.registerInstance(INotificationService, lifetime.add(new TestNotificationService()));
	const { NativeContextMenuService } = await import('../../electron-browser/contextMenuService.js');
	const service = lifetime.add(services.createInstance(NativeContextMenuService, api));
	const actions: IAction[] = ['copy', 'copyPath'].map(id => ({ id, label: id, tooltip: '', enabled: true, run() { } }));
	service.showContextMenu({
		getAnchor: () => ({ x: 10, y: 20, targetWindow: environment.window as unknown as Window }),
		getActions: () => actions,
		onHide: () => closed.resolve(),
	});
	await closed.promise;
	assert.deepEqual(requests[0]!.items, [
		{ type: 'action', id: 'action-1', label: 'copy', enabled: true, accelerator: toElectronAccelerator(resolveKeybinding(single)) },
		{ type: 'action', id: 'action-2', label: `copyPath [${getKeybindingLabel(resolveKeybinding(chord))}]`, enabled: true },
	]);
	const overridden = promiseWithResolvers<void>();
	service.showContextMenu({
		getAnchor: () => ({ x: 10, y: 20, targetWindow: environment.window as unknown as Window }),
		getActions: () => actions,
		getKeyBinding: () => undefined,
		onHide: () => overridden.resolve(),
	});
	await overridden.promise;
	assert.deepEqual(requests[1]!.items, actions.map((action, index) => ({ type: 'action', id: `action-${index + 1}`, label: action.label, enabled: true })));
});

test('Electron context menus run the selected action with its delegate context', async () => {
	const environment = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: environment.window,
	});
	const { NativeContextMenuService } = await import(
		'../../electron-browser/contextMenuService.js'
	);
	const api: INativeContextMenuApi = {
		async presentWindow() { return true; },
		async popup() {
			return { selectedId: 'action-1' };
		},
		async close() { },
	};
	using contextKeyService = new ContextKeyService();
	const keybindingService = {
		_serviceBrand: undefined,
		inChordMode: false,
		registerSchemaContribution: () => Disposable.None,
		getKeybindings: () => [],
		enableKeybindingHoldMode: () => undefined,
		onDidUpdateKeybindings: Event.None,
		resolveKeybinding() { throw new Error('Not used'); },
		resolveUserBinding() { return undefined; },
		lookupKeybindings() { return []; },
		lookupKeybinding() { return undefined; },
	} satisfies IKeybindingService;
	const notificationService = {
		error(message: string) {
			throw new Error(`Unexpected notification: ${message}`);
		},
	} as unknown as INotificationService;
	using services = new InstantiationService();
	services.registerInstance(IMenuService, { _serviceBrand: undefined } as IMenuService);
	services.registerInstance(IContextKeyService, contextKeyService);
	services.registerInstance(IKeybindingService, keybindingService);
	services.registerInstance(ITelemetryService, NullTelemetryService);
	services.registerInstance(INotificationService, notificationService);
	using service = services.createInstance(NativeContextMenuService, api);
	const actionContext = { resource: 'test.txt' };
	let receivedContext: unknown;
	let didCancel: boolean | undefined;
	service.showContextMenu({
		getAnchor: () => ({
			x: 10,
			y: 20,
			targetWindow: environment.window as unknown as Window,
		}),
		getActions: () => [{
			id: 'run',
			label: 'Run',
			tooltip: 'Run',
			enabled: true,
			run(context) {
				receivedContext = context;
			},
		}],
		getActionsContext: () => actionContext,
		onHide: (cancelled) => {
			didCancel = cancelled;
		},
	});
	await new Promise<void>((resolve) => setTimeout(resolve, 0));

	assert.equal(receivedContext, actionContext);
	assert.equal(didCancel, false);
	environment.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('Electron context menus position element and point anchors in CSS pixels', async () => {
	const environment = new JSDOM('<!doctype html><body><button></button></body>');
	Object.defineProperty(globalThis, 'window', { configurable: true, value: environment.window });
	const { NativeContextMenuService } = await import('../../electron-browser/contextMenuService.js');
	const requests: INativeContextMenuRequest[] = [];
	const api: INativeContextMenuApi = {
		async presentWindow() { return true; },
		async popup(request) { requests.push(request); return {}; },
		async close() { },
	};
	using contextKeyService = new ContextKeyService();
	const keybindingService = {
		_serviceBrand: undefined,
		inChordMode: false,
		registerSchemaContribution: () => Disposable.None,
		getKeybindings: () => [],
		enableKeybindingHoldMode: () => undefined,
		onDidUpdateKeybindings: Event.None,
		resolveKeybinding() { throw new Error('Not used'); },
		resolveUserBinding() { return undefined; },
		lookupKeybindings() { return []; },
		lookupKeybinding() { return undefined; },
	} satisfies IKeybindingService;
	using services = new InstantiationService();
	services.registerInstance(IMenuService, { _serviceBrand: undefined } as IMenuService);
	services.registerInstance(IContextKeyService, contextKeyService);
	services.registerInstance(IKeybindingService, keybindingService);
	services.registerInstance(ITelemetryService, NullTelemetryService);
	services.registerInstance(INotificationService, { error: (error: unknown) => { throw error; } } as unknown as INotificationService);
	using service = services.createInstance(NativeContextMenuService, api);
	const button = environment.window.document.querySelector('button')!;
	button.getBoundingClientRect = () => ({ left: 100.25, top: 50.5, right: 140.25, bottom: 70.5, width: 40, height: 20, x: 100.25, y: 50.5, toJSON: () => ({}) });
	const action = { id: 'open', label: 'Open', tooltip: 'Open', enabled: true, run() { } };
	service.showContextMenu({
		getAnchor: () => button,
		getActions: () => [action],
		anchorAlignment: AnchorAlignment.Right,
		anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
		autoSelectItem: true,
	});
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	button.getBoundingClientRect = () => ({ left: -10, top: -5, right: 30, bottom: 20, width: 40, height: 25, x: -10, y: -5, toJSON: () => ({}) });
	service.showContextMenu({ getAnchor: () => button, getActions: () => [action] });
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	service.showContextMenu({
		getAnchor: () => ({ x: 10.25, y: 20.5, targetWindow: environment.window as unknown as Window }),
		getActions: () => [action],
	});
	await new Promise<void>(resolve => setTimeout(resolve, 0));

	assert.deepEqual(requests.map(({ x, y, elementAnchor, positioningItem }) => ({ x, y, elementAnchor, positioningItem })), [
		{ x: 140.25, y: 50.5, elementAnchor: true, positioningItem: 0 },
		{ x: 30, y: 20, elementAnchor: true, positioningItem: undefined },
		{ x: 10.25, y: 20.5, elementAnchor: undefined, positioningItem: undefined },
	]);
	environment.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

test('macOS switches context menu implementation when the menu style changes', async () => {
	if (process.platform !== 'darwin') return;
	const environment = new JSDOM('<!doctype html><body><button></button></body>');
	Object.defineProperty(globalThis, 'window', { configurable: true, value: environment.window });
	Object.defineProperty(globalThis, 'Node', { configurable: true, value: environment.window.Node });
	const { ElectronContextMenuService } = await import('../../electron-browser/contextMenuService.js');
	let finishPopup!: (result: INativeContextMenuResult) => void;
	const api: INativeContextMenuApi = {
		async presentWindow() { return true; },
		popup: () => new Promise(resolve => { finishPopup = resolve; }),
		async close() { },
	};
	let activeView: ContextViewOptions | undefined;
	const contextView = {
		_serviceBrand: undefined,
		container: environment.window.document.body,
		show(options: ContextViewOptions) {
			activeView = options;
			this.container.append(options.content);
			return true;
		},
		hide() {
			const current = activeView;
			activeView = undefined;
			current?.onHide?.(ContextViewHideReason.Programmatic);
			current?.content.remove();
		},
		layout() { },
	} as IContextViewService;
	using contextKeyService = new ContextKeyService();
	const registry = new ConfigurationRegistry();
	registry.registerConfiguration({ key: 'window.menuStyle', defaultValue: 'system', parse: value => value });
	registry.registerConfiguration({ key: 'window.titleBarStyle', defaultValue: 'custom', parse: value => value });
	using configurationService = new InMemoryConfigurationService(registry);
	const keybindingService = {
		_serviceBrand: undefined,
		inChordMode: false,
		registerSchemaContribution: () => Disposable.None,
		getKeybindings: () => [],
		enableKeybindingHoldMode: () => undefined,
		onDidUpdateKeybindings: Event.None,
		resolveKeybinding() { throw new Error('Not used'); },
		resolveUserBinding() { return undefined; },
		lookupKeybindings() { return []; },
		lookupKeybinding() { return undefined; },
	} satisfies IKeybindingService;
	using services = new InstantiationService();
	services.registerInstance(IConfigurationService, configurationService);
	services.registerInstance(IMenuService, { _serviceBrand: undefined } as IMenuService);
	services.registerInstance(IContextKeyService, contextKeyService);
	services.registerInstance(IKeybindingService, keybindingService);
	services.registerInstance(IContextViewService, contextView);
	services.registerInstance(ITelemetryService, NullTelemetryService);
	services.registerInstance(INotificationService, { error: (error: unknown) => { throw error; } } as unknown as INotificationService);
	using service = services.createInstance(ElectronContextMenuService, api, 'configuration');
	assert.equal(service.contextMenuStyle, isMacintosh ? 'system' : 'custom');
	const events: string[] = [];
	using shown = service.onDidShowContextMenu(() => events.push('show'));
	using hidden = service.onDidHideContextMenu(() => events.push('hide'));
	const action = { id: 'open', label: 'Open', tooltip: 'Open', enabled: true, run() { } };
	service.showContextMenu({
		getAnchor: () => ({ x: 10, y: 20, targetWindow: environment.window as unknown as Window }),
		getActions: () => [action],
	});
	finishPopup({});
	await new Promise<void>(resolve => setTimeout(resolve, 0));
	service.showContextMenu({
		getAnchor: () => environment.window.document.querySelector('button')!,
		getActions: () => [action],
		menuWidth: 'content',
	});
	assert.ok(activeView?.content.classList.contains('ash-menu-content-width'));
	service.hideContextMenu();
	await configurationService.updateValue('window.menuStyle', 'custom');
	assert.equal(service.contextMenuStyle, 'custom');
	service.showContextMenu({
		getAnchor: () => environment.window.document.querySelector('button')!,
		getActions: () => [action],
		anchorAlignment: AnchorAlignment.Left,
		anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
	});
	assert.deepEqual(events, ['show', 'hide', 'show', 'hide', 'show']);
	service.hideContextMenu();
	assert.deepEqual(events, ['show', 'hide', 'show', 'hide', 'show', 'hide']);
	environment.window.close();
	Reflect.deleteProperty(globalThis, 'window');
	Reflect.deleteProperty(globalThis, 'Node');
});

test('Electron context menus reject missing window services without retaining resources', async () => {
	const { ElectronContextMenuService } = await import('../../electron-browser/contextMenuService.js');
	const api: INativeContextMenuApi = {
		async presentWindow() { return true; },
		async popup() { return {}; },
		async close() { },
	};
	using configuration = new InMemoryConfigurationService(new ConfigurationRegistry());
	using contextKeys = new ContextKeyService();
	using services = new InstantiationService();
	const tracker = new DisposableTracker();
	using tracking = installDisposableTracker(tracker);
	assert.throws(() => services.createInstance(ElectronContextMenuService, api, 'configuration'), /configurationService/);
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IMenuService, { _serviceBrand: undefined } as IMenuService);
	services.registerInstance(IContextKeyService, contextKeys);
	services.registerInstance(IKeybindingService, { _serviceBrand: undefined } as IKeybindingService);
	assert.throws(() => services.createInstance(ElectronContextMenuService, api, 'configuration'), /contextViewService/);
	services.registerInstance(IContextViewService, { _serviceBrand: undefined } as IContextViewService);
	services.registerInstance(INotificationService, { _serviceBrand: undefined } as INotificationService);
	assert.throws(() => services.createInstance(ElectronContextMenuService, api, 'configuration'), /telemetryService/);
	tracker.assertNoLeaks();
});

for (const anchor of ['point', 'element'] as const) {
	test(`native ${anchor} anchors select and execute the current window's alternative`, async () => {
		using fixture = new SystemMenuFixture();
		const targetWindow = fixture.document.defaultView!;
		const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
		Object.defineProperty(globalThis, 'window', { configurable: true, value: targetWindow });
		using restore = toDisposable(() => {
			ModifierKeyEmitter.disposeInstance(targetWindow);
			if (previous) Object.defineProperty(globalThis, 'window', previous);
			else Reflect.deleteProperty(globalThis, 'window');
		});
		ModifierKeyEmitter.getInstance(targetWindow);
		targetWindow.dispatchEvent(new targetWindow.KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
		const calls: string[] = [];
		const alternate = { ...menuAction('Alternate'), run() { calls.push('alternate'); } };
		const primary = { ...menuAction('Primary'), alt: alternate, run() { calls.push('primary'); } };
		const hidden = promiseWithResolvers<void>();
		fixture.menus.showContextMenu({
			getAnchor: () => anchor === 'point' ? { x: 10, y: 20 } : fixture.document.getElementById('origin')!,
			getActions: () => [primary], onHide: () => hidden.resolve(),
		});
		const item = fixture.popups[0]!.request.items[0]!;
		assert.ok(item.type === 'action');
		assert.equal(item.label, 'Alternate');
		fixture.popups[0]!.finish({ selectedId: 'action-1' });
		await hidden.promise;
		assert.deepEqual(calls, ['alternate']);
		assert.equal(ModifierKeyEmitter.getInstance(targetWindow).keyStatus.altKey, false);
	});
}

class SystemMenuFixture extends Disposable {
	readonly document: Document;
	readonly telemetry: unknown[] = [];
	readonly presentations: IContextMenuWindowPresentation[] = [];
	readonly menus: ElectronContextMenuService;
	readonly notifications: TestNotificationService;
	readonly popups: { request: INativeContextMenuRequest; finish(result: INativeContextMenuResult): void; }[] = [];
	readonly hidden: { label: string; cancelled: boolean; }[] = [];
	readonly events: string[] = [];
	readonly closeAcknowledged = promiseWithResolvers<void>();
	closeRequests = 0;

	constructor(options: { delayClose?: boolean; close?: () => Promise<void>; menuStyle?: 'configuration' | 'custom'; presentWindow?: INativeContextMenuApi['presentWindow']; } = {}) {
		super();
		const browser = new JSDOM('<!doctype html><body><button id="origin">Origin</button></body>');
		this._register(toDisposable(() => browser.window.close()));
		this.document = browser.window.document;
		const services = this._register(new InstantiationService());
		this.notifications = this._register(new TestNotificationService());
		const telemetry = new NullTelemetryServiceShape();
		telemetry.publicLog2 = (name, data) => this.telemetry.push([name, data]);
		services.registerInstance(ITelemetryService, telemetry);
		services.registerInstance(INotificationService, this.notifications);
		const contextKeys = this._register(new ContextKeyService());
		services.registerInstance(IContextKeyService, contextKeys);
		const contextViews = this._register(new ContextViewService(this.document.body));
		services.registerInstance(IContextViewService, contextViews);
		const registry = new ConfigurationRegistry();
		registry.registerConfiguration({ key: 'window.menuStyle', defaultValue: 'system', parse: value => value });
		registry.registerConfiguration({ key: 'window.titleBarStyle', defaultValue: 'system', parse: value => value });
		const configuration = this._register(new InMemoryConfigurationService(registry));
		services.registerInstance(IConfigurationService, configuration);
		const commands = this._register(new CommandService(services));
		services.registerInstance(ICommandService, commands);
		services.registerSingleton(IStorageService, () => new InMemoryStorageService());
		services.registerInstance(IMenuService, services.createInstance(MenuService));
		services.registerInstance(IKeybindingService, {
			_serviceBrand: undefined,
			inChordMode: false, onDidUpdateKeybindings: Event.None,
			getKeybindings: () => [],
			enableKeybindingHoldMode: () => undefined, registerSchemaContribution: () => Disposable.None,
			resolveKeybinding() { throw new Error('No binding in this fixture'); },
			resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
		});
		const popupApi: INativeContextMenuApi = {
			presentWindow: request => { this.presentations.push(request); return options.presentWindow?.(request) ?? Promise.resolve(true); },
			popup: request => {
				const pending = promiseWithResolvers<INativeContextMenuResult>();
				this.popups.push({ request, finish: pending.resolve });
				return pending.promise;
			},
			close: () => {
				this.closeRequests++;
				if (options.close) { return options.close(); }
				if (options.delayClose) { return this.closeAcknowledged.promise; }
				this.popups.at(-1)?.finish({});
				return Promise.resolve();
			},
		};
		this.menus = this._register(services.createInstance(ElectronContextMenuService, popupApi, options.menuStyle ?? 'configuration'));
		this._register(this.menus.onDidShowContextMenu(() => this.events.push('show')));
		this._register(this.menus.onDidHideContextMenu(() => this.events.push('hide')));
	}

	show(label: string, token?: CancellationToken, selected: IAction = menuAction(label), onHide?: () => void): Promise<boolean> {
		const ended = promiseWithResolvers<boolean>();
		this.menus.showContextMenu({
			getAnchor: () => ({ x: 10, y: 20, targetWindow: this.document.defaultView! }),
			getActions: () => [selected], cancellationToken: token,
			onHide: cancelled => { this.hidden.push({ label, cancelled }); ended.resolve(cancelled); onHide?.(); },
		});
		return ended.promise;
	}

	showBrowser(label: string, menuTarget?: IContextMenuDelegate['menuTarget']): void {
		this.menus.showContextMenu({
			getAnchor: () => this.document.querySelector<HTMLButtonElement>('#origin')!,
			getActions: () => [menuAction(label)],
			menuTarget,
			anchorAlignment: AnchorAlignment.Left, anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
			onHide: cancelled => this.hidden.push({ label, cancelled }),
		});
	}
}

function menuAction(label: string): IAction {
	return { id: label, label, tooltip: '', enabled: true, run() { } };
}

test('system menu telemetry excludes dismissed, private and already tracked actions', async () => {
	using fixture = new SystemMenuFixture();
	const id = 'menu.test.native';
	using command = CommandsRegistry.register(id, () => undefined);
	for (const [actionId, skipTelemetry, selected] of [[id, false, false], ['private/file', false, true], [id, true, true], [id, false, true]] as const) {
		const hidden = promiseWithResolvers<void>();
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction(actionId)], getActionsContext: () => ({ resource: 'private' }),
			skipTelemetry, onHide: () => hidden.resolve(),
		});
		fixture.popups.at(-1)!.finish(selected ? { selectedId: 'action-1' } : {});
		await hidden.promise;
	}
	assert.deepEqual(fixture.telemetry, [['workbenchActionExecuted', { id, from: 'contextMenu' }]]);
});

test('native selection accounts for filtered submenus, separators and generated header rows', async () => {
	using fixture = new SystemMenuFixture();
	const hidden = promiseWithResolvers<void>();
	let shown = 0;
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.body,
		getActions: () => [menuAction('One'), new Separator('More'), menuAction('Two'), new SubmenuAction('empty', 'Empty', [])],
		autoSelectItem: 2,
		onShow: () => shown++,
		onHide: () => hidden.resolve(),
	});
	const { request, finish } = fixture.popups[0]!;
	assert.equal(shown, 1);
	assert.equal(request.positioningItem, 3);
	const selected = request.items[request.positioningItem];
	assert.ok(selected.type === 'action' && selected.label === 'Two');
	finish({});
	await hidden.promise;
});

test('system menus present non-executable group titles at each level and omit empty groups', async () => {
	using fixture = new SystemMenuFixture();
	const root = MenuId.for('test.native.groups');
	const child = MenuId.for('test.native.groups.child');
	using top = MenuRegistry.appendMenuGroup(root, { group: 'navigation', title: 'Tools' });
	using nested = MenuRegistry.appendMenuGroup(child, { group: 'navigation', title: 'More tools' });
	using items = MenuRegistry.appendMenuItems([
		{ id: root, item: { group: 'navigation', title: 'Options', submenu: child } },
		{ id: child, item: { group: 'navigation', command: { id: 'test.native.item', title: 'Item' } } },
	]);
	const closed = promiseWithResolvers<boolean>();
	fixture.menus.showContextMenu({
		menuId: root,
		getAnchor: () => fixture.document.body,
		getActions: () => [new Separator('Explicit'), menuAction('Run'), new Separator('Empty'), new SubmenuAction('empty', 'Empty', [])],
		onHide: cancelled => closed.resolve(cancelled),
	});
	const { request, finish } = fixture.popups[0];
	const [header, run, divider, tools, options] = request.items;
	assert.equal(request.items.length, 5);
	assert.ok(header.type === 'action' && !header.enabled && header.label === 'Explicit');
	assert.ok(run.type === 'action' && run.label === 'Run');
	assert.equal(divider.type, 'separator');
	assert.ok(tools.type === 'action' && !tools.enabled && tools.label === 'Tools');
	assert.ok(options.type === 'submenu' && options.items.length === 2);
	const [nestedHeader, item] = options.items;
	assert.ok(nestedHeader.type === 'action' && !nestedHeader.enabled && nestedHeader.label === 'More tools');
	assert.ok(item.type === 'action' && item.label === 'Item');
	finish({ selectedId: header.id });
	assert.equal(await closed.promise, true);
});

test('caller-styled menus render in the browser even when system menus are configured', () => {
	using fixture = new SystemMenuFixture();
	const anchor = fixture.document.querySelector<HTMLButtonElement>('#origin')!;
	anchor.focus();
	let runs = 0;
	fixture.menus.showContextMenu({
		getAnchor: () => anchor,
		getActions: () => [{ ...menuAction('Settings'), run: () => { runs++; } }],
		getMenuClassName: () => 'custom-account-menu',
	});
	assert.equal(fixture.popups.length, 0);
	const menu = fixture.document.querySelector('.ash-menu.custom-account-menu')!;
	assert.ok(menu);
	const item = menu.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
	item.focus();
	item.click();
	assert.equal(runs, 1);
	assert.equal(fixture.document.querySelector('.custom-account-menu'), null);
	assert.deepEqual(fixture.events, ['show', 'hide']);
});

for (const iconPlacement of ['trailing', 'leading-with-trailing-check'] as const) test(`Menu layout ${iconPlacement} selects browser rendering when system menus are configured`, () => {
	using fixture = new SystemMenuFixture();
	const anchor = fixture.document.querySelector<HTMLButtonElement>('#origin')!;
	fixture.menus.showContextMenu({
		getAnchor: () => anchor,
		getActions: () => [{ ...menuAction('Current'), checked: true }],
		iconPlacement,
	});
	assert.equal(fixture.popups.length, 0);
	const row = fixture.document.querySelector('.ash-menu [aria-checked="true"]');
	assert.ok(row?.querySelector('.ash-menu-trailing-check > [data-ash-icon-id="check"]'));
});

test('a submenu icon override keeps the parent icon and uses browser rendering with system menus configured', () => {
	using fixture = new SystemMenuFixture();
	const { document, menus } = fixture;
	const child = { ...menuAction('Current'), icon: Lxicon.folder, checked: true };
	menus.showContextMenu({
		getAnchor: () => document.querySelector<HTMLButtonElement>('#origin')!,
		getActions: () => [new SubmenuAction('folders', 'Folders', [child], Lxicon.folders)],
		submenuIconPlacement: 'none',
	});
	assert.equal(fixture.popups.length, 0);
	const trigger = document.querySelector<HTMLButtonElement>('.ash-submenu-trigger')!;
	assert.ok(trigger.querySelector('.ash-menu-leading-slot .ash-menu-action-icon'));
	trigger.click();
	const row = document.querySelector('[aria-checked="true"]')!;
	assert.equal(row.querySelector('.ash-menu-leading-slot'), null);
	assert.ok(row.querySelector('.ash-menu-trailing-check [data-ash-icon-id="check"]'));
});

test('system menu dismissal restores its target only if focus has not moved', async () => {
	using fixture = new SystemMenuFixture();
	const { document, menus, popups } = fixture;
	const origin = document.querySelector<HTMLButtonElement>('#origin')!;
	Object.defineProperty(origin, 'getClientRects', { value: () => [new document.defaultView!.DOMRect(0, 0, 100, 20)] });
	Object.defineProperty(document.defaultView!.Element.prototype, 'scrollTo', { value: () => { } });
	const outside = document.createElement('button');
	document.body.append(outside);
	const open = () => {
		const hidden = promiseWithResolvers<void>();
		menus.showContextMenu({
			getAnchor: () => origin, getActions: () => [menuAction('Open')],
			focusRestore: origin, onHide: () => hidden.resolve(),
		});
		return hidden.promise;
	};
	outside.focus();
	const first = open();
	assert.equal(document.activeElement, outside);
	popups[0]!.finish({});
	await first;
	assert.equal(document.activeElement, origin);
	const second = open();
	outside.focus();
	popups[1]!.finish({});
	await second;
	assert.equal(document.activeElement, outside);
});

test('already canceled system requests do not display or disturb the current popup', async () => {
	using fixture = new SystemMenuFixture();
	const existing = fixture.show('Existing');
	assert.equal(await fixture.show('Canceled', CancellationToken.Cancelled), true);
	assert.deepEqual({ popups: fixture.popups.length, closes: fixture.closeRequests, hidden: fixture.hidden }, { popups: 1, closes: 0, hidden: [{ label: 'Canceled', cancelled: true }] });
	fixture.popups[0].finish({});
	await existing;
});

test('canceling a system request waits for its popup callback and ignores the canceled selection', async () => {
	using fixture = new SystemMenuFixture({ delayClose: true });
	using source = new CancellationTokenSource();
	let runs = 0;
	const selected = { ...menuAction('Selected'), run: () => { runs++; } };
	const old = fixture.show('Old', source.token, selected);
	source.cancel();
	assert.equal(await fixture.show('Still closing'), true);
	assert.deepEqual({ closes: fixture.closeRequests, popups: fixture.popups.length }, { closes: 1, popups: 1 });
	fixture.closeAcknowledged.resolve();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(fixture.hidden, [{ label: 'Still closing', cancelled: true }]);
	fixture.popups[0].finish({ selectedId: 'action-1' });
	assert.equal(await old, true);
	const next = fixture.show('Next', undefined, selected);
	assert.equal(fixture.popups.length, 2);
	fixture.popups[0].finish({ selectedId: 'action-1' });
	fixture.popups[1].finish({ selectedId: 'action-1' });
	assert.equal(await next, false);
	assert.deepEqual({ runs, hidden: fixture.hidden, events: fixture.events }, {
		runs: 1, hidden: [{ label: 'Still closing', cancelled: true }, { label: 'Old', cancelled: true }, { label: 'Next', cancelled: false }], events: ['show', 'hide', 'show', 'hide'],
	});
});

test('an IPC close acknowledgment cannot free a system slot before the popup callback', async () => {
	using fixture = new SystemMenuFixture({ delayClose: true });
	using source = new CancellationTokenSource();
	const old = fixture.show('Old', source.token);
	try {
		source.cancel();
		fixture.closeAcknowledged.resolve();
		await new Promise<void>(resolve => setImmediate(resolve));
		fixture.show('Still closing');
		assert.deepEqual({ popups: fixture.popups.length, hidden: [...fixture.hidden], events: [...fixture.events] }, {
			popups: 1, hidden: [{ label: 'Still closing', cancelled: true }], events: ['show'],
		});
	} finally {
		for (const popup of fixture.popups) { popup.finish({}); }
		await old;
	}
});

for (const fromButton of [true, false]) {
	test(`canceling a system menu preserves its replacement ${fromButton ? 'from the same button' : 'from the row'}`, async () => {
		using fixture = new SystemMenuFixture({ delayClose: true });
		using source = new CancellationTokenSource();
		const button = fixture.document.querySelector<HTMLButtonElement>('#origin')!;
		const menuTarget = { element: button, getExpandedTrigger: () => button };
		const marked = () => button.classList.contains(contextMenuTargetClass);
		let runs = 0;
		const old = promiseWithResolvers<void>();
		fixture.menus.showContextMenu({
			getAnchor: () => ({ x: 10, y: 20, targetWindow: fixture.document.defaultView! }),
			getActions: () => [{ ...menuAction('Old'), run: () => { runs++; } }],
			cancellationToken: source.token,
			menuTarget,
			onHide: cancelled => {
				fixture.hidden.push({ label: 'Old', cancelled });
				old.resolve();
			},
		});
		assert.equal(marked(), true);
		assert.equal(button.getAttribute('aria-expanded'), 'true');
		fixture.showBrowser('Replacement', fromButton ? menuTarget : { element: button });
		source.cancel();
		fixture.closeAcknowledged.resolve();
		await new Promise<void>(resolve => setImmediate(resolve));
		assert.deepEqual(fixture.hidden, []);
		fixture.popups[0].finish({ selectedId: 'action-1' });
		await old.promise;
		const view = fixture.document.querySelector<HTMLElement>('.ash-context-view')!;
		assert.deepEqual({ visible: !view.hidden, label: fixture.document.querySelector('[role="menuitem"]')?.textContent, hidden: fixture.hidden, events: fixture.events, runs }, {
			visible: true, label: 'Replacement', hidden: [{ label: 'Old', cancelled: true }], events: ['show'], runs: 0,
		});
		assert.equal(marked(), true);
		assert.equal(button.getAttribute('aria-expanded'), String(fromButton));
		fixture.menus.hideContextMenu();
		assert.equal(view.hidden, true);
		assert.equal(marked(), false);
		assert.equal(button.getAttribute('aria-expanded'), 'false');
	});
}

test('a system request canceled by the show event never executes a late selection', async () => {
	using fixture = new SystemMenuFixture();
	using source = new CancellationTokenSource();
	let runs = 0;
	using shown = fixture.menus.onDidShowContextMenu(() => source.cancel());
	const ended = fixture.show('Old', source.token, { ...menuAction('Old'), run: () => { runs++; } });
	await ended;
	fixture.popups[0].finish({ selectedId: 'action-1' });
	assert.deepEqual({ runs, closes: fixture.closeRequests, hidden: fixture.hidden }, { runs: 0, closes: 1, hidden: [{ label: 'Old', cancelled: true }] });
});

test('a failed system close keeps the real slot occupied but allows a later close to retry', async () => {
	const failure = new Error('Host close fixture failure');
	const logged = promiseWithResolvers<void>();
	const errors: unknown[][] = [];
	const previousError = console.error;
	console.error = (...args: unknown[]) => { errors.push(args); logged.resolve(); };
	using restore = toDisposable(() => { console.error = previousError; });
	let attempts = 0;
	using fixture = new SystemMenuFixture({ close: () => ++attempts === 1 ? Promise.reject(failure) : Promise.resolve() });
	using source = new CancellationTokenSource();
	const old = fixture.show('Old', source.token);
	source.cancel();
	await logged.promise;
	assert.equal(await fixture.show('Still occupied'), true);
	fixture.menus.hideContextMenu();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual({ closes: fixture.closeRequests, popups: fixture.popups.length, hidden: fixture.hidden }, { closes: 2, popups: 1, hidden: [{ label: 'Still occupied', cancelled: true }] });
	fixture.popups[0].finish({});
	await old;
	const next = fixture.show('Next');
	assert.deepEqual({ closes: fixture.closeRequests, popups: fixture.popups.length, errors: errors.map(args => args[1]) }, { closes: 2, popups: 2, errors: [failure] });
	fixture.popups[1].finish({});
	await next;
});

test('a system hide callback can open a successor without losing visibility or its popup slot', async () => {
	using fixture = new SystemMenuFixture();
	using source = new CancellationTokenSource();
	let next!: Promise<boolean>;
	const old = fixture.show('Old', source.token, menuAction('Old'), () => { next = fixture.show('Reentrant'); });
	fixture.popups[0].finish({});
	await old;
	source.cancel();
	assert.deepEqual({ popups: fixture.popups.length, closes: fixture.closeRequests, events: fixture.events }, { popups: 2, closes: 0, events: ['show'] });
	fixture.popups[1].finish({});
	await next;
	assert.deepEqual(fixture.events, ['show', 'hide']);
});

test('a browser hide callback keeps its reentrant successor visible in the Electron service', () => {
	using fixture = new SystemMenuFixture();
	using source = new CancellationTokenSource();
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.querySelector<HTMLButtonElement>('#origin')!,
		getActions: () => [menuAction('Old')], cancellationToken: source.token,
		anchorAlignment: AnchorAlignment.Left, anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
		onHide: () => fixture.showBrowser('Reentrant'),
	});
	source.cancel();
	assert.deepEqual({ label: fixture.document.querySelector('[role="menuitem"]')?.textContent, events: fixture.events }, { label: 'Reentrant', events: ['show'] });
	fixture.menus.hideContextMenu();
	assert.deepEqual(fixture.events, ['show', 'hide']);
});

for (const disposed of [false, true]) {
	test(`a started system action ${disposed ? 'suppresses its failure after window disposal' : 'reports a failure once despite later presentation cancellation'}`, async () => {
		using fixture = new SystemMenuFixture();
		using source = new CancellationTokenSource();
		const pending = promiseWithResolvers<void>();
		const started = promiseWithResolvers<void>();
		const reported = promiseWithResolvers<void>();
		using listener = fixture.notifications.model.onDidAdd(() => reported.resolve());
		const selected = { ...menuAction('Selected'), run: () => { started.resolve(); return pending.promise; } };
		fixture.show('Old', source.token, selected);
		fixture.popups[0].finish({ selectedId: 'action-1' });
		await started.promise;
		source.cancel();
		if (disposed) fixture.menus.dispose();
		pending.reject(new Error('Clipboard fixture failure'));
		if (!disposed) await reported.promise;
		else await pending.promise.catch(() => { });
		assert.deepEqual(fixture.notifications.model.getNotifications().map(item => item.message), disposed ? [] : ['Clipboard fixture failure']);
	});
}

test('a structured system action failure is reported with its message', async () => {
	using fixture = new SystemMenuFixture();
	const ended = fixture.show('Failure', undefined, {
		...menuAction('Failure'),
		run() { throw { message: 'Clipboard unavailable' }; },
	});
	fixture.popups[0].finish({ selectedId: 'action-1' });
	await ended;
	assert.deepEqual(fixture.notifications.model.getNotifications().map(item => item.message), ['Clipboard unavailable']);
});

test('a synchronous system action failure is reported exactly once', async () => {
	using fixture = new SystemMenuFixture();
	const ended = fixture.show('Failure', undefined, { ...menuAction('Failure'), run() { throw new Error('Synchronous fixture failure'); } });
	fixture.popups[0].finish({ selectedId: 'action-1' });
	await ended;
	assert.deepEqual(fixture.notifications.model.getNotifications().map(item => item.message), ['Synchronous fixture failure']);
});

for (const ending of ['cancel', 'selected', 'dispose'] as const) {
	test(`system ${ending} releases the request token listener`, async () => {
		using fixture = new SystemMenuFixture();
		using source = new CancellationTokenSource();
		let released = 0;
		const token: CancellationToken = {
			get isCancellationRequested() { return source.token.isCancellationRequested; },
			onCancellationRequested(listener) {
				const subscription = source.token.onCancellationRequested(listener);
				return toDisposable(() => { subscription.dispose(); released++; });
			},
		};
		const ended = fixture.show('Old', token);
		if (ending === 'cancel') source.cancel();
		else if (ending === 'selected') fixture.popups[0].finish({ selectedId: 'action-1' });
		else fixture.menus.dispose();
		await ended;
		assert.equal(released, 1);
	});
}

test('system cancellation does not close a different window menu or steal its focus', async () => {
	using first = new SystemMenuFixture();
	using second = new SystemMenuFixture();
	const changes: boolean[] = [];
	using drag = registerWindowDragRegions(first.document, enabled => changes.push(enabled));
	using source = new CancellationTokenSource();
	const old = first.show('First', source.token);
	assert.deepEqual(changes, [false]);
	second.showBrowser('Second');
	const focus = second.document.activeElement;
	source.cancel();
	await old;
	assert.deepEqual(changes, [false, true]);
	assert.deepEqual({ label: second.document.querySelector('[role="menuitem"]')?.textContent, focus: second.document.activeElement, closes: second.closeRequests }, { label: 'Second', focus, closes: 0 });
});

test('custom Desktop menus render in a separate document and release it after an action', async () => {
	using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
	using popup = new MenuWindowFixture(fixture.document);
	const changes: boolean[] = [];
	using drag = registerWindowDragRegions(fixture.document, enabled => changes.push(enabled));
	let runs = 0;
	let hides = 0;
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.getElementById('origin')!,
		getActions: () => [{ ...menuAction('Select'), run() { runs++; } }],
		useNativeWindow: true,
		onHide: () => { hides++; },
	});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(fixture.document.querySelector('[role="menu"]'), null);
	assert.equal(popup.document.querySelector('[role="menuitem"]')?.textContent, 'Select');
	assert.equal(fixture.presentations.length, 1);
	assert.match(fixture.presentations[0].windowName, /^ash-context-menu-/);
	assert.deepEqual(fixture.events, ['show']);
	assert.deepEqual(changes, [false]);
	(popup.document.querySelector('[role="menuitem"]') as HTMLElement).click();
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(changes, [false, true]);
	assert.deepEqual({ runs, hides, closed: popup.closed, events: fixture.events, systemPopups: fixture.popups.length }, { runs: 1, hides: 1, closed: true, events: ['show', 'hide'], systemPopups: 0 });
});

test('cancelling a menu window before it mounts closes it and hides the request once', async () => {
	using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
	using popup = new MenuWindowFixture(fixture.document);
	using source = new CancellationTokenSource();
	let hides = 0;
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.getElementById('origin')!,
		getActions: () => [menuAction('Cancelled')],
		useNativeWindow: true,
		cancellationToken: source.token,
		onHide: () => { hides++; },
	});
	source.cancel();
	await new Promise(resolve => setImmediate(resolve));
	fixture.menus.hideContextMenu();
	assert.deepEqual({ hides, closed: popup.closed, events: fixture.events }, { hides: 1, closed: true, events: [] });
	assert.equal(popup.document.querySelector('[role="menu"]'), null);
});

test('a menu window follows source accessibility and theme changes until it closes', async () => {
	using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
	using popup = new MenuWindowFixture(fixture.document);
	const source = fixture.document.documentElement;
	source.setAttribute('lang', 'zh-CN');
	source.setAttribute('data-color-theme', 'ash-high-contrast-dark');
	source.classList.add('hc-black', 'ash-high-contrast');
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.getElementById('origin')!,
		getActions: () => [menuAction('Select')],
		useNativeWindow: true,
	});
	await new Promise(resolve => setImmediate(resolve));
	const root = popup.document.documentElement;
	assert.equal(root.lang, 'zh-CN');
	assert.equal(root.getAttribute('data-color-theme'), 'ash-high-contrast-dark');
	assert.equal(root.classList.contains('hc-black'), true);
	source.setAttribute('dir', 'rtl');
	source.setAttribute('data-color-theme', 'ash-high-contrast-light');
	source.classList.replace('hc-black', 'hc-light');
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(root.dir, 'rtl');
	assert.equal(root.getAttribute('data-color-theme'), 'ash-high-contrast-light');
	assert.equal(root.classList.contains('hc-black'), false);
	assert.equal(root.classList.contains('hc-light'), true);
	fixture.menus.hideContextMenu();
	source.setAttribute('data-color-theme', 'ash-dark');
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(popup.closed, true);
	assert.equal(root.getAttribute('data-color-theme'), 'ash-high-contrast-light');
});

class MenuWindowFixture extends Disposable {
	readonly document: Document;
	closed = false;

	constructor(sourceDocument: Document) {
		super();
		const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>');
		this._register(toDisposable(() => dom.window.close()));
		this.document = dom.window.document;
		Object.defineProperty(dom.window, 'closed', { get: () => this.closed });
		dom.window.resizeTo = () => { };
		dom.window.moveTo = () => { };
		const originalClose = dom.window.close.bind(dom.window);
		dom.window.close = () => { this.closed = true; };
		this._register(toDisposable(originalClose));
		const source = sourceDocument.defaultView!;
		const open = source.open;
		source.open = () => dom.window as unknown as Window;
		this._register(toDisposable(() => { source.open = open; }));
	}
}

test('a blocked menu window resets its trigger and reports a localized failure', () => {
	using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
	const source = fixture.document.defaultView!;
	const originalOpen = source.open;
	source.open = () => null;
	using restore = toDisposable(() => { source.open = originalOpen; });
	let hides = 0;
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.getElementById('origin')!,
		getActions: () => [menuAction('Blocked')],
		useNativeWindow: true,
		onHide: () => { hides++; },
	});
	assert.equal(hides, 1);
	assert.deepEqual(fixture.events, []);
	assert.deepEqual(fixture.notifications.model.getNotifications().map(item => item.message), ['Unable to open menu.']);
});

test('cancelling an unmounted native menu preserves a successor opened by its hide callback', async () => {
	using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
	using first = new MenuWindowFixture(fixture.document);
	using second = new MenuWindowFixture(fixture.document);
	using cancellation = new CancellationTokenSource();
	const source = fixture.document.defaultView!;
	const originalOpen = source.open;
	let opens = 0;
	source.open = () => opens++ === 0 ? first.document.defaultView : second.document.defaultView;
	using restore = toDisposable(() => { source.open = originalOpen; });
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.document.getElementById('origin')!,
		getActions: () => [menuAction('Retired')],
		useNativeWindow: true,
		cancellationToken: cancellation.token,
		onHide: () => fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction('Successor')],
			useNativeWindow: true,
		}),
	});
	cancellation.cancel();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(first.closed, true);
	assert.equal(second.closed, false);
	assert.equal(second.document.querySelector('[role="menuitem"]')?.textContent, 'Successor');
	fixture.menus.hideContextMenu();
	assert.equal(second.closed, true);
	assert.deepEqual(fixture.events, ['show', 'hide']);
});

suite('Native menu dismissal', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a menu takes focus only after its native host has been presented', async () => {
		const pending = promiseWithResolvers<boolean>();
		using fixture = new SystemMenuFixture({ menuStyle: 'custom', presentWindow: () => pending.promise });
		using popup = new MenuWindowFixture(fixture.document);
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction('Open')],
			useNativeWindow: true,
			autoSelectItem: true,
		});
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(fixture.presentations.length, 1);
		assert.equal(popup.document.activeElement, popup.document.body);
		pending.resolve(true);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(popup.document.activeElement, popup.document.querySelector('[role="menuitem"]'));
		assert.equal(popup.closed, false);
	});

	test('a failed native presentation closes the rendered menu and reports once', async () => {
		using fixture = new SystemMenuFixture({ menuStyle: 'custom', presentWindow: async () => { throw new Error('Presentation failed'); } });
		using popup = new MenuWindowFixture(fixture.document);
		let hides = 0;
		fixture.menus.showContextMenu({ getAnchor: () => fixture.document.getElementById('origin')!, getActions: () => [menuAction('Open')], useNativeWindow: true, onHide: () => { hides++; } });
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual({ closed: popup.closed, hides, events: fixture.events }, { closed: true, hides: 1, events: ['show', 'hide'] });
		assert.deepEqual(fixture.notifications.model.getNotifications().map(item => item.message), ['Presentation failed']);
	});

	for (const outcome of ['success', 'failure']) {
		test(`a cancelled menu ignores a late native presentation ${outcome}`, async () => {
			const pending = promiseWithResolvers<boolean>();
			using fixture = new SystemMenuFixture({ menuStyle: 'custom', presentWindow: () => pending.promise });
			using popup = new MenuWindowFixture(fixture.document);
			using cancellation = new CancellationTokenSource();
			let rendered = 0;
			fixture.menus.showContextMenu({
				getAnchor: () => fixture.document.getElementById('origin')!,
				getActions: () => [menuAction('Open')],
				useNativeWindow: true,
				cancellationToken: cancellation.token,
				onDidRenderMenu: () => { rendered++; },
			});
			await new Promise(resolve => setImmediate(resolve));
			cancellation.cancel();
			if (outcome === 'success') pending.resolve(true);
			else pending.reject(new Error('Window was released'));
			await new Promise(resolve => setImmediate(resolve));
			assert.equal(popup.closed, true);
			assert.equal(rendered, 0);
			assert.equal(popup.document.activeElement, popup.document.body);
			assert.deepEqual(fixture.notifications.model.getNotifications(), []);
			assert.deepEqual(fixture.events, ['show', 'hide']);
		});
	}

	test('Escape does not return focus over a successor opened by the hide callback', async () => {
		using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
		using first = new MenuWindowFixture(fixture.document);
		using second = new MenuWindowFixture(fixture.document);
		const source = fixture.document.defaultView!;
		let opens = 0;
		let sourceFocuses = 0;
		let focusAtSuccessor = 0;
		source.open = () => opens++ === 0 ? first.document.defaultView : second.document.defaultView;
		source.focus = () => { sourceFocuses++; };
		const anchor = fixture.document.getElementById('origin')!;
		fixture.menus.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [menuAction('Old')],
			useNativeWindow: true,
			onHide: () => {
				fixture.menus.showContextMenu({
					getAnchor: () => anchor,
					getActions: () => [menuAction('Successor')],
					useNativeWindow: true,
				});
				focusAtSuccessor = sourceFocuses;
			},
		});
		await new Promise(resolve => setImmediate(resolve));
		first.document.dispatchEvent(new first.document.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(first.closed, true);
		assert.equal(second.closed, false);
		assert.equal(second.document.querySelector('[role="menuitem"]')?.textContent, 'Successor');
		assert.equal(sourceFocuses, focusAtSuccessor);
	});

	test('closing a native menu preserves a DOM successor opened by its hide callback', async () => {
		using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
		using popup = new MenuWindowFixture(fixture.document);
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction('Old')],
			useNativeWindow: true,
			onHide: () => fixture.showBrowser('Successor'),
		});
		await new Promise(resolve => setImmediate(resolve));
		fixture.menus.hideContextMenu();
		assert.equal(popup.closed, true);
		assert.equal(fixture.document.querySelector('[role="menuitem"]')?.textContent, 'Successor');
		assert.deepEqual(fixture.hidden, []);
	});

	test('Escape leaves focus chosen by the dismissal callback intact', async () => {
		using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
		using popup = new MenuWindowFixture(fixture.document);
		fixture.document.defaultView!.focus = () => { };
		const next = fixture.document.createElement('button');
		fixture.document.body.append(next);
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction('Old')],
			useNativeWindow: true,
			onHide: () => next.focus(),
		});
		await new Promise(resolve => setImmediate(resolve));
		popup.document.dispatchEvent(new popup.document.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		assert.equal(popup.closed, true);
		assert.equal(fixture.document.activeElement, next);
	});

	test('losing the native window preserves the blur reason without restoring source focus', async () => {
		using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
		using popup = new MenuWindowFixture(fixture.document);
		let sourceFocuses = 0;
		fixture.document.defaultView!.focus = () => { sourceFocuses++; };
		const reasons: (ContextViewHideReason | undefined)[] = [];
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction('Old')],
			useNativeWindow: true,
			onHide: (_cancelled, reason) => reasons.push(reason),
		});
		await new Promise(resolve => setImmediate(resolve));
		popup.document.defaultView!.dispatchEvent(new popup.document.defaultView!.Event('blur'));
		assert.equal(popup.closed, true);
		assert.deepEqual(reasons, [ContextViewHideReason.WindowBlur]);
		assert.equal(sourceFocuses, 0);
		assert.deepEqual(fixture.events, ['show', 'hide']);
	});

	test('a failing dismissal callback still releases visibility and window resources', async () => {
		using fixture = new SystemMenuFixture({ menuStyle: 'custom' });
		using popup = new MenuWindowFixture(fixture.document);
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.document.getElementById('origin')!,
			getActions: () => [menuAction('Old')],
			useNativeWindow: true,
			onHide: () => { throw new Error('Fixture dismissal failure'); },
		});
		await new Promise(resolve => setImmediate(resolve));
		assert.throws(() => fixture.menus.hideContextMenu(), /Fixture dismissal failure/);
		assert.equal(popup.closed, true);
		assert.deepEqual(fixture.events, ['show', 'hide']);
		fixture.showBrowser('Next');
		assert.equal(fixture.document.querySelector('[role="menuitem"]')?.textContent, 'Next');
		assert.deepEqual(fixture.events, ['show', 'hide', 'show']);
	});
});
