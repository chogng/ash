import { expect, type Locator } from '@playwright/test';

/** Workbench's standalone model list is already expanded. */
export async function expandChatModelList(picker: Locator): Promise<void> {
	await expect(picker).toBeVisible();
	const collapsed = picker.locator('.ash-chat-slider-model-button[aria-expanded="false"]');
	if (await collapsed.count()) await collapsed.press('Enter');
}
