import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { expectIconLayout } from '../../../../../test/unit/browser/iconAlignment.js';

suite('Menu browser behavior', () => {
	const browser = useBrowserTests();
	const open = async (kind: Parameters<Window['ashMenuTest']['mount']>[0]): Promise<void> => {
		await browser.page.goto('/src/ash/base/test/browser/fixtures/menu.html');
		await browser.page.evaluate(kind => window.ashMenuTest.mount(kind), kind);
	};

	test('menu separators accept a theme override and remain visible without theme variables', async () => {
		await open('grouped');
		const menu = browser.page.getByRole('menu');
		const divider = menu.getByRole('separator');
		await expect(divider).toHaveCSS('border-bottom-style', 'solid');
		await menu.evaluate(element => element.style.setProperty('--ash-menu-separatorBackground', '#123456'));
		await expect(divider).toHaveCSS('border-bottom-color', 'rgb(18, 52, 86)');
		await menu.evaluate(element => {
			element.style.setProperty('--ash-menu-separatorBackground', 'initial');
			element.style.setProperty('--ash-strokeThickness', 'initial');
		});
		await expect(divider).toHaveCSS('border-bottom-width', '1px');
		const color = await divider.evaluate(element => getComputedStyle(element).borderBottomColor);
		expect(color).not.toBe('rgb(18, 52, 86)');
		expect(color).not.toBe('rgba(0, 0, 0, 0)');
	});

	test('keeps labels, shortcuts, dividers and submenu arrows on the same content edges', async () => {
		await open('grouped');
		const menu = browser.page.getByRole('menu');
		const primary = menu.getByRole('menuitem', { name: 'Primary', exact: true });
		const first = menu.getByRole('menuitem', { name: 'First', exact: true });
		const checkEdges = async (inset: number) => {
			const bounds = (await menu.boundingBox())!;
			const line = (await menu.getByRole('separator').boundingBox())!;
			const label = (await primary.locator('.ash-button-label').boundingBox())!;
			const shortcut = (await primary.locator('.ash-menu-keybinding').boundingBox())!;
			const arrow = (await first.locator('.ash-submenu-indicator').boundingBox())!;
			expect(line.x - bounds.x).toBeCloseTo(inset);
			expect(bounds.x + bounds.width - line.x - line.width).toBeCloseTo(inset);
			expect(label.x).toBeCloseTo(line.x);
			expect(shortcut.x + shortcut.width).toBeCloseTo(line.x + line.width);
			expect(arrow.x + arrow.width).toBeCloseTo(line.x + line.width);
		};
		await checkEdges(4 + 8);
		await menu.evaluate(element => {
			element.style.setProperty('--ash-menu-item-padding-inline', '13px');
			element.style.setProperty('--ash-menu-submenu-position', 'absolute');
			element.style.setProperty('--ash-menu-submenu-reserved-space', '24px');
		});
		await checkEdges(4 + 13);
		await expect(first).toHaveCSS('padding-inline-end', '37px');
	});

	test('keeps the host width and reserves space for each inline action when menu styles load last', async () => {
		await open('inline');
		const { page } = browser;
		const menu = page.getByRole('menu');
		await menu.evaluate(element => element.classList.add('custom-menu'));
		await page.addStyleTag({ content: '.custom-menu { min-width: 212px; }' });
		await page.addStyleTag({ path: 'src/ash/base/browser/ui/menu/menu.css' });
		await expect(menu).toHaveCSS('min-width', '212px');
		for (const name of ['Primary', 'After']) {
			const command = menu.getByRole('menuitem', { name, exact: true });
			const actions = command.locator('..').getByRole('toolbar');
			const before = await command.locator('.ash-button-label').boundingBox();
			await command.hover();
			await expect(actions).toHaveCSS('opacity', '1');
			const strip = (await actions.boundingBox())!;
			const bounds = (await command.boundingBox())!;
			const padding = await command.evaluate(element => parseFloat(getComputedStyle(element).paddingInlineEnd));
			expect(bounds.x + bounds.width - padding).toBeCloseTo(strip.x);
			expect(strip.y + strip.height / 2).toBeCloseTo(bounds.y + bounds.height / 2);
			expect(await command.locator('.ash-button-label').boundingBox()).toEqual(before);
		}
	});

	for (const width of ['default', 'content'] as const) {
		test(`uses ${width} width for a popup menu and its submenus`, async () => {
			const page = browser.page;
			await page.goto('/src/ash/base/test/browser/fixtures/menu.html');
			await page.evaluate(width => {
				window.ashMenuTest.mount('nested', width);
				window.ashMenuTest.popup(12, 12);
			}, width);
			const menu = page.getByRole('menu').first();
			const minimumWidth = width === 'content' ? '0px' : '180px';
			await expect(menu).toHaveCSS('min-width', minimumWidth);
			await menu.getByRole('menuitem', { name: 'First', exact: true }).press('ArrowRight');
			const submenu = page.getByRole('menu', { name: 'First', exact: true });
			await expect(submenu.getByRole('menuitemradio', { name: 'Choice', exact: true })).toBeFocused();
			await expect(submenu).toHaveCSS('min-width', minimumWidth);
			const hosts = page.locator('.ash-context-view-menu:popover-open');
			await expect(hosts).toHaveCount(2);
			for (const host of await hosts.all()) {
				await expect(host).toHaveCSS('padding', '0px');
				await expect(host).toHaveCSS('border-top-style', 'solid');
			}
			if (width === 'content') {
				expect((await menu.boundingBox())!.width).toBeLessThan(180);
				expect((await submenu.boundingBox())!.width).toBeLessThan(180);
			}
		});
	}

	test('a popup measures new labels independently of its previous position at the right edge', async () => {
		await open('nested');
		const sizes = await browser.page.evaluate(() => {
			window.ashMenuTest.popup(innerWidth - 12, 12);
			const popup = document.querySelector<HTMLElement>('.ash-context-view-menu:popover-open')!;
			const initial = popup.getBoundingClientRect().width;
			popup.querySelector('.ash-button-label')!.textContent = 'A longer menu action that needs more space';
			const atEdge = popup.getBoundingClientRect().width;
			popup.style.left = '12px';
			return { initial, atEdge, awayFromEdge: popup.getBoundingClientRect().width };
		});
		expect(sizes.awayFromEdge).toBeGreaterThan(sizes.initial);
		expect(sizes.atEdge).toBe(sizes.awayFromEdge);
	});

	for (const side of ['right', 'left'] as const) {
		test(`positions the submenu outside the parent's ${side} edge and aligns the first row to the trigger`, async () => {
			await open('nested');
			const { page } = browser;
			await page.setViewportSize({ width: 540, height: 400 });
			await page.evaluate(side => {
				document.body.style.zoom = '1.25';
				document.querySelector<HTMLElement>('.ash-menu')!.style.paddingInline = '11px 15px';
				window.ashMenuTest.popup(side === 'right' ? 12 : innerWidth - 12, 12);
			}, side);
			const trigger = page.getByRole('menuitem', { name: 'First', exact: true });
			await trigger.press('ArrowRight');
			const choice = page.getByRole('menuitemradio', { name: 'Choice', exact: true });
			await expect(choice).toBeFocused();
			const parent = await trigger.evaluate(row => row.closest('.ash-context-view')!.getBoundingClientRect());
			const child = await choice.evaluate(row => row.closest('.ash-context-view')!.getBoundingClientRect());
			const gap = side === 'right' ? child.left - parent.right : parent.left - child.right;
			expect(Math.abs(gap - 2 * 1.25)).toBeLessThanOrEqual(0.51);
			expect(Math.abs((await choice.boundingBox())!.y - (await trigger.boundingBox())!.y)).toBeLessThanOrEqual(0.51);
		});
	}

	for (const side of ['left', 'right'] as const) {
		test(`floating menus avoid ${side} window controls and follow visible overlay geometry`, async () => {
			await open('basic');
			await browser.page.evaluate(side => {
				window.ashMenuTest.overlay(90, innerWidth - 210, 40);
				window.ashMenuTest.popup(side === 'left' ? 0 : innerWidth - 1, 0);
			}, side);
			const popup = browser.page.locator('.ash-context-view-menu:not([hidden])');
			const primary = browser.page.getByRole('menuitem', { name: 'Primary', exact: true });
			await expect(primary).toBeFocused();
			await expect(popup).toHaveCSS('top', '40px');
			for (const scheme of ['light', 'dark', 'hcDark', 'hcLight'] as const) {
				await browser.page.evaluate(scheme => window.ashMenuTest.theme(scheme), scheme);
				const box = await popup.boundingBox();
				assert.ok(box && box.y >= 40 && box.x >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720);
				await browser.page.screenshot({ path: browser.info.outputPath(`wco-${side}-${scheme}.png`) });
			}
			await browser.page.evaluate(() => window.ashMenuTest.overlay(90, innerWidth - 210, 64));
			await expect(popup).toHaveCSS('top', '64px');
			await browser.page.evaluate(() => window.ashMenuTest.overlay(90, innerWidth - 210, 64, false));
			await expect(popup).toHaveCSS('top', '0px');
			await expect(primary).toBeFocused();
			await primary.press('Escape');
			await expect(popup).toHaveCount(0);
			await expect(browser.page.getByRole('button', { name: 'Outside', exact: true })).toBeFocused();
		});
	}

	test('snapping a point menu preserves clearance below fractional window controls', async () => {
		await open('basic');
		await browser.page.evaluate(() => {
			window.ashMenuTest.overlay(90, innerWidth - 210, 40.25);
			window.ashMenuTest.popup(12.3, 0);
		});
		const popup = (await browser.page.locator('.ash-context-view-menu:popover-open').boundingBox())!;
		expect(popup.x).toBe(12);
		expect(popup.y).toBeGreaterThanOrEqual(40.25);
		expect(popup.y).toBeLessThanOrEqual(41);
	});

	test('zoomed point menus keep their scrollable content inside the viewport', async () => {
		await open('long');
		const { page } = browser;
		await page.setViewportSize({ width: 400, height: 300 });
		await page.evaluate(() => {
			document.body.style.zoom = '1.5';
			const menu = document.querySelector<HTMLElement>('.ash-menu')!;
			menu.style.removeProperty('max-height');
			menu.style.width = '500px';
			window.ashMenuTest.popup(390, 290);
		});
		const popup = (await page.locator('.ash-context-view-menu:popover-open').boundingBox())!;
		expect(popup.x).toBeGreaterThanOrEqual(0);
		expect(popup.y).toBeGreaterThanOrEqual(0);
		expect(popup.x + popup.width).toBeLessThanOrEqual(400);
		expect(popup.y + popup.height).toBeLessThanOrEqual(300);
		const menu = page.getByRole('menu');
		expect(await menu.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
		await menu.press('End');
		await expect(menu.getByRole('menuitem', { name: 'First', exact: true })).toBeInViewport();
	});

	test('keyboard submenus avoid window controls through the shared floating host', async () => {
		await open('nested');
		await browser.page.evaluate(() => {
			window.ashMenuTest.overlay(90, 590, 200);
			window.ashMenuTest.focus(2);
		});
		await browser.page.keyboard.press('ArrowRight');
		const choice = browser.page.getByRole('menuitemradio', { name: 'Choice', exact: true });
		await expect(choice).toBeFocused();
		const popup = browser.page.locator('.ash-context-view-menu:not([hidden])');
		await expect(popup).toHaveCSS('top', '200px');
		await browser.page.keyboard.press('ArrowDown');
		await browser.page.keyboard.press('ArrowRight');
		const child = browser.page.getByRole('menuitem', { name: 'Child', exact: true });
		await expect(child).toBeFocused();
		await expect(child.locator('.ash-menu-leading-slot')).toHaveCSS('display', 'none');
		for (const view of await popup.all()) {
			const box = await view.boundingBox();
			assert.ok(box && box.y >= 200 && box.x >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720);
		}
		await browser.page.keyboard.press('Escape');
		await expect(browser.page.getByRole('menuitem', { name: 'Nested', exact: true })).toBeFocused();
		await browser.page.keyboard.press('Escape');
		await expect(browser.page.getByRole('menuitem', { name: 'First', exact: true })).toBeFocused();
	});

	test('updates state, modifier labels and shortcuts in place and keeps Tab in a standalone menu', async () => {
		await open('basic');
		const primary = browser.page.locator('[data-action-id="primary"] > button');
		await expect(primary).toBeFocused();
		await expect(primary).toContainText('Ctrl+P');
		const slot = primary.locator('.ash-menu-leading-slot');
		await expect(slot).toHaveCSS('display', 'none');
		await browser.page.keyboard.down('Alt');
		await expect(primary).toHaveAccessibleName('Alternate');
		await expect(primary).toContainText('Ctrl+A');
		await browser.page.keyboard.press('Enter');
		await browser.page.keyboard.up('Alt');
		await expect(primary).toHaveAccessibleName('Primary');
		await browser.page.evaluate(() => window.ashMenuTest.update());
		await expect(primary).toHaveAccessibleName('Updated');
		await expect(primary).toHaveAttribute('aria-checked', 'true');
		await expect(slot).toBeVisible();
		await browser.page.keyboard.down('Alt');
		await expect(slot).toHaveCSS('display', 'none');
		await browser.page.keyboard.up('Alt');
		await browser.page.keyboard.press('Tab');
		await expect(primary).toBeFocused();
		await browser.page.evaluate(() => window.ashMenuTest.disable());
		await expect(browser.page.locator('[data-action-id="after"] > button')).toBeFocused();
		assert.deepEqual(await browser.page.evaluate(() => window.ashMenuTest.state().calls), [{ id: 'alternate', context: { version: 1 } }]);
	});

	test('trailing menus align command icons, selection marks and submenu arrows after optional shortcuts', async () => {
		await open('trailing');
		const primary = browser.page.getByRole('menuitem', { name: 'Primary' });
		const submenu = browser.page.getByRole('menuitem', { name: 'First' });
		const icon = primary.locator('.ash-menu-trailing-slot [data-ash-icon-id="search"]');
		const arrow = submenu.locator('.ash-menu-trailing-slot > .ash-icon');
		await expect(icon).toBeVisible();
		await expect(primary.locator('.ash-button-content [data-ash-icon-id]')).toHaveCount(0);
		await expect(arrow).toBeVisible();
		await expect(primary.locator('.ash-menu-leading-slot')).toHaveCount(0);
		const after = browser.page.getByRole('menuitem', { name: 'After' });
		expect(await after.locator('.ash-menu-trailing-slot').evaluate(slot => slot.getBoundingClientRect().width)).toBeGreaterThan(0);
		const iconColumn = async (row: typeof primary) => {
			const slot = (await row.locator('.ash-menu-trailing-slot').boundingBox())!;
			const shortcut = (await row.locator('.ash-menu-keybinding').boundingBox())!;
			assert.ok(shortcut.x + shortcut.width <= slot.x);
			return slot.x;
		};
		assert.equal(await iconColumn(primary), await iconColumn(submenu));
		await browser.page.evaluate(() => window.ashMenuTest.update());
		await expect(icon).toBeHidden();
		const check = browser.page.locator('[data-action-id="primary"] .ash-menu-trailing-slot > [data-ash-icon-id="check"]');
		await expectIconLayout(check);
		await browser.page.keyboard.down('Alt');
		await expect(check).toBeHidden();
		await browser.page.keyboard.up('Alt');
		await expect(check).toBeVisible();
		await submenu.focus();
		await submenu.press('ArrowRight');
		const choice = browser.page.getByRole('menuitemradio', { name: 'Choice', checked: true });
		await expect(choice).toBeFocused();
		await expect(choice.locator('.ash-menu-trailing-slot > [data-ash-icon-id="check"]')).toBeVisible();
		await expect(choice.locator('.ash-menu-keybinding')).toHaveCount(0);
		await choice.press('ArrowDown');
		await browser.page.keyboard.press('ArrowRight');
		const child = browser.page.getByRole('menuitem', { name: 'Child', exact: true });
		await expect(child).toBeFocused();
		await expect(child.locator('.ash-menu-trailing-slot')).toHaveCSS('display', 'none');
		await child.press('Escape');
		await browser.page.keyboard.press('Escape');
		await expect(submenu).toBeFocused();
	});

	test('centers a single shortcut on the submenu arrow and leaves longer shortcuts uncompressed', async () => {
		await open('leading-with-trailing-check');
		const menu = browser.page.getByRole('menu');
		const key = menu.getByRole('menuitem', { name: 'After' }).locator('kbd');
		const shortcut = menu.getByRole('menuitem', { name: 'Primary' }).locator('kbd');
		const arrow = menu.getByRole('menuitem', { name: 'First' }).locator('.ash-submenu-indicator > .ash-icon');
		await expect(key).toHaveText('I');
		await expect(shortcut).toHaveText('Ctrl+P');
		const center = await key.evaluate(element => {
			const range = document.createRange();
			range.selectNodeContents(element);
			const bounds = range.getBoundingClientRect();
			return bounds.left + bounds.width / 2;
		});
		const bounds = (await arrow.boundingBox())!;
		expect(center).toBeCloseTo(bounds.x + bounds.width / 2, 0);
		expect((await shortcut.boundingBox())!.width).toBeGreaterThan((await key.boundingBox())!.width);
	});

	test('shortcut rows share the trailing check column only while a shortcut is checked', async () => {
		await open('leading-with-trailing-check');
		const menu = browser.page.getByRole('menu');
		const commands = menu.locator('[data-action-id="primary"], [data-action-id="after"]');
		const slots = commands.locator('.ash-menu-trailing-slot');
		await expect(slots).toHaveCount(2);
		for (const checked of [false, true, false]) {
			await browser.page.evaluate(value => window.ashMenuTest.update(value), checked);
			const widths = await slots.evaluateAll(items => items.map(item => item.getBoundingClientRect().width));
			expect(widths[0]).toBe(widths[1]);
			expect(widths[0] > 0).toBe(checked);
			const edges = await commands.locator('.ash-menu-keybinding').evaluateAll(labels => labels.map(label => label.getBoundingClientRect().right));
			expect(edges).toHaveLength(2);
			expect(Math.max(...edges) - Math.min(...edges)).toBeLessThan(1);
		}
	});

	test('grouped indicators put a check beside its hint and leave plain rows without a trailing slot', async () => {
		await open('hints');
		const menu = browser.page.getByRole('menu');
		const choice = menu.getByRole('menuitemradio', { name: 'Choice', checked: true });
		const hint = choice.locator('.ash-menu-hint');
		await expect(hint).toHaveText('Needs a wider pane');
		await expect(choice).toHaveAccessibleDescription('Details for choice');
		const check = (await choice.locator('.ash-menu-trailing-check').boundingBox())!;
		const value = (await hint.boundingBox())!;
		expect(value.x - check.x - check.width).toBeCloseTo(8, 0);
		const plain = menu.getByRole('menuitem', { name: 'After' });
		await expect(plain.locator('.ash-menu-trailing-slot')).toBeHidden();
		const shortcut = (await menu.getByRole('menuitem', { name: 'Primary' }).locator('kbd').boundingBox())!;
		expect(value.x + value.width).toBeCloseTo(shortcut.x + shortcut.width, 0);
	});

	test('trailing checks preserve leading icons and align with submenu arrows', async () => {
		await open('leading-with-trailing-check');
		await browser.page.evaluate(() => window.ashMenuTest.update());
		const selected = browser.page.getByRole('menuitemradio', { name: 'Updated', checked: true });
		const icon = selected.locator('.ash-menu-leading-slot [data-ash-icon-id="search"]');
		const check = selected.locator('.ash-menu-trailing-slot [data-ash-icon-id="check"]');
		const submenu = browser.page.getByRole('menuitem', { name: 'First' });
		const arrow = submenu.locator('.ash-menu-trailing-slot');
		await expect(icon).toBeVisible();
		await expect(check).toBeVisible();
		await expect(check.locator('..')).toHaveAttribute('aria-hidden', 'true');
		const label = await selected.locator('.ash-button-label').boundingBox();
		const leading = await icon.boundingBox();
		const trailing = await check.locator('..').boundingBox();
		assert.ok(leading!.x + leading!.width <= label!.x);
		assert.ok(label!.x + label!.width <= trailing!.x);
		assert.equal(trailing!.x, (await arrow.boundingBox())!.x);
		await submenu.press('ArrowRight');
		const choice = browser.page.getByRole('menuitemradio', { name: 'Choice', checked: true });
		await expect(choice).toBeFocused();
		await expect(choice.locator('.ash-menu-leading-slot')).toBeHidden();
		await expect(choice.locator('.ash-menu-trailing-slot [data-ash-icon-id="check"]')).toBeVisible();
		await choice.press('Escape');
		await expect(submenu).toBeFocused();
	});

	test('propagates providers, radio descriptions, context changes and keyboard event context through nested menus', async () => {
		await open('nested');
		await browser.page.locator('[data-action-id="first"] > button').click();
		const choice = browser.page.getByRole('menuitemradio', { name: 'Choice', exact: true });
		await expect(choice).toHaveAccessibleDescription('Details for choice');
		await expect(choice).toHaveAttribute('aria-checked', 'false');
		await browser.page.evaluate(() => window.ashMenuTest.context());
		await choice.click();
		assert.deepEqual(await browser.page.evaluate(() => window.ashMenuTest.state().calls), [{ id: 'choice', context: { version: 2 } }]);
		assert.ok((await browser.page.evaluate(() => window.ashMenuTest.state().providers)).includes('choice'));
		await browser.page.evaluate(() => window.ashMenuTest.mount('event'));
		await browser.page.keyboard.press('Enter');
		assert.deepEqual(await browser.page.evaluate(() => window.ashMenuTest.state().calls), [{ id: 'primary', context: { type: 'keydown' } }]);
	});

	test('keeps a clamped submenu open and closes it when the native parent actually scrolls', async () => {
		await open('long');
		await browser.page.evaluate(() => { window.ashMenuTest.focus(12); window.ashMenuTest.trigger(12); });
		const row = browser.page.locator('[data-action-id="first"] > button');
		await expect(row).toHaveAttribute('aria-expanded', 'true');
		const viewport = browser.page.locator('#host > .ash-menu');
		await viewport.hover({ position: { x: 90, y: 110 } });
		const before = await browser.page.evaluate(() => window.ashMenuTest.state().offset!);
		assert.ok(before > 0);
		await browser.page.mouse.wheel(0, 150);
		await expect(row).toHaveAttribute('aria-expanded', 'true');
		await browser.page.mouse.wheel(0, -100);
		await expect(row).toHaveAttribute('aria-expanded', 'false');
		assert.ok((await browser.page.evaluate(() => window.ashMenuTest.state().offset!)) < before);
		assert.ok((await browser.page.evaluate(() => window.ashMenuTest.state().scrolls)).some(event => event.topChanged));
	});

	test('opens styled, unanimated menus in a transformed shadow root and releases its adopted stylesheet', async () => {
		await open('shadow');
		await browser.page.locator('[data-action-id="first"] > button').click();
		const choice = browser.page.getByRole('menuitemradio', { name: 'Choice', exact: true });
		await expect(choice).toBeVisible();
		await expect(choice).toBeFocused();
		const row = browser.page.locator('[data-action-id="first"] > button');
		const parent = await row.boundingBox();
		const child = await choice.boundingBox();
		assert.ok(parent && child && child.x > parent.x + parent.width - 4);
		assert.deepEqual(await choice.evaluate(button => ({ display: getComputedStyle(button).display, animations: button.closest('.ash-context-view')!.getAnimations({ subtree: true }).length })), { display: 'flex', animations: 0 });
		await browser.page.keyboard.press('ArrowLeft');
		await expect(row).toBeFocused();
		await expect(row).toHaveAttribute('aria-expanded', 'false');
		await browser.page.evaluate(() => window.ashMenuTest.dispose());
		assert.equal(await browser.page.evaluate(() => window.ashMenuTest.state().shadowStyles), 0);
	});

	test('nested zoom across a shadow root preserves the submenu gap without currentCSSZoom', async () => {
		await open('shadow');
		const { page } = browser;
		await page.evaluate(() => {
			document.body.style.zoom = '1.25';
			const host = document.querySelector<HTMLElement>('#shadow-host')!;
			host.style.zoom = '1.2';
			host.style.setProperty('--ash-menu-submenu-gap', '8px');
			Object.defineProperty(Element.prototype, 'currentCSSZoom', { configurable: true, value: undefined });
		});
		const row = page.locator('[data-action-id="first"] > button');
		await row.press('ArrowRight');
		const choice = page.getByRole('menuitemradio', { name: 'Choice', exact: true });
		await expect(choice).toBeFocused();
		expect(await choice.evaluate(button => button.getRootNode() === document.querySelector('#shadow-host')!.shadowRoot)).toBe(true);
		expect(await page.evaluate(() => window.ashMenuTest.state().shadowStyles)).toBe(1);
		const parent = (await row.boundingBox())!;
		const popup = (await page.locator('.ash-context-view-menu:popover-open').boundingBox())!;
		expect(popup.x).toBe(Math.round(parent.x + parent.width + 8 * 1.25 * 1.2));
		expect(Math.abs((await choice.boundingBox())!.y - parent.y)).toBeLessThanOrEqual(0.51);
	});

	test('opens leftward submenus aligned to the parent row', async () => {
		await open('left');
		const row = browser.page.locator('[data-action-id="first"] > button');
		await row.click();
		const anchor = await row.boundingBox();
		const popup = await browser.page.locator('.ash-context-view-menu:not([hidden])').boundingBox();
		const firstChild = await browser.page.getByRole('menuitemradio', { name: 'Choice', exact: true }).boundingBox();
		assert.ok(anchor && popup && firstChild);
		assert.ok(popup.x + popup.width <= anchor.x);
		assert.ok(Math.abs(firstChild.y - anchor.y) < 3);
	});

	test('aligns an async submenu to its trigger before and after replacing the loading row', async () => {
		await open('async');
		const trigger = browser.page.getByRole('menuitem', { name: 'First', exact: true });
		await trigger.press('ArrowRight');
		const anchor = await trigger.boundingBox();
		assert.ok(anchor);

		const loading = browser.page.getByRole('menuitem', { name: 'Loading', exact: true });
		await expect(loading).toBeVisible();
		expect((await loading.boundingBox())!.y).toBeCloseTo(anchor.y, 0);

		await browser.page.evaluate(() => window.ashMenuTest.resolveSubmenu());
		const loaded = browser.page.getByRole('menuitem', { name: 'Loaded', exact: true });
		await expect(loaded).toBeFocused();
		expect((await loaded.boundingBox())!.y).toBeCloseTo(anchor.y, 0);
	});

	test('touch panning keeps a clamped menu open and dismisses it only after a real scroll', async () => {
		await open('long');
		await browser.page.evaluate(() => { window.ashMenuTest.focus(12); window.ashMenuTest.trigger(12); });
		const row = browser.page.locator('[data-action-id="first"] > button');
		await expect(row).toHaveAttribute('aria-expanded', 'true');
		const bounds = await row.boundingBox();
		assert.ok(bounds);
		const cdp = await browser.context.newCDPSession(browser.page);
		try {
			await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
			const swipe = async (distance: number): Promise<void> => {
				const point = { x: bounds.x + 80, y: bounds.y + bounds.height / 2 };
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
				for (let step = 1; step <= 5; step++) {
					await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y + distance * step / 5 }] });
					await browser.page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
				}
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			};
			await swipe(-80);
			await expect(row).toHaveAttribute('aria-expanded', 'true');
			await swipe(80);
			await expect(row).toHaveAttribute('aria-expanded', 'false');
		} finally { await cdp.detach(); }
	});

	test('keeps HC selection outlines local to the focused item at each level', async () => {
		await open('nested');
		for (const scheme of ['hcDark', 'hcLight'] as const) {
			await browser.page.evaluate(scheme => window.ashMenuTest.theme(scheme), scheme);
			await browser.page.locator('[data-action-id="first"] > button').click();
			const choice = browser.page.getByRole('menuitemradio', { name: 'Choice', exact: true });
			await expect(choice).toBeFocused();
			const values = await browser.page.locator('.ash-context-view-menu:not([hidden]) > .ash-menu > .ash-action-view-item > button').evaluateAll(buttons => buttons.map(button => ({ style: getComputedStyle(button).outlineStyle, color: getComputedStyle(button).outlineColor })));
			assert.equal(values[0]!.style, 'solid');
			assert.notEqual(values[0]!.color, 'rgba(0, 0, 0, 0)');
			assert.equal(values[1]!.style, 'none');
			await browser.page.keyboard.press('Escape');
		}
	});

	test('supports localized menubar mnemonics and horizontal switching', async () => {
		await open('menubar');
		await expect(browser.page.getByRole('menuitem', { name: '文件', exact: true }).locator('u')).toHaveText('Z');
		for (const [key, label] of [['f', 'Save'], ['ф', 'Сохранить'], ['z', '保存(S)']] as const) {
			if (key === 'ф') await browser.page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ф', altKey: true, bubbles: true })));
			else await browser.page.keyboard.press(`Alt+${key}`);
			await expect(browser.page.getByRole('menuitem', { name: label, exact: true })).toBeFocused();
			await browser.page.keyboard.press('Escape');
		}
		const file = browser.page.getByRole('menuitem', { name: 'File', exact: true });
		await file.focus();
		await browser.page.keyboard.press('ArrowRight');
		await expect(browser.page.getByRole('menuitem', { name: 'Файл', exact: true })).toBeFocused();
	});

	test('the menubar switches categories under the pointer and shields controls outside the menu', async () => {
		await open('menubar');
		const { page } = browser;
		const outside = page.locator('#outside');
		const category = page.getByRole('menuitem', { name: 'Файл', exact: true });
		await outside.evaluate(button => button.addEventListener('click', () => { button.dataset.clicked = 'true'; }));
		await outside.hover();
		await page.keyboard.press('Alt+f');
		const save = page.getByRole('menuitem', { name: 'Save', exact: true });
		await expect(save).toBeFocused();
		await expect.poll(() => outside.evaluate(button => button.matches(':hover'))).toBe(false);
		const outsideBounds = (await outside.boundingBox())!;
		const x = outsideBounds.x + outsideBounds.width / 2;
		const y = outsideBounds.y + outsideBounds.height / 2;
		await page.mouse.move(x, y);
		expect(await outside.evaluate(button => button.matches(':hover'))).toBe(false);
		await expect(save).toBeFocused();
		const categoryBounds = (await category.boundingBox())!;
		await page.mouse.move(categoryBounds.x + categoryBounds.width / 2, categoryBounds.y + categoryBounds.height / 2);
		await expect(page.getByRole('menu', { name: 'Файл', exact: true })).toBeFocused();
		await expect(save).toHaveCount(0);
		await page.mouse.click(x, y);
		await expect(page.getByRole('menu')).toHaveCount(0);
		await expect(category).toBeFocused();
		expect(await outside.getAttribute('data-clicked')).toBeNull();
		await outside.click();
		await expect(outside).toHaveAttribute('data-clicked', 'true');
	});

	for (const phase of ['window capture', 'document capture', 'document bubble'] as const) test(`consumed Control+Alt shortcuts preserve their destination focus in ${phase}`, async () => {
		await browser.page.goto('/src/ash/base/test/browser/fixtures/menu.html');
		await browser.page.evaluate(phase => {
			const destination = document.createElement('button');
			destination.id = 'shortcut-destination';
			destination.textContent = 'Shortcut destination';
			document.body.append(destination);
			const shortcut = (event: KeyboardEvent): void => {
				if (event.key !== 'PageDown' || !event.ctrlKey || !event.altKey) return;
				event.preventDefault();
				event.stopPropagation();
				destination.focus();
			};
			if (phase === 'window capture') window.addEventListener('keydown', shortcut, true);
			else document.addEventListener('keydown', shortcut, phase === 'document capture');
			window.ashMenuTest.mount('menubar');
		}, phase);
		await browser.page.locator('#outside').focus();
		await browser.page.keyboard.press('Control+Alt+PageDown');
		await expect(browser.page.locator('#shortcut-destination')).toBeFocused();
		await expect(browser.page.locator('[role="menubar"]')).not.toContainText('Save');
	});

	for (const order of [['Control', 'Alt'], ['Alt', 'Control']] as const) test(`a modifier-only ${order.join('+')} combination does not activate the menubar`, async () => {
		await open('menubar');
		await browser.page.locator('#outside').focus();
		for (const key of order) await browser.page.keyboard.down(key);
		for (const key of [...order].reverse()) await browser.page.keyboard.up(key);
		await expect(browser.page.locator('#outside')).toBeFocused();
	});

	test('Alt wheel consumed by the editor preserves focus on modifier release', async () => {
		await open('menubar');
		const outside = browser.page.locator('#outside');
		await outside.focus();
		await outside.hover();
		await outside.evaluate(element => element.addEventListener('wheel', event => {
			event.preventDefault();
			event.stopPropagation();
			element.setAttribute('data-alt-wheel', String((event as WheelEvent).altKey));
		}, { once: true, passive: false }));
		await browser.page.keyboard.down('Alt');
		await browser.page.mouse.wheel(0, 120);
		await expect(outside).toHaveAttribute('data-alt-wheel', 'true');
		await browser.page.keyboard.up('Alt');
		await expect(outside).toBeFocused();
		await browser.page.keyboard.press('Alt');
		await expect(browser.page.getByRole('menuitem', { name: 'File', exact: true })).toBeFocused();
	});

	test('bare Alt including repeated keydown toggles menu focus and returns to its origin', async () => {
		await open('menubar');
		await browser.page.locator('#outside').focus();
		await browser.page.keyboard.down('Alt');
		await browser.page.evaluate(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true, repeat: true, bubbles: true })));
		await browser.page.keyboard.up('Alt');
		await expect(browser.page.getByRole('menuitem', { name: 'File', exact: true })).toBeFocused();
		await browser.page.keyboard.press('Alt');
		await expect(browser.page.locator('#outside')).toBeFocused();
	});

	for (const composing of ['keydown', 'compositionstart'] as const) test(`composition ${composing} retires an Alt-only candidate`, async () => {
		await open('menubar');
		await browser.page.locator('#outside').focus();
		await browser.page.keyboard.down('Alt');
		await browser.page.evaluate(composing => {
			const target = document.activeElement!;
			target.dispatchEvent(composing === 'keydown'
				? new KeyboardEvent('keydown', { key: 'Process', altKey: true, isComposing: true, bubbles: true })
				: new CompositionEvent('compositionstart', { bubbles: true }));
		}, composing);
		await browser.page.keyboard.up('Alt');
		await expect(browser.page.locator('#outside')).toBeFocused();
	});

	test('Control+Alt letters do not trigger menu access keys while Alt letters still do', async () => {
		await open('menubar');
		await browser.page.locator('#outside').focus();
		await browser.page.keyboard.press('Control+Alt+f');
		await expect(browser.page.locator('#outside')).toBeFocused();
		await browser.page.keyboard.press('Alt+f');
		await expect(browser.page.getByRole('menuitem', { name: 'Save', exact: true })).toBeFocused();
	});

	test('isolates menubar text from the rounded popup clip only on Windows', async () => {
		await open('compact');
		await browser.page.evaluate(() => { document.body.dataset.os = 'windows'; });
		await browser.page.getByRole('menuitem', { name: 'Application Menu', exact: true }).click();
		await browser.page.getByRole('menuitem', { name: 'File', exact: true }).click();
		await expect(browser.page.getByRole('menuitem', { name: 'Save', exact: true })).toBeVisible();

		const menus = browser.page.getByRole('menu');
		await expect(menus).toHaveCount(2);
		await expect(menus.first()).not.toHaveCSS('transform', 'none');
		await expect(menus.last()).not.toHaveCSS('transform', 'none');

		await browser.page.evaluate(() => { document.body.dataset.os = 'linux'; });
		await expect(menus.first()).toHaveCSS('transform', 'none');
		await expect(menus.last()).toHaveCSS('transform', 'none');
	});

	test('refreshes compact and overflow categories and localizes the compact trigger', async () => {
		await open('compact');
		await browser.page.evaluate(() => window.ashMenuTest.locale('zh-cn'));
		await browser.page.evaluate(() => window.ashMenuTest.mount('compact'));
		const compact = browser.page.getByRole('menuitem', { name: '应用程序菜单', exact: true });
		await compact.click();
		await browser.page.getByRole('menuitem', { name: 'File', exact: true }).click();
		await expect(browser.page.getByRole('menuitem', { name: 'Save', exact: true })).toBeVisible();
		await browser.page.keyboard.press('Escape');
		await browser.page.evaluate(() => window.ashMenuTest.updateCompact());
		await browser.page.getByRole('menuitem', { name: 'File', exact: true }).click();
		await expect(browser.page.getByRole('menuitem', { name: 'Updated item', exact: true })).toBeVisible();
		await browser.page.keyboard.press('Escape');
		await browser.page.keyboard.press('Escape');
		await browser.page.evaluate(() => { window.ashMenuTest.locale('en'); window.ashMenuTest.mount('menubar'); window.ashMenuTest.resize(60); });
		await browser.page.getByRole('menuitem', { name: 'Application Menu', exact: true }).click();
		await expect(browser.page.getByRole('menuitem', { name: 'Файл', exact: true })).toBeVisible();
	});

	test('hides a toggled menubar after focus leaves and keeps a hidden menubar unfocusable', async () => {
		await open('menubar');
		await browser.page.evaluate(() => window.ashMenuTest.visibility('toggle'));
		assert.equal(await browser.page.evaluate(() => window.ashMenuTest.state().visible), false);
		await browser.page.evaluate(() => window.ashMenuTest.toggleBarFocus());
		await expect(browser.page.getByRole('menuitem', { name: 'File', exact: true })).toBeFocused();
		await browser.page.locator('#outside').focus();
		assert.equal(await browser.page.evaluate(() => window.ashMenuTest.state().visible), false);
		await browser.page.evaluate(() => { window.ashMenuTest.visibility('hidden'); window.ashMenuTest.toggleBarFocus(); });
		await expect(browser.page.locator('#outside')).toBeFocused();
	});
});
