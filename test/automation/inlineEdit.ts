import { expect, type Locator } from '@playwright/test';

/** In standard themes neither the text nor its wrapper should draw a field. */
export async function expectInlineInput(input: Locator): Promise<void> {
	const field = input.locator('..');
	await expect(field).toHaveClass(/\bash-input-box-inline\b/u);
	for (const part of [input, field]) {
		await expect(part).toHaveCSS('border-width', '0px');
		await expect(part).toHaveCSS('outline-style', 'none');
		await expect(part).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(part).toHaveCSS('box-shadow', 'none');
	}
}
