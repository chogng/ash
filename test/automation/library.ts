import { expect, type Locator } from '@playwright/test';

/** Cards keep the action over the cover. Rows place it immediately after the title. */
export async function expectLibraryItem(open: Locator, more: Locator, layout: 'grid' | 'list'): Promise<void> {
	if (layout === 'grid') {
		const illustration = open.locator(':scope > .ash-library-illustration');
		await expect(illustration).toHaveCSS('aspect-ratio', '16 / 9');
		const cover = (await illustration.boundingBox())!;
		const action = (await more.boundingBox())!;
		expect(action).toMatchObject({ width: 28, height: 28 });
		expect(action.y - cover.y).toBeCloseTo(16);
		expect(cover.x + cover.width - action.x - action.width).toBeCloseTo(16);
		const title = (await open.locator(':scope > .ash-button-content').boundingBox())!;
		expect(title.y).toBeGreaterThan(cover.y + cover.height);
		return;
	}
	await expect(open).toHaveCSS('height', '56px');
	const title = (await open.locator(':scope > .ash-button-content .ash-button-label').boundingBox())!;
	const action = (await more.boundingBox())!;
	const detail = (await open.locator(':scope > .ash-library-card-detail').boundingBox())!;
	expect(action).toMatchObject({ width: 24, height: 24 });
	expect(action.x - title.x - title.width).toBeCloseTo(4);
	expect(action.y + action.height / 2).toBeCloseTo(title.y + title.height / 2, 0);
	expect(detail.x).toBeCloseTo(title.x, 0);
	expect(detail.y).toBeGreaterThanOrEqual(action.y + action.height);
}

export async function expectLibraryFolderCover(folder: Locator, filled: number): Promise<void> {
	const cover = folder.locator('.ash-library-folder-cover');
	const slots = cover.locator('.ash-library-folder-slot');
	await expect(cover).toBeVisible();
	await expect(slots).toHaveCount(4);
	await expect(cover.locator('.ash-library-folder-slot:empty')).toHaveCount(4 - filled);
	await expect(cover).toHaveCSS('padding', '12px');
	await expect(cover).toHaveCSS('gap', '8px');
	const [first, second, third, fourth] = await slots.evaluateAll(nodes => nodes.map(node => {
		const { x, y } = node.getBoundingClientRect();
		return { x, y };
	}));
	expect(second.x).toBeGreaterThan(first.x);
	expect(second.y).toBe(first.y);
	expect(third.x).toBe(first.x);
	expect(third.y).toBeGreaterThan(first.y);
	expect(fourth.x).toBe(second.x);
	expect(fourth.y).toBe(third.y);
}
