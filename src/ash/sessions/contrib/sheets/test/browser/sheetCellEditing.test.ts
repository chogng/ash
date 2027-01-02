import { expect, type Locator } from '@playwright/test';
import { setup, suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { expectInlineInput } from '../../../../../../../test/automation/inlineEdit.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

suite('Sheet cell editing', () => {
	const browser = useBrowserTests();
	checkSessionsErrors(browser);
	const cell = (name: string) => browser.page.getByRole('textbox', { name: 'Cell ' + name, exact: true });
	const title = '产品查询（输入产品代码）';

	setup(async () => {
		const { page } = browser;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
	});

	test('Double-click reveals the full value over occupied neighbors without resizing the column', async () => {
		const input = cell('B7');
		const neighbor = cell('C7');
		await neighbor.fill('Next');
		await input.fill(title);
		await input.press('Enter');
		const box = input.locator('..');
		const original = (await box.boundingBox())!;
		const adjacent = await neighbor.boundingBox();
		await input.dblclick();
		await expect(input).toBeFocused();
		expect((await input.boundingBox())!.width).toBeGreaterThan(original.width);
		expect(await input.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
		expect(await neighbor.boundingBox()).toEqual(adjacent);
		await input.fill('Short');
		expect(await box.boundingBox()).toEqual(original);
		await input.press('Escape');
		await expect(input).toHaveValue(title);
		expect(await box.boundingBox()).toEqual(original);
		await expect(neighbor).toHaveValue('Next');
	});

	test('Cell and formula bar preserve line breaks, caret position and Enter navigation', async () => {
		const { page } = browser;
		const input = cell('B7');
		const formula = page.getByRole('textbox', { name: 'Formula bar' });
		await input.fill(title);
		await input.press('Enter');
		await input.press('F2');
		const single = (await input.boundingBox())!;
		await input.press('ControlOrMeta+Enter');
		await expect(input).toBeFocused();
		await page.keyboard.insertText('Second|');
		await expect(input).toHaveValue(title + '\nSecond|');
		await expect(formula).toHaveValue(title + '\nSecond|');
		expect((await input.boundingBox())!.height).toBeGreaterThan(single.height);
		await input.press('Enter');
		await expect(cell('B8')).toBeFocused();
		await page.keyboard.press('Shift+Enter');
		await expect(input).toBeFocused();
		await formula.focus();
		await expectInlineInput(formula);
		await formula.press('Shift+ArrowLeft');
		await formula.press('ControlOrMeta+Enter');
		expect(await formula.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0);
		await page.keyboard.insertText('Third');
		await formula.press('Enter');
		await expect(cell('B8')).toBeFocused();
		await input.dblclick();
		await expect(input).toHaveValue(title + '\nSecond\nThird');
		expect(await input.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
	});

	test('Only an intentional line break enables wrapping, and history restores the whole edit', async () => {
		const { page } = browser;
		const input = cell('B7');
		const box = input.locator('..');
		const neighbor = cell('C7').locator('..');
		const original = (await neighbor.boundingBox())!;
		await input.fill(title);
		await input.press('Enter');
		await expect(box).not.toHaveClass(/\bwrap\b/u);
		expect(await neighbor.boundingBox()).toEqual(original);
		await input.fill('First');
		await input.press('ControlOrMeta+Enter');
		await expect(box).toHaveClass(/\bwrap\b/u);
		const twoLines = (await neighbor.boundingBox())!;
		expect(twoLines.height).toBeGreaterThan(original.height);
		expect(twoLines.x).toBe(original.x);
		await page.keyboard.insertText('Second');
		await input.press('Enter');
		expect(await box.locator('.ash-sheet-text').textContent()).toBe('First\nSecond');
		expect(await neighbor.boundingBox()).toEqual(twoLines);
		await page.keyboard.press('ControlOrMeta+z');
		await expect(input).toHaveValue(title);
		await expect(box).not.toHaveClass(/\bwrap\b/u);
		expect(await neighbor.boundingBox()).toEqual(original);
		await page.keyboard.press('ControlOrMeta+Shift+z');
		await expect(input).toHaveValue('First\nSecond');
		await expect(box).toHaveClass(/\bwrap\b/u);
		expect(await neighbor.boundingBox()).toEqual(twoLines);
	});

	test('The first line stays in place through editing, wrapping and commit', async () => {
		const input = cell('B7');
		const label = input.locator('..').locator('.ash-sheet-text');
		const origin = (text: Locator) => text.evaluate(el => {
			const style = getComputedStyle(el);
			const rect = el.getBoundingClientRect();
			return { x: rect.x + parseFloat(style.paddingLeft), y: rect.y + parseFloat(style.paddingTop) };
		});
		await input.fill('第一行');
		await input.press('Enter');
		const start = await origin(label);
		const expectStable = async (text: Locator) => {
			const point = await origin(text);
			expect(point.x).toBe(start.x);
			expect(Math.abs(point.y - start.y)).toBeLessThan(0.5);
		};
		await input.dblclick();
		await expectStable(input);
		await input.press('ControlOrMeta+Enter');
		await expectStable(input);
		await browser.page.keyboard.insertText('第二行');
		await expectStable(input);
		await input.press('Enter');
		await expectStable(label);
		await input.press('F2');
		await expectStable(input);
	});

	test('Wrapped drafts and committed text break at the same column width', async () => {
		const input = cell('B7');
		const label = input.locator('..').locator('.ash-sheet-text');
		await input.fill('请输入产品代码');
		await input.press('ControlOrMeta+Enter');
		await browser.page.keyboard.insertText('请查看订单号');
		const height = await input.evaluate(el => el.scrollHeight);
		await input.press('Enter');
		expect(await label.evaluate(el => el.scrollHeight)).toBe(height);
	});

	test('Cell text, input and formula highlighting share the grid spacing independently of InputBox', async () => {
		const input = cell('B7');
		const box = input.locator('..');
		const typography = (text: Locator) => text.evaluate(el => {
			const style = getComputedStyle(el);
			return { padding: style.padding, lineHeight: style.lineHeight };
		});
		await input.fill('First');
		await input.press('Enter');
		const original = await typography(box.locator('.ash-sheet-text'));
		await box.evaluate(el => el.style.setProperty('--ash-input-box-text-inset', '16px'));
		await input.fill('=SUM(A1,');
		await input.press('ControlOrMeta+Enter');
		await browser.page.keyboard.insertText('A2)');
		expect(await typography(input)).toEqual(original);
		expect(await typography(box.locator('.ash-sheet-formula-mirror'))).toEqual(original);
		await input.press('Enter');
		expect(await typography(box.locator('.ash-sheet-text'))).toEqual(original);
	});

	test('Formula bar breaks respect manual row heights and Escape restores Clip', async () => {
		const { page } = browser;
		const input = cell('B7');
		const box = input.locator('..');
		const formula = page.getByRole('textbox', { name: 'Formula bar' });
		const wrappingMenu = async () => {
			await page.getByRole('button', { name: 'Align', exact: true }).click();
			await page.getByRole('menuitem', { name: 'Text wrapping', exact: true }).press('ArrowRight');
		};
		await page.getByRole('separator', { name: 'Row 7 height', exact: true }).press('ArrowDown');
		const fixed = await box.boundingBox();
		await input.click();
		await wrappingMenu();
		const clip = page.getByRole('menuitemradio', { name: 'Clip', exact: true });
		await clip.click();
		await formula.fill('First');
		await formula.press('ControlOrMeta+Enter');
		await expect(box).toHaveClass(/\bwrap\b/u);
		await formula.press('Escape');
		await expect(input).toHaveValue('');
		await wrappingMenu();
		await expect(clip).toBeChecked();
		await clip.click();
		await formula.fill('First');
		await formula.press('ControlOrMeta+Enter');
		await page.keyboard.insertText('Second');
		await formula.press('Enter');
		await expect(input).toHaveValue('First\nSecond');
		await expect(box).toHaveClass(/\bwrap\b/u);
		expect(await box.boundingBox()).toEqual(fixed);
	});

	test('Editing a long formula in the bar leaves adjacent cells available for references', async () => {
		const formula = browser.page.getByRole('textbox', { name: 'Formula bar' });
		const prefix = '=SUM(A1,A2,A3,A4,A5,A6,';
		await cell('B7').click();
		await formula.fill(prefix);
		await cell('C7').click();
		await expect(formula).toBeFocused();
		await expect(formula).toHaveValue(prefix + 'C7');
	});

	test('Long drafts wrap at the grid edge and scroll only after filling the available height', async () => {
		const { page } = browser;
		const input = cell('B7');
		await input.fill('x'.repeat(300));
		await page.setViewportSize({ width: 760, height: 600 });
		await expect(input).toBeInViewport({ ratio: 1 });
		expect(await input.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
		expect(await input.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
		await input.fill('line\n'.repeat(100));
		await expect(input.locator('..')).not.toHaveClass(/\bwrap\b/u);
		const box = (await input.boundingBox())!;
		const header = (await page.getByRole('columnheader', { name: 'B', exact: true }).boundingBox())!;
		const toolbar = (await page.locator('.ash-sheets-editor:visible .ash-floating-toolbar').boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(header.y + header.height);
		expect(box.y + box.height).toBeLessThanOrEqual(toolbar.y);
		expect(await input.evaluate(el => el.scrollHeight)).toBeGreaterThan(box.height);
		await input.press('ControlOrMeta+Enter');
		expect(await input.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBe(0);
	});
});
