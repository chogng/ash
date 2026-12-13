import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Symphony board layout', () => {
	const browser = useBrowserTests();

	test('shows selection independently of keyboard focus', async () => {
		const { page } = browser;
		await page.goto('/symphonyBoard.html');
		const card = page.getByRole('button', { name: /Review the delivery/, pressed: true });
		await expect(card).not.toBeFocused();
		await expect(card).toHaveCSS('outline-style', 'none');
		const selection = await card.evaluate(element => getComputedStyle(element).backgroundColor);
		await page.getByRole('heading').last().getByRole('button', { name: 'Create issue' }).press('Tab');
		await expect(card).toBeFocused();
		await expect(card).toHaveCSS('outline-style', 'solid');
		await expect(card).toHaveCSS('background-color', selection);
		const colors = await card.evaluate(element => {
			const style = getComputedStyle(element);
			return { border: style.borderColor, focus: style.outlineColor };
		});
		expect(colors.border).not.toBe(colors.focus);
	});

	test('keeps a single column compact and the hidden statuses at the far edge', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1200, height: 540 });
		for (const theme of ['dark', 'hc']) {
			await page.goto('/symphonyBoard.html?autoHide&theme=' + theme);
			const board = page.getByRole('region', { name: 'Issue board' });
			const cards = board.getByRole('list', { name: 'Backlog' });
			const last = board.getByRole('button', { name: 'Show Done (0)' });
			await expect(last).toBeInViewport({ ratio: 1 });
			const column = (await cards.boundingBox())!;
			const hidden = (await last.boundingBox())!;
			const bounds = (await board.boundingBox())!;
			expect(column.width).toBeGreaterThanOrEqual(300);
			expect(column.width).toBeLessThanOrEqual(340);
			expect(hidden.x + hidden.width).toBeCloseTo(bounds.x + bounds.width, 0);
			await page.screenshot({ path: browser.info.outputPath('symphony-board-' + theme + '.png') });
			const summary = board.getByText('Hidden columns', { exact: true });
			await summary.press('Enter');
			await expect(last).toBeHidden();
			await summary.press('Enter');
			await expect(last).toBeVisible();
		}
	});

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
