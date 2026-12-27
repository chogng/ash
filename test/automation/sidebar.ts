import type { Locator, Page } from '@playwright/test';

export async function customizeSidebar(page: Page): Promise<Locator> {
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: /^(More|更多)$/ }).click();
	return page.getByRole('dialog', { name: /^(Customize Sidebar|自定义侧边栏)$/ });
}

export async function openSidebarItem(page: Page, name: string): Promise<void> {
	const dialog = await customizeSidebar(page);
	await dialog.getByRole('button', { name, exact: true }).click();
}

export async function openRecentChat(page: Page, sessionId: string): Promise<void> {
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await page.locator(`[data-item="ash:${sessionId}"] .ash-sessions-list-item`).click();
}
