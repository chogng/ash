import { QuickAccess } from '../../automation/quickaccess.js';
import { parseCanvasDocument } from '../../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDocument.js';
import { expect, test as base, type Page, type Locator } from '@playwright/test';
import { paintColor, paintPixel, clickCanvasMenu, inspectCanvasMenu, drawBezierPath, rightClickCanvasShape } from '../../automation/design.js';

// Exercise the production Artifacts renderer with the existing disconnected Sessions host.
const test = base.extend({
	page: async ({ page }, use, testInfo) => {
		const errors: string[] = [];
		page.on('pageerror', error => errors.push(error.message));
		page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
		const examples = testInfo.tags.includes('@artifact-examples') ? '&artifactExamples' : '';
		const locale = testInfo.tags.includes('@zh-CN') ? '&locale=zh-CN' : '';
		await page.goto('/sessions.html?artifacts' + examples + locale);
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await use(page);
		expect(errors).toEqual([]);
		expect(await page.evaluate(() => [...window.ashSessionsIntegration.errors])).toEqual([]);
	},
});
test.use({ viewport: { width: 1600, height: 900 } });

test('The sample Docs editor stays in Chat when Code opens or restores its side pane', { tag: '@artifact-examples' }, async ({ page }) => {
	const mode = page.locator('.ash-window-mode-control');
	const code = mode.getByRole('button', { name: 'Code', exact: true });
	const chat = mode.getByRole('button', { name: 'Chat / Agents', exact: true });
	const editor = page.locator('[data-part="editor"]');
	const docs = editor.locator('.ash-docs-workspace:visible');
	const verifyCode = async () => {
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		const show = page.getByRole('button', { name: 'Toggle Side Panel', exact: true, pressed: false });
		if (await show.isVisible()) await show.click();
		await expect(editor).toBeVisible();
		await expect(page.getByRole('tab', { name: /studio-launch\.docx/u })).toHaveCount(0);
		await expect(docs).toHaveCount(0);
	};
	await code.click();
	await verifyCode();
	await page.reload();
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await verifyCode();
	await chat.click();
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	const card = page.locator('.ash-artifacts-card.docs');
	await expect(card).toHaveCount(1);
	await card.click();
	await expect(docs.getByText('Studio launch brief', { exact: true })).toBeVisible();
	await expect(docs).toContainText('guide the public release.');
	await expect(docs.locator('table')).toBeVisible();
	await expect(docs.locator('.ash-canvas-viewport')).toHaveCount(0);
	await expect(docs).toContainText('Review the visual direction');
	const body = docs.locator('.stanza-arkdown-prose');
	await expect(body).toHaveAttribute('data-arkdown-engine', 'wasm');
	await expect(docs.getByRole('button', { name: 'Comments', exact: true })).toBeVisible();
	const header = editor.locator('.ash-artifact-editor-header:visible');
	const actions = header.getByRole('toolbar', { name: 'Docs actions' });
	await expect(actions.getByRole('button')).toHaveCount(1);
	await expect(actions.getByRole('button', { name: 'Show Properties' })).toBeVisible();
	await header.getByRole('button', { name: 'Artifact menu' }).click();
	await expect(page.getByRole('menuitem', { name: 'Collaborate', exact: true })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Reload from disk' })).toHaveCount(0);
	await page.getByRole('menuitem', { name: 'Preview Word layout', exact: true }).click();
	await expect(docs.locator('.ash-docx-page').first()).toBeVisible();
	await expect(docs.locator('.ash-docx-page [contenteditable]')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(body).toBeVisible();
	await code.click();
	await verifyCode();
});

test('Artifact tabs retain the canvas, switch title actions and close independently', { tag: '@artifact-examples' }, async ({ page }, testInfo) => {
	const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
	const tool = page.locator('.ash-tool-editor-workspace[data-editor-tool="artifacts"]');
	const strip = page.locator('[data-part="titlebar"] .ash-sessions-titlebar-editor-region > .ash-editor-tab-strip-hosted');
	const tabs = strip.getByRole('tab');
	const title = page.locator('.ash-artifact-editor-header:visible');
	const open = async (kind: string) => {
		await home.click();
		await page.locator(`.ash-artifacts-card.${kind}`).click();
		await expect(title.locator(`[data-artifact-kind="${kind}"]`)).toBeVisible();
	};
	await open('slides');
	await expect(tabs).toHaveCount(1);
	await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
	await expect(tool.locator('.ash-editor-tab-strip')).toHaveCount(0);
	const add = strip.getByRole('button', { name: 'Add Tab', exact: true });
	await expect(add).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('artifact-single-tab.png') });
	await add.click();
	await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(7);
	await page.keyboard.press('Escape');
	const slides = tool.locator('[data-artifact-mode="slides"]');
	await slides.getByRole('button', { name: 'Add slide', exact: true }).click();
	const pages = slides.getByRole('combobox', { name: 'Pages' }).getByRole('option');
	await expect(pages).toHaveCount(3);
	await open('sheet');
	await expect(tabs).toHaveCount(2);
	await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
	await expect(slides).toBeHidden();
	await tabs.first().click();
	await expect(title.locator('[data-artifact-kind="slides"]')).toBeVisible();
	await expect(pages).toHaveCount(3);
	await open('sheet');
	await expect(tabs).toHaveCount(2);
	await page.screenshot({ path: testInfo.outputPath('artifact-tabs.png') });
	await tabs.nth(1).hover();
	await strip.locator('.ash-tab.checked .ash-tab-close-action').click();
	await expect(title.locator('[data-artifact-kind="slides"]')).toBeVisible();
	await expect(tabs).toHaveCount(1);
	await expect(pages).toHaveCount(3);
	await tabs.first().hover();
	await strip.locator('.ash-tab.checked .ash-tab-close-action').click();
	await expect(page.locator('.ash-artifacts-card.sheet')).toBeVisible();
	await expect(tabs).toHaveCount(0);
});

test('Artifact tabs reuse the dock and restore their own property controls and selection', { tag: '@artifact-examples' }, async ({ page }, testInfo) => {
	const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
	const tabs = page.locator('[data-part="titlebar"] .ash-editor-tab-strip-hosted').getByRole('tab');
	const header = page.locator('.ash-artifact-editor-header:visible');
	const dock = page.locator('[data-part="tool-editor"] > [data-part="auxiliarybar"]');
	const pane = (kind: string) => dock.locator(`[data-view-id="workbench.sessions.auxiliaryBar.${kind}Properties.view"]`);
	for (const kind of ['slides', 'design']) {
		await home.click();
		await page.locator(`.ash-artifacts-card.${kind}`).click();
		await header.getByRole('button', { name: 'Show Canvas Properties' }).click();
		await expect(pane(kind)).toBeVisible();
		if (kind === 'slides') {
			await page.getByRole('button', { name: 'Add slide', exact: true }).click();
			const width = pane(kind).getByRole('spinbutton', { name: 'Width', exact: true });
			await width.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/^Slide properties\n/u);
			await page.keyboard.press('Escape');
			await expect(width).toBeFocused();
			await width.fill('1024');
			await width.press('Tab');
			await pane(kind).getByRole('combobox', { name: 'Export format' }).selectOption('html');
			await page.screenshot({ path: testInfo.outputPath('slides-properties.png') });
		}
	}
	const host = await dock.elementHandle();
	await tabs.first().click();
	await expect(pane('slides').getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('1024');
	await expect(pane('slides').getByRole('combobox', { name: 'Export format' })).toHaveValue('html');
	await expect(pane('design')).toBeHidden();
	await tabs.last().click();
	await expect(pane('design').locator('.ash-design-resources')).toBeVisible();
	await expect(pane('slides')).toBeHidden();
	expect(await dock.evaluate((element, firstHost) => element === firstHost, host)).toBe(true);
	await host!.dispose();
	await header.getByRole('button', { name: 'Hide Canvas Properties' }).click();
	await tabs.first().click();
	await expect(pane('slides')).toBeVisible();
	await tabs.last().click();
	await expect(dock).toBeHidden();
});

test('Artifact tabs restore their order and active document across a reload', { tag: '@artifact-examples' }, async ({ page }) => {
	const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
	const tabs = page.locator('[data-part="titlebar"] .ash-editor-tab-strip-hosted').getByRole('tab');
	const title = page.locator('.ash-artifact-editor-header:visible');
	for (const kind of ['slides', 'docs', 'sheet']) {
		await home.click();
		await page.locator(`.ash-artifacts-card.${kind}`).click();
		await expect(title.locator(`[data-artifact-kind="${kind}"]`)).toBeVisible();
	}
	await expect(tabs).toHaveCount(3);
	const [slides, docs, sheet] = await tabs.allTextContents();
	await tabs.last().dragTo(tabs.nth(1), { targetPosition: { x: 4, y: 12 } });
	const labels = [slides, sheet, docs];
	await expect(tabs).toHaveText(labels);
	await tabs.first().click();
	await expect(title.locator('[data-artifact-kind="slides"]')).toBeVisible();
	const details = page.locator('[data-part="auxiliarybar"] [data-view-id="workbench.sessions.auxiliaryBar.slidesProperties.view"]');
	await title.getByRole('button', { name: 'Show Canvas Properties' }).click();
	await expect(details).toBeVisible();
	await page.reload();
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await expect(tabs).toHaveText(labels);
	await expect(title.locator('[data-artifact-kind="slides"]')).toBeVisible();
	await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
	await expect(details).toBeVisible();
	await tabs.nth(1).click();
	await expect(details).toBeHidden();
	await expect(title.locator('[data-artifact-kind="sheet"]')).toBeVisible();
	await tabs.last().click();
	await expect(title.locator('[data-artifact-kind="docs"]')).toBeVisible();
});

test('Fixture artifacts share one catalog and opening or reloading preserves their identities', { tag: '@artifact-examples' }, async ({ page }) => {
	const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
	await home.click();
	const cards = page.locator('.ash-artifacts-work-grid .ash-artifacts-card');
	await expect(cards).toHaveCount(7);
	await expect(page.locator('.ash-artifacts-work-grid')).toHaveCount(1);
	const identities = await cards.evaluateAll(elements => elements.map(element => element.getAttribute('data-artifact-id')).filter(Boolean).sort());
	expect(identities).toHaveLength(7);
	await page.getByRole('tab', { name: 'Yours', exact: true }).click();
	await expect(cards).toHaveCount(7);
	const slidesDate = page.locator('.ash-artifacts-work-grid .ash-artifacts-card.slides time');
	await expect(slidesDate).toHaveAttribute('datetime', /.+/u);
	const savedDate = await slidesDate.getAttribute('datetime');
	await page.locator('.ash-artifacts-work-grid .ash-artifacts-card.slides').click();
	await expect(page.locator('[data-artifact-mode="slides"]:visible')).toBeVisible();
	await home.click();
	await expect(cards).toHaveCount(7);
	await page.reload();
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await home.click();
	await expect(cards).toHaveCount(7);
	expect(await cards.evaluateAll(elements => elements.map(element => element.getAttribute('data-artifact-id')).filter(Boolean).sort())).toEqual(identities);
	await expect(slidesDate).toHaveAttribute('datetime', savedDate!);
});

for (const kind of ['sheet', 'data'] as const) {
	for (const chinese of [false, true]) {
		test(`${kind} files open in the table editor and retain cell edits in ${chinese ? 'Chinese' : 'English'}`, { tag: chinese ? ['@artifact-examples', '@zh-CN'] : '@artifact-examples' }, async ({ page }) => {
			const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
			await home.click();
			const card = page.locator(`.ash-artifacts-card.${kind}`);
			await expect(card).toHaveCount(1);
			const resource = await card.getAttribute('data-artifact-id');
			expect(resource).toMatch(/\.json$/u);
			await expect(card).toHaveAttribute('data-artifact-workspace', /^table:[a-f0-9-]+$/u);
			await card.click();
			const editor = page.locator('.ash-table-editor-pane:visible');
			const cell = editor.getByRole('textbox', { name: chinese ? '单元格 A1' : 'Cell A1', exact: true });
			await expect(editor).toBeVisible();
			await expect(editor.locator('.ash-canvas-viewport')).toHaveCount(0);
			await cell.focus();
			await page.keyboard.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(chinese ? /修改会自动保存/u : /Changes save automatically/u);
			await page.keyboard.press('Escape');
			await expect(cell).toBeFocused();
			await cell.fill('Edited table file');
			await editor.getByRole('button', { name: chinese ? '添加行' : 'Add row', exact: true }).click();
			await expect(editor.getByRole('textbox').nth((await editor.getByRole('textbox').count()) - (await editor.getByRole('columnheader').count() - 1))).toBeFocused();
			await home.click();
			await expect(card).toHaveAttribute('data-artifact-id', resource!);
			await page.locator(`.ash-artifacts-card.${kind === 'sheet' ? 'data' : 'sheet'}`).click();
			await expect(editor.locator(`[data-artifact-mode="${kind === 'sheet' ? 'data' : 'sheet'}"]`)).toBeVisible();
			await home.click();
			await card.click();
			await expect(cell).toHaveValue('Edited table file');
			const box = await editor.boundingBox();
			expect(box!.width).toBeGreaterThan(300);
			expect(box!.height).toBeGreaterThan(200);
		});
	}
}

for (const kind of ['sheet', 'data'] as const) {
	test(`${kind} shares Table resizing, navigation, rectangular paste and row and column edits`, { tag: '@artifact-examples' }, async ({ page }, testInfo) => {
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
		await page.locator(`.ash-artifacts-card.${kind}`).click();
		const editor = page.locator('.ash-table-editor-pane:visible');
		const grid = editor.getByRole('grid');
		await expect(grid).toHaveCount(1);
		const cell = (address: string) => editor.getByRole('textbox', { name: `Cell ${address}`, exact: true });
		await cell('A1').focus();
		await cell('A1').press('Shift+Tab');
		await expect(editor.getByRole('button', { name: 'Delete column', exact: true })).toBeFocused();
		await cell('A1').focus();
		await cell('A1').press('Tab'); await expect(cell('B1')).toBeFocused();
		await cell('B1').press('Enter'); await expect(cell('B2')).toBeFocused();
		await cell('B2').press('ArrowUp'); await expect(cell('B1')).toBeFocused();
		await cell('B1').press('Shift+Tab'); await expect(cell('A1')).toBeFocused();
		const rowCount = Number(await grid.getAttribute('aria-rowcount')) - 1;
		const columnCount = Number(await grid.getAttribute('aria-colcount')) - 1;
		const last = editor.getByRole('textbox').last();
		await last.evaluate(input => {
			input.dispatchEvent(new ClipboardEvent('paste', {
				bubbles: true, cancelable: true,
				clipboardData: (() => { const data = new DataTransfer(); data.setData('text/plain', 'alpha\tbeta\ngamma\tdelta\n'); return data; })()
			}));
		});
		await expect(grid).toHaveAttribute('aria-rowcount', String(rowCount + 2));
		await expect(grid).toHaveAttribute('aria-colcount', String(columnCount + 2));
		await expect(editor.getByRole('textbox').last()).toHaveValue('delta');
		await editor.getByRole('textbox').last().focus();
		await editor.getByRole('button', { name: 'Delete row', exact: true }).click();
		await expect(grid).toHaveAttribute('aria-rowcount', String(rowCount + 1));
		await editor.getByRole('button', { name: 'Delete column', exact: true }).click();
		await expect(editor.getByRole('grid')).toHaveAttribute('aria-colcount', String(columnCount + 1));
		const header = editor.getByRole('columnheader').nth(1);
		const bodyCell = editor.locator('.ash-table-row').first().getByRole('gridcell').nth(1);
		expect((await header.boundingBox())!.width).toBeCloseTo((await bodyCell.boundingBox())!.width, 0);
		const before = (await header.boundingBox())!.width;
		const sash = editor.locator('.ash-table-header .ash-sash-vertical').nth(1);
		const sashBox = (await sash.boundingBox())!;
		await page.mouse.move(sashBox.x + sashBox.width / 2, sashBox.y + sashBox.height / 2);
		await page.mouse.down();
		await page.mouse.move(sashBox.x + sashBox.width / 2 + 30, sashBox.y + sashBox.height / 2);
		await page.mouse.up();
		await expect.poll(async () => (await header.boundingBox())!.width).toBeGreaterThan(before + 20);
		expect((await header.boundingBox())!.width).toBeCloseTo((await bodyCell.boundingBox())!.width, 0);
		await page.screenshot({ path: testInfo.outputPath('artifact-table-desktop.png') });
		await page.setViewportSize({ width: 600, height: 700 });
		await expect(editor.getByRole('button', { name: 'Add row', exact: true })).toBeInViewport();
		await page.screenshot({ path: testInfo.outputPath('artifact-table-narrow.png') });
	});
}

for (const chinese of [false, true]) {
	test(`Artifact catalog dates and nested sort filters work in ${chinese ? 'Chinese' : 'English'}`, { tag: chinese ? ['@artifact-examples', '@zh-CN'] : '@artifact-examples' }, async ({ page }) => {
		const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: chinese ? '作品' : 'Artifacts', exact: true });
		// Navigation uses the product's existing Artifacts translation.
		await (await home.count() ? home : page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true })).click();
		const cards = page.locator('.ash-artifacts-work-grid .ash-artifacts-card');
		await expect(cards).toHaveCount(7);
		await expect.poll(() => cards.locator('time[datetime]').count()).toBe(7);
		const timestamps = await cards.locator('time').evaluateAll(elements => elements.map(element => ({ date: element.getAttribute('datetime'), title: element.getAttribute('title') })));
		expect(timestamps.every(timestamp => timestamp.date && timestamp.title && Number.isFinite(Date.parse(timestamp.date)))).toBe(true);
		const sort = page.locator('.ash-artifacts-sort');
		await sort.press('ArrowDown');
		await page.getByRole('menuitem', { name: chinese ? '类型' : 'Type', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: chinese ? '幻灯片' : 'Slides', exact: true }).click();
		await expect(cards).toHaveCount(1);
		await expect(sort).toHaveClass(/filtered/u);
		await expect(page.getByRole('tab', { name: chinese ? '全部' : 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
		await sort.click();
		await page.getByRole('menuitem', { name: chinese ? '所有者' : 'Owner', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: chinese ? '自己' : 'You', exact: true }).click();
		await expect(cards).toHaveCount(1);
		await expect(page.getByRole('tab', { name: chinese ? '我的' : 'Yours', exact: true })).toHaveAttribute('aria-selected', 'true');
		await sort.click();
		await page.getByRole('menuitem', { name: chinese ? '所有者' : 'Owner', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: chinese ? '其他人' : 'Others', exact: true }).click();
		await expect(cards).toHaveCount(0);
		await sort.click();
		await page.getByRole('menuitem', { name: chinese ? '重置筛选' : 'Reset filters', exact: true }).click();
		await expect(cards).toHaveCount(7);
		await expect(sort).not.toHaveClass(/filtered/u);
		await sort.press('ArrowDown');
		await page.getByRole('menuitem', { name: chinese ? '排序方式' : 'Sort by', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: chinese ? '名称' : 'Name', exact: true }).click();
		await sort.click();
		await page.getByRole('menuitem', { name: chinese ? '排序方式' : 'Sort by', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: chinese ? '升序' : 'Ascending', exact: true }).click();
		const titles = await cards.locator('.ash-button-content').allTextContents();
		expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
		await sort.press('ArrowDown');
		await page.getByRole('menuitem', { name: chinese ? '类型' : 'Type', exact: true }).press('ArrowRight');
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(sort).toBeFocused();
	});
}

test('Artifact details share the conversation and dock their views in the editor', { tag: '@artifact-examples' }, async ({ page }, testInfo) => {
	const home = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
	const navigation = page.locator('[data-part="sidebar"]');
	const conversation = page.locator('[data-part="sessions"]');
	const editor = page.locator('[data-part="editor"]');
	const titlebar = page.locator('[data-part="titlebar"]');
	const row = editor.locator('.ash-editor-group-header:has(.ash-artifact-editor-header:visible)');
	const header = row.locator('.ash-artifact-editor-header:visible');
	const properties = page.locator('[data-part="auxiliarybar"]');
	const dock = editor.locator('[data-part="tool-editor"] > [data-part="auxiliarybar"]');
	const commands = new QuickAccess(page);
	await home.click();
	await expect(conversation).toBeHidden();
	await commands.runCommand('sessions.artifacts.open.design');
	const showProperties = header.getByRole('button', { name: 'Show Canvas Properties', pressed: false });
	const hideProperties = header.getByRole('button', { name: 'Hide Canvas Properties', pressed: true });
	await expect(showProperties.locator('[data-ash-icon-id="settings"]')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('design-properties-toggle.png') });
	await showProperties.click();
	await expect(dock).toBeVisible();
	await expect(hideProperties.locator('[data-ash-icon-id="settings"]')).toBeVisible();
	await expect(conversation).toBeVisible();
	const [navBox, chatBox, editorBox, detailsBox] = await Promise.all([navigation, conversation, editor, dock].map(part => part.boundingBox()));
	expect(navBox!.x).toBeLessThan(chatBox!.x);
	expect(chatBox!.x + chatBox!.width).toBeLessThanOrEqual(editorBox!.x);
	expect(detailsBox!.x + detailsBox!.width).toBeCloseTo(editorBox!.x + editorBox!.width, 0);

	const sash = editor.locator('[data-part="tool-editor"] > .ash-sash-vertical:not(.ash-sash-disabled)');
	const sashBox = (await sash.boundingBox())!;
	await page.mouse.move(sashBox.x + sashBox.width / 2, sashBox.y + sashBox.height / 2);
	await page.mouse.down();
	await page.mouse.move(sashBox.x - 48, sashBox.y + sashBox.height / 2);
	await page.mouse.up();
	await expect.poll(async () => (await dock.boundingBox())!.width).toBeGreaterThan(detailsBox!.width + 30);
	const width = (await dock.boundingBox())!.width;
	await commands.runCommand('sessions.artifacts.toggleDetails');
	await expect(properties).toBeHidden();
	await expect(showProperties).toBeVisible();
	await expect(conversation).toBeVisible();
	await commands.runCommand('sessions.artifacts.toggleDetails');
	await expect(dock).toBeVisible();
	await expect.poll(async () => (await dock.boundingBox())!.width).toBe(width);

	await page.setViewportSize({ width: 1280, height: 900 });
	await expect(dock).toBeVisible();
	await expect(conversation).toBeVisible();
	await page.setViewportSize({ width: 900, height: 900 });
	await expect(editor).toBeVisible();
	await expect(page.getByRole('button', { name: 'Close editor' })).toBeInViewport();
	await page.setViewportSize({ width: 600, height: 700 });
	await expect(dock).toBeHidden();
	await expect(navigation).toBeHidden();
	await expect(page.getByRole('button', { name: 'Close editor' })).toBeInViewport();
	await page.setViewportSize({ width: 1600, height: 900 });
	await expect(dock).toBeVisible();
	await expect(navigation).toBeVisible();
	await expect.poll(async () => (await dock.boundingBox())!.width).toBe(width);

	for (const kind of ['docs', 'slides', 'design', 'sheet', 'whiteboard', 'data', 'motion']) {
		await home.click();
		const card = page.locator(`.ash-artifacts-work-grid .ash-artifacts-card.${kind}`);
		const icon = card.locator('.ash-artifact-kind-icon:visible');
		await expect(icon).toHaveAttribute('data-ash-icon-id', kind);
		// Autosave can refresh the gallery and detach the icon between lookup and style resolution.
		let color = '';
		await expect.poll(async () => {
			color = await icon.evaluate(node => getComputedStyle(node).color);
			return color;
		}).not.toBe('');
		await card.click();
		const titleIcon = header.locator(`[data-artifact-kind="${kind}"] .ash-artifact-kind-icon`);
		await expect(titleIcon).toBeVisible();
		await expect(titleIcon).toHaveAttribute('data-ash-icon-id', kind);
		await expect(titleIcon).toHaveCSS('color', color);
		const tabIcon = titlebar.getByRole('tab', { selected: true }).locator(`[data-ash-icon-id="${kind}"]`);
		await expect(tabIcon).toHaveCSS('color', color);
		await expect(conversation).toBeVisible();
		await expect(editor).toBeVisible();
		await expect(header.getByRole('heading')).toBeVisible();
		await expect.poll(async () => Math.abs((await row.boundingBox())!.x - (await editor.boundingBox())!.x)).toBeLessThan(1);
		const windowRow = (await titlebar.boundingBox())!;
		const artifactRow = (await row.boundingBox())!;
		expect(artifactRow.y).toBeCloseTo(windowRow.y + windowRow.height, 0);
		await expect(titlebar.locator('.ash-editor-tab-strip-hosted').getByRole('tab', { selected: true })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Close editor' })).toBeVisible();
		await expect(header.getByRole('button', { name: 'Export', exact: true })).toHaveCount(0);
		await header.getByRole('button', { name: 'Artifact menu' }).click();
		await page.getByRole('menuitem', { name: 'Export', exact: true }).click();
		const format = kind === 'docs' ? 'Word document (.docx)' : kind === 'sheet' || kind === 'data' ? 'Export CSV' : 'Export SVG';
		await expect(page.getByRole('menuitem', { name: format, exact: true })).toBeVisible();
		if (kind === 'design') {
			await expect(page.getByRole('menuitem', { name: 'Save a copy', exact: true })).toBeVisible();
			await page.screenshot({ path: testInfo.outputPath('design-export-menu.png') });
		}
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		const toggle = header.getByRole('button', { name: /^(Show|Hide) (Canvas )?Properties$/u });
		if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
		const pane = dock.locator(`[data-view-id="workbench.sessions.auxiliaryBar.${kind}Properties.view"]`);
		await expect(pane).toBeVisible();
		await expect(dock.locator('.ash-view-pane:visible')).toHaveCount(1);
		if (kind === 'docs') {
			const prose = editor.locator('.ash-docs-workspace:visible .stanza-arkdown-prose').first();
			await expect(prose).toBeVisible();
			const headings = pane.getByRole('combobox', { name: 'Headings' });
			await headings.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/heading font/u);
			await page.keyboard.press('Escape');
			await expect(headings).toBeFocused();
			await headings.press('Enter');
			await page.getByRole('option', { name: 'Serif', exact: true }).click();
			await expect(prose).toHaveClass(/ash-docs-headings-serif/u);
			await pane.getByRole('button', { name: 'Make page wide' }).click();
			await expect(pane.getByRole('button', { name: 'Make page narrow' })).toBeVisible();
		} else if (kind === 'sheet' || kind === 'data') {
			const cell = editor.getByRole('textbox', { name: 'Cell B1', exact: true });
			await cell.fill(kind);
			const grid = editor.getByRole('grid');
			const rows = Number(await grid.getAttribute('aria-rowcount')) - 1;
			const columns = Number(await grid.getAttribute('aria-colcount')) - 1;
			await expect(pane.locator('dt')).toHaveText(['Rows', 'Columns', 'Active cell', 'Value']);
			await expect(pane.locator('dd')).toHaveText([String(rows), String(columns), 'B1', kind]);
			await editor.getByRole('button', { name: 'Add row', exact: true }).click();
			await expect(pane.locator('dd').first()).toHaveText(String(rows + 1));
		} else if (kind === 'motion') {
			await expect(pane.getByRole('spinbutton', { name: 'Keyframe X' })).toBeVisible();
			await toggle.click();
			await expect(editor.locator('.ash-design-motion-widget:visible').getByRole('spinbutton', { name: 'Keyframe X' })).toBeVisible();
			continue;
		} else {
			await expect(pane.locator('.ash-sessions-design-properties')).toBeVisible();
			await expect(pane.locator('.ash-design-resources')).toHaveCount(kind === 'design' ? 1 : 0);
			await expect(pane.locator('.ash-prototype-properties')).toHaveCount(kind === 'design' ? 1 : 0);
		}
		await toggle.click();
		await expect(dock).toBeHidden();
	}
	for (const mode of ['brand', 'sites', 'prototype']) {
		await commands.runCommand(`sessions.artifacts.open.${mode}`);
		await expect(editor.locator(`[data-artifact-mode="${mode}"]:visible`)).toBeVisible();
		await showProperties.click();
		const pane = dock.locator(`[data-view-id="workbench.sessions.auxiliaryBar.${mode}Properties.view"]`);
		await expect(pane).toBeVisible();
		await expect(pane.locator('.ash-design-resources')).toBeVisible();
		await expect(pane.locator('.ash-design-guide-row')).toHaveCount(mode === 'prototype' ? 0 : 1);
		await expect(pane.locator('.ash-prototype-properties')).toHaveCount(mode === 'prototype' ? 1 : 0);
		if (mode === 'prototype') {
			await expect(pane.locator('details.ash-design-property-section').first()).toHaveClass(/ash-prototype-properties/u);
		}
		await expect(header.getByRole('heading')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Close editor' })).toBeVisible();
	}
	await commands.runCommand('workbench.action.document.new');
	await expect(editor.locator('.stanza-arkdown-prose:visible')).toBeVisible();
	await expect(conversation).toBeVisible();
	await expect(properties).toBeHidden();
	const close = page.getByRole('button', { name: 'Close editor' });
	await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
	await expect.poll(() => row.evaluate(element => getComputedStyle(element, '::after').borderBottomStyle)).toBe('solid');
	await close.press('Enter');
	await expect(conversation).toBeVisible();
	await expect(header).toHaveCount(0);
});

test('Artifact titlebar exports, maximizes and closes the editor beside the sidebar', { tag: ['@artifact-examples', '@zh-CN'] }, async ({ page }, testInfo) => {
	const navigation = page.locator('[data-part="sidebar"]');
	const conversation = page.locator('[data-part="sessions"]');
	const editor = page.locator('[data-part="editor"]');
	const row = editor.locator('.ash-editor-group-header:has(.ash-artifact-editor-header:visible)');
	const header = row.locator('.ash-artifact-editor-header:visible');
	const maximize = page.locator('[data-part="titlebar"]').getByRole('button', { name: '最大化编辑区域' });
	const restore = page.locator('[data-part="titlebar"]').getByRole('button', { name: '还原分栏' });
	const close = page.locator('[data-part="titlebar"]').getByRole('button', { name: '关闭编辑区域' });
	const home = navigation.getByRole('button', { name: 'Artifacts', exact: true });
	const slides = page.locator('.ash-artifacts-work-grid .ash-artifacts-card.slides');
	await home.click();
	await slides.click();
	await expect(header.getByRole('heading')).toBeVisible();
	const title = header.getByRole('button', { name: '作品菜单' });
	await expect(header.getByRole('button', { name: '显示画布属性' })).toBeVisible();
	const icon = header.locator('[data-artifact-kind="slides"] [data-ash-icon-id="slides"]');
	await expect(icon).toBeVisible();
	await expect(icon).not.toHaveCSS('color', await header.getByRole('heading').evaluate(node => getComputedStyle(node).color));
	await expect(header.getByRole('heading', { name: '工作室发布' })).toHaveCSS('font-weight', '400');
	await expect(title.locator('[data-ash-icon-id="toolbar-more"]')).toBeVisible();
	await expect(title.locator('.ash-dropdown-menu-indicator')).toBeHidden();
	await title.press('Shift+F10');
	const actions = page.getByRole('menu').getByRole('menuitem');
	await expect(actions).toHaveCount(7);
	for (const [index, name] of ['复制链接', '导出', '版本历史', '在新窗口中打开', '固定到侧栏', '重命名', '删除…'].entries()) {
		await expect(actions.nth(index)).toHaveAccessibleName(name);
		const icon = actions.nth(index).locator('.ash-menu-leading-slot .ash-menu-action-icon');
		await expect(icon).toBeVisible();
		const iconBounds = await icon.boundingBox();
		const labelBounds = await actions.nth(index).locator('.ash-button-label').boundingBox();
		expect(iconBounds!.x + iconBounds!.width).toBeLessThanOrEqual(labelBounds!.x);
	}
	await expect(title).toHaveAttribute('aria-expanded', 'true');
	await page.screenshot({ path: testInfo.outputPath('artifact-title-menu-zh-CN.png') });
	const exportMenu = page.getByRole('menuitem', { name: '导出', exact: true });
	await exportMenu.press('ArrowRight');
	await expect(page.getByRole('menuitem', { name: '导出可编辑副本' })).toBeFocused();
	await expect(page.getByRole('menuitem', { name: '导出 SVG' })).toBeVisible();
	await page.keyboard.press('ArrowLeft');
	await expect(exportMenu).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(title).toBeFocused();
	await expect(title).toHaveAttribute('aria-expanded', 'false');
	await expect(conversation).toBeVisible();
	const sidebar = (await navigation.boundingBox())!;
	const split = (await conversation.boundingBox())!;
	const artifact = (await editor.boundingBox())!;
	await expect.poll(async () => Math.abs((await row.boundingBox())!.x - artifact.x)).toBeLessThan(1);
	expect((await header.getByRole('heading').boundingBox())!.x).toBeLessThan((await title.boundingBox())!.x);
	expect((await title.boundingBox())!.y).toBeGreaterThan((await maximize.boundingBox())!.y);
	expect((await maximize.boundingBox())!.x).toBeLessThan((await close.boundingBox())!.x);

	await maximize.focus();
	await expect(maximize).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(conversation).toBeHidden();
	await expect(restore).toBeFocused();
	expect(await navigation.boundingBox()).toEqual(sidebar);
	const expanded = (await editor.boundingBox())!;
	expect(expanded.x).toBeCloseTo(sidebar.x + sidebar.width, 0);
	expect(expanded.width).toBeCloseTo(artifact.width + split.width, 0);
	await expect.poll(async () => Math.abs((await row.boundingBox())!.x - expanded.x)).toBeLessThan(1);
	await page.screenshot({ path: testInfo.outputPath('artifact-maximized-zh-CN.png') });
	await restore.press('Enter');
	await expect(conversation).toBeVisible();
	await expect(maximize).toBeFocused();
	expect(await conversation.boundingBox()).toEqual(split);
	await maximize.press('Enter');
	await close.press('Enter');
	await expect(conversation).toBeVisible();
	await expect(header).toHaveCount(0);
	await expect.poll(() => conversation.evaluate(part => part.contains(part.ownerDocument.activeElement))).toBe(true);
	await home.click();
	await slides.click();
	await expect(maximize).toBeVisible();
	await expect(conversation).toBeVisible();
});

test('Saved artifact title actions keep the same document across link, pin, rename, pop out and delete', { tag: '@artifact-examples' }, async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	const header = page.locator('.ash-artifact-editor-header:visible');
	const title = header.getByRole('heading');
	const menu = header.getByRole('button', { name: 'Artifact menu' });
	const sidebar = page.locator('.ash-sessions-activity-content');
	const home = sidebar.getByRole('button', { name: 'Artifacts', exact: true });
	const chooseAction = async (name: string) => {
		await menu.click();
		await page.getByRole('menuitem', { name, exact: true }).click();
	};
	await home.click();
	await page.locator('.ash-artifacts-work-grid .ash-artifacts-card.slides').click();
	await expect(title).toHaveText('Studio launch');
	await chooseAction('Copy link');
	const link = await page.evaluate(() => navigator.clipboard.readText());
	expect(link).toMatch(/^ash:\/\/artifact\/open\/canvas\//u);
	await chooseAction('Pin to sidebar');
	await expect(sidebar.getByRole('button', { name: 'Studio launch', exact: true })).toBeVisible();
	await chooseAction('Rename');
	const rename = header.getByRole('textbox', { name: 'Rename artifact' });
	await expect(rename).toBeFocused();
	await rename.press('Escape');
	await expect(menu).toBeFocused();
	await title.dblclick();
	await expect(rename).toBeFocused();
	await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toBeHidden();
	await rename.fill('Release deck');
	await rename.press('Enter');
	await expect(title).toHaveText('Release deck');
	const pin = sidebar.getByRole('button', { name: 'Release deck', exact: true });
	await expect(pin).toBeVisible();
	await expect(pin.locator('.ash-icon-slides')).toHaveCSS('color', await header.locator('.ash-icon-slides').evaluate(icon => getComputedStyle(icon).color));
	await page.getByRole('button', { name: 'Close editor', exact: true }).click();
	const composer = page.locator('[data-part="sessions"] .stanza-editor-input:visible');
	await composer.focus();
	await page.keyboard.insertText(link);
	const linkText = page.locator('[data-part="sessions"] .stanza-editor').getByText('ash://artifact/open/', { exact: false });
	await linkText.click({ modifiers: ['ControlOrMeta'], position: { x: 12, y: 8 } });
	await expect(title).toHaveText('Release deck');
	const workspace = page.locator('[data-artifact-mode="slides"]:visible');
	const pages = workspace.getByRole('combobox', { name: 'Pages' }).getByRole('option');
	await expect(pages).toHaveCount(2);
	await expect(workspace.getByText('Studio launch', { exact: true }).first()).toBeVisible();
	const popupOpening = page.waitForEvent('popup');
	await chooseAction('Open in new window');
	const popup = await popupOpening;
	await expect(page.getByRole('button', { name: 'Artifact is open in another window' })).toBeVisible();
	const popupWorkspace = popup.locator('[data-artifact-mode="slides"]:visible');
	const popupPages = popupWorkspace.getByRole('combobox', { name: 'Pages' }).getByRole('option');
	const popupCanvas = popupWorkspace.getByRole('region', { name: 'Design canvas', exact: true });
	await popupWorkspace.getByRole('button', { name: 'Add slide', exact: true }).click();
	await expect(popupPages).toHaveCount(3);
	await popupCanvas.press('ControlOrMeta+z');
	await expect(popupPages).toHaveCount(2);
	await popupCanvas.press('ControlOrMeta+Shift+z');
	await expect(popupPages).toHaveCount(3);
	await popup.getByRole('button', { name: 'Return to main window' }).click();
	await expect(pages).toHaveCount(3);
	await chooseAction('Delete…');
	const confirmation = page.getByRole('dialog').filter({ hasText: 'Delete artifact “Release deck”?' });
	await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(title).toHaveText('Release deck');
	await chooseAction('Delete…');
	await confirmation.getByRole('button', { name: 'Delete', exact: true }).click();
	await expect(page.locator('.ash-artifacts-home')).toBeVisible();
	await expect(header).toHaveCount(0);
	await expect(pin).toHaveCount(0);
	await expect(page.locator('.ash-artifacts-card').filter({ hasText: 'Release deck' })).toHaveCount(0);
});

async function openDesignLayers(page: Page): Promise<Locator> {
	await new QuickAccess(page).runCommand('workbench.sessions.sidebar.designLayers');
	return page.getByRole('tree', { name: 'Layers', exact: true });
}

async function openArtifactDetails(page: Page): Promise<Locator> {
	await page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Show Canvas Properties', exact: true }).click();
	return page.locator('[data-part="auxiliarybar"]');
}

test('Sessions Prototype expressions, ordered conditional actions and custom springs run without changing variables', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.prototype');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page);
	const prototype = properties.locator('.ash-prototype-properties'), resources = properties.locator('.ash-design-resources');
	const workspace = page.locator('.ash-artifacts-workspace[data-artifact-mode="prototype"]'), layers = await openDesignLayers(page);
	for (const name of ['Home', 'Cart', 'Empty', 'Confirmation']) {
		await workspace.getByRole('button', { name: 'Add screen', exact: true }).click();
		const input = properties.getByRole('textbox', { name: 'Layer name', exact: true }); await input.fill(name); await input.press('Tab');
	}
	await layers.getByRole('treeitem', { name: 'Home', exact: true }).click();
	await resources.locator(':scope > summary').click(); await resources.locator('[data-resource-section="variables"] > summary').click();
	await resources.getByRole('button', { name: 'Create collection', exact: true }).click();
	await resources.getByRole('combobox', { name: 'Variable type', exact: true }).selectOption('number');
	await resources.getByRole('button', { name: 'Create variable', exact: true }).click();
	const name = resources.getByRole('textbox', { name: 'Variable name', exact: true }); await name.fill('count'); await name.press('Tab');
	const initial = resources.getByRole('spinbutton', { name: 'Default: value', exact: true }); await initial.fill('0'); await initial.press('Tab');
	await resources.locator(':scope > summary').click();
	const control = (key: string) => prototype.locator(`[data-prototype-control="${key}"]`);
	const choose = async (key: string, value: string): Promise<void> => { await control(key).selectOption(value); };
	const field = async (key: string, value: string): Promise<void> => { await control(key).fill(value); await control(key).press('Tab'); };
	await control('add').click(); await choose('actions.0.action', 'setVariable'); await field('actions.0.value', 'count + 1');
	await control('actions.add').click(); await choose('actions.1.action', 'conditional'); await field('actions.1.branch.0.condition', 'count == 1');
	await control('actions.1.branch.0.add').click(); await choose('actions.1.branch.0.0.action', 'navigate'); await control('actions.1.branch.0.0.destination').selectOption({ label: 'Cart' });
	await choose('actions.1.branch.0.0.transition', 'smart'); await choose('actions.1.branch.0.0.easing', 'spring'); await field('actions.1.branch.0.0.mass', '1.5'); await field('actions.1.branch.0.0.damping', '14');
	await expect(prototype.getByRole('img', { name: /Spring curve/u })).toBeVisible();
	await control('actions.1.branch.0.0.damping').focus(); await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/animations run in sequence.*Custom spring/u); await page.keyboard.press('Escape');
	await control('actions.1.branch.0.0.mass').scrollIntoViewIfNeeded(); await page.screenshot({ path: testInfo.outputPath('prototype-custom-spring.png') });
	await control('actions.1.branch.1.add').click(); await choose('actions.1.branch.1.0.action', 'navigate'); await control('actions.1.branch.1.0.destination').selectOption({ label: 'Empty' });
	await control('actions.add').click(); await choose('actions.2.action', 'overlay'); await control('actions.2.destination').selectOption({ label: 'Confirmation' });
	const homeId = await canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]').nth(0).getAttribute('data-shape-id');
	const cartId = await control('actions.1.branch.0.0.destination').inputValue(), emptyId = await control('actions.1.branch.1.0.destination').inputValue(), confirmationId = await control('actions.2.destination').inputValue();
	await workspace.getByRole('button', { name: 'Preview flow', exact: true }).click();
	const preview = canvas.getByRole('region', { name: 'Prototype preview', exact: true }), scene = preview.locator('.ash-prototype-preview-scene');
	const activate = async (): Promise<void> => { await preview.getByRole('button', { name: /Home: On click/u }).focus(); await page.keyboard.press('Enter'); await expect(scene).toHaveAttribute('data-screen-id', confirmationId); };
	await activate(); await expect(scene.locator(':scope > svg')).toHaveAttribute('data-shape-id', cartId);
	await preview.focus(); await page.keyboard.press('Escape'); await preview.getByRole('button', { name: 'Back', exact: true }).click(); await expect(scene).toHaveAttribute('data-screen-id', homeId!);
	await activate(); await expect(scene.locator(':scope > svg')).toHaveAttribute('data-shape-id', emptyId);
	await preview.getByRole('button', { name: 'Restart flow', exact: true }).click(); await activate(); await expect(scene.locator(':scope > svg')).toHaveAttribute('data-shape-id', cartId);
	await preview.getByRole('button', { name: 'Close preview', exact: true }).click();
	await control('actions.0.down').click(); await page.emulateMedia({ reducedMotion: 'reduce' });
	await workspace.getByRole('button', { name: 'Preview flow', exact: true }).click(); await activate(); await expect(scene.locator(':scope > svg')).toHaveAttribute('data-shape-id', emptyId);
	await preview.getByRole('button', { name: 'Close preview', exact: true }).click(); await canvas.press('ControlOrMeta+z');
	await field('actions.1.branch.0.condition', 'count + true'); await expect(control('actions.1.branch.0.condition')).toHaveAttribute('aria-invalid', 'true');
	await field('actions.1.branch.0.condition', 'count == 1'); await control('actions.1.branch.0.condition').scrollIntoViewIfNeeded(); await page.screenshot({ path: testInfo.outputPath('prototype-conditional-actions.png') });
	await resources.locator(':scope > summary').click(); await expect(resources.getByRole('spinbutton', { name: 'Default: value', exact: true })).toHaveValue('0');
});

test('Sessions Prototype connects screens by dragging and plays transitions, branches and overlays', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.prototype');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	const properties = await openArtifactDetails(page);
	const prototype = properties.locator('.ash-prototype-properties');
	const layers = await openDesignLayers(page);
	const workspace = page.locator('.ash-artifacts-workspace[data-artifact-mode="prototype"]');
	for (const name of ['Home', 'Detail']) {
		await workspace.getByRole('button', { name: 'Add screen', exact: true }).click();
		const input = properties.getByRole('textbox', { name: 'Layer name', exact: true }); await input.fill(name); await input.press('Tab');
		for (const [field, value] of [['Width', '180'], ['Height', '300']]) { const size = properties.getByRole('spinbutton', { name: field, exact: true }); await size.fill(value); await size.press('Tab'); }
	}
	await layers.getByRole('treeitem', { name: 'Home', exact: true }).click();
	await canvas.press('0');
	const roots = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
	const homeId = await roots.nth(0).getAttribute('data-shape-id'); const detailId = await roots.nth(1).getAttribute('data-shape-id');
	const handle = canvas.locator(`[data-prototype-handle="${homeId}"]`);
	const from = await handle.boundingBox(); const to = await roots.nth(1).boundingBox(); expect(from).not.toBeNull(); expect(to).not.toBeNull();
	await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2); await page.mouse.down(); await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 8 }); await page.mouse.up();
	await expect(prototype.getByRole('combobox', { name: 'Destination', exact: true })).toHaveValue(detailId!);
	await expect(canvas.locator('.ash-prototype-connections > path')).toHaveCount(2);
	await canvas.press('Escape'); await page.mouse.click((from!.x + from!.width / 2 + to!.x) / 2, from!.y + from!.height / 2);
	await expect(prototype.getByRole('combobox', { name: 'Destination', exact: true })).toHaveValue(detailId!);
	await prototype.getByRole('combobox', { name: 'Transition', exact: true }).selectOption('smart');
	const duration = prototype.getByRole('spinbutton', { name: 'Duration (ms)', exact: true }); await duration.fill('200'); await duration.press('Tab');
	await prototype.getByRole('combobox', { name: 'Easing', exact: true }).focus(); await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Smart animate matches layer names and hierarchy/u); await page.keyboard.press('Escape');
	await page.screenshot({ path: testInfo.outputPath('prototype-connections.png') });
	await workspace.getByRole('button', { name: 'Preview flow', exact: true }).click();
	const preview = canvas.getByRole('region', { name: 'Prototype preview', exact: true }); const scene = preview.locator('.ash-prototype-preview-scene');
	await expect(scene).toHaveAttribute('data-screen-id', homeId!);
	await preview.getByRole('button', { name: /Home: On click/u }).focus(); await page.keyboard.press('Enter');
	await expect(scene).toHaveAttribute('data-screen-id', detailId!);
	await preview.getByRole('button', { name: 'Back', exact: true }).click(); await expect(scene).toHaveAttribute('data-screen-id', homeId!);
	await preview.getByRole('button', { name: 'Close preview', exact: true }).click();
	await prototype.getByRole('combobox', { name: 'Action', exact: true }).selectOption('overlay');
	await prototype.getByRole('combobox', { name: 'Transition', exact: true }).selectOption('dissolve');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await workspace.getByRole('button', { name: 'Preview flow', exact: true }).click(); await preview.getByRole('button', { name: /Home: On click/u }).click();
	await expect(scene).toHaveAttribute('data-screen-id', detailId!); await preview.focus(); await page.keyboard.press('Escape');
	await expect(scene).toHaveAttribute('data-screen-id', homeId!); await expect(preview).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('prototype-preview.png') });
	await page.keyboard.press('Escape'); await expect(preview).toBeHidden();
	await canvas.press('ControlOrMeta+z'); await expect(prototype.getByRole('combobox', { name: 'Transition', exact: true })).toHaveValue('smart');
});

test('Sessions Prototype Change to previews interactive component variants without editing the instance', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	const properties = await openArtifactDetails(page); const prototype = properties.locator('.ash-prototype-properties');
	const layers = await openDesignLayers(page);
	const field = async (name: string, value: string): Promise<void> => { const input = properties.getByRole('textbox', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 200, y: 100 } }); await page.keyboard.press('Escape'); await field('Text content', 'Off'); await canvas.press('ControlOrMeta+Alt+k'); await field('Layer name', 'Toggle');
	await properties.getByRole('button', { name: 'Add variant', exact: true }).click();
	await layers.getByRole('treeitem', { name: 'Off', exact: true }).first().click(); await field('Text content', 'On');
	await layers.getByRole('treeitem', { name: 'Main component: Toggle', exact: true }).last().click();
	await prototype.locator(':scope > summary').click(); await prototype.getByRole('button', { name: 'Add interaction', exact: true }).click();
	await expect(prototype.getByRole('combobox', { name: 'Action', exact: true })).toHaveValue('changeTo');
	await properties.getByRole('button', { name: 'Create instance', exact: true }).click();
	await prototype.getByRole('button', { name: 'Prototype preview', exact: true }).click();
	const preview = canvas.getByRole('region', { name: 'Prototype preview', exact: true });
	await expect(preview.locator('[data-artifact-canvas-text]')).toHaveText('Off');
	await preview.getByRole('button', { name: /Toggle: On click/u }).focus(); await page.keyboard.press('Enter');
	await expect(preview.locator('[data-artifact-canvas-text]')).toHaveText('On');
	await page.screenshot({ path: testInfo.outputPath('prototype-component.png') });
	await preview.getByRole('button', { name: 'Close preview', exact: true }).click();
	await expect(properties.getByRole('combobox', { name: 'Variant: State', exact: true })).toHaveValue('Variant 1');
});

test('Sessions Design resources bind variable modes and reuse styles with keyboard controls', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const properties = await openArtifactDetails(page);
	const resources = properties.locator('.ash-design-resources');
	const field = async (name: string, value: string): Promise<void> => { const input = resources.getByRole('textbox', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	await canvas.press('r');
	await resources.locator(':scope > summary').focus(); await page.keyboard.press('Enter');
	await resources.locator('[data-resource-section="variables"] > summary').click();
	await resources.getByRole('button', { name: 'Create collection', exact: true }).click(); await field('Collection name', 'Theme');
	await resources.getByRole('button', { name: 'Add mode', exact: true }).click(); await field('Mode name: Mode', 'Dark');
	await resources.getByRole('button', { name: 'Create variable', exact: true }).click(); await field('Variable name', 'Brand');
	await field('Default: value', '#6688cc'); await field('Dark: value', '#223355');
	await resources.locator('[data-resource-section="variables"] > summary').click();
	await resources.locator('[data-resource-section="bindings"] > summary').click();
	await resources.getByRole('combobox', { name: 'Variable', exact: true }).selectOption({ label: 'Brand' });
	await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#6688cc');
	await resources.getByRole('combobox', { name: 'Theme mode', exact: true }).selectOption({ label: 'Dark' });
	await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#223355');
	await resources.locator('[data-resource-section="styles"] > summary').click();
	await resources.getByRole('button', { name: 'Create style from selection', exact: true }).click(); await field('Style name', 'Surface');
	await resources.locator('[data-resource-section="variables"] > summary').click(); await field('Dark: value', '#884466');
	await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#884466');
	await resources.locator('[data-resource-section="variables"] > summary').click();
	await canvas.press('ControlOrMeta+z'); await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#223355');
	await resources.getByRole('combobox', { name: 'Apply style', exact: true }).focus(); await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Variables support color, number, string and boolean/u);
	await page.keyboard.press('Escape'); await expect(resources.getByRole('combobox', { name: 'Apply style', exact: true })).toBeFocused();
	await resources.locator('[data-resource-section="bindings"] > summary').scrollIntoViewIfNeeded();
	await page.screenshot({ path: testInfo.outputPath('design-resources.png') });
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Code', exact: true }).click();
	const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	expect(code).toContain('"resources"'); expect(code).toContain('"styleBindings"'); expect(code).toContain('Surface'); expect(code).toContain('Brand');
});

test('Sessions Design components inherit overrides and switch variants with keyboard-accessible controls', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const properties = await openArtifactDetails(page);
	const layers = await openDesignLayers(page);
	const field = async (name: string, value: string): Promise<void> => { const input = properties.getByRole('textbox', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 200, y: 100 } }); await page.keyboard.press('Escape'); await field('Text content', 'Default label');
	await canvas.press('ControlOrMeta+Alt+k'); await field('Layer name', 'Button');
	await properties.getByRole('button', { name: 'Add variant', exact: true }).click();
	await field('Value: State', 'Hover');
	await properties.getByRole('button', { name: 'Add variant property', exact: true }).click();
	await field('Property name: Property 2', 'Size');
	await properties.getByRole('button', { name: 'Create instance', exact: true }).click();
	await expect(properties.getByRole('combobox', { name: 'Variant: State', exact: true })).toHaveValue('Hover');
	await layers.getByRole('treeitem', { name: 'Default label', exact: true }).first().click();
	await field('Text content', 'My instance');
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toBeDisabled();
	await layers.getByRole('treeitem', { name: 'Instance: Button', exact: true }).click();
	await properties.getByRole('combobox', { name: 'Variant: State', exact: true }).selectOption({ value: 'Variant 1' });
	await expect(canvas.locator('.ash-sessions-design-shapes [data-artifact-canvas-text]')).toContainText(['Default label', 'Default label', 'My instance']);
	await canvas.press('-'); await canvas.press('-');
	await properties.getByRole('combobox', { name: 'Variant: State', exact: true }).scrollIntoViewIfNeeded();
	await page.screenshot({ path: testInfo.outputPath('design-components.png') });
	await properties.getByRole('button', { name: 'Reset all overrides', exact: true }).click();
	await expect(canvas.locator('.ash-sessions-design-shapes [data-artifact-canvas-text]')).toContainText(['Default label', 'Default label', 'Default label']);
	await canvas.press('ControlOrMeta+z'); await canvas.press('ControlOrMeta+Alt+b');
	await expect(layers.getByRole('treeitem', { name: 'Instance: Button', exact: true })).toHaveCount(0);
	await expect(canvas.locator('.ash-sessions-design-shapes [data-artifact-canvas-text]')).toContainText(['Default label', 'Default label', 'My instance']);
	await canvas.press('ControlOrMeta+z');
	await expect(layers.getByRole('treeitem', { name: 'Instance: Button', exact: true })).toBeVisible();
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Code', exact: true }).click();
	const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	expect(code).toContain('"componentId"'); expect(code).toContain('"overrides"'); expect(code).toContain('My instance');
});

test('Sessions Artifacts Slides presents reordered pages and Brand undoes an entire variant batch', async ({ page }) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	const creator = page.locator('.ash-artifacts');
	await new QuickAccess(page).runCommand('sessions.artifacts.open.slides');
	const slides = creator.locator('[data-artifact-mode="slides"].ash-artifacts-workspace');
	await slides.getByRole('button', { name: 'Add slide', exact: true }).click();
	await slides.getByRole('button', { name: 'Add slide', exact: true }).click();
	const selected = await slides.getByRole('combobox', { name: 'Pages', exact: true }).inputValue();
	await slides.getByRole('button', { name: 'Move slide earlier', exact: true }).click();
	await expect(slides.getByRole('combobox', { name: 'Pages', exact: true }).locator('option').first()).toHaveAttribute('value', selected);
	await slides.getByRole('button', { name: 'Present', exact: true }).click();
	const preview = slides.getByRole('region', { name: 'Presentation preview' });
	await expect(preview).toBeFocused();
	await expect(preview.getByRole('status')).toHaveText('1 of 2');
	await preview.press('ArrowRight');
	await expect(preview.getByRole('status')).toHaveText('2 of 2');
	await preview.press('Escape');
	await expect(preview).toBeHidden();
	await expect(slides.getByRole('combobox', { name: 'Pages', exact: true })).toBeFocused();
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.brand');
	const brand = creator.locator('.ash-artifacts-workspace:visible');
	await brand.getByRole('button', { name: 'Square asset', exact: true }).click();
	await brand.getByRole('button', { name: 'Create size variants', exact: true }).click();
	const canvas = brand.getByRole('region', { name: 'Design canvas' });
	await expect(canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]')).toHaveCount(4);
	await canvas.press('ControlOrMeta+z');
	await expect(canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]')).toHaveCount(1);
});

test('Sessions Prototype scrolls with wheel, drag and keyboard, pins layers and animates Scroll to', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.prototype');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page), layers = await openDesignLayers(page);
	const workspace = page.locator('.ash-artifacts-workspace[data-artifact-mode="prototype"]'), prototype = properties.locator('.ash-prototype-properties');
	const text = async (name: string, value: string): Promise<void> => { const input = properties.getByRole('textbox', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	const number = async (name: string, value: string): Promise<void> => { const input = properties.getByRole('spinbutton', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	await workspace.getByRole('button', { name: 'Add screen', exact: true }).click(); await text('Layer name', 'Scrolling page');
	for (const [name, x, y, width, height] of [['Jump to footer', '20', '10', '100', '40'], ['Sticky heading', '150', '90', '130', '40'], ['Footer', '20', '900', '260', '60']]) {
		await canvas.press('r'); await text('Layer name', name); await number('X', x); await number('Y', y); await number('Width', width); await number('Height', height);
	}
	await layers.getByRole('treeitem', { name: 'Scrolling page', exact: true }).click(); await number('Width', '300'); await number('Height', '300');
	await prototype.getByRole('combobox', { name: 'Overflow scrolling', exact: true }).selectOption('vertical');
	await layers.getByRole('treeitem', { name: 'Sticky heading', exact: true }).click(); await prototype.getByRole('combobox', { name: 'Scroll position', exact: true }).selectOption('sticky');
	await layers.getByRole('treeitem', { name: 'Jump to footer', exact: true }).click(); await prototype.getByRole('combobox', { name: 'Scroll position', exact: true }).selectOption('fixed');
	await prototype.getByRole('button', { name: 'Add interaction', exact: true }).click();
	await prototype.getByRole('combobox', { name: 'Action', exact: true }).selectOption('scrollTo'); await prototype.getByRole('combobox', { name: 'Destination', exact: true }).selectOption({ label: 'Footer' });
	await prototype.getByRole('combobox', { name: 'Transition', exact: true }).selectOption('scroll'); await number('Duration (ms)', '250');
	const footerId = await prototype.getByRole('combobox', { name: 'Destination', exact: true }).inputValue();
	await workspace.getByRole('button', { name: 'Preview flow', exact: true }).click();
	const preview = canvas.getByRole('region', { name: 'Prototype preview', exact: true }), scene = preview.locator('.ash-prototype-preview-scene'), frame = scene.locator(':scope > svg');
	const bounds = await frame.locator(':scope > rect').first().boundingBox(); expect(bounds).not.toBeNull();
	await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height * 0.8); await page.mouse.wheel(0, 180);
	await expect.poll(async () => Number(await frame.getAttribute('data-scroll-y'))).toBeGreaterThan(0);
	await frame.focus(); await page.keyboard.press('End'); await expect(frame).toHaveAttribute('data-scroll-y', '660');
	await expect(scene.locator(`[data-shape-id="${footerId}"]`)).toHaveAttribute('y', '240');
	await page.keyboard.press('Home'); await expect(frame).toHaveAttribute('data-scroll-y', '0');
	await page.mouse.move(bounds!.x + bounds!.width * 0.8, bounds!.y + bounds!.height * 0.8); await page.mouse.down(); await page.mouse.move(bounds!.x + bounds!.width * 0.8, bounds!.y + bounds!.height * 0.45, { steps: 6 }); await page.mouse.up();
	await expect.poll(async () => Number(await frame.getAttribute('data-scroll-y'))).toBeGreaterThan(50);
	await preview.getByRole('button', { name: /Jump to footer: On click/u }).focus(); await page.keyboard.press('Enter'); await expect(frame).toHaveAttribute('data-scroll-y', '660');
	await expect(preview.getByRole('button', { name: /Jump to footer: On click/u })).toHaveAttribute('y', '10');
	await page.screenshot({ path: testInfo.outputPath('prototype-scrolling.png') });
	await preview.getByRole('button', { name: 'Restart flow', exact: true }).click(); await expect(frame).toHaveAttribute('data-scroll-y', '0');
	await preview.getByRole('button', { name: 'Close preview', exact: true }).click();
	await layers.getByRole('treeitem', { name: 'Footer', exact: true }).click(); await expect(properties.getByRole('spinbutton', { name: 'Y', exact: true })).toHaveValue('900');
	await layers.getByRole('treeitem', { name: 'Jump to footer (Fixed)', exact: true }).click();
	await prototype.getByRole('combobox', { name: 'Scroll position', exact: true }).focus(); await page.keyboard.press('Alt+F1'); await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Sticky layers stop at the top.*Reset scroll position/u); await page.keyboard.press('Escape');
});

test('Sessions Design composites fill order, opacity and plus darker against the backdrop', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click(); await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page);
	const field = async (name: string, value: string): Promise<void> => { const input = properties.getByRole('spinbutton', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	await canvas.press('r'); await field('X', '100'); await field('Y', '100'); await field('Width', '200'); await field('Height', '160'); await paintColor(page, '#808080');
	await canvas.press('ControlOrMeta+d'); await field('X', '100'); await field('Y', '100'); await paintColor(page, '#c0c0c0');
	const fillBlend = properties.getByRole('combobox', { name: 'Fill blend mode', exact: true }), layerBlend = properties.getByRole('combobox', { name: 'Layer blend mode', exact: true });
	const rect = canvas.locator('.ash-sessions-design-shapes > [data-shape-id]').first(); const box = await rect.boundingBox(); expect(box).toBeTruthy();
	const color = () => paintPixel(page, box!.x + box!.width * .4, box!.y + box!.height * .7);
	const expectGray = async (expected: number) => { await expect.poll(async () => (await color()).slice(0, 3).every(value => Math.abs(value - expected) <= 2)).toBe(true); };
	await fillBlend.selectOption('multiply'); await expectGray(96);
	await layerBlend.selectOption('normal'); await expectGray(192); await layerBlend.selectOption('pass-through');
	await fillBlend.selectOption('plus-darker'); await expectGray(65); await layerBlend.selectOption('normal'); await expectGray(192); await layerBlend.selectOption('pass-through'); await field('Paint opacity (%)', '50'); await expectGray(96);
	await field('Paint opacity (%)', '100'); await fillBlend.selectOption('normal'); await field('Layer opacity (%)', '50'); await expectGray(160); await field('Layer opacity (%)', '100'); await layerBlend.selectOption('plus-darker'); await expectGray(65); await layerBlend.selectOption('pass-through');
	await properties.getByRole('button', { name: 'Add fill', exact: true }).click(); await paintColor(page, '#ff0000'); await field('Paint opacity (%)', '100');
	await expect.poll(async () => (await color()).slice(0, 3)).toEqual([255, 0, 0]);
	await properties.getByRole('button', { name: 'Move fill down', exact: true }).click(); await expectGray(192); await properties.getByRole('button', { name: 'Move fill up', exact: true }).click();
	await properties.getByRole('checkbox', { name: 'Fill visible', exact: true }).uncheck(); await expectGray(192);
	await properties.getByRole('button', { name: 'Remove fill', exact: true }).click(); await properties.getByRole('button', { name: 'Remove fill', exact: true }).click(); await expectGray(128);
	await canvas.press('ControlOrMeta+z'); await expectGray(192); await fillBlend.selectOption('plus-darker'); await expectGray(65);
	await page.screenshot({ path: testInfo.outputPath('design-paint-blend.png') });
	await canvas.getByRole('button', { name: 'Code', exact: true }).click(); const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	const preview = await page.context().newPage(); try { await preview.setContent(code); expect((await paintPixel(preview, 80, 112)).slice(0, 3)).toEqual([65, 65, 65]); } finally { await preview.close(); }
});

test('Sessions Design paints editable text gradients and exports matching blended glyphs', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click(); await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page);
	await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 100, y: 100 } }); await page.keyboard.press('Escape');
	const content = properties.getByRole('textbox', { name: 'Text content', exact: true }); await content.fill('MMMMMM'); await content.press('Tab');
	const size = properties.getByRole('spinbutton', { name: 'Font size', exact: true }); await size.fill('72'); await size.press('Tab');
	await paintColor(page, '#ff0000'); await properties.getByRole('combobox', { name: 'Fill type', exact: true }).selectOption('linear');
	await properties.getByRole('combobox', { name: 'Gradient stop', exact: true }).selectOption({ index: 1 }); await paintColor(page, '#0000ff');
	await canvas.press('Escape');
	const colors = async (preview: Page) => { const png = await preview.screenshot(); return preview.evaluate(async png => { const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode(); const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height; const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0); const data = context.getImageData(0, 0, canvas.width, canvas.height).data; let red = 0, blue = 0; for (let i = 0; i < data.length; i += 4) { if (data[i] > 150 && data[i + 1] < 50 && data[i + 2] < 100) { red++; } if (data[i + 2] > 150 && data[i + 1] < 50 && data[i] < 100) { blue++; } } return { red, blue }; }, png.toString('base64')); };
	const painted = await colors(page); expect(painted.red).toBeGreaterThan(200); expect(painted.blue).toBeGreaterThan(200);
	await page.screenshot({ path: testInfo.outputPath('design-gradient-text.png') });
	for (const blend of ['normal', 'plus-darker']) {
		await properties.getByRole('combobox', { name: 'Fill blend mode', exact: true }).selectOption(blend);
		await canvas.getByRole('button', { name: 'Code', exact: true }).click(); const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
		const preview = await page.context().newPage(); try { await preview.setContent(code); await expect.poll(async () => (await colors(preview)).red).toBeGreaterThan(200); expect((await colors(preview)).blue).toBeGreaterThan(200); } finally { await preview.close(); }
		await canvas.getByRole('button', { name: 'Design', exact: true }).click();
	}
});

test('Sessions Design pen closes paths, inserts exact curve nodes and outlines strokes', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page);
	const viewport = canvas.locator('.ash-canvas-viewport');
	await canvas.press('p'); await viewport.click({ position: { x: 120, y: 120 } }); await viewport.click({ position: { x: 280, y: 120 } }); await viewport.click({ position: { x: 200, y: 260 } }); await viewport.click({ position: { x: 120, y: 120 } });
	const artwork = canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]');
	await expect(artwork).toHaveCount(1); await expect(properties.getByRole('checkbox', { name: 'Closed path', exact: true })).toBeChecked();
	await canvas.press('ControlOrMeta+z'); await expect(artwork).toHaveCount(0); await canvas.press('ControlOrMeta+Shift+z'); await expect(artwork).toHaveCount(1);
	await canvas.press('v'); await canvas.press('Tab'); await canvas.press('Enter');
	await properties.getByRole('button', { name: 'Make smooth', exact: true }).click();
	const nodeCount = await properties.getByRole('combobox', { name: 'Path node', exact: true }).locator('option').count();
	const before = await artwork.evaluate(node => (node as SVGPathElement).getTotalLength());
	const point = await artwork.evaluate(node => { const path = node as SVGPathElement; const point = path.getPointAtLength(path.getTotalLength() * .15).matrixTransform(path.getScreenCTM()!); return { x: point.x, y: point.y }; });
	await canvas.press('p'); await page.mouse.click(point.x, point.y);
	await expect(properties.getByRole('combobox', { name: 'Path node', exact: true }).locator('option')).toHaveCount(nodeCount + 1);
	expect(Math.abs(await artwork.evaluate(node => (node as SVGPathElement).getTotalLength()) - before)).toBeLessThan(.02);
	await canvas.press('v'); await canvas.press('ControlOrMeta+a');
	const layerX = await properties.getByRole('spinbutton', { name: 'X', exact: true }).inputValue(); await canvas.press('ArrowRight');
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue(layerX);
	await properties.getByRole('checkbox', { name: 'Closed path', exact: true }).uncheck();
	const stroke = properties.getByRole('spinbutton', { name: 'Stroke width', exact: true }); await stroke.fill('12'); await stroke.press('Tab');
	await properties.getByRole('combobox', { name: 'Stroke cap', exact: true }).selectOption('round');
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click(); await expect(stroke).toHaveValue('0'); await expect(artwork).toHaveAttribute('fill', '#808080');
	await canvas.press('ControlOrMeta+z'); await expect(stroke).toHaveValue('12');
	await canvas.press('Alt+F1'); await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Alt\+Shift\+U\/S\/I\/E.*Original layers remain editable/u); await page.keyboard.press('Escape');
	await page.screenshot({ path: testInfo.outputPath('design-vector-path-tools.png') });
});

test('Sessions Design outlines square caps and dashed strokes as editable contours', async ({ page }) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page), viewport = canvas.locator('.ash-canvas-viewport');
	await canvas.press('p'); await viewport.click({ position: { x: 100, y: 150 } }); await viewport.click({ position: { x: 220, y: 150 } }); await canvas.press('Enter'); await canvas.press('v');
	const path = canvas.locator('.ash-sessions-design-shapes > path[data-shape-id]');
	const before = await path.evaluate(node => { const bounds = (node as SVGGraphicsElement).getBBox(); return { x: bounds.x, y: bounds.y }; });
	const stroke = properties.getByRole('spinbutton', { name: 'Stroke width', exact: true });
	await stroke.fill('12');
	await expect(canvas).not.toHaveClass(/\bdirty\b/u);
	await expect(stroke).toHaveValue('12');
	await stroke.press('Tab');
	await properties.getByRole('combobox', { name: 'Stroke cap', exact: true }).selectOption('square');
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click(); await expect(stroke).toHaveValue('0');
	const bounds = await path.evaluate(node => { const value = (node as SVGGraphicsElement).getBBox(); return { x: value.x, y: value.y, width: value.width, height: value.height }; });
	expect(bounds.x).toBeCloseTo(before.x - 6, 2); expect(bounds.y).toBeCloseTo(before.y - 6, 2); expect(bounds.width).toBeCloseTo(132, 2); expect(bounds.height).toBeCloseTo(12, 2);
	await canvas.press('ControlOrMeta+z');
	const dash = properties.getByRole('textbox', { name: 'Dash pattern', exact: true }); await dash.fill('12 6'); await dash.press('Tab');
	await properties.getByRole('combobox', { name: 'Stroke cap', exact: true }).selectOption('butt');
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click(); await expect(stroke).toHaveValue('0');
	await expect(properties.getByRole('combobox', { name: 'Contour', exact: true }).locator('option')).toHaveCount(7);
	await canvas.press('r'); await properties.getByRole('button', { name: 'Convert to path', exact: true }).click();
	await stroke.fill('12'); await stroke.press('Tab'); await dash.fill('12 6'); await dash.press('Tab');
	await properties.getByRole('button', { name: 'Outline stroke', exact: true }).click(); await expect(stroke).toHaveValue('0');
	await canvas.press('ControlOrMeta+z'); await expect(stroke).toHaveValue('12'); await expect(properties.getByRole('checkbox', { name: 'Closed path', exact: true })).toBeChecked();
});

test('Sessions Design background blur clips to ellipses, ignores previous blurs and exports the same backdrop', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true }), properties = await openArtifactDetails(page);
	const field = async (name: string, value: string): Promise<void> => { const input = properties.getByRole('spinbutton', { name, exact: true }); await input.fill(value); await input.press('Tab'); };
	await canvas.press('r'); await field('X', '100'); await field('Y', '100'); await field('Width', '240'); await field('Height', '160'); await paintColor(page, '#ffffff');
	await canvas.press('r'); await field('X', '100'); await field('Y', '100'); await field('Width', '120'); await field('Height', '160'); await paintColor(page, '#000000');
	await canvas.press('e'); await field('X', '120'); await field('Y', '120'); await field('Width', '200'); await field('Height', '120'); await paintColor(page, '#ffffff00');
	await properties.getByRole('button', { name: 'Add effect', exact: true }).click();
	await properties.getByRole('combobox', { name: 'Effect type', exact: true }).selectOption('background-blur'); await field('Effect blur', '24');
	const ellipse = canvas.locator('.ash-sessions-design-shapes > [data-shape-id]').last().locator('ellipse').last();
	const box = await ellipse.boundingBox(); expect(box).toBeTruthy();
	const sample = () => paintPixel(page, box!.x + 92, box!.y + 60);
	await expect.poll(async () => { const color = await sample(); return color[0] > 30 && color[0] < 110 && color[1] === color[0]; }).toBe(true);
	const before = (await sample())[0];
	await canvas.press('ControlOrMeta+d'); await field('X', '120'); await field('Y', '120');
	await expect.poll(async () => Math.abs((await sample())[0] - before)).toBeLessThanOrEqual(2);
	await expect.poll(async () => (await paintPixel(page, box!.x + 5, box!.y + 5)).slice(0, 3)).toEqual([0, 0, 0]);
	await page.screenshot({ path: testInfo.outputPath('design-background-blur.png') });
	await canvas.getByRole('button', { name: 'Code', exact: true }).click();
	const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	const preview = await page.context().newPage();
	try {
		await preview.setContent(code);
		const exported = await preview.locator('[data-design-kind="ellipse"]').last().boundingBox(); expect(exported).toBeTruthy();
		await expect.poll(async () => Math.abs((await paintPixel(preview, exported!.x + 92, exported!.y + 60))[0] - before)).toBeLessThanOrEqual(2);
		await preview.screenshot({ path: testInfo.outputPath('design-background-blur-export.png') });
	} finally { await preview.close(); }
});

test('Sessions Design shares color widgets and picker behavior for strokes and shadows', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	const properties = await openArtifactDetails(page);
	await canvas.press('p');
	await canvas.locator('.ash-canvas-viewport').click({ position: { x: 120, y: 140 } });
	await canvas.locator('.ash-canvas-viewport').click({ position: { x: 260, y: 220 } });
	await canvas.press('Enter');
	const stroke = properties.getByRole('textbox', { name: 'Stroke color', exact: true });
	await stroke.fill('336699'); await stroke.press('Enter');
	const alpha = properties.getByRole('spinbutton', { name: 'Stroke opacity (%)', exact: true });
	await alpha.fill('40'); await alpha.press('Enter');
	await expect(canvas.locator('path[data-shape-id]')).toHaveAttribute('stroke', '#33669966');
	await properties.getByRole('button', { name: 'Stroke color', exact: true }).click();
	await expect(page.getByRole('dialog', { name: /^Color picker/u })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(properties.getByRole('button', { name: 'Stroke color', exact: true })).toBeFocused();
	await stroke.locator('..').scrollIntoViewIfNeeded();
	await page.screenshot({ path: testInfo.outputPath('stroke-color-widget.png') });
	await properties.getByRole('button', { name: 'Add effect', exact: true }).click();
	const shadow = properties.getByRole('textbox', { name: 'Shadow color', exact: true });
	await shadow.fill('123456'); await shadow.press('Enter');
	const shadowAlpha = properties.getByRole('spinbutton', { name: 'Shadow opacity (%)', exact: true });
	await shadowAlpha.fill('40'); await shadowAlpha.press('Enter');
	await expect(canvas.locator('feFlood[flood-color="#123456"]')).toHaveAttribute('flood-opacity', '0.4');
	await properties.getByRole('button', { name: 'Choose shadow color', exact: true }).click();
	await expect(page.getByRole('dialog', { name: /^Color picker/u })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(properties.getByRole('button', { name: 'Choose shadow color', exact: true })).toBeFocused();
	await shadow.locator('..').scrollIntoViewIfNeeded();
	await page.screenshot({ path: testInfo.outputPath('shadow-color-widget.png') });
});

test('Sessions Design layout edits reflow the canvas and preserve layer identity through undo', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const properties = await openArtifactDetails(page);
	const layers = await openDesignLayers(page);
	await canvas.press('r'); await canvas.press('e');
	await canvas.press('ControlOrMeta+a'); await canvas.press('Shift+A');
	await properties.getByRole('textbox', { name: 'Layer name', exact: true }).fill('Navigation');
	await properties.getByRole('textbox', { name: 'Layer name', exact: true }).press('Tab');
	await expect(layers.getByRole('treeitem', { name: 'Navigation', exact: true })).toBeVisible();
	await properties.getByRole('combobox', { name: 'Layout flow', exact: true }).selectOption('vertical');
	const gap = properties.getByRole('spinbutton', { name: 'Gap', exact: true });
	await gap.fill('24'); await gap.press('Tab');
	await expect(properties.getByRole('spinbutton', { name: 'Height', exact: true })).toHaveValue('208');
	await layers.getByRole('treeitem', { name: 'Rectangle', exact: true }).click();
	await properties.getByRole('combobox', { name: 'Width sizing', exact: true }).selectOption('fill');
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toBeDisabled();
	const rectangle = canvas.locator('rect[data-shape-id]');
	const id = await rectangle.getAttribute('data-shape-id');
	await layers.getByRole('treeitem', { name: 'Navigation', exact: true }).click();
	const width = properties.getByRole('spinbutton', { name: 'Width', exact: true });
	await width.fill('300'); await width.press('Tab');
	await expect(rectangle).toHaveAttribute('width', '276');
	await canvas.press('ControlOrMeta+z');
	await expect(rectangle).toHaveAttribute('width', '120');
	await canvas.press('ControlOrMeta+Shift+z');
	await expect(rectangle).toHaveAttribute('width', '276');
	await expect(rectangle).toHaveAttribute('data-shape-id', id!);
	await page.screenshot({ path: testInfo.outputPath('design-layout.png') });
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Code', exact: true }).click();
	const source = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	{
		const preview = await page.context().newPage();
		try {
			await preview.setContent(source);
			const exported = preview.locator(`[data-design-id="${id}"]`);
			await expect(exported).toHaveCSS('width', '276px');
			await preview.locator('[data-design-kind="frame"]').evaluate(element => { (element as HTMLElement).style.width = '400px'; });
			await expect(exported).toHaveCSS('width', '376px');
		} finally { await preview.close(); }
	}
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Design', exact: true }).click();
	await canvas.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Shift\+A[\s\S]*Constraints/);
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
	await properties.getByRole('combobox', { name: 'Layout flow', exact: true }).selectOption('none');
	await layers.getByRole('treeitem', { name: 'Rectangle', exact: true }).click();
	await properties.getByRole('combobox', { name: 'Horizontal constraint', exact: true }).selectOption('end');
	await layers.getByRole('treeitem', { name: 'Navigation', exact: true }).click();
	await width.fill('400'); await width.press('Tab');
	await layers.getByRole('treeitem', { name: 'Rectangle', exact: true }).click();
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('112');
	await canvas.press('ControlOrMeta+Shift+]');
	await expect(layers.getByRole('treeitem').nth(1)).toHaveAccessibleName('Rectangle');
	await canvas.press('ControlOrMeta+Shift+[');
	await expect(layers.getByRole('treeitem').nth(1)).toHaveAccessibleName('Ellipse');
	await canvas.press('ControlOrMeta+d');
	await expect(canvas.locator('rect[data-shape-id]')).toHaveCount(2);
	await canvas.press('ControlOrMeta+z');
	await expect(canvas.locator('rect[data-shape-id]')).toHaveCount(1);
});

test('Sessions Design grid and wrap respect size limits in the canvas and responsive HTML', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const properties = await openArtifactDetails(page);
	const layers = await openDesignLayers(page);
	const number = async (name: string, value: string): Promise<void> => {
		const field = properties.getByRole('spinbutton', { name, exact: true });
		await field.fill(value); await field.press('Tab');
	};
	const select = async (name: string, value: string): Promise<void> => { await properties.getByRole('combobox', { name, exact: true }).selectOption({ value }); };
	await canvas.press('r'); await canvas.press('e'); await canvas.press('r'); await canvas.press('e');
	await canvas.press('ControlOrMeta+a'); await canvas.press('Shift+A');
	await select('Wrap', 'wrap'); await number('Width', '300'); await number('Line gap', '16');
	await expect(properties.getByRole('spinbutton', { name: 'Height', exact: true })).toHaveValue('200');
	const source = async (): Promise<string> => {
		await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Code', exact: true }).click();
		const value = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
		await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Design', exact: true }).click();
		return value;
	};
	const wrapped = await source();
	{
		const preview = await page.context().newPage();
		try {
			await preview.setContent(wrapped);
			const frame = preview.locator('[data-design-kind="frame"]');
			const children = frame.locator(':scope > .ash-design-object');
			await expect(frame).toHaveCSS('height', '200px');
			await expect(children.nth(2)).toHaveJSProperty('offsetTop', 108);
			await frame.evaluate(element => { (element as HTMLElement).style.width = '200px'; });
			await expect(frame).toHaveCSS('height', '392px');
			await expect(children.nth(3)).toHaveJSProperty('offsetTop', 300);
		} finally { await preview.close(); }
	}
	await select('Layout flow', 'vertical'); await number('Height', '200'); await select('Frame width sizing', 'hug');
	await expect(properties.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('280');
	const vertical = await source();
	{
		const preview = await page.context().newPage();
		try {
			await preview.setContent(vertical);
			const frame = preview.locator('[data-design-kind="frame"]');
			await expect(frame).toHaveCSS('width', '280px');
			await frame.evaluate(element => { (element as HTMLElement).style.height = '400px'; });
			await expect(frame).toHaveCSS('width', '144px');
		} finally { await preview.close(); }
	}
	await select('Layout flow', 'grid');
	await number('Max width', '360'); await number('Width', '500');
	await expect(properties.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('360');
	await select('Column track', '1');
	await expect(properties.getByRole('combobox', { name: 'Column track', exact: true })).toHaveValue('1');
	await number('Column pixels / fraction', '2');
	await layers.getByRole('treeitem', { name: 'Rectangle', exact: true }).last().click();
	await number('Column span', '2');
	await expect(properties.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('336');
	await number('Max width', '200');
	await select('Horizontal cell alignment', 'end');
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('148');
	await canvas.press('ControlOrMeta+z');
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('12');
	await canvas.press('ControlOrMeta+Shift+z');
	await expect(properties.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('148');
	await number('Max width', '');
	await expect(properties.getByRole('spinbutton', { name: 'Width', exact: true })).toHaveValue('336');
	await layers.getByRole('treeitem', { name: 'Frame', exact: true }).click();
	await number('Height', '300');
	await page.screenshot({ path: testInfo.outputPath('design-grid.png') });
	await properties.getByRole('spinbutton', { name: 'Row pixels / fraction', exact: true }).scrollIntoViewIfNeeded();
	await page.screenshot({ path: testInfo.outputPath('design-grid-controls.png') });
	const gridSource = await source();
	expect(gridSource).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 2fr)');
	{
		const preview = await page.context().newPage();
		try {
			await preview.setContent(gridSource);
			const frame = preview.locator('[data-design-kind="frame"]');
			const spanning = frame.locator(':scope > .ash-design-object').first();
			await expect(spanning).toHaveCSS('width', '336px');
			await frame.evaluate(element => { (element as HTMLElement).style.width = '320px'; });
			// Chromium rounds fractional grid tracks to layout subpixels.
			await expect.poll(async () => (await spanning.boundingBox())!.width).toBeCloseTo(296, 1);
			await frame.evaluate(element => { (element as HTMLElement).style.width = '800px'; });
			await expect(frame).toHaveCSS('width', '360px');
			await expect(spanning).toHaveCSS('width', '336px');
		} finally { await preview.close(); }
	}
	await canvas.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Wrap moves[\s\S]*Grid[\s\S]*Size limits/u);
});

test('Sessions Design edits rich text on canvas with one typing undo', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const properties = await openArtifactDetails(page);
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await canvas.focus(); await canvas.press('t'); await canvas.locator('.ash-canvas-viewport').click({ position: { x: 200, y: 100 } }); await page.keyboard.press('Escape'); await canvas.press('Enter');
	const editor = canvas.getByRole('textbox', { name: 'Edit text', exact: true });
	await expect(editor).toBeFocused();
	await page.keyboard.type('Hello world');
	await expect(editor).toHaveText('Hello world');
	await page.keyboard.press('ControlOrMeta+z'); await expect(editor).toHaveText('Text');
	await page.keyboard.press('ControlOrMeta+Shift+z'); await expect(editor).toHaveText('Hello world');
	await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.press('ControlOrMeta+b');
	await expect(editor.locator('span').first()).toHaveCSS('font-weight', '700');
	{
		const cdp = await page.context().newCDPSession(page);
		await page.keyboard.press('ControlOrMeta+a');
		await cdp.send('Input.imeSetComposition', { text: '中文', selectionStart: 2, selectionEnd: 2 });
		await expect(properties.getByRole('textbox', { name: 'Text content', exact: true })).toHaveValue('Hello world');
		await cdp.send('Input.insertText', { text: '中文排版' });
		await expect(editor).toHaveText('中文排版');
		await expect(properties.getByRole('textbox', { name: 'Text content', exact: true })).toHaveValue('中文排版');
		await page.keyboard.press('ControlOrMeta+z'); await expect(editor).toHaveText('Hello world');
		await cdp.detach();
	}
	await page.screenshot({ path: testInfo.outputPath('design-rich-text-editing.png') });
	await page.keyboard.press('Escape'); await expect(editor).toHaveCount(0);
	await expect(canvas.locator('[data-artifact-canvas-text]')).toHaveText('Hello world');
	await canvas.press('r'); await canvas.press('ControlOrMeta+a'); await canvas.press('g');

	const width = properties.getByRole('spinbutton', { name: 'Width', exact: true });
	await width.fill(String(Number(await width.inputValue()) * 2)); await width.press('Tab');
	const rotation = properties.getByRole('spinbutton', { name: 'Rotation', exact: true }); await rotation.fill('30'); await rotation.press('Tab');
	await canvas.press('v');
	const artwork = canvas.locator('[data-shape-id] [data-artifact-canvas-text]').first();
	const textBounds = await artwork.boundingBox();
	await page.mouse.dblclick(textBounds!.x + textBounds!.width / 2, textBounds!.y + textBounds!.height / 2); await expect(editor).toBeFocused();
	const before = await artwork.boundingBox(), editing = await editor.boundingBox();
	for (const key of ['x', 'y', 'width', 'height'] as const) { expect(Math.abs(editing![key] - before![key])).toBeLessThan(1); }
	await expect(editor).toHaveCSS('user-select', 'text');
	await page.screenshot({ path: testInfo.outputPath('design-grouped-text.png') });
	await page.keyboard.press('Escape');
});

test('Sessions Design typography wraps, preserves rich ranges and exports responsive text', async ({ page }, testInfo) => {
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	const properties = await openArtifactDetails(page);
	const typography = properties.locator('.ash-design-text-properties').first();
	const number = async (label: string, value: string) => { const input = properties.getByRole('spinbutton', { name: label, exact: true }); await input.fill(value); await input.press('Tab'); };
	await canvas.press('t');
	const viewport = await canvas.locator('.ash-canvas-viewport').boundingBox();
	await page.mouse.move(viewport!.x + 200, viewport!.y + 100); await page.mouse.down(); await page.mouse.move(viewport!.x + 420, viewport!.y + 220, { steps: 4 }); await page.mouse.up();
	const edit = canvas.getByRole('textbox', { name: 'Edit text', exact: true });
	await expect(edit).toBeFocused(); await page.keyboard.type('A thoughtful headline with enough words to wrap across several lines.');
	await page.keyboard.press('Escape');
	await expect(typography.getByRole('combobox', { name: 'Text resizing', exact: true })).toHaveValue('none');
	await typography.getByRole('combobox', { name: 'Text resizing', exact: true }).selectOption('height');
	await number('Width', '180');
	await expect(typography.getByRole('combobox', { name: 'Text resizing', exact: true })).toHaveValue('height');
	const heightBefore = Number(await properties.getByRole('spinbutton', { name: 'Height', exact: true }).inputValue());
	expect(heightBefore).toBeGreaterThan(60);
	await number('Width', '340');
	const heightAfter = Number(await properties.getByRole('spinbutton', { name: 'Height', exact: true }).inputValue());
	expect(heightAfter).toBeLessThan(heightBefore);
	await canvas.press('Enter');
	await page.keyboard.press('Home');
	for (let index = 0; index < 12; index++) { await page.keyboard.press('Shift+ArrowRight'); }
	await typography.getByRole('combobox', { name: 'Font style', exact: true }).selectOption('italic');
	await expect(edit.locator('span').first()).toHaveCSS('font-style', 'italic');
	await expect(edit.locator('span').last()).toHaveCSS('font-style', 'normal');
	await edit.press('ControlOrMeta+a');
	await expect(typography.getByRole('combobox', { name: 'Font style', exact: true })).toHaveValue('');
	await edit.press('Escape');
	await typography.locator('summary').click();
	await typography.getByRole('combobox', { name: 'Line height unit', exact: true }).selectOption('percent'); await number('Line height', '150');
	await typography.getByRole('combobox', { name: 'Wrap style', exact: true }).selectOption('balance');
	const features = typography.getByRole('textbox', { name: 'OpenType features', exact: true }); await features.fill('liga=0, kern=1'); await features.press('Tab');
	await expect(canvas.locator('[data-artifact-canvas-text]').first()).toHaveCSS('font-feature-settings', '"kern", "liga" 0');
	await typography.getByRole('checkbox', { name: 'Truncate text', exact: true }).check(); await number('Max lines', '2');
	await expect(properties.getByRole('spinbutton', { name: 'Height', exact: true })).toHaveValue('72');
	await number('Max lines', ''); await number('Height', '72');
	await expect(canvas.locator('[data-artifact-canvas-text]').first()).toHaveCSS('-webkit-line-clamp', '2');
	await typography.getByRole('combobox', { name: 'Text resizing', exact: true }).selectOption('height');
	await typography.getByRole('checkbox', { name: 'Truncate text', exact: true }).uncheck();
	await features.focus(); await page.keyboard.press('Alt+F1'); await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Auto width grows.*Max lines/u); await page.keyboard.press('Escape');
	await page.screenshot({ path: testInfo.outputPath('design-typography.png') });
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Code', exact: true }).click();
	const source = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	{
		const preview = await page.context().newPage();
		try {
			await preview.setContent(source);
			const text = preview.locator('[data-design-kind="text"]'); const before = (await text.boundingBox())!.height;
			await text.evaluate(element => { (element as HTMLElement).style.width = '120px'; });
			expect((await text.boundingBox())!.height).toBeGreaterThan(before);
			await expect(text.locator('span').first()).toHaveCSS('font-style', 'italic');
			await expect(text.locator('span').last()).toHaveCSS('font-style', 'normal');
		} finally { await preview.close(); }
	}
});

const design = test.extend({
	page: async ({ page }, use, testInfo) => {
		await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		await openArtifactDetails(page);
		await use(page);
	},
});

design('Sessions Design canvas context menu edits the pointed object and preserves keyboard focus', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const viewport = canvas.locator('.ash-canvas-viewport');
	const item = (name: string): Locator => page.getByRole('menuitem', { name, exact: true });
	await expect(canvas.locator('.ash-sessions-design-tools')).toHaveCount(0);
	await expect(canvas.getByRole('button', { name: 'Save design', exact: true })).toHaveCount(0);
	await viewport.click({ button: 'right', position: { x: 20, y: 20 } });
	await expect(page.locator('.ash-context-view-menu:has(> .ash-canvas-editor-menu)')).toHaveCSS('background-color', 'rgb(24, 24, 24)');
	await expect(item('Open design')).toHaveCSS('color', 'rgb(240, 240, 240)');
	await expect(item('Undo')).toBeDisabled();
	await expect(item('Delete')).toBeDisabled();
	await expect(item('Select all')).toBeDisabled();
	await expect(item('Export SVG')).toBeDisabled();
	await expect(item('Open design')).toBeEnabled();
	await expect(item('Save design')).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
	await canvas.press('r');
	await canvas.press('e');
	for (let index = 0; index < 15; index++) { await canvas.press('Shift+ArrowRight'); }
	const rectangle = canvas.locator('rect[data-shape-id]');
	const ellipse = canvas.locator('ellipse[data-shape-id]');
	await rightClickCanvasShape(rectangle);
	await expect(canvas.locator('.ash-sessions-design-message')).toHaveText('1 objects selected.');
	await item('Delete').click();
	await expect(rectangle).toHaveCount(0);
	await expect(ellipse).toHaveCount(1);
	await expect(canvas).toBeFocused();
	await clickCanvasMenu(canvas, 'Undo');
	await expect(rectangle).toHaveCount(1);
	await clickCanvasMenu(canvas, 'Redo');
	await expect(rectangle).toHaveCount(0);
	await clickCanvasMenu(canvas, 'Undo');
	await clickCanvasMenu(canvas, 'Select all');
	await rightClickCanvasShape(rectangle);
	await expect(canvas.locator('.ash-sessions-design-message')).toHaveText('2 objects selected.');
	await expect(item('Group')).toBeEnabled();
	await item('Group').click();
	const group = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
	await expect(group).toHaveCount(1);
	await clickCanvasMenu(canvas, 'Ungroup');
	await expect(group).toHaveCount(0);
	await expect(canvas.locator('.ash-sessions-design-shapes > [data-shape-id]')).toHaveCount(2);
	await canvas.press('Shift+F10');
	await expect(item('Export SVG')).toBeEnabled();
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
	await canvas.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Right-click the canvas[\s\S]*Shift\+F10/u);
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
	await page.getByRole('button', { name: 'Accounts', exact: true }).click();
	await expect(page.getByRole('menu')).toBeVisible();
	await expect(page.locator('.ash-canvas-editor-menu')).toHaveCount(0);
	await page.keyboard.press('Escape');
});

design('Sessions Design edits vector geometry and preserves a complete undo gesture', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const viewport = canvas.locator('.ash-canvas-viewport');
	await canvas.focus();
	await page.keyboard.press('r');
	const rectangle = canvas.locator('rect[data-shape-id]');
	await expect(rectangle).toHaveAttribute('width', '120');
	const width = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Width', exact: true });
	await width.fill('120.5');
	await width.press('Tab');
	await expect(rectangle).toHaveAttribute('width', '120.5');
	const rotation = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Rotation', exact: true });
	await rotation.fill('30');
	await rotation.press('Tab');
	await expect(rectangle).toHaveAttribute('transform', /^rotate\(30 /u);
	await canvas.focus();
	await page.keyboard.press('+');
	await page.keyboard.press('+');
	const before = Number(await rectangle.getAttribute('x'));
	const rect = await rectangle.boundingBox();
	expect(rect).not.toBeNull();
	// Keep the pointer delta exact when the rotated bounds land on fractional CSS pixels.
	const startX = Math.round(rect!.x + rect!.width / 2);
	const startY = Math.round(rect!.y + rect!.height / 2);
	await page.mouse.move(startX, startY);
	await page.mouse.down();
	await page.mouse.move(startX + 72, startY + 36, { steps: 4 });
	await page.mouse.up();
	await expect.poll(async () => Number(await rectangle.getAttribute('x'))).toBeCloseTo(before + 50, 5);
	await page.keyboard.press('ControlOrMeta+z');
	await expect.poll(async () => Number(await rectangle.getAttribute('x'))).toBe(before);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect.poll(async () => Number(await rectangle.getAttribute('x'))).toBeCloseTo(before + 50, 5);
	const moved = await rectangle.boundingBox();
	await page.mouse.move(moved!.x + moved!.width / 2, moved!.y + moved!.height / 2);
	await page.mouse.down();
	await page.mouse.move(moved!.x + moved!.width / 2 + 72, moved!.y + moved!.height / 2);
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect.poll(async () => Number(await rectangle.getAttribute('x'))).toBeCloseTo(before + 50, 5);
	await canvas.focus();
	await page.keyboard.press('e');
	await expect(canvas.locator('ellipse[data-shape-id]')).toHaveCount(1);
	await canvas.focus();
	await page.keyboard.press('Alt+F2');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Rectangle[\s\S]*Ellipse/u);
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
	await page.keyboard.press('Escape');
	await page.keyboard.press('Tab');
	await page.keyboard.press('Delete');
	await expect(rectangle).toHaveCount(0);
	await clickCanvasMenu(canvas, 'Undo');
	await expect(rectangle).toHaveCount(1);
	await expect(viewport).toHaveCSS('background-size', /17\.28px/u);
	await expect(canvas).not.toHaveClass(/\bdirty\b/u);
	await expect(rectangle).toHaveCount(1);
});

design('Sessions Design color picker preserves formats, previews gestures and exports transparent fills', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	await canvas.press('r');
	const shape = canvas.locator('rect[data-shape-id]');
	const fill = page.locator('[data-part="auxiliarybar"]').getByRole('button', { name: 'Fill', exact: true });
	await fill.click();
	const picker = page.getByRole('dialog', { name: /^Color picker/u });
	const format = picker.getByRole('combobox', { name: 'Color format' });
	const value = picker.getByRole('textbox', { name: 'Color value' });
	const area = picker.getByRole('slider', { name: 'Saturation and brightness' });
	await expect(area).toBeFocused();
	await expect(format.locator('option')).toHaveText(['Hex', 'RGB', 'CSS', 'HSL', 'HSB']);
	await expect(page.locator('.ash-context-view-dialog')).toHaveCSS('border-radius', '12px');
	await format.selectOption('css');
	await value.fill('hsl(210 100% 50% / 0.4)'); await value.press('Enter');
	await expect(shape).toHaveAttribute('fill', '#0080ff66');
	for (const selected of ['hex', 'rgb', 'hsl', 'hsb', 'css']) {
		await format.selectOption(selected);
		await expect(shape).toHaveAttribute('fill', '#0080ff66');
	}
	await value.fill('var(--unknown-color)'); await value.press('Enter');
	await expect(value).toHaveAttribute('aria-invalid', 'true');
	await expect(shape).toHaveAttribute('fill', '#0080ff66');
	await value.fill('rebeccapurple'); await value.press('Enter');
	await expect(shape).toHaveAttribute('fill', '#663399');
	await value.fill('rgba(200, 100, 50, 0.01)'); await value.press('Enter');
	await expect(shape).toHaveAttribute('fill', '#c8643203');
	await format.selectOption('hex');
	await value.fill('ff000080'); await value.press('Enter');
	await expect(shape).toHaveAttribute('fill', '#ff000080');
	for (const selected of ['rgb', 'css', 'hsl', 'hsb', 'hex']) {
		await format.selectOption(selected);
		await expect(shape).toHaveAttribute('fill', '#ff000080');
	}
	await value.fill('ff8000'); await value.press('Enter');
	await expect(shape).toHaveAttribute('fill', '#ff800080');
	await format.selectOption('rgb');
	for (const [channel, number] of [['R', '255'], ['G', '0'], ['B', '64']]) {
		const input = picker.getByRole('spinbutton', { name: `RGB ${channel}`, exact: true });
		await input.fill(number); await input.press('Enter');
	}
	await expect(shape).toHaveAttribute('fill', '#ff004080');
	await format.selectOption('hsl');
	for (const [channel, number] of [['H', '120'], ['S', '100'], ['L', '50']]) {
		const input = picker.getByRole('spinbutton', { name: `HSL ${channel}`, exact: true });
		await input.fill(number); await input.press('Enter');
	}
	await expect(shape).toHaveAttribute('fill', '#00ff0080');
	await format.selectOption('hsb');
	for (const [channel, number] of [['H', '240'], ['S', '100'], ['B', '100']]) {
		const input = picker.getByRole('spinbutton', { name: `HSB ${channel}`, exact: true });
		await input.fill(number); await input.press('Enter');
	}
	await expect(shape).toHaveAttribute('fill', '#0000ff80');
	await picker.getByRole('spinbutton', { name: 'Opacity (%)', exact: true }).fill('30');
	await picker.getByRole('spinbutton', { name: 'Opacity (%)', exact: true }).press('Enter');
	await expect(shape).toHaveAttribute('fill', '#0000ff4d');
	await area.press('ArrowLeft');
	await expect(area).toHaveAttribute('aria-valuenow', '99');
	await area.press('ArrowRight');
	await expect(shape).toHaveAttribute('fill', '#0000ff4d');
	await area.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Color picker[\s\S]*HSB[\s\S]*Escape/u);
	await page.keyboard.press('Escape');
	await expect(area).toBeFocused();
	await page.keyboard.press('Alt+F2');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Hex: #0000ff4d[\s\S]*Opacity: 30%/u);
	await page.keyboard.press('Escape');
	const bounds = (await area.boundingBox())!;
	await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.2);
	await page.mouse.down();
	await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * 0.6, { steps: 5 });
	await expect(shape).not.toHaveAttribute('fill', '#0000ff4d');
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect(shape).toHaveAttribute('fill', '#0000ff4d');
	await expect(fill).toBeFocused();
	await fill.click();
	await page.mouse.move(bounds.x + bounds.width * 0.3, bounds.y + bounds.height * 0.3);
	await page.mouse.down();
	await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + bounds.height * 0.5, { steps: 5 });
	await page.mouse.up();
	const changedFill = await shape.getAttribute('fill');
	await picker.getByRole('button', { name: 'Close', exact: true }).click();
	await canvas.press('ControlOrMeta+z');
	await expect(shape).toHaveAttribute('fill', '#0000ff4d');
	await canvas.press('ControlOrMeta+Shift+Z');
	await expect(shape).toHaveAttribute('fill', changedFill!);
	await fill.click();
	await expect(picker.getByRole('group', { name: 'Recent colors' })).toBeVisible();
	const swatches = picker.getByRole('group', { name: 'Document colors' }).getByRole('button');
	await swatches.first().focus(); await page.keyboard.press('ArrowRight');
	await expect(swatches.first()).toBeFocused();
	await picker.getByRole('group', { name: 'Recent colors' }).getByRole('button', { name: '#0000FF4D', exact: true }).press('Enter');
	await expect(shape).toHaveAttribute('fill', '#0000ff4d');
	await page.keyboard.press('Escape');
	await expect(picker).toBeHidden();
	await expect(fill).toBeFocused();
	await canvas.press('ControlOrMeta+z');
	await expect(shape).toHaveAttribute('fill', changedFill!);
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Code', exact: true }).click();
	const code = await canvas.getByRole('textbox', { name: 'Generated code', exact: true }).inputValue();
	expect(code).toContain(`background: ${changedFill}`);
	const saved = code.match(/<script type="application\/json" id="ash-design-document">([\s\S]*?)<\/script>/u)![1];
	expect(parseCanvasDocument(saved).shapes[0].fill).toBe(changedFill);
	{
		const preview = await page.context().newPage();
		try {
			await preview.setContent(code);
			await expect(preview.locator('[data-design-id]')).toHaveCSS('background-color', /rgba\(.+, 0\.3\d*\)/u);
		} finally { await preview.close(); }
		await page.setViewportSize({ width: 620, height: 700 });
	}
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Design', exact: true }).click();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	// Check the popup near the narrowest layout that still shows the property pane.
	await page.setViewportSize({ width: 1100, height: 700 });
	await fill.click();
	const popup = (await picker.boundingBox())!;
	const viewport = page.viewportSize();
	if (viewport) { expect(popup.x).toBeGreaterThanOrEqual(0); expect(popup.x + popup.width).toBeLessThanOrEqual(viewport.width); }
	await page.keyboard.press('Escape');
});

design('Sessions Design property pane groups fields, collapses with the keyboard and edits path strokes', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const pane = page.locator('[data-part="auxiliarybar"]');
	await expect(pane.getByRole('heading', { name: 'Page', exact: true })).toBeVisible();
	await expect(pane.locator('details:visible > summary')).toHaveText(['Design resources', 'Prototype']);
	await expect(pane.getByRole('region', { name: 'Layout guide', exact: true })).toContainText('Grid · 12 px');
	await expect(pane.getByRole('button', { name: 'Export design', exact: true })).toBeDisabled();
	await canvas.press('r');
	await expect(pane.getByRole('heading', { name: 'Rectangle', exact: true })).toBeVisible();
	await expect(pane.locator('details:visible > summary')).toHaveText(['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Vector tools', 'Prototype']);
	await expect(pane.getByRole('button', { name: 'Export design', exact: true })).toBeEnabled();
	const opacity = pane.getByRole('spinbutton', { name: 'Fill opacity (%)', exact: true });
	await opacity.fill('50'); await opacity.press('Tab');
	await expect(canvas.locator('rect[data-shape-id]')).toHaveAttribute('fill', '#80808080');
	await canvas.press('ControlOrMeta+z');
	await expect(opacity).toHaveValue('100');
	const position = pane.locator('summary').filter({ hasText: /^Position$/u });
	await position.focus();
	await page.keyboard.press('Enter');
	await expect(pane.getByRole('spinbutton', { name: 'X', exact: true })).toBeHidden();
	await expect(position).toBeFocused();
	await page.keyboard.press('Space');
	await page.keyboard.press('Tab');
	const x = pane.getByRole('spinbutton', { name: 'X', exact: true });
	await expect(x).toBeFocused();
	await expect(x).toHaveCSS('outline-style', 'solid');
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/collapsible sections[\s\S]*Stroke width/u);
	await page.keyboard.press('Escape');
	await expect(x).toBeFocused();
	await drawBezierPath(canvas);
	await expect(pane.locator('details:visible > summary')).toHaveText(['Components', 'Design resources', 'Layer', 'Arrange', 'Position', 'Layout', 'Appearance', 'Effects', 'Bézier path', 'Vector tools', 'Prototype']);
	const path = canvas.locator('path[data-shape-id]');
	const originalWidth = await path.getAttribute('stroke-width');
	const stroke = pane.getByRole('spinbutton', { name: 'Stroke width', exact: true });
	await stroke.fill('6.5'); await stroke.press('Tab');
	await expect(path).toHaveAttribute('stroke-width', '6.5');
	await canvas.press('ControlOrMeta+z');
	await expect(path).toHaveAttribute('stroke-width', originalWidth!);
	await canvas.press('t');
	await canvas.locator('.ash-canvas-viewport').click({ position: { x: 120, y: 80 } });
	await page.keyboard.insertText('Text');
	await canvas.press('Escape');
	await (await openDesignLayers(page)).getByRole('treeitem', { name: 'Text', exact: true }).click();
	await expect(pane.getByRole('group', { name: 'Typography', exact: true })).toBeVisible();
	await expect(stroke).toBeHidden();
	const content = pane.getByRole('textbox', { name: 'Text content', exact: true });
	await content.fill('A long text value that stays inside the property pane');
	await content.press('Tab');
	await expect(canvas.locator('[data-artifact-canvas-text]')).toContainText('A long text value');
	// Resize the actual retained Part, so the field geometry follows its layout constraints.
	const sash = pane.locator('..').locator(':scope > .ash-sash-vertical[aria-disabled="false"]');
	await sash.hover();
	const sashBounds = await sash.boundingBox();
	expect(sashBounds).not.toBeNull();
	const paneWidth = (await pane.boundingBox())!.width;
	await page.mouse.down();
	await expect(sash).toHaveClass(/ash-sash-active/u);
	await page.mouse.move(sashBounds!.x + sashBounds!.width / 2 + paneWidth - 200, sashBounds!.y + sashBounds!.height / 2, { steps: 4 });
	await page.mouse.up();
	await expect.poll(async () => (await pane.boundingBox())!.width).toBe(220);
	const properties = pane.locator('.ash-sessions-design-properties');
	const overflow = await properties.evaluate(root => ({ width: root.clientWidth, scrollWidth: root.scrollWidth, fieldsFit: [...root.querySelectorAll('input, textarea, select')].filter(field => (field as HTMLElement).offsetParent).every(field => field.getBoundingClientRect().right <= root.getBoundingClientRect().right) }));
	expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.width);
	expect(overflow.fieldsFit).toBe(true);
	await canvas.press('ControlOrMeta+a');
	await expect(pane.getByRole('heading', { name: '3 objects selected.', exact: true })).toBeVisible();
	await expect(pane.locator('details:visible > summary')).toHaveText(['Components', 'Design resources', 'Arrange', 'Vector tools', 'Prototype']);
	await canvas.press('Escape');
	await expect(pane.getByRole('heading', { name: 'Page', exact: true })).toBeVisible();
	await expect(pane.getByRole('textbox', { name: 'Page background color', exact: true })).toBeVisible();
	await expect(pane.getByRole('combobox', { name: 'Export format', exact: true }).locator('option')).toHaveText(['SVG', 'HTML']);
});

design('Sessions Design frames keep child geometry, nested selection and whole-gesture undo', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	await canvas.locator('.ash-artifact-toolbar').getByRole('button', { name: 'Add frame (F)', exact: true }).click();
	const frame = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
	await expect(frame).toHaveAttribute('width', '640');
	await canvas.focus(); await page.keyboard.press('r');
	const child = frame.locator('rect[data-shape-id]');
	await expect(child).toHaveCount(1);
	await expect(child).toHaveAttribute('x', '260');
	await canvas.press('ArrowRight');
	await expect(child).toHaveAttribute('x', '261');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(child).toHaveAttribute('x', '260');
	const layers = await openDesignLayers(page);
	await layers.getByRole('treeitem', { name: 'Frame', exact: true }).click();
	const width = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Width', exact: true });
	await width.fill('800'); await width.press('Tab');
	await expect(frame).toHaveAttribute('width', '800');
	await expect(child).toHaveAttribute('width', '120');
	await expect(child).toHaveAttribute('x', '260');
	await layers.getByRole('treeitem', { name: 'Rectangle', exact: true }).click();
	const viewport = canvas.locator('.ash-canvas-viewport');
	const bounds = await child.boundingBox();
	expect(bounds).not.toBeNull();
	await page.mouse.move(bounds!.x + 30, bounds!.y + 20);
	await page.mouse.down();
	await page.mouse.move(bounds!.x + 70, bounds!.y + 40, { steps: 4 });
	await page.mouse.up();
	await expect(child).toHaveAttribute('x', '300');
	await canvas.focus(); await page.keyboard.press('ControlOrMeta+z');
	await expect(child).toHaveAttribute('x', '260');
	await expect(viewport).not.toHaveClass(/moving/u);
	await canvas.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/frame-local coordinates[\s\S]*original image stays intact/u);
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
});

design('Sessions Design edits text and Bézier handles and transforms groups with keyboard and pointer', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	await canvas.focus();
	await page.keyboard.press('t');
	await canvas.locator('.ash-canvas-viewport').click({ position: { x: 120, y: 80 } }); await page.keyboard.press('Escape');
	const content = page.locator('[data-part="auxiliarybar"]').getByRole('textbox', { name: 'Text content', exact: true });
	await content.fill('中文 <script>alert(1)</script>\nSecond line');
	await content.press('Tab');
	const fontSize = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Font size', exact: true });
	await fontSize.fill('32');
	await fontSize.press('Tab');
	await expect(canvas.locator('[data-artifact-canvas-text]')).toContainText('中文 <script>alert(1)</script>');
	await expect(canvas.locator('[data-artifact-canvas-text]')).toHaveCSS('font-size', '32px');
	await expect(canvas.locator('script')).toHaveCount(0);
	await canvas.focus();
	await drawBezierPath(canvas);
	const path = canvas.locator('path[data-shape-id]');
	const initial = await path.getAttribute('d');
	const outgoing = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Outgoing handle X', exact: true });
	await outgoing.fill('48');
	await outgoing.press('Tab');
	await expect(path).not.toHaveAttribute('d', initial!);
	const edited = await path.getAttribute('d');
	const handle = canvas.locator('.ash-sessions-design-path-handle[data-path-node="0"][data-path-point="outgoing"]');
	const box = await handle.boundingBox();
	expect(box).not.toBeNull();
	await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
	await page.mouse.down();
	await page.mouse.move(box!.x + box!.width / 2 + 24, box!.y + box!.height / 2 + 12, { steps: 3 });
	await page.mouse.up();
	await expect(path).not.toHaveAttribute('d', edited!);
	await page.keyboard.press('ControlOrMeta+z');
	await expect(path).toHaveAttribute('d', edited!);
	await clickCanvasMenu(canvas, 'Add node');
	await expect(page.locator('[data-part="auxiliarybar"]').getByRole('combobox', { name: 'Path node', exact: true }).locator('option')).toHaveCount(3);
	await clickCanvasMenu(canvas, 'Remove node');
	await page.locator('[data-part="auxiliarybar"]').getByRole('checkbox', { name: 'Closed path', exact: true }).check();
	await expect(path).toHaveAttribute('d', / Z$/u);
	await canvas.focus();
	await page.keyboard.press('n');
	await page.keyboard.press('g');
	const group = canvas.locator('.ash-sessions-design-shapes > svg[data-shape-id]');
	await expect(group).toHaveCount(1);
	const width = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Width', exact: true });
	const height = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Height', exact: true });
	const beforeWidth = Number(await width.inputValue());
	const beforeHeight = Number(await height.inputValue());
	await width.fill(`${beforeWidth * 1.5}`);
	await width.press('Tab');
	await expect.poll(async () => Number(await height.inputValue())).toBeCloseTo(beforeHeight * 1.5, 5);
	const rotation = page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Rotation', exact: true });
	await rotation.fill('45');
	await rotation.press('Tab');
	await canvas.focus();
	await page.keyboard.press('u');
	await expect(canvas.locator('.ash-sessions-design-shapes > [data-shape-id]')).toHaveCount(2);
	await expect(canvas.locator('[data-artifact-canvas-text]')).toHaveCSS('font-size', '48px');
	await page.keyboard.press('ControlOrMeta+z');
	await expect(group).toHaveCount(1);
	await canvas.focus();
	await page.keyboard.press('Alt+F2');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Group[\s\S]*Text[\s\S]*中文[\s\S]*Bézier path/u);
	await page.keyboard.press('Escape');
	await expect(canvas).toBeFocused();
	expect((await inspectCanvasMenu(canvas)).find(item => item.label === 'Export SVG')!.enabled).toBe(true);
	{ await page.setViewportSize({ width: 600, height: 600 }); }
	await canvas.focus();
	await drawBezierPath(canvas);
	await expect(page.locator('[data-part="auxiliarybar"]:visible')).toHaveCount(0);
	await page.setViewportSize({ width: 1600, height: 900 });
	await expect(page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'Outgoing handle Y', exact: true })).toBeVisible();
	await expect.poll(async () => (await canvas.locator('.ash-canvas-viewport').boundingBox())!.height).toBeGreaterThan(100);
});

design('Sessions artifact toolbar stays centered at the bottom and clears the motion timeline', async ({ page }, testInfo) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const stage = canvas.locator('.ash-sessions-design-stage');
	const viewport = canvas.locator('.ash-canvas-viewport');
	const toolbar = canvas.locator('.ash-artifact-toolbar');
	for (const [theme, background] of [
		['ash-light', 'rgb(24, 24, 24)'],
		['ash-dark', 'rgb(24, 24, 24)'],
		['ash-high-contrast-dark', 'rgb(0, 0, 0)'],
		['ash-high-contrast-light', 'rgb(255, 255, 255)'],
	]) {
		await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
		await expect(toolbar).toHaveCSS('background-color', background);
		await expect(toolbar).toHaveCSS('border-radius', '12px');
		await expect(toolbar.getByRole('button', { name: 'Design', exact: true })).toHaveCSS('width', '32px');
		if (theme.includes('high-contrast')) await expect(toolbar).toHaveCSS('box-shadow', 'none');
	}
	for (const width of [1600, 600]) {
		await page.setViewportSize({ width, height: 900 });
		const area = (await stage.boundingBox())!;
		const tools = (await toolbar.boundingBox())!;
		expect(tools.x + tools.width / 2).toBeCloseTo(area.x + area.width / 2, 0);
		expect(area.y + area.height - tools.y - tools.height).toBeCloseTo(16, 0);
		expect(tools.width).toBeLessThanOrEqual(area.width - 32);
		expect(await viewport.boundingBox()).toEqual(area);
	}
	await toolbar.getByRole('button', { name: 'Motion', exact: true }).click();
	const timeline = canvas.locator('.ash-design-motion-widget');
	await expect(timeline).toBeVisible();
	const motion = (await timeline.boundingBox())!;
	const tools = (await toolbar.boundingBox())!;
	expect(motion.y + motion.height + 16).toBeLessThanOrEqual(tools.y + 1);
	await testInfo.attach('artifact-toolbar-motion-narrow', { body: await canvas.screenshot(), contentType: 'image/png' });
	await toolbar.getByRole('button', { name: 'Code', exact: true }).click();
	await expect(canvas.locator('.ash-design-code-widget')).toBeVisible();
	await toolbar.getByRole('button', { name: 'Design', exact: true }).click();
	await expect(timeline).toBeHidden();
});

design('Sessions Design canvas keeps grid and cursor readable across themes', async ({ page }, testInfo) => {
	for (const [theme, scheme] of [
		['ash-light', 'light'],
		['ash-dark', 'dark'],
		['ash-high-contrast-dark', 'hcDark'],
		['ash-high-contrast-light', 'hcLight'],
	]) {
		await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
		await expect(page.locator('#app')).toHaveAttribute('data-color-scheme', scheme);
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		const viewport = canvas.locator('.ash-canvas-viewport');
		const tools = canvas.locator('.ash-artifact-toolbar');
		const chromeBackground = scheme === 'hcLight' ? 'rgb(255, 255, 255)' : scheme === 'hcDark' ? 'rgb(0, 0, 0)' : 'rgb(24, 24, 24)';
		await expect(tools).toHaveCSS('background-color', chromeBackground);
		await expect(tools).toHaveCSS('border-radius', '12px');
		if (scheme.startsWith('hc')) { await expect(tools).toHaveCSS('box-shadow', 'none'); }
		await viewport.click({ button: 'right', position: { x: 20, y: 20 } });
		await expect(page.locator('.ash-context-view-menu:has(> .ash-canvas-editor-menu)')).toHaveCSS('background-color', chromeBackground);
		await testInfo.attach(`design-menu-${scheme}`, { body: await page.locator('.ash-context-view-menu:has(> .ash-canvas-editor-menu)').screenshot(), contentType: 'image/png' });
		await page.keyboard.press('Escape');
		await expect(viewport).toHaveCSS('background-image', /linear-gradient[\s\S]*linear-gradient/u);
		await expect.poll(() => viewport.evaluate(async element => {
			const styles = getComputedStyle(element);
			const url = /url\("?(data:image\/png;base64,[^"\)]+)"?\)/u.exec(styles.cursor)?.[1];
			if (!url) return false;
			const probe = document.createElement('span');
			probe.style.color = 'var(--ash-foreground)'; element.append(probe);
			const foreground = getComputedStyle(probe).color; probe.remove();
			const canvas = document.createElement('canvas'); canvas.width = canvas.height = 24;
			const context = canvas.getContext('2d')!;
			context.fillStyle = foreground; context.fillRect(0, 0, 1, 1);
			const expected = context.getImageData(0, 0, 1, 1).data;
			const image = new Image(); image.src = url; await image.decode();
			if (image.width !== 24 || image.height !== 24) return false;
			context.clearRect(0, 0, 24, 24); context.drawImage(image, 0, 0);
			const pixels = context.getImageData(0, 0, 24, 24).data;
			let ink = 0;
			for (let index = 0; index < pixels.length; index += 4) {
				if (pixels[index + 3] !== 255) continue;
				ink++;
				if ([0, 1, 2].some(channel => Math.abs(pixels[index + channel]! - expected[channel]!) > 1)) return false;
			}
			return ink > 0;
		})).toBe(true);
		const colors = await viewport.evaluate(element => {
			const styles = getComputedStyle(element);
			return { grid: styles.getPropertyValue('--ash-canvas-grid-line').trim(), contrast: styles.getPropertyValue('--ash-contrastBorder').trim() };
		});
		if (scheme.startsWith('hc')) {
			expect(colors.grid).toBe(colors.contrast);
		}
		await canvas.focus();
		await page.keyboard.press('ArrowLeft');
		await expect(canvas).toBeFocused();
		await expect(viewport).toHaveClass(/\bfocused\b/u);
		await expect(viewport).toHaveCSS('outline-style', 'none');
		await canvas.press('r');
		const properties = page.locator('[data-part="auxiliarybar"]');
		const field = properties.getByRole('spinbutton', { name: 'X', exact: true });
		const fieldColors = await field.evaluate(input => {
			const style = getComputedStyle(input);
			const container = getComputedStyle(input.parentElement!);
			return { foreground: style.color, background: container.backgroundColor, border: container.borderColor, borderWidth: container.borderWidth, radius: container.borderRadius, fontSize: style.fontSize };
		});
		expect(fieldColors.foreground).not.toBe(fieldColors.background);
		expect(fieldColors.border).not.toBe(fieldColors.background);
		expect(fieldColors).toMatchObject({ radius: '6px', fontSize: '14px' });
		expect(Number.parseFloat(fieldColors.borderWidth)).toBeGreaterThan(0);
		expect(Number.parseFloat(fieldColors.borderWidth)).toBeLessThanOrEqual(1);
		await properties.locator('summary').filter({ hasText: /^Position$/u }).focus();
		await expect(properties.locator('summary').filter({ hasText: /^Position$/u })).toHaveCSS('outline-style', 'solid');
		const fill = properties.getByRole('button', { name: 'Fill', exact: true });
		await fill.focus();
		await fill.press('Enter');
		const colorPicker = page.getByRole('dialog', { name: /^Color picker/u });
		await expect(colorPicker).toBeVisible();
		await expect(colorPicker).toHaveCSS('font-size', '14px');
		await expect(colorPicker).toHaveCSS('gap', '12px');
		await expect(colorPicker.getByRole('slider', { name: 'Saturation and brightness' })).toHaveCSS('outline-style', 'solid');
		const popup = page.locator('.ash-context-view-dialog');
		await expect(popup).toHaveCSS('border-radius', '12px');
		if (scheme.startsWith('hc')) {
			await expect(popup).toHaveCSS('box-shadow', 'none');
			const colors = await popup.evaluate(element => {
				const style = getComputedStyle(element);
				return { border: style.borderColor, background: style.backgroundColor };
			});
			expect(colors.border).not.toBe(colors.background);
		}
		await page.keyboard.press('Escape');
		await canvas.press('Delete');

	}
});

design('Sessions Design floating tools draw, edit motion and expose reusable code', async ({ page }) => {
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	const tools = canvas.locator('.ash-artifact-toolbar');
	const codeTabs = page.locator('[data-part="editor"] .ash-editor-group:not(.ash-editor-group-locked) .ash-editor-title-control').getByRole('tab', { includeHidden: true });
	const codeTabsBefore = await codeTabs.allTextContents();
	const viewport = canvas.locator('.ash-canvas-viewport');
	const viewportBounds = (await viewport.boundingBox())!;
	const toolsBounds = (await tools.boundingBox())!;
	expect(toolsBounds.height).toBeLessThanOrEqual(48);
	expect(Math.abs(toolsBounds.x + toolsBounds.width / 2 - viewportBounds.x - viewportBounds.width / 2)).toBeLessThan(1);
	expect(viewportBounds.y + viewportBounds.height - toolsBounds.y - toolsBounds.height).toBeCloseTo(16, 0);
	const rows = await tools.getByRole('button').evaluateAll(buttons => [...new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top)))]);
	expect(rows).toHaveLength(1);
	await expect(tools).toHaveCSS('border-radius', '12px');
	await expect(tools).toHaveCSS('background-color', 'rgb(24, 24, 24)');
	await expect(tools.getByRole('button', { name: 'Zoom canvas (Z)', exact: true })).toHaveCount(0);
	for (const name of ['Draw', 'Design', 'Motion', 'Code']) {
		const button = tools.getByRole('button', { name, exact: true });
		await expect(button.locator('.ash-icon')).toHaveCount(1);
		await expect(button).toHaveCSS('width', '32px');
		await expect(button).toHaveCSS('height', '32px');
		await expect(button.locator('.ash-icon-label-container')).toBeHidden();
	}
	await tools.getByRole('button', { name: 'Select (V)', exact: true }).focus();
	await page.keyboard.press('ArrowRight');
	const selectionTools = tools.getByRole('button', { name: 'Selection tools', exact: true });
	await expect(selectionTools).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(selectionTools).toHaveAttribute('aria-expanded', 'true');
	await expect(page.locator('.ash-context-view-menu:has(> .ash-canvas-editor-menu)')).toHaveCSS('background-color', 'rgb(24, 24, 24)');
	await page.getByRole('menuitemradio', { name: 'Move canvas (H)', exact: true }).click();
	await expect(tools.getByRole('button', { name: 'Move canvas (H)', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(viewport).toHaveCSS('cursor', 'grab');
	await selectionTools.focus();
	await page.keyboard.press('ArrowDown');
	await expect(page.getByRole('menuitemradio', { name: 'Move canvas (H)', exact: true })).toHaveAttribute('aria-checked', 'true');
	await page.keyboard.press('Escape');
	await expect(selectionTools).toBeFocused();
	const shapeTools = tools.getByRole('button', { name: 'Shape tools', exact: true });
	await shapeTools.click();
	await page.getByRole('menuitemradio', { name: 'Ellipse', exact: true }).click();
	await expect(tools.getByRole('button', { name: 'Ellipse', exact: true })).toBeVisible();
	await tools.getByRole('button', { name: 'Pen (P)', exact: true }).click();
	await tools.getByRole('button', { name: 'Ellipse', exact: true }).click();
	await expect(tools.getByRole('button', { name: 'Ellipse', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await shapeTools.click();
	await page.getByRole('menuitemradio', { name: 'Rectangle', exact: true }).click();
	await tools.getByRole('button', { name: 'Rectangle', exact: true }).click();
	await expect(viewport).toHaveCSS('cursor', 'crosshair');
	const x = viewportBounds.x + 120;
	const y = viewportBounds.y + 80;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x + 140, y + 80, { steps: 4 });
	await expect(canvas.locator('.ash-design-drawing-preview')).toBeVisible();
	await expect(canvas.locator('rect[data-shape-id]')).toHaveCount(0);
	await page.mouse.up();
	const rectangle = canvas.locator('rect[data-shape-id]');
	await expect(rectangle).toHaveAttribute('x', '120');
	await expect.poll(async () => Number(await rectangle.getAttribute('width'))).toBeCloseTo(140, 3);
	await tools.getByRole('button', { name: 'Motion', exact: true }).click();
	const timeline = canvas.getByRole('region', { name: 'Animation timeline' });
	await timeline.getByRole('button', { name: 'Add keyframe', exact: true }).click();
	await timeline.getByRole('spinbutton', { name: 'Keyframe X', exact: true }).fill('220');
	await timeline.getByRole('spinbutton', { name: 'Keyframe X', exact: true }).press('Tab');
	await timeline.getByRole('spinbutton', { name: 'Keyframe opacity', exact: true }).fill('0.5');
	await timeline.getByRole('spinbutton', { name: 'Keyframe opacity', exact: true }).press('Tab');
	const time = timeline.getByRole('slider', { name: 'Animation time (ms)', exact: true });
	await time.fill('500');
	await expect(rectangle).toHaveAttribute('x', '170');
	await expect(rectangle).toHaveAttribute('opacity', '0.75');
	await timeline.getByRole('button', { name: 'Add keyframe', exact: true }).click();
	await expect(timeline.getByRole('combobox', { name: 'Keyframe', exact: true }).locator('option')).toHaveCount(3);
	await time.fill('0');
	await timeline.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(async () => Number(await rectangle.getAttribute('x'))).toBeGreaterThan(120);
	await timeline.getByRole('button', { name: 'Pause', exact: true }).click();
	await timeline.getByRole('checkbox', { name: 'Loop', exact: true }).check();
	await time.fill('0');
	await timeline.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(async () => Number((await timeline.locator('.ash-design-motion-time').textContent())!.match(/\d+/u)![0])).toBeGreaterThan(1100);
	await expect(timeline.getByRole('button', { name: 'Pause', exact: true })).toBeEnabled();
	await timeline.getByRole('button', { name: 'Pause', exact: true }).click();
	await tools.getByRole('button', { name: 'Code', exact: true }).click();
	await expect(codeTabs).toHaveText(codeTabsBefore);
	const source = canvas.getByRole('textbox', { name: 'Generated code', exact: true });
	await expect(source).toBeVisible();
	await expect(source).toHaveValue(/@keyframes[\s\S]*data-design-id=[\s\S]*ash-design-document/u);
	const html = await source.inputValue();
	const preview = await page.context().newPage();
	try {
		await preview.setContent(html);
		const exported = preview.locator('[data-design-id]');
		await exported.evaluate(element => {
			const animation = element.getAnimations()[0];
			animation.pause();
			animation.currentTime = 500;
		});
		await expect(exported).toHaveCSS('opacity', '0.75');
		await expect(exported).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 50, 0)');
		const document = await preview.locator('#ash-design-document').textContent();
		expect(parseCanvasDocument(document!).shapes[0].motion!.keyframes).toHaveLength(3);
	} finally { await preview.close(); }
	await tools.getByRole('button', { name: 'Design', exact: true }).click();
	await expect(rectangle).toHaveAttribute('x', '120');
	await expect(rectangle).toHaveAttribute('opacity', '1');
	await tools.getByRole('button', { name: 'Draw', exact: true }).click();
	await page.mouse.move(x + 200, y);
	await page.mouse.down();
	await page.mouse.move(x + 260, y + 60, { steps: 8 });
	await page.mouse.up();
	await expect(canvas.locator('path[data-shape-id]')).toHaveCount(1);
	await canvas.focus();
	await page.keyboard.press('ControlOrMeta+z');
	await expect(canvas.locator('path[data-shape-id]')).toHaveCount(0);
	await page.keyboard.press('ControlOrMeta+Shift+z');
	await expect(canvas.locator('path[data-shape-id]')).toHaveCount(1);
	await tools.getByRole('button', { name: 'Select (V)', exact: true }).click();
	await canvas.focus();
	await expect(canvas).toBeFocused();
	await page.keyboard.press('ControlOrMeta+a');
	await expect(canvas.locator('.ash-canvas-selection rect')).toHaveCount(2);
	await page.keyboard.press('Delete');
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(0);
	await page.setViewportSize({ width: 620, height: 700 });
	await expect.poll(async () => {
		const [toolsBounds, viewportBounds] = await Promise.all([tools.boundingBox(), viewport.boundingBox()]);
		return toolsBounds && viewportBounds ? toolsBounds.x + toolsBounds.width - viewportBounds.x - viewportBounds.width : Infinity;
	}).toBeLessThanOrEqual(0);
	const narrowBounds = (await tools.boundingBox())!;
	const narrowViewport = (await viewport.boundingBox())!;
	expect(narrowBounds.x).toBeGreaterThanOrEqual(narrowViewport.x);
	expect(narrowBounds.x + narrowBounds.width).toBeLessThanOrEqual(narrowViewport.x + narrowViewport.width);
});
