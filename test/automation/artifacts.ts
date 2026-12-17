import type { Page } from '@playwright/test';

export async function openArtifactExportMenu(page: Page): Promise<void> {
	await page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Artifact menu', exact: true }).press('Enter');
	await page.getByRole('menuitem', { name: 'Export', exact: true }).press('ArrowRight');
}
