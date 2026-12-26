import { expect, type Locator } from '@playwright/test';

export async function openCodePermissionMenu(composer: Locator): Promise<Locator> {
	const page = composer.page();
	await composer.getByRole('button', { name: 'Add context', exact: true }).press('Enter');
	await page.getByRole('menuitem', { name: 'Permission mode', exact: true }).press('ArrowRight');
	const menu = page.getByRole('menu', { name: 'Permission mode', exact: true });
	await expect(menu).toBeVisible();
	await expect(menu.getByRole('menuitemradio', { checked: true })).toBeFocused();
	return menu;
}

export async function expectCodePermission(composer: Locator, label: string): Promise<void> {
	const menu = await openCodePermissionMenu(composer);
	await expect(menu.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName(label);
	await composer.page().keyboard.press('Escape');
	await composer.page().keyboard.press('Escape');
}
