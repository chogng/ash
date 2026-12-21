import { expect, type Locator, type Page } from '@playwright/test';

/** Workbench's standalone model list is already expanded. */
export async function expandChatModelList(picker: Locator): Promise<void> {
	await expect(picker).toBeVisible();
	const collapsed = picker.locator('.ash-chat-slider-model-button[aria-expanded="false"]');
	if (await collapsed.count()) await collapsed.press('Enter');
}

export async function chooseFixtureModel(page: Page, chat: Locator, modelId: string): Promise<void> {
	const button = chat.locator('.ash-chat-input-model-action');
	await button.press('ArrowDown');
	const picker = page.getByRole('dialog', { name: 'Choose a chat model', exact: true });
	await expandChatModelList(picker);
	const auto = picker.getByRole('switch', { name: 'Auto', exact: true });
	if (await auto.isVisible() && await auto.isChecked()) await auto.press('Space');
	const option = picker.getByRole('menuitemradio', { name: modelId, exact: true });
	await expect(option).toBeVisible();
	await option.press('Enter');
	await expect(button).toHaveText(modelId);
}
