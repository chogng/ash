import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../../test/unit/browser/context.js';
import { JSDOM } from 'jsdom';
import { h } from '../../../../base/browser/dom.js';
import type { ContextViewAnchor } from '../../../../base/browser/ui/contextview/contextview.js';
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
	BrowserContextViewService,
} = await import(
	'../../../../platform/contextview/browser/contextViewService.js'
);

test('context view service hosts overlays inside its Workbench container', () => {
	const container = environment.window.document.querySelector('main');
	assert.ok(container);
	const service = new BrowserContextViewService(container);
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
	using service = new BrowserContextViewService(container, layout);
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
	const service = new BrowserContextViewService(container);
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
