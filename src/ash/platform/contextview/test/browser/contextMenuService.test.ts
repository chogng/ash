import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { InMemoryStorageService, IStorageService } from '../../../storage/common/storage.js';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { h, ModifierKeyEmitter } from '../../../../base/browser/dom.js';
import type { IAction } from '../../../../base/common/actions.js';
import { type IMenuActionOptions, IMenuService, MenuId, MenuRegistry } from '../../../actions/common/actions.js';
import { ContextKeyService, IContextKeyService } from '../../../contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ActionRunner, Separator, SubmenuAction } from '../../../../base/common/actions.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { MenuService } from '../../../actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../../commands/common/commands.js';
import { ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryServiceShape } from '../../../telemetry/common/telemetryUtils.js';
import { WorkbenchToolBar } from '../../../actions/browser/toolbar.js';
import { contextViewMenuCloseAnimation } from '../../../../base/browser/ui/contextview/contextview.js';
import { IContextViewService } from '../../browser/contextView.js';
import { ContextViewService } from '../../browser/contextViewService.js';
import { ContextMenuService } from '../../browser/contextMenuService.js';
import { IKeybindingService } from '../../../keybinding/common/keybinding.js';
import { INotificationService } from '../../../notification/common/notification.js';
import { promiseWithResolvers } from '../../../../base/common/async.js';
import { ButtonActionViewItem } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { DropdownMenu } from '../../../../base/browser/ui/dropdown/dropdown.js';
import { CancellationError, errorHandler } from '../../../../base/common/errors.js';
import { contextMenuTargetClass } from '../../../../base/browser/contextmenu.js';

test('menu delegates prepend explicit actions and use their context-key scope', async () => {
	const environment = new JSDOM('<!doctype html><body></body>');
	Object.defineProperty(globalThis, 'window', {
		configurable: true,
		value: environment.window,
	});
	const { ContextMenuMenuDelegate } = await import(
		'../../browser/contextMenuService.js'
	);
	const explicit = action('explicit');
	const contributed = action('contributed');
	using globalContext = new ContextKeyService();
	using scopedContext = globalContext.createScoped(h(environment.window.document, 'div'));
	let receivedContext: unknown;
	const menuService = {
		getMenuActions(
			_id: MenuId,
			contextKeyService?: IContextKeyService,
			_options?: IMenuActionOptions,
		) {
			receivedContext = contextKeyService;
			return [['navigation', [contributed]]];
		},
	} as unknown as IMenuService;
	const delegate = ContextMenuMenuDelegate.transform({
		menuId: MenuId.for('test.contextMenu'),
		contextKeyService: scopedContext,
		getAnchor: () => environment.window.document.body,
		getActions: () => [explicit],
	}, menuService, globalContext);

	assert.deepEqual(
		delegate.getActions().filter((item) => item.id !== 'ash.actions.separator'),
		[explicit, contributed],
	);
	assert.equal(receivedContext, scopedContext);
	environment.window.close();
	Reflect.deleteProperty(globalThis, 'window');
});

function action(id: string): IAction {
	return {
		id,
		label: id,
		tooltip: id,
		enabled: true,
		run() { },
	};
}

test('browser context menus reject missing services during creation', async () => {
	const { ContextMenuService } = await import('../../browser/contextMenuService.js');
	using services = new InstantiationService();
	assert.throws(() => services.createInstance(ContextMenuService), /menuService/);
});

class BrowserMenuFixture extends Disposable {
	readonly document: Document;
	readonly services: InstantiationService;
	readonly views: ContextViewService;
	readonly menus: ContextMenuService;
	readonly telemetry = new NullTelemetryServiceShape();
	readonly events: unknown[] = [];
	readonly errors: string[] = [];
	readonly origin: HTMLButtonElement;
	readonly outside: HTMLButtonElement;

	constructor() {
		super();
		const browser = new JSDOM('<!doctype html><body><button id="origin">Origin</button><button id="outside">Outside</button></body>');
		this._register(toDisposable(() => browser.window.close()));
		Object.defineProperty(browser.window.Element.prototype, 'scrollTo', { value: () => { } });
		this.document = browser.window.document;
		this.origin = this.document.querySelector<HTMLButtonElement>('#origin')!;
		// jsdom has no layout; focus restoration requires a painted origin.
		Object.defineProperty(this.origin, 'getClientRects', { value: () => [new browser.window.DOMRect(0, 0, 100, 20)] });
		this.outside = this.document.querySelector<HTMLButtonElement>('#outside')!;
		this.services = this._register(new InstantiationService());
		const contextKeys = this._register(new ContextKeyService());
		this.services.registerInstance(IContextKeyService, contextKeys);
		const commands: ICommandService = {
			_serviceBrand: undefined,
			onWillExecuteCommand: Event.None, onDidExecuteCommand: Event.None,
			async executeCommand() { throw new Error('No command in this fixture'); },
		};
		this.services.registerInstance(ICommandService, commands);
		this.services.registerSingleton(IStorageService, () => new InMemoryStorageService());
		this.services.registerInstance(IMenuService, this.services.createInstance(MenuService));
		this.views = this._register(new ContextViewService(this.document.body));
		this.services.registerInstance(IContextViewService, this.views);
		this.services.registerInstance(IKeybindingService, {
			_serviceBrand: undefined,
			inChordMode: false, onDidUpdateKeybindings: Event.None,
			getKeybindings: () => [],
			enableKeybindingHoldMode: () => undefined, registerSchemaContribution: () => Disposable.None,
			resolveKeybinding() { throw new Error('No binding in this fixture'); },
			resolveUserBinding: () => undefined, lookupKeybindings: () => [], lookupKeybinding: () => undefined,
		});
		this.telemetry.publicLog2 = (name, data) => this.events.push([name, data]);
		this.services.registerInstance(ITelemetryService, this.telemetry);
		this.services.registerInstance(INotificationService, { error: (message: string) => this.errors.push(message) } as unknown as INotificationService);
		this.menus = this._register(this.services.createInstance(ContextMenuService));
	}

	show(label: string, token?: CancellationToken, onHide?: (cancelled: boolean) => void): void {
		this.menus.showContextMenu({ getAnchor: () => this.origin, getActions: () => [action(label)], cancellationToken: token, onHide });
	}

	get visibleLabel(): string | undefined {
		return this.document.querySelector('[role="menuitem"]')?.textContent ?? undefined;
	}
}

test('browser menus only report executed, registered commands and respect skipTelemetry', async () => {
	using fixture = new BrowserMenuFixture();
	using runner = new ActionRunner();
	using command = CommandsRegistry.register('menu.test.run', () => undefined);
	const selected = action('menu.test.run');
	const local = action('private/resource');
	const delegate = { getAnchor: () => fixture.origin, getActions: () => [local, selected], actionRunner: runner };
	fixture.menus.showContextMenu(delegate);
	fixture.menus.hideContextMenu();
	fixture.menus.showContextMenu(delegate);
	await runner.run(local);
	fixture.menus.showContextMenu({ ...delegate, skipTelemetry: true });
	await runner.run(selected);
	assert.deepEqual(fixture.events, []);
	fixture.menus.showContextMenu(delegate);
	await runner.run(selected, { resource: 'private' });
	await runner.run(selected);
	assert.deepEqual(fixture.events, [['workbenchActionExecuted', { id: selected.id, from: 'contextMenu' }]]);
});

test('a toolbar overflow action is recorded once with its toolbar source', () => {
	using fixture = new BrowserMenuFixture();
	using command = CommandsRegistry.register('menu.test.overflow', () => undefined);
	using toolbar = new WorkbenchToolBar(fixture.document.body, fixture.menus, {
		telemetryService: fixture.telemetry, telemetrySource: 'toolbarTest',
	});
	const item = action('menu.test.overflow');
	toolbar.setActions([], [item]);
	toolbar.element.querySelector('button')!.click();
	assert.equal(fixture.visibleLabel, item.label);
	fixture.document.querySelector<HTMLElement>('[role="menuitem"]')!.click();
	assert.equal(fixture.visibleLabel, undefined);
	assert.deepEqual(fixture.events, [['workbenchActionExecuted', { id: item.id, from: 'toolbarTest' }]]);
});

test('dropdowns close synchronously when the window cannot play CSS animations', () => {
	using fixture = new BrowserMenuFixture();
	fixture.document.body.classList.add('ash-enable-motion');
	using dropdown = new DropdownMenu(fixture.origin, [action('Open')], fixture.menus);
	dropdown.show();
	assert.equal(fixture.visibleLabel, 'Open');
	dropdown.hide();
	assert.equal(fixture.visibleLabel, undefined);
	assert.ok(fixture.views.getContextViewElement().hidden);
});

test('a pending hover cannot open a submenu during its parent’s close animation', () => {
	using fixture = new BrowserMenuFixture();
	const { menus, origin, document } = fixture;
	document.body.classList.add('ash-enable-motion');
	mock.timers.enable({ apis: ['setTimeout'] });
	using reset = toDisposable(() => mock.timers.reset());
	menus.showContextMenu({
		getAnchor: () => origin, getActions: () => [new SubmenuAction('parent', 'Parent', [action('Child')])],
		closeAnimation: contextViewMenuCloseAnimation, submenuHoverDelay: 50,
	});
	const trigger = document.querySelector<HTMLElement>('.ash-submenu-trigger')!;
	const move = new document.defaultView!.MouseEvent('mousemove', { bubbles: true });
	Object.defineProperty(move, 'movementX', { value: 1 });
	trigger.dispatchEvent(move);
	menus.hideContextMenu();
	mock.timers.tick(50);
	assert.equal(trigger.getAttribute('aria-expanded'), 'false');
	assert.equal(document.querySelectorAll('[role="menu"]').length, 1);
});

test('animated menus release their target immediately and discard the old rendering on replacement or disposal', () => {
	using fixture = new BrowserMenuFixture();
	const { menus, origin, document } = fixture;
	document.body.classList.add('ash-enable-motion');
	const hidden: boolean[] = [];
	for (const local of [false, true]) {
		menus.showContextMenu({
			getAnchor: () => origin, getActions: () => [action('First')], menuTarget: { element: origin },
			closeAnimation: contextViewMenuCloseAnimation, domForShadowRoot: local ? origin : undefined,
			onHide: cancelled => hidden.push(cancelled),
		});
		const root = local ? origin.lastElementChild!.shadowRoot! : document;
		const view = root.querySelector<HTMLElement>('.ash-context-view-menu')!;
		assert.ok(origin.classList.contains(contextMenuTargetClass));
		menus.hideContextMenu();
		menus.hideContextMenu();
		assert.ok(!origin.classList.contains(contextMenuTargetClass));
		assert.ok(view.inert && view.querySelector('[role="menu"]'));
		if (local) menus.dispose();
		else fixture.show('Next');
		assert.equal(view.querySelector('[role="menu"]')?.textContent, local ? undefined : 'Next');
		assert.equal(origin.childElementCount, 0);
	}
	assert.deepEqual(hidden, [true, true]);
});

test('numeric selection follows the requested action through menu group headers and separators', () => {
	using fixture = new BrowserMenuFixture();
	const { document, origin, menus, services } = fixture;
	const id = MenuId.for('test.browser.menuSelection');
	using title = MenuRegistry.appendMenuGroup(id, { group: 'navigation', title: 'Section' });
	using entry = MenuRegistry.appendMenuItem(id, { group: 'navigation', command: { id: 'test.group.selected', title: 'Item' } });
	const first = services.get(IMenuService).getMenuActions(id)[0][1][0];
	const actions = [first, new Separator(), new Separator(), action('Last')];
	for (const autoSelectItem of [0, 3, 1, -1, 1.5, 4, NaN]) {
		menus.showContextMenu({ getAnchor: () => origin, getActions: () => actions, autoSelectItem });
		const items = document.querySelectorAll('[role="menuitem"]');
		const expected = autoSelectItem === 0 ? items[0] : autoSelectItem === 3 ? items[1] : document.querySelector('[role="menu"]');
		assert.equal(document.activeElement, expected, String(autoSelectItem));
	}
});

test('show callbacks, mouse blocking and modifier reset apply only to mounted menus', () => {
	using fixture = new BrowserMenuFixture();
	const { document, menus, origin } = fixture;
	const targetWindow = document.defaultView!;
	const modifiers = ModifierKeyEmitter.getInstance(targetWindow);
	using cleanup = toDisposable(() => ModifierKeyEmitter.disposeInstance(targetWindow));
	targetWindow.dispatchEvent(new targetWindow.KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
	let shown = 0;
	const request = { getAnchor: () => origin, onShow: () => { shown++; } };
	menus.showContextMenu({ ...request, getActions: () => [] });
	assert.equal(shown, 0);
	assert.equal(modifiers.keyStatus.altKey, true);
	menus.configure({ blockMouse: false });
	menus.showContextMenu({ ...request, getActions: () => [action('Run')] });
	assert.equal(shown, 1);
	assert.equal(document.querySelector('.ash-context-view-pointer-shield'), null);
	menus.hideContextMenu();
	assert.equal(modifiers.keyStatus.altKey, false);
	menus.configure({ blockMouse: true });
	menus.showContextMenu({ ...request, getActions: () => [action('Run')] });
	assert.ok(document.querySelector('.ash-context-view-pointer-shield'));
	assert.equal(shown, 2);
});

test('explicit group headers override contributed titles and leave unrelated groups unlabelled', () => {
	using fixture = new BrowserMenuFixture();
	const { document, origin, services, menus } = fixture;
	const id = MenuId.for('test.browser.menuGroups');
	using title = MenuRegistry.appendMenuGroup(id, { group: 'navigation', title: 'Contributed' });
	using entry = MenuRegistry.appendMenuItem(id, { group: 'navigation', command: { id: 'test.group.item', title: 'Item' } });
	const item = services.get(IMenuService).getMenuActions(id)[0][1][0];
	menus.showContextMenu({
		getAnchor: () => origin,
		getActions: () => [new Separator('Empty'), new Separator('Explicit'), item, { ...action('Next'), menuHint: 'Hint' },
		new Separator(), action('Last'), new Separator('Trailing')],
	});
	const headers = document.querySelectorAll('.ash-menu-header span');
	assert.deepEqual([...headers].map(header => header.textContent), ['Explicit']);
	const [first, next, last] = document.querySelectorAll('[role="menuitem"]');
	assert.equal(first.getAttribute('aria-describedby'), headers[0].id);
	assert.equal(next.getAttribute('aria-description'), 'Explicit, Hint');
	assert.equal(last.hasAttribute('aria-describedby'), false);
});

test('a point menu inside a picker returns focus one level at a time', () => {
	using fixture = new BrowserMenuFixture();
	const { document, origin, outside, views, menus } = fixture;
	const row = h(document, 'button');
	Object.defineProperty(row, 'getClientRects', { value: () => origin.getClientRects() });
	outside.focus();
	views.show({ anchor: origin, content: row, isMenu: true, dropdownTrigger: origin });
	row.focus();
	menus.showContextMenu({
		getAnchor: () => ({ x: 4, y: 8, targetWindow: document.defaultView! }),
		getActions: () => [action('Open')],
		focusRestore: row,
	});
	assert.equal(document.activeElement?.getAttribute('role'), 'menu');
	assert.ok(row.isConnected);
	assert.equal(document.querySelectorAll('.ash-context-view-pointer-shield').length, 1);
	const escape = () => document.activeElement!.dispatchEvent(new document.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	escape();
	assert.equal(fixture.visibleLabel, undefined);
	assert.equal(document.activeElement, row);
	escape();
	assert.equal(row.isConnected, false);
	assert.equal(document.activeElement, origin);
});

test('an already canceled browser request leaves the existing menu alone', () => {
	using fixture = new BrowserMenuFixture();
	const hidden: boolean[] = [];
	fixture.show('Existing');
	fixture.show('Canceled', CancellationToken.Cancelled, cancelled => hidden.push(cancelled));
	assert.deepEqual({ label: fixture.visibleLabel, hidden }, { label: 'Existing', hidden: [true] });
});

test('a mounted browser menu owns its target and resets the current trigger on close', () => {
	using fixture = new BrowserMenuFixture();
	const target = h(fixture.document, 'div');
	fixture.document.body.append(target);
	target.append(fixture.origin, fixture.outside);
	let trigger = fixture.origin;
	const request = {
		getAnchor: () => ({ x: 10, y: 20, targetWindow: fixture.document.defaultView! }),
		getActions: () => [action('Run')],
		menuTarget: { element: target, getExpandedTrigger: () => trigger },
	};
	const isMarked = () => target.classList.contains(contextMenuTargetClass);
	fixture.menus.showContextMenu({ ...request, getActions: () => [] });
	assert.equal(isMarked(), false);
	assert.equal(trigger.hasAttribute('aria-expanded'), false);

	using source = new CancellationTokenSource();
	fixture.menus.showContextMenu({ ...request, cancellationToken: source.token });
	assert.equal(isMarked(), true);
	assert.equal(trigger.getAttribute('aria-expanded'), 'true');
	fixture.origin.remove();
	trigger = fixture.outside;
	trigger.setAttribute('aria-expanded', 'true');
	source.cancel();
	assert.equal(isMarked(), false);
	assert.equal(trigger.getAttribute('aria-expanded'), 'false');

	const renderError = new Error('Menu render failed');
	assert.throws(() => fixture.menus.showContextMenu({
		...request,
		onDidRenderMenu: () => { throw renderError; },
	}), renderError);
	assert.equal(fixture.visibleLabel, undefined);
	assert.equal(isMarked(), false);
	assert.equal(trigger.getAttribute('aria-expanded'), 'false');
});

test('browser cancellation closes once and returns focus to its valid origin', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	const hidden: boolean[] = [];
	fixture.origin.focus();
	fixture.show('Cancel', source.token, cancelled => hidden.push(cancelled));
	source.cancel(); source.cancel();
	assert.deepEqual({ label: fixture.visibleLabel, hidden, focus: fixture.document.activeElement }, { label: undefined, hidden: [true], focus: fixture.origin });
});

test('canceling a replaced browser request preserves the successor', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	const hidden: boolean[] = [];
	fixture.show('Old', source.token, cancelled => hidden.push(cancelled));
	fixture.show('New');
	source.cancel();
	assert.deepEqual({ label: fixture.visibleLabel, hidden }, { label: 'New', hidden: [true] });
});

test('a request opened by a browser hide callback supersedes the interrupted replacement', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	const interrupted: boolean[] = [];
	fixture.show('Old', source.token, () => fixture.show('Reentrant'));
	fixture.show('Interrupted', undefined, cancelled => interrupted.push(cancelled));
	source.cancel();
	assert.deepEqual({ label: fixture.visibleLabel, interrupted }, { label: 'Reentrant', interrupted: [true] });
});

test('browser cancellation during request preparation never replaces an outside dialog', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	const dialog = h(fixture.document, 'input');
	fixture.views.show({ anchor: fixture.origin, content: dialog, presentation: 'dialog' });
	dialog.focus();
	const hidden: boolean[] = [];
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.origin, getActions: () => [action('Canceled')], cancellationToken: source.token,
		getActionsContext: () => source.cancel(), onHide: cancelled => hidden.push(cancelled),
	});
	assert.deepEqual({ connected: dialog.isConnected, focus: fixture.document.activeElement, hidden }, { connected: true, focus: dialog, hidden: [true] });
});

test('browser cancellation after a dialog takes over preserves its focus and content', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	fixture.show('Old', source.token);
	const dialog = h(fixture.document, 'input');
	fixture.views.show({ anchor: fixture.origin, content: dialog, presentation: 'dialog' });
	dialog.focus();
	source.cancel();
	assert.deepEqual({ connected: dialog.isConnected, focus: fixture.document.activeElement }, { connected: true, focus: dialog });
});

test('cancellation from a replaced view callback prevents the prepared browser menu from mounting', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	const hidden: boolean[] = [];
	fixture.views.show({ anchor: fixture.origin, content: h(fixture.document, 'input'), onHide: () => source.cancel() });
	fixture.show('Canceled', source.token, cancelled => hidden.push(cancelled));
	assert.deepEqual({ label: fixture.visibleLabel, hidden }, { label: undefined, hidden: [true] });
});

test('browser cancellation by a show listener closes before any focus is transferred again', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	using listener = fixture.menus.onDidShowContextMenu(() => source.cancel());
	fixture.outside.focus();
	fixture.show('Canceled', source.token);
	assert.deepEqual({ label: fixture.visibleLabel, focus: fixture.document.activeElement }, { label: undefined, focus: fixture.outside });
});

for (const successor of [false, true]) {
	test(`browser cancellation during show layout ${successor ? 'preserves its reentrant successor without an extra show event' : 'leaves no mounted host or show event'}`, () => {
		using fixture = new BrowserMenuFixture();
		using source = new CancellationTokenSource();
		const events: string[] = [];
		using shown = fixture.menus.onDidShowContextMenu(() => events.push('show'));
		using hidden = fixture.menus.onDidHideContextMenu(() => events.push('hide'));
		let measured = false;
		Object.defineProperty(fixture.origin, 'getBoundingClientRect', {
			value: () => {
				if (!measured) { measured = true; source.cancel(); }
				return new fixture.document.defaultView!.DOMRect(0, 0, 100, 20);
			}
		});
		fixture.show('Canceled', source.token, cancelled => {
			events.push(`cancel:${cancelled}`);
			if (successor) { fixture.show('Successor'); }
		});
		const view = fixture.document.querySelector<HTMLElement>('.ash-context-view')!;
		assert.deepEqual({ events, label: fixture.visibleLabel, hostHidden: view.hidden }, {
			events: successor ? ['cancel:true', 'show'] : ['cancel:true'], label: successor ? 'Successor' : undefined, hostHidden: !successor,
		});
		fixture.menus.hideContextMenu();
		assert.deepEqual(events, successor ? ['cancel:true', 'show', 'hide'] : ['cancel:true']);
	});
}

test('layout cancellation finishes mounting before its hide callback mounts a successor', () => {
	using fixture = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	const order: string[] = [];
	Object.defineProperty(fixture.origin, 'getBoundingClientRect', {
		value: () => {
			source.cancel();
			order.push('layout returned');
			return new fixture.document.defaultView!.DOMRect(0, 0, 100, 20);
		}
	});
	fixture.show('Canceled', source.token, () => {
		order.push('hide');
		fixture.menus.showContextMenu({ getAnchor: () => ({ x: 120, y: 200, targetWindow: fixture.document.defaultView! }), getActions: () => [action('Successor')] });
	});
	const view = fixture.document.querySelector<HTMLElement>('.ash-context-view')!;
	assert.deepEqual({ order, label: fixture.visibleLabel, left: view.style.left, top: view.style.top }, { order: ['layout returned', 'hide'], label: 'Successor', left: '120px', top: '200px' });
	fixture.menus.hideContextMenu();
	assert.equal(view.hidden, true);
});

for (const mounting of [false, true]) {
	test(`a browser menu whose view item disposal fails ${mounting ? 'during mount cancellation' : 'during hide'} notifies once and permits a successor`, () => {
		using fixture = new BrowserMenuFixture();
		using source = new CancellationTokenSource();
		const failure = new Error('Menu view item disposal fixture failure');
		const reported: unknown[] = [];
		const previousHandler = errorHandler.getUnexpectedErrorHandler();
		errorHandler.setUnexpectedErrorHandler(error => reported.push(error));
		using restoreHandler = toDisposable(() => errorHandler.setUnexpectedErrorHandler(previousHandler));
		let disposed = 0;
		const hidden: boolean[] = [];
		if (mounting) {
			Object.defineProperty(fixture.origin, 'getBoundingClientRect', {
				value: () => {
					source.cancel();
					return new fixture.document.defaultView!.DOMRect(0, 0, 100, 20);
				}
			});
		}
		fixture.menus.showContextMenu({
			getAnchor: () => fixture.origin, getActions: () => [action('Fault')], cancellationToken: source.token,
			getActionViewItem: selected => new class extends ButtonActionViewItem {
				protected override disposeCore(): void { super.disposeCore(); disposed++; throw failure; }
			}(selected),
			onHide: cancelled => {
				hidden.push(cancelled);
				fixture.menus.showContextMenu({ getAnchor: () => ({ x: 120, y: 200, targetWindow: fixture.document.defaultView! }), getActions: () => [action('Successor')] });
			},
		});
		if (!mounting) { assert.throws(() => fixture.menus.hideContextMenu(), error => error === failure); }
		assert.deepEqual({ disposed, hidden, reported, label: fixture.visibleLabel }, { disposed: 1, hidden: [true], reported: mounting ? [failure] : [], label: 'Successor' });
		fixture.menus.hideContextMenu();
		assert.deepEqual({ disposed, hidden, label: fixture.visibleLabel }, { disposed: 1, hidden: [true], label: undefined });
	});
}

test('browser requests in different documents keep independent cancellation and focus', () => {
	using first = new BrowserMenuFixture();
	using second = new BrowserMenuFixture();
	using source = new CancellationTokenSource();
	first.show('First', source.token);
	second.show('Second');
	const secondFocus = second.document.activeElement;
	source.cancel();
	assert.deepEqual({ first: first.visibleLabel, second: second.visibleLabel, focus: second.document.activeElement }, { first: undefined, second: 'Second', focus: secondFocus });
});

for (const ending of ['cancel', 'replace', 'dispose'] as const) {
	test(`browser ${ending} releases its request cancellation listener`, () => {
		using fixture = new BrowserMenuFixture();
		let listener: (() => unknown) | undefined;
		let released = 0;
		const token: CancellationToken = {
			isCancellationRequested: false,
			onCancellationRequested(callback) { listener = () => callback(undefined); return toDisposable(() => { listener = undefined; released++; }); },
		};
		fixture.show('Old', token);
		if (ending === 'cancel') listener!();
		else if (ending === 'replace') fixture.show('New');
		else fixture.menus.dispose();
		assert.deepEqual({ released, listener }, { released: 1, listener: undefined });
	});
}

for (const disposed of [false, true]) {
	test(`an already started browser action ${disposed ? 'suppresses feedback after disposal' : 'reports a late failure once after presentation cancellation'}`, async () => {
		using fixture = new BrowserMenuFixture();
		using source = new CancellationTokenSource();
		using runner = new ActionRunner();
		const pending = promiseWithResolvers<void>();
		const started = promiseWithResolvers<void>();
		const copy = { ...action('Copy'), run: () => { started.resolve(); return pending.promise; } };
		fixture.menus.showContextMenu({ getAnchor: () => fixture.origin, getActions: () => [copy], cancellationToken: source.token, actionRunner: runner });
		const operation = runner.run(copy);
		await started.promise;
		source.cancel();
		if (disposed) fixture.menus.dispose();
		pending.reject(new Error('Clipboard fixture failure'));
		await operation;
		assert.deepEqual(fixture.errors, disposed ? [] : ['Clipboard fixture failure']);
	});
}

test('canceling a running menu action does not show an error notification', async () => {
	using fixture = new BrowserMenuFixture();
	using runner = new ActionRunner();
	const selected = { ...action('Cancel'), run() { throw new CancellationError(); } };
	fixture.menus.showContextMenu({ getAnchor: () => fixture.origin, getActions: () => [selected], actionRunner: runner });
	await runner.run(selected);
	assert.deepEqual(fixture.errors, []);
});

test('browser context menu action failures retain structured error messages', async () => {
	using fixture = new BrowserMenuFixture();
	using runner = new ActionRunner();
	const selected = {
		...action('Copy'),
		run() { throw { detail: { exception: { message: 'Clipboard unavailable' } } }; },
	};
	fixture.menus.showContextMenu({
		getAnchor: () => fixture.origin,
		getActions: () => [selected],
		actionRunner: runner,
	});
	await runner.run(selected);
	assert.deepEqual(fixture.errors, ['Clipboard unavailable']);
});

test('a pending shared runner cannot hide a successor when another action starts', async () => {
	using fixture = new BrowserMenuFixture();
	using runner = new ActionRunner();
	const pending = promiseWithResolvers<void>();
	const first = { ...action('First'), run: () => pending.promise };
	fixture.menus.showContextMenu({ getAnchor: () => fixture.origin, getActions: () => [first], actionRunner: runner });
	const operation = runner.run(first);
	fixture.show('Successor');
	await runner.run(action('Other'));
	assert.equal(fixture.visibleLabel, 'Successor');
	pending.resolve();
	await operation;
});

test('browser menus without a token retain window hide and selected action behavior', async () => {
	using fixture = new BrowserMenuFixture();
	using runner = new ActionRunner();
	let runs = 0;
	const selected = { ...action('Selected'), run: () => { runs++; } };
	const hidden: boolean[] = [];
	fixture.menus.showContextMenu({ getAnchor: () => fixture.origin, getActions: () => [selected], actionRunner: runner, onHide: cancelled => hidden.push(cancelled) });
	await runner.run(selected);
	fixture.show('Window close', undefined, cancelled => hidden.push(cancelled));
	fixture.menus.hideContextMenu();
	assert.deepEqual({ runs, hidden, label: fixture.visibleLabel }, { runs: 1, hidden: [false, true], label: undefined });
});
