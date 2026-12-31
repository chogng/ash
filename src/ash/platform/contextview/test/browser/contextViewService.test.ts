import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import { h } from '../../../../base/browser/dom.js';
import { registerOverlayPresentation } from '../../../../base/browser/ui/contextview/overlay.js';
import { StandardMouseEvent } from '../../../../base/browser/mouseEvent.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { contextViewMenuCloseAnimation, type ContextViewAnchor } from '../../../../base/browser/ui/contextview/contextview.js';
import { BrowserLayoutService } from '../../../layout/browser/layoutService.js';

const environment = new JSDOM(
	'<!doctype html><html><head></head><body><main></main></body></html>',
);
for (const [name, value] of Object.entries({
	window: environment.window,
	document: environment.window.document,
	Node: environment.window.Node,
})) {
	Object.defineProperty(globalThis, name, {
		configurable: true,
		value,
	});
}

const {
	ContextViewService,
} = await import(
	'../../../../platform/contextview/browser/contextViewService.js'
);

test('delegates render in the live host, relayout from the current anchor and release once', () => {
	const container = environment.window.document.querySelector('main')!;
	using service = new ContextViewService(container);
	const events: unknown[] = [];
	let x = 10;
	const handle = service.showContextView({
		getAnchor: () => ({ x, y: 20 }),
		render: element => {
			assert.equal(element, service.getContextViewElement());
			assert.ok(element.isConnected);
			events.push('render');
			return toDisposable(() => events.push('dispose'));
		},
		focus: () => events.push('focus'),
		layout: () => { x += 40; events.push('layout'); },
		onHide: data => events.push(data),
	});
	assert.equal(service.getContextViewElement().style.left, '10px');
	service.layout();
	assert.equal(service.getContextViewElement().style.left, '50px');
	const result = { accepted: true };
	service.hideContextView(result);
	handle.close();
	assert.deepEqual(events, ['render', 'focus', 'layout', result, 'dispose']);
	assert.ok(service.getContextViewElement().hidden);
});

test('a closing shadow view notifies immediately and keeps its rendering until replacement', () => {
	const container = environment.window.document.querySelector('main')!;
	const owner = h(container.ownerDocument, 'div', { className: 'ash-enable-motion alternate' });
	container.append(owner);
	using cleanup = toDisposable(() => owner.remove());
	using service = new ContextViewService(container);
	const events: unknown[] = [];
	const view = service.getContextViewElement();
	const handle = service.showContextView({
		getAnchor: () => ({ x: 10, y: 20 }),
		closeAnimation: { ...contextViewMenuCloseAnimation, requiredAncestorClasses: [['primary', 'alternate'], 'ash-enable-motion'] },
		render: element => {
			element.textContent = 'First';
			return toDisposable(() => events.push('disposed'));
		},
		onHide: data => events.push(data),
	}, owner, true);
	service.hideContextView('hidden');
	handle.close();
	service.hide();
	assert.deepEqual(events, ['hidden']);
	assert.equal(view.textContent, 'First');
	assert.ok(view.isConnected && view.inert && !view.hidden);
	assert.equal(view.style.getPropertyValue('--ash-context-view-close-animation-duration'), '150ms');
	const next = h(container.ownerDocument, 'div');
	assert.ok(service.show({ anchor: owner, content: next }));
	assert.deepEqual(events, ['hidden', 'disposed']);
	assert.equal(owner.childElementCount, 0);
	assert.equal(view.parentNode, container);
	assert.equal(view.firstChild, next);
	assert.ok(!view.inert && !view.classList.contains(contextViewMenuCloseAnimation.className));
	assert.equal(view.style.getPropertyValue('--ash-context-view-close-animation-duration'), '');
});

test('motion requirements must match one ancestor and respect a nearer reduced-motion scope', () => {
	const container = environment.window.document.querySelector('main')!;
	const owner = h(container.ownerDocument, 'div', { className: 'ash-enable-motion' });
	const inner = h(container.ownerDocument, 'div', { className: 'alternate' });
	owner.append(inner);
	container.append(owner);
	using cleanup = toDisposable(() => owner.remove());
	using service = new ContextViewService(inner);
	for (const requiredAncestorClasses of [['alternate', 'ash-enable-motion'], ['ash-enable-motion']]) {
		if (requiredAncestorClasses.length === 1) inner.classList.add('ash-reduce-motion');
		service.showContextView({
			getAnchor: () => owner,
			closeAnimation: { ...contextViewMenuCloseAnimation, requiredAncestorClasses },
			render: () => Disposable.None,
		});
		service.hide();
		assert.ok(service.getContextViewElement().hidden);
	}
});

test('a stale view handle cannot close a successor opened by a hide callback', () => {
	const container = environment.window.document.querySelector('main')!;
	using service = new ContextViewService(container);
	const getAnchor = () => container;
	const first = service.showContextView({
		getAnchor, render: () => Disposable.None,
		onHide: () => service.showContextView({
			getAnchor, render: element => { element.textContent = 'successor'; return Disposable.None; },
		}),
	});
	const interrupted = service.showContextView({ getAnchor, render: () => assert.fail('interrupted view rendered') });
	first.close();
	interrupted.close();
	assert.equal(service.getContextViewElement().textContent, 'successor');
	service.hideContextView();
	assert.ok(service.getContextViewElement().hidden);
});

test('a render that closes or replaces itself cannot focus over the new view', () => {
	const container = environment.window.document.querySelector('main')!;
	using service = new ContextViewService(container);
	let disposed = 0;
	const content = h(container.ownerDocument, 'div');
	const stale = service.showContextView({
		getAnchor: () => container,
		render: () => {
			service.show({ anchor: container, content });
			return toDisposable(() => disposed++);
		},
		focus: () => assert.fail('stale focus'),
	});
	stale.close();
	assert.equal(disposed, 1);
	assert.ok(service.getContextViewElement().contains(content));
});

test('shadow hosts follow the requested window and are removed even after a failed render', () => {
	const container = environment.window.document.querySelector('main')!;
	const owner = h(container.ownerDocument, 'div');
	container.append(owner);
	using service = new ContextViewService(container);
	const getAnchor = () => new StandardMouseEvent(new environment.window.MouseEvent('click', { clientX: 25, clientY: 45, view: environment.window as unknown as Window }));
	const handle = service.showContextView({
		getAnchor,
		render: element => {
			const root = element.getRootNode() as ShadowRoot;
			assert.equal(root.host.parentElement, container);
			return Disposable.None;
		},
	}, owner, true, true);
	assert.equal(service.getContextViewElement().style.left, '25px');
	handle.close();
	assert.equal(container.childElementCount, 2);
	assert.throws(() => service.showContextView({
		getAnchor,
		render: () => { throw new Error('failed render'); },
	}, owner, true), /failed render/);
	assert.equal(owner.childElementCount, 0);
	assert.equal(service.getContextViewElement().parentNode, container);
	assert.ok(service.getContextViewElement().hidden);
	owner.remove();
});

test('menu presentations receive a content child, and delegate listeners end with the view', () => {
	const container = environment.window.document.querySelector('main')!;
	using service = new ContextViewService(container);
	const content = h(container.ownerDocument, 'button');
	let keys = 0;
	let presented = false;
	using presentation = registerOverlayPresentation(container, {
		present(kind, host, menu) {
			assert.equal(kind, 'menu');
			assert.equal(menu, content);
			assert.equal(menu.parentNode, host);
			presented = true;
			return toDisposable(() => { presented = false; });
		},
	});
	const view = service.showContextView({
		getAnchor: () => container, presentation: 'menu',
		render: element => { element.append(content); return Disposable.None; },
		onDOMEvent: event => { if (event.type === 'keydown') keys++; },
	});
	assert.equal(presented, true);
	const key = () => container.dispatchEvent(new environment.window.KeyboardEvent('keydown', { key: 'x', bubbles: true }));
	key();
	view.close();
	key();
	assert.equal(keys, 1);
	assert.equal(presented, false);
});

test('context view service hosts overlays inside its Workbench container', () => {
	const container = environment.window.document.querySelector('main');
	assert.ok(container);
	const service = new ContextViewService(container);
	const content = h(environment.window.document, 'div');
	content.textContent = 'Menu';

	assert.equal(
		service.show({
			anchor: { left: 8, top: 12, width: 0, height: 0 },
			content,
		}),
		true,
	);

	const contextView = container.querySelector(':scope > .ash-context-view');
	assert.ok(contextView);
	assert.equal(contextView.contains(content), true);

	service.hide();
	assert.equal(contextView.hasAttribute('hidden'), true);
	service.dispose();
	assert.equal(container.querySelector('.ash-context-view'), null);
});

test('point anchors with an undefined target window use the active container', () => {
	const container = environment.window.document.querySelector('main')!;
	using layout = new BrowserLayoutService({ root: container });
	using service = new ContextViewService(container, layout);
	const content = h(environment.window.document, 'div');
	assert.equal(service.show({
		anchor: { left: 12, top: 24, width: 0, height: 0, targetWindow: undefined },
		content,
	}), true);
	assert.ok(container.contains(content));
});

test('point anchors render in the window that owns their viewport coordinates', () => {
	const auxiliary = new JSDOM('<!doctype html><body></body>');
	const container = environment.window.document.querySelector('main');
	assert.ok(container);
	const service = new ContextViewService(container);
	const content = h(environment.window.document, 'div');
	const anchor: ContextViewAnchor = {
		left: 24,
		top: 36,
		width: 0,
		height: 0,
		targetWindow: auxiliary.window as unknown as Window,
	};

	assert.equal(service.show({ anchor, content }), true);
	assert.ok(auxiliary.window.document.body.querySelector('.ash-context-view'));
	assert.equal(container.querySelector('.ash-context-view'), null);

	service.dispose();
	auxiliary.window.close();
});

suite('context view in a native modal', () => {
	const browserTests = useBrowserTests();

	test('a shadow popover keeps focus in its owner and only forwards keys on request', async () => {
		const { page } = browserTests;
		await page.goto('/contextView.html');
		const trigger = page.getByRole('button', { name: 'Open hosted view' });
		const action = page.getByRole('button', { name: 'Hosted action' });
		await trigger.click();
		await expect(action).toBeFocused();
		await expect(page.locator('.ash-context-view:popover-open')).toHaveCSS('position', 'fixed');
		await action.press('k');
		await expect(page.getByRole('status')).toHaveText('0');
		await page.keyboard.press('Escape');
		await expect(trigger).toBeFocused();
		await trigger.click({ modifiers: ['Shift'] });
		await action.press('k');
		await expect(page.getByRole('status')).toHaveText('owner');
		await action.click();
		await expect(trigger).toBeFocused();
		await expect(action).toHaveCount(0);
	});

	test('point menus and independently created submenus keep the native modal scope', async () => {
		const { page } = browserTests;
		await page.goto('/contextView.html');
		await page.getByRole('button', { name: 'Open dialog' }).click();
		const modal = page.locator('dialog:modal');
		await modal.getByRole('button', { name: 'Inside overlay' }).click({ button: 'right' });
		const trigger = modal.getByRole('button', { name: 'Submenu' });
		await expect(trigger).toBeFocused();
		await expect(modal.locator('.ash-context-view-pointer-shield:popover-open')).toHaveCount(1);
		await trigger.click();
		await expect(modal.getByRole('button', { name: 'Nested action' })).toBeFocused();
		await expect(modal.locator('.ash-context-view-pointer-shield:popover-open')).toHaveCount(1);
		await page.keyboard.press('Escape');
		await expect(trigger).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(modal.locator(':popover-open')).toHaveCount(0);
	});

	test('dismissing a submenu from the shared shield returns focus to the original control', async () => {
		const { page } = browserTests;
		await page.goto('/contextView.html');
		await page.getByRole('button', { name: 'Open dialog' }).click();
		const modal = page.locator('dialog:modal');
		const inside = modal.getByRole('button', { name: 'Inside overlay' });
		await inside.focus();
		await inside.click({ button: 'right' });
		await modal.getByRole('button', { name: 'Submenu' }).click();
		await expect(modal.getByRole('button', { name: 'Nested action' })).toBeFocused();
		await page.mouse.click(10, 10);
		await expect(modal.locator(':popover-open')).toHaveCount(0);
		await expect(inside).toBeFocused();
	});

	test('anchored Quick Input escapes a filtered modal and restores its trigger', async () => {
		const { page } = browserTests;
		await page.goto('/contextView.html');
		await page.getByRole('button', { name: 'Open dialog' }).click();
		const modal = page.locator('dialog:modal');
		await modal.evaluate(node => { node.style.backdropFilter = 'blur(20px)'; });
		const trigger = modal.getByRole('button', { name: 'Inside overlay' });
		await trigger.press('F2');
		await expect(modal.locator('.ash-quick-input-host:popover-open')).toHaveCount(1);
		await expect(modal.getByText('Pick one')).toBeInViewport();
		expect(await modal.evaluate(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight])).toEqual([0, 0]);
		await page.keyboard.press('Escape');
		await expect(trigger).toBeFocused();
		await expect(modal.locator(':popover-open')).toHaveCount(0);
	});

	test('closing a modal releases its point menu before the shared view is reused', async () => {
		const { page } = browserTests;
		await page.goto('/contextView.html');
		await page.getByRole('button', { name: 'Open dialog' }).click();
		const modal = page.locator('dialog:modal');
		await modal.getByRole('button', { name: 'Inside overlay' }).click({ button: 'right' });
		await expect(modal.getByRole('button', { name: 'Submenu' })).toBeFocused();
		await modal.evaluate(node => (node as HTMLDialogElement).close());
		await expect(page.locator(':popover-open')).toHaveCount(0);
		await page.getByRole('button', { name: 'Outside overlay' }).click();
		await page.getByRole('button', { name: 'Overlay action' }).click();
		await expect(page.getByRole('status')).toHaveText('1');
	});

	test('anchored actions remain visible and clickable inside a modal and after it closes', async () => {
		const { page } = browserTests;
		await page.goto('/contextView.html');
		await page.getByRole('button', { name: 'Open dialog', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Inside overlay', exact: true }).click();
		await page.getByRole('button', { name: 'Overlay action', exact: true }).click();
		await expect(page.getByRole('status')).toHaveText('1');
		const inside = page.getByRole('dialog').getByRole('button', { name: 'Inside overlay', exact: true });
		await inside.focus();
		await inside.press('Enter');
		await expect(page.getByRole('button', { name: 'Overlay action', exact: true })).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(inside).toBeFocused();
		await expect(page.getByRole('dialog')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.getByRole('button', { name: 'Outside overlay', exact: true }).click();
		await page.getByRole('button', { name: 'Overlay action', exact: true }).click();
		await expect(page.getByRole('status')).toHaveText('2');
	});
});
