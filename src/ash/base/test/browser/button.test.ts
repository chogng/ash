import assert from 'node:assert/strict';
import { suite, test, setup } from 'mocha';
import { JSDOM } from 'jsdom';
import { Button, ButtonWithDropdown } from '../../browser/ui/button/button.js';
import type { IContextMenuDelegate } from '../../browser/contextmenu.js';
import { expect } from '@playwright/test';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { expectCenteredIcon } from '../../../../../test/unit/browser/iconAlignment.js';
import { setHoverDelegate, type IManagedHover } from '../../browser/ui/hover/hoverDelegate.js';
import { Lxicon } from '../../common/lxicons.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../common/utils.js';

suite('Button deferred content', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('busy prevents duplicate submission while retaining focus, label and independent availability', () => {
		const dom = new JSDOM('<!doctype html><body><form></form></body>');
		using cleanup = { [Symbol.dispose]: () => dom.window.close() };
		const form = dom.window.document.querySelector('form')!;
		let clicks = 0;
		let submits = 0;
		form.onsubmit = event => { event.preventDefault(); submits++; };
		using button = new Button(form, { label: 'Save', type: 'submit', busy: true, onClick: () => clicks++ });
		button.focus();
		button.element.click();
		assert.equal(button.element.getAttribute('aria-busy'), 'true');
		assert.equal(button.element.getAttribute('aria-disabled'), 'true');
		assert.equal(button.enabled, true);
		assert.equal(button.hasFocus(), true);
		assert.equal(button.label, 'Save');
		assert.deepEqual([clicks, submits], [0, 0]);
		button.enabled = false;
		button.busy = false;
		assert.equal(button.element.hasAttribute('aria-busy'), false);
		assert.equal(button.element.hasAttribute('aria-disabled'), false);
		assert.equal(button.element.disabled, true);
		button.enabled = true;
		button.focus();
		button.element.click();
		button.busy = true;
		button.element.click();
		assert.equal(button.hasFocus(), true);
		assert.deepEqual([clicks, submits], [1, 1]);
	});

	test('host content stays intact while labels and icons are created and released on demand', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		using cleanup = { [Symbol.dispose]: () => dom.window.close() };
		let clicks = 0;
		using button = new Button(dom.window.document.body, { label: '', iconOnly: true, ariaLabel: 'Choose color', onClick: () => clicks++ });
		assert.equal(button.element.childElementCount, 0);
		const swatch = dom.window.document.createElement('span');
		button.element.append(swatch);
		for (let visit = 0; visit < 3; visit++) {
			button.label = 'Color';
			assert.equal(button.label, 'Color');
			assert.equal(button.element.lastElementChild, swatch);
			button.icon = Lxicon.menu;
			button.label = '';
			assert.ok(button.element.querySelector('.ash-icon'));
			button.icon = undefined;
			assert.equal(button.element.childElementCount, 1);
			assert.equal(button.element.firstElementChild, swatch);
		}
		button.icon = Lxicon.menu;
		assert.ok(button.element.querySelector('.ash-icon'));
		button.icon = undefined;
		assert.equal(button.element.childElementCount, 1);
		assert.equal(button.element.getAttribute('aria-label'), 'Choose color');
		button.element.click();
		assert.equal(clicks, 1);
	});
});

test('Button suppresses repeated captions while preserving icon and clipped label titles', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	using cleanup = { [Symbol.dispose]: () => dom.window.close() };
	const options = { label: 'Save', title: 'Save', icon: Lxicon.menu, onClick: () => { } };
	using icon = new Button(dom.window.document.body, { ...options, iconOnly: true });
	assert.equal(icon.element.title, 'Save');
	using button = new Button(dom.window.document.body, options);
	assert.equal(button.element.title, '');
	const label = button.element.querySelector('.ash-button-label')!;
	Object.defineProperties(label, { clientWidth: { value: 20 }, scrollWidth: { value: 40 } });
	button.element.dispatchEvent(new dom.window.Event('pointerenter'));
	assert.equal(button.element.title, 'Save');
	button.setTitle('Save changes');
	assert.equal(button.element.title, 'Save changes');
});

test('Button only installs a Hover for an explicit title', () => {
	const dom = new JSDOM('<!doctype html><body></body>');
	const contents: unknown[] = [];
	const updates: unknown[] = [];
	using delegateRegistration = setHoverDelegate({
		setupDelayedHover() { throw new Error('Unexpected delayed hover registration'); },
		setupHover(options) {
			contents.push(options.content);
			return { ...managedHover(), update(content) { updates.push(content); } };
		},
	});
	using unlabeledHoverButton = new Button(dom.window.document.body, {
		label: 'Save',
	});
	using titledButton = new Button(dom.window.document.body, {
		label: 'Save',
		title: 'Save changes',
	});

	assert.deepEqual(contents, ['Save changes']);
	titledButton.setTitle('Save file');
	assert.deepEqual(updates, ['Save file']);
	titledButton.setTitle('Save file', 'save');
	assert.deepEqual(contents, ['Save changes', 'Save file']);
	assert.ok(titledButton.element.querySelector('.ash-button-content.ash-icon-label'));
	assert.ok(titledButton.element.querySelector('.ash-button-label.ash-icon-label-text'));
	assert.equal(unlabeledHoverButton.element.hasAttribute('title'), false);
	titledButton.toggleClassName('host-button', true);
	titledButton.hidden = true;
	assert.equal(titledButton.element.hidden, true);
	assert.equal(titledButton.element.classList.contains('hidden'), true);
	assert.equal(titledButton.element.classList.contains('host-button'), true);

	using labelCenteredButton = new Button(dom.window.document.body, {
		label: 'Commit',
		contentAlignment: 'labelCentered',
	});
	assert.equal(labelCenteredButton.element.classList.contains('label-centered'), true);
	labelCenteredButton.label = 'Commit changes';
	assert.equal(labelCenteredButton.label, 'Commit changes');

	using iconButton = new Button(dom.window.document.body, {
		label: 'Menu',
		icon: Lxicon.menu,
		iconOnly: true,
	});
	assert.equal(iconButton.element.classList.contains('icon-only'), true);
	assert.equal(iconButton.element.getAttribute('aria-label'), 'Menu');
	iconButton.label = 'Application menu';
	assert.equal(iconButton.element.getAttribute('aria-label'), 'Application menu');
	assert.ok(iconButton.element.querySelector('.ash-icon'));

	using submitButton = new Button(dom.window.document.body, {
		label: 'Submit',
		presentation: 'primary',
		size: 'small',
		type: 'submit',
	});
	assert.equal(submitButton.element.type, 'submit');
	assert.equal(submitButton.element.classList.contains('ash-button-primary'), true);
	assert.equal(submitButton.element.classList.contains('ash-button-small'), true);
	assert.equal(unlabeledHoverButton.element.classList.contains('ash-button-quiet'), true);

	dom.window.close();
});

function managedHover(): IManagedHover {
	return {
		visible: false,
		show() { },
		hide() { },
		update() { },
		dispose() { },
		[Symbol.dispose]() { },
	};
}

suite('ButtonWithDropdown', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the optional primary menu entry invokes the same primary action', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		using cleanup = { [Symbol.dispose]: () => dom.window.close() };
		let runs = 0;
		let menu: IContextMenuDelegate | undefined;
		using button = new ButtonWithDropdown(dom.window.document.body, {
			label: 'Run', checked: true, onClick: () => runs++,
			actions: [{ id: 'other', label: 'Other', tooltip: '', enabled: true, run: () => { } }],
			contextMenuProvider: { showContextMenu: delegate => { menu = delegate; } },
		});
		button.dropdownButton.element.click();
		assert.equal(runs, 0);
		assert.equal(button.dropdownButton.element.hasAttribute('aria-pressed'), false);
		menu!.getActions()[0]!.run();
		assert.equal(runs, 1);
		button.busy = true;
		assert.equal(menu!.cancellationToken!.isCancellationRequested, true);
		button.primaryButton.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		button.dropdownButton.element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		button.dropdownButton.element.click();
		button.primaryButton.element.click();
		assert.equal(button.dropdownButton.element.getAttribute('aria-expanded'), 'false');
		assert.equal(runs, 1);
		button.busy = false;
		button.dropdownButton.element.click();
		assert.equal(button.dropdownButton.element.getAttribute('aria-expanded'), 'true');
	});

	test('owns dynamic menus, cancellation, enabled state and stale hide callbacks', () => {
		const dom = new JSDOM('<!doctype html><body></body>');
		using cleanup = { [Symbol.dispose]: () => dom.window.close() };
		let primaryRuns = 0;
		let menuRuns = 0;
		let suffix = 'first';
		let menu: IContextMenuDelegate | undefined;
		using button = new ButtonWithDropdown(dom.window.document.body, {
			label: 'Commit', type: 'submit', presentation: 'primary',
			onClick: () => primaryRuns++,
			actions: { getActions: () => [{ id: suffix, label: suffix, tooltip: '', enabled: true, run: () => menuRuns++ }] },
			addPrimaryActionToDropdown: false,
			contextMenuProvider: { showContextMenu: delegate => { menu = delegate; } },
		});
		assert.equal(button.primaryButton.element.type, 'submit');
		assert.equal(button.dropdownButton.element.type, 'button');
		button.dropdownButton.element.click();
		assert.equal(primaryRuns, 0);
		assert.equal(menu!.getAnchor(), button.dropdownButton.element);
		assert.deepEqual(menu!.getActions().map(action => action.id), ['first']);
		menu!.getActions()[0]!.run();
		assert.equal(menuRuns, 1);
		const first = menu!;
		button.enabled = false;
		assert.equal(first.cancellationToken!.isCancellationRequested, true);
		assert.equal(button.primaryButton.enabled, false);
		assert.equal(button.dropdownButton.enabled, false);
		assert.equal(button.dropdownButton.element.getAttribute('aria-expanded'), 'false');
		button.enabled = true;
		suffix = 'second';
		button.dropdownButton.element.click();
		first.onHide?.(true);
		assert.equal(button.dropdownButton.element.getAttribute('aria-expanded'), 'true');
		assert.deepEqual(menu!.getActions().map(action => action.id), ['second']);
		const second = menu!;
		button.dispose();
		assert.equal(second.cancellationToken!.isCancellationRequested, true);
		assert.equal(dom.window.document.querySelector('button'), null);
	});
});

suite('Split button rendering', () => {
	const browser = useBrowserTests();
	setup(async () => {
		await browser.page.goto('/button.html');
		await expect(browser.page.locator('body')).toHaveAttribute('data-ready', 'true');
	});

	test('only the dropdown half of a split button remains interactive while its menu is open', async () => {
		const { page } = browser;
		const primary = page.getByRole('button', { name: 'Save and Apply', exact: true });
		const dropdown = page.locator('#buttons').getByRole('button', { name: 'More Actions...', exact: true });
		const menu = page.getByRole('menu');
		await primary.hover();
		expect(await primary.evaluate(button => button.matches(':hover'))).toBe(true);
		const { x, y, width, height } = (await primary.boundingBox())!;
		await dropdown.click();
		await expect(menu).toBeFocused();
		expect(await dropdown.evaluate(button => button.matches(':hover'))).toBe(true);
		await page.mouse.move(x + width / 2, y + height / 2);
		expect(await primary.evaluate(button => button.matches(':hover'))).toBe(false);
		await dropdown.click();
		await expect(menu).toHaveCount(0);
		await expect(page.locator('output')).toBeEmpty();
	});

	test('closing a dropdown returns focus and releases its shield before the popover finishes animating', async () => {
		const { page } = browser;
		await page.evaluate(() => document.body.classList.add('ash-enable-motion'));
		const dropdown = page.locator('#buttons').getByRole('button', { name: 'More Actions...', exact: true });
		await dropdown.click();
		await expect(page.getByRole('menu')).toBeFocused();
		const state = await dropdown.evaluate((trigger: HTMLElement) => {
			const view = document.querySelector<HTMLElement>('.ash-context-view:popover-open')!;
			trigger.click();
			return {
				expanded: trigger.getAttribute('aria-expanded'), focused: trigger === document.activeElement,
				shield: !!document.querySelector('.ash-context-view-pointer-shield'), open: view.matches(':popover-open'),
				menu: !!view.querySelector('[role="menu"]'), inert: view.inert, animation: getComputedStyle(view).animationName,
			};
		});
		expect(state).toEqual({
			expanded: 'false', focused: true, shield: false, open: true, menu: true, inert: true, animation: 'ash-context-view-menu-close',
		});
		await expect(page.locator('.ash-context-view:popover-open')).toHaveCount(0);
		await expect(page.locator('[role="menu"]')).toHaveCount(0);
		await expect(dropdown).toBeFocused();
	});

	test('hiding the dropdown button dismisses its menu and releases the shield', async () => {
		const { page } = browser;
		const dropdown = page.locator('#buttons').getByRole('button', { name: 'More Actions...', exact: true });
		await dropdown.click();
		await expect(page.getByRole('menu')).toBeFocused();
		const shield = page.locator('.ash-context-view-pointer-shield:popover-open');
		await expect(shield).toHaveCount(1);
		await dropdown.evaluate(button => { button.style.display = 'none'; });
		await expect(shield).toHaveCount(0);
		await expect(page.getByRole('menu')).toHaveCount(0);
	});

	for (const part of ['pointer shield', 'menu']) {
		test(`cancelling the ${part} popover leaves the dropdown ready to open again`, async () => {
			const { page } = browser;
			const dropdown = page.locator('#buttons').getByRole('button', { name: 'More Actions...', exact: true });
			await page.evaluate(part => {
				const cancel = (event: Event) => {
					if (!(event.target instanceof HTMLElement) || !event.target.classList.contains(
						part === 'menu' ? 'ash-context-view-menu' : 'ash-context-view-pointer-shield',
					)) return;
					event.preventDefault();
					document.removeEventListener('beforetoggle', cancel, true);
				};
				document.addEventListener('beforetoggle', cancel, true);
			}, part);
			await dropdown.click();
			await expect(dropdown).toHaveAttribute('aria-expanded', 'false');
			await expect(page.locator(':popover-open')).toHaveCount(0);
			await dropdown.click();
			await expect(page.getByRole('menu')).toBeFocused();
			await expect(page.locator('.ash-context-view-pointer-shield:popover-open')).toHaveCount(1);
		});
	}

	suite('Fractional-density toolbar', () => {
		browser.use({ deviceScaleFactor: 1.25 });

		for (const zoom of [0.8, 1, 1.25]) {
			test(`the menu and its trigger cutout stay aligned at ${zoom} CSS zoom`, async () => {
				const { page } = browser;
				await page.evaluate(zoom => {
					document.body.style.zoom = String(zoom);
					document.querySelector<HTMLElement>('#buttons')!.style.transform = 'translate(0.35px, 0.25px)';
				}, zoom);
				const dropdown = page.locator('#buttons').getByRole('button', { name: 'More Actions...', exact: true });
				await dropdown.click();
				await expect(page.getByRole('menu')).toBeFocused();
				const anchor = (await dropdown.boundingBox())!;
				const popup = (await page.locator('.ash-context-view-menu:popover-open').boundingBox())!;
				expect(popup.x * 1.25).toBeCloseTo(Math.round(anchor.x * 1.25), 1);
				expect(popup.y * 1.25).toBeCloseTo(Math.round((anchor.y + anchor.height) * 1.25), 1);
				expect(await dropdown.evaluate(button => button.matches(':hover'))).toBe(true);
				await dropdown.click();
				await expect(page.getByRole('menu')).toHaveCount(0);
			});
		}

		test('the IDE paints the toolbar glyph at its native size as the button changes', async () => {
			const toolbar = browser.page.locator('#labelled-toolbar');
			const button = toolbar.getByRole('button', { name: 'Close', exact: true });
			for (const size of [22, 24, 28, 32]) {
				await toolbar.evaluate((element, size) => element.style.setProperty('--ash-toolbar-actionSize', size + 'px'), size);
				await expect(button).toHaveCSS('width', size + 'px');
				const icon = button.locator('.ash-icon');
				await expect(icon).toHaveCSS('font-size', '16px');
				const paint = await icon.evaluate(element => {
					const { fontSize, transform, filter } = getComputedStyle(element, '::before');
					return { fontSize, transform, filter };
				});
				expect(paint).toEqual({ fontSize: '16px', transform: 'none', filter: 'none' });
				const slot = (await button.boundingBox())!;
				const glyph = (await icon.boundingBox())!;
				expect(glyph.x + glyph.width / 2).toBeCloseTo(slot.x + slot.width / 2, 2);
				expect(glyph.y + glyph.height / 2).toBeCloseTo(slot.y + slot.height / 2, 2);
				// At 125% four consecutive CSS origins cover every quarter-pixel phase.
				for (const offset of [0, 1, 2, 3]) await expectCenteredIcon(button, offset, 'pixel-snapped');
			}
		});

		test('an existing toolbar glyph tracks the physical pixel size when the display changes', async () => {
			const icon = browser.page.locator('#labelled-toolbar').getByRole('button', { name: 'Close', exact: true }).locator('.ash-icon');
			const pixelSize = () => icon.evaluate(element => parseFloat(getComputedStyle(element).getPropertyValue('--ash-icon-pixel-size')));
			expect(await pixelSize()).toBeCloseTo(1 / 1.25);
			const session = await browser.context.newCDPSession(browser.page);
			try {
				await session.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 540, deviceScaleFactor: 1.75, mobile: false });
				await expect.poll(pixelSize).toBeCloseTo(1 / 1.75);
				await expect(icon).toHaveCSS('font-size', '16px');
			} finally { await session.detach(); }
		});
	});

	test('uses the compact radius only for square 24px actions in an opted-in host', async () => {
		const toolbar = browser.page.locator('#labelled-toolbar');
		const icon = toolbar.getByRole('button', { name: 'Close', exact: true });
		const label = toolbar.getByRole('button', { name: 'Show Chat', exact: true });
		await expect(icon).toHaveCSS('width', '22px');
		await expect(icon).toHaveCSS('border-radius', '4px');
		await toolbar.evaluate(element => element.style.setProperty('--ash-toolbar-actionSize', '24px'));
		await expect(icon).toHaveCSS('width', '24px');
		await expect(icon).toHaveCSS('border-radius', '4px');

		await toolbar.evaluate(element => {
			element.style.setProperty('--ash-button-border-radius', '8px');
			element.style.setProperty('--ash-button-compact-icon-border-radius', '6px');
		});
		await expect(icon).toHaveCSS('border-radius', '6px');
		await expect(label).toHaveCSS('border-radius', '8px');
		await toolbar.evaluate(element => element.style.setProperty('--ash-toolbar-actionSize', '28px'));
		await expect(icon).toHaveCSS('width', '28px');
		await expect(icon).toHaveCSS('border-radius', '8px');
	});

	for (const theme of ['light', 'dark', 'hcDark', 'hcLight']) {
		test(`keeps joined geometry, keyboard focus and menu semantics in ${theme}`, async () => {
			const { page } = browser;
			await page.evaluate(theme => window.ashButtonIntegration.theme(theme), theme);
			const primary = page.getByRole('button', { name: 'Save and Apply', exact: true });
			const dropdown = page.locator('#buttons').getByRole('button', { name: 'More Actions...', exact: true });
			const geometry = await page.locator('#buttons .ash-button-dropdown').evaluate(root => {
				const [main, arrow] = [...root.querySelectorAll('button')];
				const left = main!.getBoundingClientRect();
				const right = arrow!.getBoundingClientRect();
				const mainStyle = getComputedStyle(main!);
				const arrowStyle = getComputedStyle(arrow!);
				const separator = getComputedStyle(arrow!, '::before');
				const icon = arrow!.querySelector('.ash-icon')!.getBoundingClientRect();
				return {
					height: left.height, arrowHeight: right.height, gap: right.left - left.right,
					iconOffset: icon.left + icon.width / 2 - right.left - right.width / 2,
					innerRadius: mainStyle.borderTopRightRadius, arrowRadius: arrowStyle.borderTopLeftRadius,
					border: arrowStyle.borderLeftWidth, borderColor: arrowStyle.borderLeftColor, background: mainStyle.backgroundColor,
					separator: { top: parseFloat(separator.top), bottom: parseFloat(separator.bottom), width: separator.width, color: separator.backgroundColor, pointerEvents: separator.pointerEvents },
				};
			});
			assert.equal(geometry.height, geometry.arrowHeight);
			assert.equal(geometry.gap, 0);
			assert.ok(Math.abs(geometry.iconOffset) < 0.5, 'Dropdown icon stays centered when the primary label uses independent centering');
			assert.equal(geometry.innerRadius, '0px');
			assert.equal(geometry.arrowRadius, '0px');
			assert.equal(geometry.border, '1px');
			assert.equal(geometry.borderColor, 'rgba(0, 0, 0, 0)');
			assert.ok(geometry.separator.top > 0);
			assert.equal(geometry.separator.top, geometry.separator.bottom);
			assert.equal(geometry.separator.width, '1px');
			assert.notEqual(geometry.separator.color, geometry.background);
			assert.equal(geometry.separator.pointerEvents, 'none');
			await primary.focus();
			await primary.press('Enter');
			await expect(page.locator('output')).toHaveText('primary');
			await primary.press('ArrowRight');
			await expect(dropdown).toBeFocused();
			await dropdown.press('ArrowDown');
			await expect(dropdown).toHaveAttribute('aria-expanded', 'true');
			const save = page.getByRole('menuitem', { name: 'Save as…', exact: true });
			await expect(save).toBeFocused();
			await save.press('Escape');
			await expect(dropdown).toBeFocused();
			await expect(dropdown).toHaveAttribute('aria-expanded', 'false');
			await dropdown.press('ArrowLeft');
			await expect(primary).toBeFocused();
			await dropdown.click();
			const menu = page.getByRole('menu');
			await expect(menu).toBeFocused();
			await expect(menu.locator('.focused')).toHaveCount(0);
			await save.click();
			await expect(page.locator('output')).toHaveText('saveAs');
			await dropdown.click();
			await page.evaluate(() => window.ashButtonIntegration.disable());
			await expect(page.getByRole('menu')).toHaveCount(0);
			await expect(primary).toBeDisabled();
			await expect(dropdown).toBeDisabled();
		});

		test(`filled split triggers follow button height without enlarging icon tools in ${theme}`, async () => {
			const { page } = browser;
			await page.evaluate(theme => window.ashButtonIntegration.theme(theme), theme);
			const dimensions = async () => page.evaluate(() => {
				const measure = (selector: string) => {
					const root = document.querySelector(selector)!;
					const [primary, dropdown] = [...root.querySelectorAll('button')];
					const main = primary!.getBoundingClientRect();
					const arrow = dropdown!.getBoundingClientRect();
					return { height: main.height, width: arrow.width, arrowHeight: arrow.height };
				};
				const pin = document.querySelector<HTMLButtonElement>('#quiet-toolbar button[aria-label="Pin"]')!.getBoundingClientRect();
				return { standard: measure('#buttons'), small: measure('#small-buttons'), filled: measure('#primary-toolbar'), quiet: measure('#quiet-toolbar'), pin: { width: pin.width, height: pin.height } };
			});
			await expect.poll(async () => {
				const sizes = await dimensions();
				return [sizes.standard, sizes.small, sizes.filled].every(size => Math.abs(size.width - size.height) < 0.5 && size.height === size.arrowHeight);
			}).toBe(true);
			const initial = await dimensions();
			assert.ok(initial.standard.height >= 28);
			assert.ok(initial.small.height >= 24);
			assert.ok(initial.filled.height >= 28);
			assert.deepEqual(initial.pin, { width: 22, height: 22 });
			assert.deepEqual(initial.quiet, { height: 22, width: 16, arrowHeight: 22 });
			const filledDropdown = page.getByRole('button', { name: 'Theme actions', exact: true });
			await filledDropdown.focus();
			await filledDropdown.press('ArrowDown');
			await expect(page.getByRole('menuitem', { name: 'Save theme', exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(filledDropdown).toBeFocused();
			await page.evaluate(() => {
				document.body.style.fontSize = '20px';
				document.body.style.lineHeight = '1.5';
			});
			await expect.poll(async () => {
				const sizes = await dimensions();
				return [sizes.standard, sizes.filled].map((size, index) => ({
					...size, grew: size.height > [initial.standard, initial.filled][index]!.height,
					square: Math.abs(size.width - size.height) < 0.5 && size.height === size.arrowHeight,
				}));
			}).toEqual([expect.objectContaining({ grew: true, square: true }), expect.objectContaining({ grew: true, square: true })]);
			await page.evaluate(() => window.ashButtonIntegration.refreshToolbarDropdown());
			await expect.poll(async () => {
				const { filled } = await dimensions();
				return Math.abs(filled.width - filled.height) < 0.5;
			}).toBe(true);
		});
	}

	test('localizes the shared dropdown label', async () => {
		await browser.page.goto('/button.html?locale=zh-CN');
		await expect(browser.page.locator('#buttons').getByRole('button', { name: '更多操作…', exact: true })).toBeVisible();
	});
});
