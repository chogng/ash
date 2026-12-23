import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { URI } from '../../../../../base/common/uri.js';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';

suite('Symphony board layout', () => {
	const browser = useBrowserTests();

	test('keeps the issue header and footer in view when changing status and priority', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1402, height: 890 });
		await page.goto('/symphonyBoard.html?edit=new&unbound');
		const dialog = page.getByRole('dialog', { name: 'New issue' });
		const bounds = await dialog.boundingBox();
		const check = async () => {
			expect(await dialog.boundingBox()).toEqual(bounds);
			expect(await dialog.evaluate(el => [el.scrollLeft, el.scrollTop, el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0, 0, 0]);
		};
		for (const [name, value] of [['Status', 'To do'], ['Priority', 'P0']]) {
			const trigger = dialog.getByRole('combobox', { name });
			const position = await trigger.boundingBox();
			await trigger.click();
			await check();
			expect(await trigger.boundingBox()).toEqual(position);
			await page.getByRole('option', { name: value }).click();
			await check();
		}
	});

	test('projects without a folder open New issue and keep the draft if folder selection is canceled', async () => {
		const { page } = browser;
		await page.goto('/symphonyBoard.html?edit=new&unbound');
		const dialog = page.getByRole('dialog', { name: 'New issue' });
		const title = dialog.getByRole('textbox', { name: 'Issue title' });
		await title.fill('Draft');
		const submit = dialog.getByRole('button', { name: 'Add to backlog' });
		await submit.click();
		await expect(title).toHaveValue('Draft');
		await expect(page.locator('output')).toBeEmpty();
		await submit.click();
		await expect(page.locator('output')).toHaveAttribute('data-directory', URI.file('/chosen').fsPath);
		await expect(dialog).toBeHidden();
	});

	test('creates issues with the selected initial status, priority and labels', async () => {
		const { page } = browser;
		for (const github of [false, true]) {
			await page.goto('/symphonyBoard.html?edit=new' + (github ? '&github' : ''));
			const dialog = page.getByRole('dialog', { name: 'New issue' });
			await expect(dialog.getByText('Execution folder')).toHaveCount(0);
			await expect(dialog.getByText('Workflow')).toHaveCount(0);
			await dialog.getByRole('textbox', { name: 'Issue title' }).fill('Release');
			await dialog.getByRole('combobox', { name: 'Priority' }).click();
			await page.getByRole('option', { name: 'P0' }).click();
			if (!github) {
				await dialog.getByRole('combobox', { name: 'Status' }).click();
				await page.getByRole('option', { name: 'To do' }).click();
			}
			await dialog.getByRole('button', { name: 'Select labels' }).click();
			const label = github ? 'Label 119' : 'release, blockers';
			await dialog.getByRole('searchbox').fill(label);
			await dialog.getByRole('checkbox', { name: label }).check();
			await expect(dialog.getByRole('button', { name: github ? 'Add to backlog' : 'Create and dispatch' })).toBeEnabled();
			await dialog.getByRole('textbox', { name: 'Issue title' }).press('Enter');
			await expect(page.locator('output')).toHaveText(JSON.stringify(['Release', github ? 'backlog' : 'queue', 0, [label], github ? 'team/repo' : null]));
		}
	});

	test('empty projects expose all seven status columns and their create buttons', async () => {
		const { page } = browser;
		await page.goto('/symphonyBoard.html?empty');
		const board = page.getByRole('region', { name: 'Issue board' });
		await expect(board).toBeVisible();
		const headings = board.getByRole('heading', { name: /\(0\)$/ });
		await expect(headings).toHaveCount(7);
		await expect(headings.getByRole('button', { name: 'Create issue' })).toHaveCount(7);
		await expect(board.getByRole('listitem')).toHaveCount(0);
	});

	test('saves just the edited field and retains the issue draft when GitHub rejects it', async () => {
		const { page } = browser;
		for (const conflict of [false, true]) {
			await page.goto('/symphonyBoard.html?edit=content' + (conflict ? '&conflict&theme=dark' : ''));
			const dialog = page.getByRole('dialog', { name: 'Edit team/repo#7' });
			const save = dialog.getByRole('button', { name: 'Save to GitHub' });
			const title = dialog.getByRole('textbox', { name: 'Issue title' });
			await expect(save).toBeDisabled();
			await title.fill('New title');
			await save.click();
			await expect(page.locator('output')).toHaveText('["issue","v1",{"title":"New title"}]');
			if (conflict) {
				await expect(dialog).toContainText('The issue changed.');
				await expect(title).toHaveValue('New title');
				await expect(title).toBeEnabled();
			} else {
				await expect(dialog).toBeHidden();
			}
		}
	});

	test('searches the full label list, preserves comma-containing names and supports clearing assignees', async () => {
		const { page } = browser;
		await page.goto('/symphonyBoard.html?edit=labels&theme=hc');
		const save = page.getByRole('button', { name: 'Save to GitHub' });
		await expect(page.getByRole('checkbox', { name: 'release, blockers' })).toBeChecked();
		await page.getByRole('searchbox').fill('Label');
		await expect(page.getByRole('checkbox', { name: 'Label', exact: true })).toBeVisible();
		await page.getByRole('searchbox').fill('Label 119');
		await page.getByRole('checkbox', { name: 'Label 119' }).check();
		await save.click();
		await expect(page.locator('output')).toHaveText('["issue","v1",{"labels":["release, blockers","Label 119"]}]');
		await page.goto('/symphonyBoard.html?edit=assignees&theme=dark');
		await page.getByRole('checkbox', { name: 'alice' }).uncheck();
		await save.click();
		await expect(page.locator('output')).toHaveText('["issue","v1",{"assignees":[]}]');
	});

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
