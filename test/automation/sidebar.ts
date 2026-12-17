import type { Locator, Page } from '@playwright/test';

export async function customizeSidebar(page: Page): Promise<Locator> {
	await page.getByRole('button', { name: /^(Accounts|账户)$/ }).click({ button: 'right' });
	await page.getByRole('menuitem', { name: /^(Customize Sidebar|自定义侧边栏)…$/ }).click();
	return page.getByRole('dialog', { name: /^(Customize Sidebar|自定义侧边栏)$/ });
}

export async function openSidebarItem(page: Page, name: string): Promise<void> {
	const dialog = await customizeSidebar(page);
	await dialog.getByRole('button', { name, exact: true }).click();
}
