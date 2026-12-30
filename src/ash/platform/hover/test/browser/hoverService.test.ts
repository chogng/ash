import { HoverPosition } from '../../../../base/browser/ui/hover/hoverWidget.js';
import { setHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { SubmenuAction } from '../../../../base/common/actions.js';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import { Emitter } from '../../../../base/common/event.js';
import { AnchorAlignment, AnchorAxisAlignment, AnchorPosition } from '../../../../base/common/layout.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InMemoryConfigurationService } from '../../../configuration/common/inMemoryConfigurationService.js';
import type { IContextMenuService } from '../../../contextview/browser/contextView.js';
import { HoverConfiguration } from '../../common/hoverService.js';
import { h } from '../../../../base/browser/dom.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { Keybinding, logicalKey, resolveKeybinding } from '../../../../base/common/keybindings.js';
import { CommandsRegistry } from '../../../commands/common/commands.js';
import { ILayoutService } from '../../../layout/browser/layoutService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { AccessibleViewRegistry } from '../../../accessibility/browser/accessibleViewRegistry.js';
import { AccessibleViewProviderId, AccessibleViewType } from '../../../accessibility/browser/accessibleView.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { getWindows } from '../../../../base/browser/window.js';

ensureNoDisposablesAreLeakedInTestSuite();

const environment = new JSDOM("<!doctype html><html><body><main><button id='first'>First</button><button id='second'>Second</button></main></body></html>");
Object.defineProperties(globalThis, {
	window: { configurable: true, value: environment.window },
	document: { configurable: true, value: environment.window.document },
	Node: { configurable: true, value: environment.window.Node },
});
// The fixture owns the main-window registry for the file, outside each test's resource lifetime.
getWindows();
Object.defineProperties(environment.window, {
	innerWidth: { configurable: true, value: 800 },
	innerHeight: { configurable: true, value: 600 },
});
Object.defineProperty(environment.window.Element.prototype, 'scrollTo', {
	configurable: true,
	value(this: Element, left: number, top: number) { this.scrollLeft = left; this.scrollTop = top; },
});

const { BrowserContextViewService } = await import('../../../contextview/browser/contextViewService.js');
const { HoverService, IHoverService } = await import('../../browser/hoverService.js');

test('managed hovers switch typography with content and support compact formatted hints', () => {
	const target = requiredElement<HTMLButtonElement>('#first');
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	const hint = h(document, 'span', undefined, 'Help');
	using hover = service.showHover({ target, content: () => 'Title' });
	const tooltip = views.container.querySelector('[role="tooltip"]')!;
	assert.ok(tooltip.classList.contains('ash-hover-compact'));
	hover.update(hint);
	assert.ok(!tooltip.classList.contains('ash-hover-compact'));
	hover.hide();

	using help = service.showHover({ target, content: hint, appearance: { compact: true } });
	assert.ok(hint.parentElement?.classList.contains('ash-hover-compact'));
});

test('HoverService resolves action keycaps on display and clears them for unbound or rich content', () => {
	const target = requiredElement<HTMLButtonElement>('#first');
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	const shortcut = Keybinding.single(logicalKey('b', { primaryKey: true }));
	let binding: ReturnType<typeof resolveKeybinding> | undefined;
	using service = new HoverService(configuration, views, menus, {
		lookupKeybinding: (id, element) => {
			assert.equal(id, 'toggle');
			assert.equal(element, target);
			return binding;
		},
	});
	using hover = service.setupHover({ target, content: 'First', commandId: 'toggle' });
	hover.show();
	assert.equal(hover.visible, false);
	const keys = () => Array.from(views.container.querySelectorAll('kbd'), key => key.textContent);
	binding = resolveKeybinding(shortcut, OperatingSystem.Macintosh);
	hover.show();
	assert.deepEqual(keys(), ['⌘', 'B']);
	hover.hide();
	binding = resolveKeybinding(shortcut, OperatingSystem.Windows);
	hover.show();
	assert.deepEqual(keys(), ['Ctrl', 'B']);
	hover.update(h(document, 'span', 'Preview'));
	assert.deepEqual(keys(), []);
	assert.equal(views.container.querySelector('[role="tooltip"]')?.hasAttribute('aria-label'), false);
	binding = undefined;
	hover.update('First');
	assert.equal(hover.visible, false);
	hover.update('Toggle');
	hover.show();
	assert.equal(hover.visible, true);
	assert.deepEqual(keys(), []);
});

test('a toolbar hover looks up the shortcut in the supplied command context', () => {
	const target = requiredElement<HTMLButtonElement>('#first');
	const editor = requiredElement<HTMLElement>('#second');
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus, {
		lookupKeybinding: (_id, element) => element === editor ? undefined : resolveKeybinding(Keybinding.single(logicalKey('b'))),
	});
	using hover = service.showHover({ target, content: 'Toggle', commandId: 'toggle', keybindingTarget: editor });
	assert.equal(views.container.querySelector('[role="tooltip"]')?.textContent, 'Toggle');
	assert.equal(views.container.querySelector('kbd'), null);
	hover.hide();
	const keybinding = resolveKeybinding(Keybinding.single(logicalKey('u', { ctrlKey: true })), OperatingSystem.Windows);
	using local = service.showHover({ target, content: 'Underline', commandId: 'underline', keybinding });
	assert.deepEqual(Array.from(views.container.querySelectorAll('kbd'), key => key.textContent), ['Ctrl', 'U']);
});

test('managed hovers respect the open menu boundary and share its lifetime', () => {
	const container = requiredElement<HTMLElement>('main');
	const outside = requiredElement<HTMLButtonElement>('#second');
	const menu = h(document, 'div');
	const row = h(document, 'button');
	menu.append(row);
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(container);
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	assert.ok(views.show({ anchor: outside, content: menu, blockOutsidePointer: true }));
	using outsideHover = service.showHover({ target: outside, content: 'Outside hint' });
	assert.ok(menu.isConnected);
	assert.equal(container.querySelector('[role="tooltip"]'), null);

	using rowHover = service.showHover({ target: row, content: 'Row hint' });
	assert.ok(menu.isConnected);
	assert.equal(menu.parentElement!.querySelector('[role="tooltip"]')?.textContent, 'Row hint');

	views.hide();
	assert.equal(container.querySelector('[role="tooltip"]'), null);
	assert.equal(row.hasAttribute('aria-describedby'), false);
	outsideHover.show();
	assert.equal(container.querySelector('[role="tooltip"]')?.textContent, 'Outside hint');
});

test('a managed menu owns its focus and keeps nested action hints alive until dismissal', () => {
	const trigger = h(document, 'button');
	const action = h(document, 'button');
	const menu = h(document, 'div', { attributes: { role: 'menu' } }, action);
	const container = requiredElement<HTMLElement>('main');
	container.append(trigger);
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(container);
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus);
		using popup = service.setupHover({ target: trigger, content: menu, menu: { focus: () => action.focus() } });
		using hint = service.setupHover({ target: action, content: 'Move left' });
		trigger.focus();
		assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
		assert.equal(trigger.getAttribute('aria-expanded'), 'false');
		popup.show();
		assert.ok(menu.closest('.ash-context-view-menu'));
		assert.equal(trigger.getAttribute('aria-expanded'), 'true');
		assert.equal(trigger.hasAttribute('aria-describedby'), false);
		assert.equal(document.activeElement, trigger);
		assert.equal(container.querySelector('.ash-context-view-pointer-shield'), null);
		assert.equal(trigger.dispatchEvent(new environment.window.KeyboardEvent('keydown', {
			key: 'F10', shiftKey: true, bubbles: true, cancelable: true,
		})), false);
		assert.equal(document.activeElement, action);
		const shield = container.querySelector('.ash-context-view-pointer-shield');
		assert.ok(shield);
		using outside = service.showHover({ target: requiredElement<HTMLButtonElement>('#second'), content: 'Outside' });
		assert.ok(!outside.visible && popup.visible);
		hint.show();
		assert.ok(hint.visible && popup.visible);
		action.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));
		assert.ok(popup.visible);
		hint.show();
		shield.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));
		assert.ok(popup.visible);
		shield.dispatchEvent(new environment.window.MouseEvent('click', { bubbles: true }));
		assert.ok(!hint.visible && !menu.isConnected);
		assert.equal(trigger.getAttribute('aria-expanded'), 'false');
		assert.equal(trigger.hasAttribute('aria-controls'), false);
	} finally {
		trigger.remove();
	}
});

test('only opted-in menu items show hints while a dropdown is open', () => {
	const container = requiredElement<HTMLElement>('main');
	const trigger = requiredElement<HTMLButtonElement>('#first');
	const row = h(document, 'button');
	const menu = h(document, 'div', {}, row);
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(container);
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	assert.ok(views.show({ anchor: trigger, content: menu, presentation: 'menu', isTargetWithin: node => node === trigger }));
	menus.show();
	using outside = service.showHover({ target: trigger, content: 'Outside', allowInMenu: true });
	using ordinary = service.showHover({ target: row, content: 'Ordinary' });
	assert.ok(!outside.visible && !ordinary.visible);
	using hint = service.showHover({ target: row, content: 'Outer borders', allowInMenu: true });
	assert.equal(menu.parentElement!.querySelector('[role="tooltip"]')?.textContent, 'Outer borders');
	views.hide();
	assert.equal(hint.visible, false);
	assert.equal(row.hasAttribute('aria-describedby'), false);
});

test('a managed hover inside an anchored dialog leaves the dialog open', () => {
	const container = requiredElement<HTMLElement>('main');
	const anchor = requiredElement<HTMLButtonElement>('#second');
	const dialog = h(document, 'div');
	const button = h(document, 'button');
	dialog.append(button);
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(container);
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	assert.ok(views.show({ anchor, content: dialog, presentation: 'dialog' }));

	using hover = service.showHover({ target: button, content: 'Dialog action' });
	assert.equal(dialog.parentElement?.querySelector('[role="tooltip"]')?.textContent, 'Dialog action');
	views.hide();
	assert.equal(container.querySelector('[role="tooltip"]'), null);
	assert.equal(button.hasAttribute('aria-describedby'), false);
});

for (const reducedDelay of [false, true]) {
	test(`HoverService waits for the ${reducedDelay ? 'reduced' : 'standard'} default delay and cancels brief visits`, () => {
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			using configuration = new InMemoryConfigurationService();
			using contextViews = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
			using contextMenus = new TestContextMenuService();
			using service = new HoverService(configuration, contextViews, contextMenus);
			const target = requiredElement<HTMLButtonElement>('#first');
			using registration = service.setupDelayedHover(target, { content: 'Details' }, { reducedDelay });
			const delay = 500;
			const tooltip = (): Element | null => contextViews.container.querySelector('[role="tooltip"]');

			enterWithPointer(target);
			mock.timers.tick(delay - 1);
			assert.equal(tooltip(), null, 'Passing over a control must not immediately open its tooltip');
			target.dispatchEvent(new environment.window.MouseEvent('pointerleave'));
			mock.timers.tick(delay);
			assert.equal(tooltip(), null, 'Leaving before the delay must cancel the tooltip');

			enterWithPointer(target);
			mock.timers.tick(delay - 1);
			assert.equal(tooltip(), null, 'Returning to the control starts a full delay');
			mock.timers.tick(1);
			assert.equal(tooltip()?.textContent, 'Details');
		} finally {
			mock.timers.reset();
		}
	});

	test(`HoverService observes changes to the ${reducedDelay ? 'reduced' : 'standard'} configured delay`, async () => {
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			using configuration = new InMemoryConfigurationService();
			using contextViews = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
			using contextMenus = new TestContextMenuService();
			using service = new HoverService(configuration, contextViews, contextMenus);
			const target = requiredElement<HTMLButtonElement>('#first');
			using registration = service.setupDelayedHover(target, { content: 'Configured details' }, { reducedDelay });
			await configuration.updateValue(reducedDelay ? HoverConfiguration.reducedDelay : HoverConfiguration.delay, 750);

			enterWithPointer(target);
			mock.timers.tick(749);
			assert.equal(contextViews.container.querySelector('[role="tooltip"]'), null);
			mock.timers.tick(1);
			assert.equal(contextViews.container.querySelector('[role="tooltip"]')?.textContent, 'Configured details');
		} finally {
			mock.timers.reset();
		}
	});
}

test('HoverService adopts dynamic titles on demand and releases them after pointer and keyboard use', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	const container = requiredElement<HTMLElement>('main');
	const target = h(document, 'button', { properties: { title: 'Initial' } });
	const icon = h(document, 'span');
	target.append(icon);
	container.append(target);
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(container);
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus, { manageTitles: true });
		await configuration.updateValue(HoverConfiguration.delay, 120);
		const enter = () => {
			icon.dispatchEvent(new environment.window.MouseEvent('pointerover', { bubbles: true }));
			enterWithPointer(target);
		};
		const leave = () => target.dispatchEvent(new environment.window.MouseEvent('pointerleave'));
		const tooltip = () => container.querySelector('.ash-hover-compact');
		enter();
		assert.equal(target.title, '');
		mock.timers.tick(119);
		assert.equal(tooltip(), null);
		leave();
		assert.equal(target.title, 'Initial');
		mock.timers.tick(120);
		assert.equal(tooltip(), null);
		enter();
		mock.timers.tick(120);
		assert.equal(tooltip()?.textContent, 'Initial');
		target.title = 'Updated';
		await Promise.resolve();
		assert.equal(tooltip()?.textContent, 'Updated');
		assert.equal(target.title, '');
		service.hideHover();
		assert.equal(target.title, '', 'Escape must not expose a native tooltip');
		leave();
		assert.equal(target.title, 'Updated');
		const first = requiredElement<HTMLButtonElement>('#first');
		first.focus();
		first.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
		target.focus();
		mock.timers.tick(120);
		assert.equal(tooltip()?.textContent, 'Updated');
		target.removeAttribute('title');
		await Promise.resolve();
		assert.equal(tooltip(), null);
		target.blur();
		assert.equal(target.hasAttribute('title'), false);
	} finally {
		target.remove();
		mock.timers.reset();
	}
});

test('HoverService keeps title adoption scoped and defers to explicit previews', () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	const container = requiredElement<HTMLElement>('main');
	const row = h(document, 'div', { properties: { title: 'Row' } });
	const button = h(document, 'button');
	const frame = h(document, 'iframe', { properties: { title: 'Preview frame' } });
	row.append(button);
	container.append(row, frame);
	const over = (node: HTMLElement) => node.dispatchEvent(new environment.window.MouseEvent('pointerover', { bubbles: true }));
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(container);
		using menus = new TestContextMenuService();
		{
			using service = new HoverService(configuration, views, menus);
			over(button);
			assert.equal(row.title, 'Row');
		}
		using service = new HoverService(configuration, views, menus, { manageTitles: true });
		using preview = service.setupHover({ target: button, content: h(document, 'div', 'Preview'), delay: 300 });
		over(frame);
		assert.equal(frame.title, 'Preview frame');
		over(button);
		row.dispatchEvent(new environment.window.MouseEvent('pointerenter'));
		enterWithPointer(button);
		assert.equal(row.title, '');
		mock.timers.tick(120);
		assert.equal(container.querySelector('[role="tooltip"]'), null);
		mock.timers.tick(180);
		assert.equal(preview.visible, true);
		assert.equal(container.querySelector('.ash-hover-compact'), null);
	} finally {
		row.remove();
		frame.remove();
		mock.timers.reset();
	}
});

test('HoverService releases auxiliary window titles and listeners on close', () => {
	const auxiliary = new JSDOM('<body><button title="Auxiliary">Action</button></body>');
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using menus = new TestContextMenuService();
		using closed = new Emitter<void>();
		using opened = new Emitter<{ container: HTMLElement; onDidClose: typeof closed.event; }>();
		using service = new HoverService(configuration, views, menus, { manageTitles: true, onDidOpenWindow: opened.event });
		const container = auxiliary.window.document.body;
		const target = container.querySelector('button')!;
		const over = () => target.dispatchEvent(new auxiliary.window.MouseEvent('pointerover', { bubbles: true }));
		over();
		assert.equal(target.title, 'Auxiliary');
		opened.fire({ container, onDidClose: closed.event });
		over();
		assert.equal(target.title, '');
		closed.fire();
		assert.equal(target.title, 'Auxiliary');
		over();
		assert.equal(target.title, 'Auxiliary');
	} finally {
		auxiliary.window.close();
	}
});

test('HoverService uses the same tooltip delay for text and rich content independently of submenus', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus, { submenuHoverDelay: 120 });
		const target = requiredElement<HTMLButtonElement>('#first');
		const enter = () => enterWithPointer(target);
		const leave = () => target.dispatchEvent(new environment.window.MouseEvent('pointerleave'));
		using hover = service.setupHover({ target, content: undefined });
		hover.update('Hint');
		enter();
		mock.timers.tick(499);
		assert.equal(hover.visible, false);
		leave();
		mock.timers.tick(1);
		assert.equal(hover.visible, false);
		enter();
		mock.timers.tick(500);
		assert.equal(hover.visible, true);
		leave();
		hover.hide();

		hover.update(h(document, 'span', 'Preview'));
		enter();
		mock.timers.tick(499);
		assert.equal(hover.visible, false);
		mock.timers.tick(1);
		assert.equal(hover.visible, true);
		leave();
		hover.hide();

		await configuration.updateValue(HoverConfiguration.delay, 350);
		hover.update('Hint');
		enter();
		mock.timers.tick(349);
		assert.equal(hover.visible, false);
		mock.timers.tick(1);
		assert.equal(hover.visible, true);
	} finally {
		mock.timers.reset();
	}
});

test('tooltip delay starts on movement, tolerates jitter and restarts after travel', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus);
		const target = requiredElement<HTMLButtonElement>('#first');
		using hover = service.setupHover({ target, content: 'Details' });
		const move = (clientX: number) => target.dispatchEvent(new environment.window.PointerEvent('pointermove', { bubbles: true, clientX }));
		target.dispatchEvent(new environment.window.PointerEvent('pointerenter'));
		mock.timers.tick(500);
		assert.equal(hover.visible, false, 'A row appearing under a stationary pointer is not a visit');
		move(10);
		mock.timers.tick(300);
		move(20);
		mock.timers.tick(499);
		assert.equal(hover.visible, false);
		move(21);
		mock.timers.tick(1);
		assert.equal(hover.visible, true);

		target.dispatchEvent(new environment.window.PointerEvent('pointerleave'));
		await configuration.updateValue(HoverConfiguration.delay, 700);
		target.dispatchEvent(new environment.window.PointerEvent('pointerenter'));
		move(10);
		mock.timers.tick(699);
		assert.equal(hover.visible, false);
		mock.timers.tick(1);
		assert.equal(hover.visible, true);
	} finally {
		mock.timers.reset();
	}
});

test('touch and drag visits do not arm tooltips when the pointer is released', () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus);
		const target = requiredElement<HTMLButtonElement>('#first');
		using hover = service.setupHover({ target, content: 'Details' });
		const visit = (pointerType: string, buttons: number) => {
			target.dispatchEvent(new environment.window.PointerEvent('pointerenter', { pointerType, buttons }));
			target.dispatchEvent(new environment.window.PointerEvent('pointermove', { pointerType, buttons }));
			target.dispatchEvent(new environment.window.PointerEvent('pointerup', { pointerType }));
			target.dispatchEvent(new environment.window.PointerEvent('pointermove', { pointerType, clientX: 10 }));
			mock.timers.tick(500);
		};
		visit('touch', 0);
		assert.equal(hover.visible, false);
		target.dispatchEvent(new environment.window.PointerEvent('pointerleave'));
		visit('mouse', 1);
		assert.equal(hover.visible, false);
		target.dispatchEvent(new environment.window.PointerEvent('pointerleave'));
		visit('mouse', 0);
		assert.equal(hover.visible, true);
	} finally {
		mock.timers.reset();
	}
});

test('scrolling cancels pending tooltips and dismisses visible ones without restarting on the next row', () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus);
		const first = requiredElement<HTMLButtonElement>('#first');
		const second = requiredElement<HTMLButtonElement>('#second');
		using hint = service.setupHover({ target: first, content: 'First hint' });
		using next = service.setupHover({ target: second, content: 'Next hint' });
		const scroll = () => views.container.dispatchEvent(new environment.window.Event('scroll'));
		first.dispatchEvent(new environment.window.PointerEvent('pointerenter'));
		first.dispatchEvent(new environment.window.PointerEvent('pointermove'));
		mock.timers.tick(100);
		scroll();
		mock.timers.tick(500);
		assert.equal(hint.visible, false);
		first.dispatchEvent(new environment.window.PointerEvent('pointerleave'));
		second.dispatchEvent(new environment.window.PointerEvent('pointerenter'));
		mock.timers.tick(500);
		assert.equal(next.visible, false);
		second.dispatchEvent(new environment.window.PointerEvent('pointermove'));
		mock.timers.tick(500);
		assert.equal(next.visible, true);
		scroll();
		assert.equal(next.visible, false);
	} finally {
		mock.timers.reset();
	}
});

test('HoverService uses the submenu delay for the first expansion and switches siblings immediately', async () => {
	const { Menu, unthemedMenuStyles } = await import('../../../../base/browser/ui/menu/menu.js');
	mock.timers.enable({ apis: ['setTimeout'] });
	const container = h(document, 'div');
	document.body.append(container);
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(container);
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus, { submenuHoverDelay: 120 });
		using delegate = setHoverDelegate(service);
		using menu = new Menu(container, [
			new SubmenuAction('first', 'First', []),
			new SubmenuAction('second', 'Second', []),
		], {}, unthemedMenuStyles);
		const first = menu.getContainer().querySelector<HTMLButtonElement>('[data-action-id="first"] button')!;
		const second = menu.getContainer().querySelector<HTMLButtonElement>('[data-action-id="second"] button')!;
		const move = (button: HTMLButtonElement) => {
			button.parentElement!.dispatchEvent(new environment.window.MouseEvent('mouseenter'));
			button.dispatchEvent(new environment.window.MouseEvent('mousemove', { bubbles: true, clientY: button === first ? 10 : 40 }));
		};
		move(first);
		mock.timers.tick(119);
		assert.equal(first.getAttribute('aria-expanded'), 'false');
		mock.timers.tick(1);
		assert.equal(first.getAttribute('aria-expanded'), 'true');
		first.parentElement!.dispatchEvent(new environment.window.MouseEvent('mouseleave'));
		move(second);
		assert.equal(second.getAttribute('aria-expanded'), 'true');
		menu.closeSubmenus();
		await configuration.updateValue(HoverConfiguration.delay, 350);
		move(first);
		mock.timers.tick(349);
		assert.equal(first.getAttribute('aria-expanded'), 'false');
		mock.timers.tick(1);
		assert.equal(first.getAttribute('aria-expanded'), 'true');
	} finally {
		container.remove();
		mock.timers.reset();
	}
});

test('HoverService uses an explicit initial delay and skips it between grouped targets', () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using configuration = new InMemoryConfigurationService();
		using contextViews = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using contextMenus = new TestContextMenuService();
		using service = new HoverService(configuration, contextViews, contextMenus);
		const firstTarget = requiredElement<HTMLButtonElement>('#first');
		const secondTarget = requiredElement<HTMLButtonElement>('#second');
		service.setupHover({ target: firstTarget, content: 'Replaced before showing', groupId: 'test.items' }).dispose();
		using first = service.setupHover({ target: firstTarget, content: 'First hint', delay: 300, groupId: 'test.items' });
		using second = service.setupHover({ target: secondTarget, content: 'Second hint', delay: 300, groupId: 'test.items' });

		enterWithPointer(firstTarget);
		mock.timers.tick(299);
		assert.equal(first.visible, false);
		mock.timers.tick(1);
		assert.equal(first.visible, true);

		enterWithPointer(secondTarget);
		mock.timers.tick(0);
		assert.equal(first.visible, false);
		assert.equal(second.visible, true);
	} finally {
		mock.timers.reset();
	}
});

for (const dismissal of ['hide', 'menu', 'escape', 'blur'] as const) {
	test(`HoverService cancels a pending hover on ${dismissal}`, () => {
		mock.timers.enable({ apis: ['setTimeout'] });
		try {
			using configuration = new InMemoryConfigurationService();
			using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
			using menus = new TestContextMenuService();
			using service = new HoverService(configuration, views, menus);
			const target = requiredElement<HTMLButtonElement>('#first');
			using hover = service.setupHover({ target, content: 'Cancelled details' });
			enterWithPointer(target);
			if (dismissal === 'hide') { service.hideHover(); }
			if (dismissal === 'menu') { menus.show(); menus.hide(); }
			if (dismissal === 'escape') { target.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }
			if (dismissal === 'blur') { environment.window.dispatchEvent(new environment.window.Event('blur')); }
			mock.timers.tick(2_000);
			assert.equal(hover.visible, false);
			assert.equal(views.container.querySelector('[role="tooltip"]'), null);
		} finally {
			mock.timers.reset();
		}
	});
}

test('HoverService closes plain hints on typing and keeps interactive content usable', () => {
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	const target = requiredElement<HTMLButtonElement>('#first');
	using plain = service.setupHover({ target, content: 'Plain hint' });
	plain.show();
	target.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
	assert.equal(plain.visible, false);

	const input = h(environment.window.document, 'input');
	using interactive = service.setupHover({ target, content: input, trapFocus: true });
	interactive.show();
	input.focus();
	input.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
	assert.equal(interactive.visible, true);
});

test('HoverService holds a hint while Alt is down and releases it outside the target', () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		using configuration = new InMemoryConfigurationService();
		using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
		using menus = new TestContextMenuService();
		using service = new HoverService(configuration, views, menus);
		const target = requiredElement<HTMLButtonElement>('#first');
		using hover = service.setupHover({ target, content: 'Locked hint' });
		hover.show();
		target.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Alt', bubbles: true }));
		target.dispatchEvent(new environment.window.MouseEvent('pointerleave'));
		mock.timers.tick(500);
		assert.equal(hover.visible, true);
		target.dispatchEvent(new environment.window.KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
		assert.equal(hover.visible, false);
	} finally {
		mock.timers.reset();
	}
});

test('HoverService keeps a parent card open for nested hints and closes the focused child first', () => {
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	const content = h(environment.window.document, 'div');
	const childTarget = h(environment.window.document, 'button', undefined, 'Copy');
	content.append(childTarget);
	using parent = service.setupHover({ target: requiredElement<HTMLButtonElement>('#first'), content });
	using child = service.setupHover({ target: childTarget, content: 'Copy hash' });
	parent.show();
	child.show(true);
	assert.equal(parent.visible, true);
	assert.equal(child.visible, true);
	assert.equal(views.container.querySelectorAll('[role="tooltip"]').length, 2);
	childTarget.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));
	assert.equal(parent.visible, true, 'A child trigger must stay inside its parent card');
	child.show(true);
	const childTooltip = environment.window.document.activeElement;
	assert.equal(childTooltip?.textContent, 'Copy hash');
	childTooltip?.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	assert.equal(child.visible, false);
	assert.equal(parent.visible, true);
	assert.equal(environment.window.document.activeElement, childTarget);
	child.show();
	parent.hide();
	assert.equal(child.visible, false);
	assert.equal(views.container.querySelectorAll('[role="tooltip"]').length, 0);
});

test('HoverService replaces sibling hints and dismisses the whole card chain for a context menu', () => {
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	const content = h(environment.window.document, 'div');
	const first = h(environment.window.document, 'button');
	const second = h(environment.window.document, 'button');
	content.append(first, second);
	using parent = service.setupHover({ target: requiredElement<HTMLButtonElement>('#first'), content });
	using firstChild = service.setupHover({ target: first, content: 'First child' });
	using secondChild = service.setupHover({ target: second, content: 'Second child' });
	parent.show();
	firstChild.show();
	secondChild.show();
	assert.equal(parent.visible, true);
	assert.equal(firstChild.visible, false);
	assert.equal(secondChild.visible, true);
	menus.show();
	assert.equal(parent.visible, false);
	assert.equal(secondChild.visible, false);
	assert.equal(views.container.querySelectorAll('[role="tooltip"]').length, 0);
});

test('HoverService exposes the focused control through the registered Workbench command', () => {
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	using services = new InstantiationService();
	services.registerInstance(IHoverService, service);
	services.registerInstance(ILayoutService, { activeContainer: views.container } as ILayoutService);
	const target = requiredElement<HTMLButtonElement>('#first');
	using hover = service.setupHover({ target, content: 'Keyboard details' });
	target.focus();
	const command = CommandsRegistry.getCommand('workbench.action.showHover');
	assert.ok(command);
	services.invokeFunction(accessor => command(accessor));
	const tooltip = views.container.querySelector('[role="tooltip"]');
	assert.equal(tooltip?.textContent, 'Keyboard details');
	assert.equal(environment.window.document.activeElement, tooltip);
	services.invokeFunction(accessor => command(accessor));
	assert.equal(views.container.querySelector('[role="tooltip"]'), tooltip);
});

test('HoverService accessible content survives dismissal and restores the live hover on close', () => {
	using configuration = new InMemoryConfigurationService();
	using views = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using menus = new TestContextMenuService();
	using service = new HoverService(configuration, views, menus);
	using services = new InstantiationService();
	services.registerInstance(IHoverService, service);
	using hover = service.setupHover({ target: requiredElement<HTMLButtonElement>('#first'), content: 'Readable details' });
	hover.show(true);
	const provider = services.invokeFunction(accessor => AccessibleViewRegistry.getImplementations()
		.filter(entry => entry.type === AccessibleViewType.View)
		.map(entry => entry.getProvider(accessor)).find(Boolean));
	assert.ok(provider);
	assert.equal(provider.id, AccessibleViewProviderId.Hover);
	service.hideHover();
	assert.equal(provider.provideContent(), 'Readable details');
	provider.dispose();
	assert.equal(hover.visible, true);
	assert.equal(environment.window.document.activeElement?.textContent, 'Readable details');
	hover.dispose();
	service.showAndFocusLastHover();
	assert.equal(views.container.querySelector('[role="tooltip"]'), null);
});

test('HoverService coordinates grouped Hovers and context menus', async () => {
	const container = requiredElement<HTMLElement>('main');
	const firstTarget = requiredElement<HTMLButtonElement>('#first');
	const secondTarget = requiredElement<HTMLButtonElement>('#second');
	firstTarget.getBoundingClientRect = () => rectangle(20, 60, 80, 24);
	secondTarget.getBoundingClientRect = () => rectangle(120, 60, 80, 24);
	const contextViews = new BrowserContextViewService(container);
	const contextViewElement = container.querySelector<HTMLElement>('.ash-context-view');
	assert.ok(contextViewElement);
	contextViewElement.getBoundingClientRect = () => rectangle(0, 0, 120, 40);
	const contextMenus = new TestContextMenuService();
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(HoverConfiguration.delay, 1_000);
	const hoverService = new HoverService(
		configuration,
		contextViews,
		contextMenus,
	);

	const first = hoverService.showHover({
		target: firstTarget,
		content: 'First Hover',
		groupId: 'test.items',
	});
	assert.equal(first.visible, true);
	assert.equal(contextViewElement.textContent, 'First Hover');

	const second = hoverService.setupHover({
		target: secondTarget,
		content: 'Second Hover',
		groupId: 'test.items',
		anchorAlignment: AnchorAlignment.Left,
		anchorAxisAlignment: AnchorAxisAlignment.Horizontal,
		anchorPosition: AnchorPosition.Below,
		gap: 8,
	});
	enterWithPointer(secondTarget);
	await nextTimer();
	assert.equal(second.visible, true);
	assert.equal(first.visible, false);
	assert.equal(contextViewElement.textContent, 'Second Hover');
	assert.equal(contextViewElement.style.left, '208px');
	assert.equal(contextViewElement.style.top, '60px');
	assert.equal(contextViewElement.classList.contains('ash-context-view-axis-horizontal'), true);

	contextMenus.show();
	assert.equal(second.visible, false);
	enterWithPointer(firstTarget);
	await nextTimer();
	assert.equal(first.visible, false);

	contextMenus.hide();
	first.show();
	assert.equal(first.visible, true);
	hoverService.hideHover();
	assert.equal(first.visible, false);

	second.dispose();
	first.dispose();
	hoverService.dispose();
	contextMenus.dispose();
	contextViews.dispose();
});

test('HoverService reports dismissal so callers release each shown card', () => {
	using configuration = new InMemoryConfigurationService();
	using contextViews = new BrowserContextViewService(requiredElement<HTMLElement>('main'));
	using contextMenus = new TestContextMenuService();
	using service = new HoverService(configuration, contextViews, contextMenus);
	let hidden = 0;
	using hover = service.setupHover({
		target: requiredElement<HTMLButtonElement>('#first'),
		content: 'Details',
		onDidHide: () => hidden++,
	});
	hover.show();
	hover.hide();
	hover.hide();
	assert.equal(hidden, 1);
	hover.show();
	hover.dispose();
	assert.equal(hidden, 2);
});

test('HoverService suppresses replacement Hovers until the pointer moves after activation', async () => {
	const container = requiredElement<HTMLElement>('main');
	const previousTarget = h(environment.window.document, 'button');
	previousTarget.textContent = 'Previous Action';
	container.append(previousTarget);
	previousTarget.getBoundingClientRect = () => rectangle(20, 100, 100, 24);
	const target = h(environment.window.document, 'button');
	target.textContent = 'Action';
	container.append(target);
	target.getBoundingClientRect = () => rectangle(140, 100, 80, 24);
	const contextViews = new BrowserContextViewService(container);
	const contextViewElement = container.querySelector<HTMLElement>('.ash-context-view');
	assert.ok(contextViewElement);
	contextViewElement.getBoundingClientRect = () => rectangle(0, 0, 120, 40);
	const contextMenus = new TestContextMenuService();
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(HoverConfiguration.delay, 0);
	const hoverService = new HoverService(configuration, contextViews, contextMenus);
	const previousHover = hoverService.setupHover({ target: previousTarget, content: 'Previous Action Hover', groupId: 'actions' });
	const hover = hoverService.setupHover({ target, content: 'Action Hover', groupId: 'actions' });

	previousHover.show();
	assert.equal(previousHover.visible, true);
	enterWithPointer(target);
	target.dispatchEvent(new environment.window.MouseEvent('pointerdown', { bubbles: true }));
	target.dispatchEvent(new environment.window.FocusEvent('focusin', { bubbles: true }));
	target.dispatchEvent(new environment.window.MouseEvent('pointerup', { bubbles: true }));
	target.dispatchEvent(new environment.window.MouseEvent('click', { bubbles: true }));
	assert.equal(previousHover.visible, false);
	assert.equal(hover.visible, false);

	const replacementTarget = h(environment.window.document, 'button');
	replacementTarget.textContent = 'Replacement Action';
	container.append(replacementTarget);
	replacementTarget.getBoundingClientRect = () => rectangle(140, 100, 80, 24);
	const replacementHover = hoverService.setupHover({ target: replacementTarget, content: 'Action Hover', groupId: 'actions' });
	enterWithPointer(replacementTarget);
	await nextTimer();
	assert.equal(replacementHover.visible, false);

	replacementTarget.dispatchEvent(new environment.window.MouseEvent('pointermove', { bubbles: true, buttons: 0, clientX: 145, clientY: 100 }));
	await nextTimer();
	assert.equal(replacementHover.visible, true);
	replacementHover.hide();

	target.dispatchEvent(new environment.window.FocusEvent('focusout', { bubbles: true }));
	target.dispatchEvent(new environment.window.FocusEvent('focusin', { bubbles: true }));
	await nextTimer();
	assert.equal(hover.visible, false);
	target.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
	target.dispatchEvent(new environment.window.FocusEvent('focusin', { bubbles: true, relatedTarget: previousTarget }));
	await nextTimer();
	assert.equal(hover.visible, true);

	hoverService.dispose();
	contextMenus.dispose();
	contextViews.dispose();
	previousTarget.remove();
	target.remove();
	replacementTarget.remove();
});

test('HoverService focuses a requested keyboard hover', () => {
	const container = requiredElement<HTMLElement>('main');
	const target = h(environment.window.document, 'div');
	target.tabIndex = 0;
	container.append(target);
	target.getBoundingClientRect = () => rectangle(20, 100, 80, 24);
	const contextViews = new BrowserContextViewService(container);
	const contextMenus = new TestContextMenuService();
	using configuration = new InMemoryConfigurationService();
	const hoverService = new HoverService(configuration, contextViews, contextMenus);
	const hover = hoverService.setupHover({ target, content: 'Keyboard hover', setupKeyboardEvents: true });

	target.focus();
	target.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	assert.equal(environment.window.document.activeElement, container.querySelector('.ash-hover'));
	assert.equal(hover.visible, true);

	hoverService.dispose();
	contextMenus.dispose();
	contextViews.dispose();
	target.remove();
});

test('HoverService resolves delayed content and position once at display time', async () => {
	const container = requiredElement<HTMLElement>('main');
	const target = requiredElement<HTMLButtonElement>('#first');
	target.getBoundingClientRect = () => rectangle(200, 200, 80, 24);
	using contextViews = new BrowserContextViewService(container);
	const contextViewElement = container.querySelector<HTMLElement>('.ash-context-view');
	assert.ok(contextViewElement);
	contextViewElement.getBoundingClientRect = () => rectangle(0, 0, 120, 40);
	using contextMenus = new TestContextMenuService();
	using configuration = new InMemoryConfigurationService();
	await configuration.updateValue(HoverConfiguration.delay, 0);
	using hoverService = new HoverService(configuration, contextViews, contextMenus);
	let position = HoverPosition.RIGHT;
	let content = 'Initial';
	let evaluations = 0;
	using registration = hoverService.setupDelayedHover(target, () => {
		evaluations++;
		return { content, position: { hoverPosition: position } };
	});
	assert.equal(evaluations, 0);

	const displayed = new Promise<void>(resolve => {
		const observer = new environment.window.MutationObserver(() => {
			if (!contextViewElement.querySelector('[role="tooltip"]')) return;
			observer.disconnect();
			resolve();
		});
		observer.observe(contextViewElement, { childList: true, subtree: true });
	});
	enterWithPointer(target);
	position = HoverPosition.LEFT;
	content = 'Current';
	await displayed;
	assert.equal(evaluations, 1);
	assert.equal(contextViewElement.textContent, 'Current');
	assert.equal(contextViewElement.style.left, '74px');
	assert.equal(contextViewElement.classList.contains('ash-context-view-axis-horizontal'), true);
	assert.ok(target.hasAttribute('aria-describedby'));
	hoverService.hideHover();
	assert.equal(target.hasAttribute('aria-describedby'), false);

	position = HoverPosition.BELOW;
	registration.dispose();
	enterWithPointer(target);
	assert.equal(evaluations, 1);
});

class TestContextMenuService extends Disposable implements IContextMenuService {
	declare readonly _serviceBrand: undefined;
	readonly contextMenuStyle = 'custom';
	private readonly _onDidShowContextMenu = this._register(new Emitter<void>());
	private readonly _onDidHideContextMenu = this._register(new Emitter<void>());
	readonly onDidShowContextMenu = this._onDidShowContextMenu.event;
	readonly onDidHideContextMenu = this._onDidHideContextMenu.event;

	show(): void {
		this._onDidShowContextMenu.fire();
	}

	hide(): void {
		this._onDidHideContextMenu.fire();
	}

	showContextMenu(): void { }
	hideContextMenu(): void { }
}

function enterWithPointer(target: HTMLElement): void {
	target.dispatchEvent(new environment.window.PointerEvent('pointerenter'));
	target.dispatchEvent(new environment.window.PointerEvent('pointermove', { bubbles: true }));
}

function requiredElement<T extends Element>(selector: string): T {
	const element = environment.window.document.querySelector<T>(selector);
	assert.ok(element);
	return element;
}

function rectangle(left: number, top: number, width: number, height: number): DOMRect {
	return {
		x: left,
		y: top,
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
		toJSON: () => ({}),
	} as DOMRect;
}

async function nextTimer(): Promise<void> {
	await new Promise<void>((resolve) => environment.window.setTimeout(resolve, 5));
}

suite('HoverService browser interaction', () => {
	const browser = useBrowserTests();
	test('only keyboard navigation opens a hint on focus', async () => {
		const { page } = browser;
		await page.goto('/hover.html');
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		const details = page.getByRole('button', { name: 'Details', exact: true });
		const first = page.getByRole('button', { name: 'First action' });
		const hint = page.getByRole('tooltip');
		await details.focus();
		await first.focus();
		await page.clock.runFor(100);
		assert.equal(await hint.count(), 0);
		await details.focus();
		await page.keyboard.press('Tab');
		await expect(first).toBeFocused();
		await page.clock.runFor(100);
		await expect(hint).toHaveText('First hint');
	});

	test('nested action hints retain their card and clicking an action stays inside it', async () => {
		const { page } = browser;
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/hover.html');
		await page.evaluate(() => document.body.style.setProperty('--ash-fontSize-label1', '14px'));
		await page.getByRole('button', { name: 'Details', exact: true }).hover();
		const parent = page.getByRole('tooltip').filter({ has: page.getByRole('button', { name: 'Copy', exact: true }) });
		await expect(parent).toBeVisible();
		const copy = parent.getByRole('button', { name: 'Copy', exact: true });
		await copy.hover();
		const child = page.getByRole('tooltip', { name: 'Copy details', exact: true });
		await expect(child).toBeVisible();
		await expect(child).toHaveCSS('font-size', '12px');
		await expect(parent).toHaveCSS('font-size', '14px');
		const [parentBounds, childBounds] = await Promise.all([parent.boundingBox(), child.boundingBox()]);
		assert.ok(parentBounds && childBounds);
		assert.ok(childBounds.y + childBounds.height <= parentBounds.y + parentBounds.height);
		const anchorOffset = Math.round(childBounds.y - (await copy.boundingBox())!.y);
		await parent.evaluate(element => { (element.firstElementChild as HTMLElement).style.paddingBottom = '40px'; });
		await expect.poll(async () => Math.round((await child.boundingBox())!.y - (await copy.boundingBox())!.y)).toBe(anchorOffset);
		await copy.click();
		await expect(page.getByRole('status')).toHaveText('Copied');
		await expect(parent).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('tooltip')).toHaveCount(0);
	});

	test('repeated button text only appears as a hint when the caption is clipped', async () => {
		const { page } = browser;
		await page.goto('/hover.html');
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		const button = page.getByRole('button', { name: 'Full caption' });
		await button.hover();
		await page.clock.runFor(150);
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		await page.mouse.move(0, 0);
		await button.locator('.ash-button-label').evaluate(label => {
			label.style.cssText = 'display: block; width: 24px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis';
		});
		await button.hover();
		await page.clock.runFor(150);
		await expect(page.getByRole('tooltip')).toHaveText('Full caption');
	});

	test('a plain hint lets the pointer reach and click a covered action immediately', async () => {
		const { page } = browser;
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.goto('/hover.html');
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		await page.getByRole('button', { name: 'First action' }).hover();
		await page.clock.runFor(100);
		const hint = page.getByRole('tooltip');
		const bounds = await hint.boundingBox();
		assert.ok(bounds);
		const other = page.getByRole('button', { name: 'Other action' });
		await other.evaluate((button, rect) => {
			Object.assign(button.style, {
				position: 'fixed', left: rect.x + 'px', top: rect.y + 'px',
				width: rect.width + 'px', height: rect.height + 'px',
			});
			button.addEventListener('click', () => { document.querySelector('output')!.textContent = 'Clicked'; });
		}, bounds);
		const x = bounds.x + bounds.width / 2;
		const y = bounds.y + bounds.height / 2;
		assert.ok(await other.evaluate((button, point) => button.contains(document.elementFromPoint(point.x, point.y)), { x, y }));
		await page.mouse.move(x, y);
		assert.equal(await hint.count(), 0);
		await page.mouse.click(x, y);
		await expect(page.getByRole('status')).toHaveText('Clicked');
	});

	test('independent toolbars each wait before showing their first hint', async () => {
		const { page } = browser;
		await page.goto('/hover.html');
		await page.clock.install();
		await page.clock.pauseAt(new Date());
		await page.getByRole('button', { name: 'First action', exact: true }).hover();
		await page.clock.runFor(100);
		await expect(page.getByRole('tooltip')).toHaveText('First hint');
		await page.getByRole('button', { name: 'Other action', exact: true }).hover();
		await page.clock.runFor(99);
		await expect(page.getByRole('tooltip')).toHaveCount(0);
		await page.clock.runFor(1);
		await expect(page.getByRole('tooltip')).toHaveText('Other hint');
	});
});
