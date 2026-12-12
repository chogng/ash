import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Symphony board layout', () => {
	const browser = useBrowserTests();

	test('keeps columns readable and scrolls only the board when space runs out', async () => {
		const { page } = browser;
		await page.goto('/symphonyBoard.html');
		const board = page.getByRole('region', { name: 'Issue board' });
		const columns = board.getByRole('list');
		await expect(board.getByRole('button', { name: /Review the delivery/ })).toBeVisible();
		for (const width of [300, 920]) {
			await page.setViewportSize({ width, height: 500 });
			const widths = await columns.evaluateAll(lists => lists.map(list => list.getBoundingClientRect().width));
			expect(widths.length).toBeGreaterThan(1);
			expect(Math.min(...widths)).toBeGreaterThanOrEqual(300);
			expect(await page.getByRole('main').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		}
		await expect(columns.last()).not.toBeInViewport();
		await page.screenshot({ path: browser.info.outputPath('symphony-board.png') });
		await board.hover();
		await page.mouse.wheel(3000, 0);
		await expect(columns.last()).toBeInViewport({ ratio: 1 });

		await page.setViewportSize({ width: 2600, height: 500 });
		await expect(columns.first()).toBeInViewport({ ratio: 1 });
		await expect(columns.last()).toBeInViewport({ ratio: 1 });
		expect(await columns.first().evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(300);
	});
});
