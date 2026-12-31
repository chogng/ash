import { expect, type Page } from '@playwright/test';

export async function startArtifactChat(page: Page, name = 'Chat'): Promise<void> {
	const conversation = page.locator('[data-part="sessions"]');
	const chat = page.locator('.ash-sessions-titlebar-side-pane').getByRole('button', { name, exact: true });
	await expect(chat).toBeVisible();
	await expect(chat.getByText(name, { exact: true })).toBeVisible();
	await expect(conversation).toBeHidden();
	await chat.click();
	await expect(conversation).toBeVisible();
	await expect(chat).toBeHidden();
}

export async function openArtifactExport(page: Page) {
	const header = page.locator('.ash-artifact-editor-header:visible');
	const toggle = header.getByRole('button', { name: /^(Show|Hide) (Canvas )?Properties$/u });
	if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
	const section = page.getByRole('region', { name: 'Export', exact: true });
	await expect(section).toBeVisible();
	return section;
}

export async function exportArtifactFormat(page: Page, label: string) {
	const section = await openArtifactExport(page);
	await section.getByRole('combobox', { name: 'Export format' }).selectOption({ label });
	const button = section.getByRole('button', { name: 'Export', exact: true });
	await button.click();
	return button;
}
