import { expect, type Locator } from '@playwright/test';

export async function expectActivityGlyph(icon: Locator, size: number, labeled = false): Promise<void> {
	await expect(icon).toHaveCSS('width', `${size}px`);
	await expect(icon).toHaveCSS('height', `${size}px`);
	await expect(icon).toHaveCSS('font-size', `${size}px`);
	await expect(icon).toHaveCSS('font-weight', '400');
	expect(await icon.evaluate(element => getComputedStyle(element, '::before').fontVariationSettings)).toBe(`"opsz" ${size}`);
	const offset = await icon.evaluate((element, labeled) => {
		const icon = element.getBoundingClientRect();
		const button = element.closest('button')!.getBoundingClientRect();
		return {
			x: Math.abs(icon.x + icon.width / 2 - button.x - (labeled ? 16 : button.width / 2)),
			y: Math.abs(icon.y + icon.height / 2 - button.y - button.height / 2),
		};
	}, labeled);
	expect(offset.x).toBeLessThanOrEqual(1);
	expect(offset.y).toBeLessThanOrEqual(1);
}

export async function expectActivityIconSize(navigation: Locator, size: number, count: number): Promise<void> {
	await expect(navigation).not.toHaveClass(/compact/);
	await expect(navigation).toHaveCSS('display', 'flex');
	await expect(navigation).toHaveCSS('justify-content', 'space-between');
	const icons = navigation.locator('.ash-sessions-activity-item > .ash-button-content > .ash-icon-label-icon > .ash-icon');
	await expect(navigation).toHaveCSS('flex-direction', 'column');
	const bounds = (await navigation.boundingBox())!;
	let previousBottom = bounds.y;
	for (const item of await navigation.locator('.ash-sessions-navigation > .ash-action-view-item > .ash-sessions-activity-item').all()) {
		const label = item.locator('.ash-button-label');
		await expect(label).toBeVisible();
		const row = (await item.boundingBox())!;
		expect(row.x - bounds.x).toBeCloseTo(8);
		expect(row.width).toBeCloseTo(bounds.width - 16);
		expect(row.height).toBe(32);
		expect(row.y - previousBottom).toBeGreaterThanOrEqual(2);
		const border = await item.evaluate(element => element.clientLeft);
		expect((await label.boundingBox())!.x - row.x - border).toBeCloseTo(34);
		previousBottom = row.y + row.height;
	}
	await expect(icons).toHaveCount(count);
	const accounts = navigation.page().getByRole('button', { name: 'Accounts', exact: true });
	await expect(accounts).toHaveCount(1);
	const titlebarAccounts = navigation.page().locator('[data-part="titlebar"]').getByRole('button', { name: 'Accounts', exact: true });
	await expect(titlebarAccounts).toHaveCount(0);
	const footer = navigation.page().locator('[data-part="sidebar"] .ash-sessions-sidebar-footer');
	const footerAccounts = footer.getByRole('button', { name: 'Accounts', exact: true });
	await expect(footerAccounts).toBeVisible();
	await expect(footerAccounts).toHaveAttribute('aria-haspopup', 'menu');
	for (const icon of await icons.all()) {
		await expectActivityGlyph(icon, size, true);
	}
}

export async function expectMenuSurface(surface: Locator): Promise<void> {
	await expect(surface).toHaveCSS('border-radius', '12px');
	const theme = await surface.page().locator('html').getAttribute('data-color-scheme');
	await expect(surface).toHaveCSS('border-width', theme === 'light' ? '0px' : '1px');
	if (theme === 'hcDark' || theme === 'hcLight') {
		await expect(surface).toHaveCSS('box-shadow', 'none');
		await expect(surface).toHaveCSS('border-style', 'solid');
	} else if (theme === 'dark') {
		await expect(surface).toHaveCSS('box-shadow', /inset, .*0px 2px 8px -2px, .*0px 16px 40px -10px/);
	} else {
		await expect(surface).toHaveCSS('box-shadow', /0px 8px 24px .*0px 2px 6px/);
		if (theme === 'light') await expect(surface).toHaveCSS('box-shadow', /0px 0px 0px 1px/);
	}
}

export async function expectAccountMenuAlignment(menu: Locator, accounts: Locator): Promise<void> {
	await expect(menu).toBeVisible();
	const bounds = (await menu.locator('..').boundingBox())!;
	const button = (await accounts.boundingBox())!;
	const toolbar = (await menu.page().locator('.ash-sessions-sidebar-footer').getByRole('toolbar').boundingBox())!;
	expect(bounds.x).toBeCloseTo(button.x);
	expect(bounds.x + bounds.width).toBeCloseTo(toolbar.x + toolbar.width);
	expect(button.y - bounds.y - bounds.height).toBeCloseTo(6, 0);
}
