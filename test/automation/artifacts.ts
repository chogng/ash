import { expect, type Page } from '@playwright/test';

export async function startArtifactChat(page: Page, name = 'Show chat'): Promise<void> {
	const conversation = page.locator('[data-part="sessions"]');
	const chat = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name, exact: true });
	await expect(chat).toBeVisible();
	await expect(conversation).toBeHidden();
	await chat.click();
	await expect(conversation).toBeVisible();
	await expect(chat).toBeHidden();
}

export async function openArtifactExportMenu(page: Page): Promise<void> {
	await page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Artifact menu', exact: true }).press('Enter');
	await page.getByRole('menuitem', { name: 'Export', exact: true }).press('ArrowRight');
}
