import { expect } from '../../../automation/test.js';

export async function resizeChat(page: import('@playwright/test').Page, width: number, expectedWidth = width): Promise<import('@playwright/test').Locator> {
	const body = page.locator('.ash-chat-body');
	const current = (await body.boundingBox())!;
	const chatPart = (await page.locator('[data-part="chat"]').boundingBox())!;
	const sashes = page.locator('.ash-sash');
	const index = await sashes.evaluateAll((elements, edge) => elements.findIndex(element => {
		const bounds = element.getBoundingClientRect();
		return bounds.height > 100 && Math.abs(bounds.x + bounds.width / 2 - edge) < 8;
	}), chatPart.x);
	expect(index).toBeGreaterThanOrEqual(0);
	const sash = (await sashes.nth(index).boundingBox())!;
	const x = sash.x + sash.width / 2;
	const y = sash.y + sash.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + current.width - width, y, { steps: 5 });
	await page.mouse.up();
	if (width === 0) await expect(page.locator('[data-part="chat"]')).toBeHidden();
	else await expect.poll(async () => (await body.boundingBox())!.width).toBeCloseTo(expectedWidth, 0);
	return sashes.nth(index);
}
