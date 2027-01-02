import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { expectFloatingToolbarLayout } from '../../../../../../../test/automation/floatingToolbar.js';
import { expectInlineInput } from '../../../../../../../test/automation/inlineEdit.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { Color } from '../../../../../base/common/color.js';

suite('Sheet editor', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Data and Sheets share registered toolbars and keep view actions with their own editor', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		const home = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true });
		await home.click();
		await page.locator('.ash-artifacts-card.data').click();
		const header = page.locator('.ash-editor-group-header > .ash-editor-pane-toolbar-host > .ash-editor-pane-toolbar:visible');
		const commands = page.locator('.ash-editor-group-header .ash-editor-title-actions');
		await expect(header).toHaveCount(1);
		await expect(commands).toHaveCount(1);
		await expect(commands).toHaveAttribute('data-toolbar-kind', 'data');
		const data = page.locator('.ash-data-editor-pane:visible');
		await expect(data.locator('.ash-data-header')).toHaveCount(0);
		const more = header.getByRole('button', { name: 'More Actions', exact: true });
		await expect(more).toHaveCount(1);
		await expect(header.getByRole('button', { name: 'Source options' }).locator('[data-ash-icon-id="gear"]')).toBeVisible();
		await expect(data.locator('.ash-floating-toolbar [data-action-id="submenu.data.add"]')).toBeVisible();
		await expectFloatingToolbarLayout(data.locator('.ash-floating-toolbar'));
		await header.getByRole('button', { name: 'Source options' }).click();
		await expect(page.getByRole('menuitemcheckbox', { name: 'First row as headers' })).toBeVisible();
		await page.keyboard.press('Escape');
		await header.getByRole('button', { name: 'Source data' }).click();
		await expect(data.locator('.ash-data-source-preview')).toBeVisible();
		await expect(data.locator('.ash-floating-toolbar')).toBeHidden();
		await header.getByRole('button', { name: 'Dashboard' }).click();
		await expect(data.locator('.ash-floating-toolbar')).toBeVisible();

		// An overflowed split button still offers both the mode toggle and its commands.
		await header.evaluate(node => { node.style.maxWidth = '120px'; });
		await expect(header.getByRole('button', { name: 'Source data' })).toHaveCount(0);
		await more.click();
		await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toBeVisible();
		await page.getByRole('menuitem', { name: 'Comment options', exact: true }).hover();
		await expect(page.getByRole('menuitemcheckbox', { name: 'Comment', exact: true })).toBeVisible();
		await page.getByRole('menuitem', { name: 'Show all comments' }).click();
		await expect(page.getByRole('dialog', { name: 'Comments', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await page.keyboard.press('Escape');
		await more.click();
		await page.getByRole('menuitem', { name: 'Data view', exact: true }).hover();
		await page.getByRole('menuitemcheckbox', { name: 'Source data', exact: true }).click();
		await expect(data.locator('.ash-data-source-preview')).toBeVisible();
		await header.evaluate(node => { node.style.removeProperty('max-width'); });
		await expect(header.getByRole('button', { name: 'Source data' })).toHaveAttribute('aria-pressed', 'true');
		await home.click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		await expect(commands).toHaveCount(1);
		await expect(commands).toHaveAttribute('data-toolbar-kind', 'sheet');
		await expect(header.locator('[data-action-id^="data."], [data-action-id^="submenu.data."]')).toHaveCount(0);
		await expect(more).toHaveCount(1);
		await expect(header.getByRole('toolbar', { name: 'Sheet navigation' }).locator('[data-action-id="sheet.filterViews"]')).toBeVisible();
		await expect(header.locator('.ash-editor-toolbar-actions [data-action-id="submenu.sessions.artifacts.commentOptions"]')).toBeVisible();
		await expect(header.getByRole('toolbar').getByRole('textbox')).toHaveCount(0);
		const share = header.getByRole('button', { name: 'Share', exact: true });
		await expect(share).toBeVisible();
		const formula = header.getByRole('textbox', { name: 'Formula bar' });
		const field = await formula.elementHandle();
		await formula.focus();
		await header.evaluate(node => { node.style.maxWidth = '240px'; });
		await expect(share).toHaveCount(0);
		await expect(formula).toBeFocused();
		await more.click();
		await expect(page.getByRole('menuitem', { name: 'Share', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Print preview', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Data view', exact: true })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await header.evaluate(node => { node.style.removeProperty('max-width'); });
		await expect(share).toBeVisible();
		expect(await formula.evaluate((node, previous) => node === previous, field)).toBe(true);
		const toolbar = page.locator('.ash-artifact-draft-pane:visible .ash-floating-toolbar');
		await expect(toolbar.locator('[data-action-id="sheet.bold"]')).toBeVisible();
		await expect(toolbar.locator('[data-action-id="sessions.artifacts.toggleAsk"]')).toBeVisible();
		await expectFloatingToolbarLayout(toolbar);
		await expect(toolbar.locator('[data-action-id^="data."], [data-action-id^="submenu.data."]')).toHaveCount(0);
	});

	test('Print preview mounts on first use and returns focus to the selected cell', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const sheet = page.locator('.ash-sheets-editor:visible');
		const cell = sheet.getByRole('textbox', { name: 'Cell C2', exact: true });
		await cell.click();
		await expect(sheet.locator('.ash-sheet-print-preview')).toHaveCount(0);
		const menu = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'More Actions' });
		for (let i = 0; i < 2; i++) {
			await menu.click();
			await page.getByRole('menuitem', { name: 'Print preview', exact: true }).click();
			const preview = sheet.getByRole('region', { name: 'Print preview' });
			await expect(preview).toBeFocused();
			await expect(sheet.locator('.ash-sheet-print-preview')).toHaveCount(1);
			if (i === 0) {
				await menu.click();
				await page.getByRole('menuitem', { name: 'Close print preview', exact: true }).click();
			} else {
				await preview.press('Escape');
			}
			await expect(cell).toBeFocused();
		}
	});

	test('Cell text and the empty editor stay centered inside a single focus border', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const input = page.locator('.ash-sheets-editor:visible').getByRole('textbox', { name: 'Cell B7', exact: true });
		const cell = input.locator('..');
		const original = (await cell.boundingBox())!;
		const expectCentered = async (content: Locator) => {
			const box = (await content.boundingBox())!;
			expect(Math.abs(box.y + box.height / 2 - original.y - original.height / 2)).toBeLessThan(1);
		};
		await input.click();
		await expect(input).not.toHaveAttribute('aria-placeholder');
		await input.dblclick();
		await expect(input).toBeFocused();
		await expect(input).toHaveAttribute('aria-placeholder', '@ to insert, = for a formula');
		await expectCentered(input);
		const hint = cell.getByText('@ to insert, = for a formula', { exact: true });
		await expectCentered(hint);
		const family = await page.locator('.ash-sheets-editor:visible').evaluate(node => getComputedStyle(node).fontFamily);
		await expect(input).toHaveCSS('font-family', family);
		await expect(hint).toHaveCSS('font-family', family);
		expect((await hint.boundingBox())!.width).toBeGreaterThan(original.width);
		expect(await cell.evaluate(node => getComputedStyle(node, '::after').borderBottomStyle)).toBe('solid');
		await expect(input).toHaveCSS('outline-style', 'none');
		const neighbor = page.locator('.ash-sheets-editor:visible').getByRole('textbox', { name: 'Cell C7', exact: true });
		await neighbor.click({ position: { x: 8, y: 12 } });
		await expect(neighbor).toBeFocused();
		await expect(hint).toBeHidden();
		await input.press('F2');
		await page.keyboard.type('Sales');
		await expect(input).not.toHaveAttribute('aria-placeholder');
		expect(await cell.boundingBox()).toEqual(original);
		await expectCentered(input);
		await input.press('Enter');
		await expectCentered(cell.getByText('Sales', { exact: true }));
		await input.press('F2');
		await expectCentered(input);
		await expect(input).not.toHaveAttribute('aria-placeholder');
	});

	test('Typing @ offers cell values without consuming literal text or formula suggestions', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const input = page.locator('.ash-sheets-editor:visible').getByRole('textbox', { name: 'Cell B7', exact: true });
		const insert = page.getByRole('listbox', { name: 'Insert into cell' });
		await input.click();
		await page.keyboard.type('@');
		await expect(input).toBeFocused();
		const time = insert.getByRole('option', { name: 'Time', exact: true });
		await expect(time).toBeVisible();
		const value = await time.getAttribute('aria-description');
		await input.press('ArrowDown');
		await input.press('Enter');
		await expect(insert).toBeHidden();
		await expect(input).toHaveValue(value!);
		await input.press('Enter');
		await page.keyboard.press('ControlOrMeta+z');
		await expect(input).toHaveValue('');
		await input.dblclick();
		await page.keyboard.type('@name');
		await expect(insert).toBeHidden();
		await expect(input).toHaveValue('@name');
		await input.press('Escape');
		await page.keyboard.type('=su');
		await expect(page.getByRole('listbox', { name: 'Functions' }).getByRole('option', { name: 'SUM', exact: true })).toBeVisible();
	});

	test('Sheet commands focus the current formula bar and preserve the cell while browsing functions', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const sheet = page.locator('.ash-sheets-editor:visible');
		const commands = new QuickAccess(page);
		const address = page.getByRole('textbox', { name: 'Go to cell' });
		const formula = page.getByRole('textbox', { name: 'Formula bar' });
		const cell = sheet.getByRole('textbox', { name: 'Cell C2', exact: true });
		await sheet.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		await commands.runCommand('sheet.goToCell');
		await expect(address).toBeFocused();
		await address.fill('C2');
		await address.press('Enter');
		await expect(cell).toBeFocused();
		await commands.runCommand('sheet.focusFormulaBar');
		await expect(formula).toBeFocused();
		await expect(formula).toHaveValue('2400');
		await commands.runCommand('sheet.insertFunction');
		await expect(page.getByRole('listbox', { name: 'Functions' })).toBeVisible();
		await expect(formula).toBeFocused();
		await formula.press('Escape');
		await expect(formula).toHaveValue('2400');
		await commands.runCommand('sheet.manageNames');
		await expect(sheet.getByRole('region', { name: 'Named ranges' })).toBeVisible();
		await expect(cell).toHaveValue('2400');
	});

	test('Review cursor follows profile and account changes without guessing among connections', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples&subscriptionLogout=work');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const button = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Comment', exact: true });
		const surface = page.locator('.ash-sheets-editor:visible .ash-comment-review');
		await button.click();
		await expect(surface).toHaveCSS('outline-style', 'solid');
		const cursor = () => surface.evaluate(el => {
			const data = getComputedStyle(el).cursor.match(/^url\("data:image\/svg\+xml,([^"]+)"\)/)?.[1];
			return data && new DOMParser().parseFromString(decodeURIComponent(data), 'image/svg+xml').querySelector('text')?.textContent;
		});
		await expect.poll(cursor).toBe('');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', 'Casey'));
		await surface.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		const field = page.getByRole('textbox', { name: 'Comment text' });
		const pin = surface.getByRole('button', { name: 'Comments at A1' });
		const bubble = () => pin.evaluate(el => {
			const data = el.style.getPropertyValue('--ash-comment-bubble').split(',')[1].slice(0, -2);
			const svg = new DOMParser().parseFromString(decodeURIComponent(data), 'image/svg+xml');
			return { initial: svg.querySelector('text')?.textContent, color: svg.querySelector('path')?.getAttribute('fill') };
		});
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		const rows = panel.getByRole('article');
		const composer = panel.locator('.ash-comment-composer');
		const expectAvatar = async (row: Locator, initial: string, color: string) => {
			const avatar = row.locator('.ash-comment-avatar');
			await expect(avatar).toHaveAttribute('aria-hidden', 'true');
			await expect(avatar).toHaveText(initial);
			await expect(avatar).toHaveCSS('width', '24px');
			await expect(avatar).toHaveCSS('height', '24px');
			await expect(avatar).toHaveCSS('color', 'rgb(255, 255, 255)');
			await expect(avatar).toHaveCSS('background-color', Color.Format.CSS.formatRGB(Color.fromHex(color)));
		};
		const all = async () => {
			await page.getByRole('button', { name: 'Comment options' }).click();
			await page.getByRole('menuitem', { name: 'Show all comments' }).click();
		};
		await expectAvatar(composer, 'C', '#4b9f37');
		await panel.screenshot({ path: info.outputPath('sheet-comment-new.png') });
		await field.fill('Original post');
		await field.press('Enter');
		await expect.poll(bubble).toEqual({ initial: 'C', color: '#4b9f37' });
		await pin.click();
		await expectAvatar(rows, 'C', '#4b9f37');
		await expect(rows.locator('.ash-comment-author')).toHaveText('You');
		await expectAvatar(composer, 'C', '#4b9f37');
		await field.fill('Reply from another account');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', undefined));
		await expect.poll(cursor).toBe('');
		await page.evaluate(() => window.ashSessionsIntegration.removeWorkSubscription!());
		await expect.poll(cursor).toBe('G');
		const other = await bubble();
		expect(other.initial).toBe('C');
		expect(other.color).toMatch(/^#[0-9a-f]{6}$/);
		expect(other.color).not.toBe('#4b9f37');
		await expectAvatar(rows, 'C', other.color!);
		await expect(rows.locator('.ash-comment-author')).toHaveText('Casey');
		await expect(pin).toHaveAttribute('aria-expanded', 'true');
		await expectAvatar(composer, 'G', '#4b9f37');
		await expect(field).toHaveValue('Reply from another account');
		await expect(field).toBeFocused();
		await field.press('Enter');
		await expect(pin).toHaveAttribute('aria-expanded', 'false');
		await expect.poll(bubble).toEqual(other);
		await all();
		await expectAvatar(rows, 'C', other.color!);
		await expect(rows.locator('.ash-comment-author')).toHaveText('Casey');
		await panel.screenshot({ path: info.outputPath('sheet-comment-list.png') });
		await rows.getByRole('button', { name: /!A1/ }).click();
		const first = rows.first();
		await expectAvatar(first, 'C', other.color!);
		await expectAvatar(rows.last(), 'G', '#4b9f37');
		await expectAvatar(composer, 'G', '#4b9f37');
		await expect(rows.locator('.ash-comment-author')).toHaveText(['Casey', 'You']);
		await panel.screenshot({ path: info.outputPath('sheet-comment-thread.png') });
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-dark'));
		await expectAvatar(first, 'C', other.color!);
		await expectAvatar(rows.last(), 'G', '#4b9f37');
		await expectAvatar(composer, 'G', '#4b9f37');
		await panel.screenshot({ path: info.outputPath('sheet-comment-thread-dark.png') });
		await first.getByRole('button', { name: 'Delete comment', exact: true }).click();
		await expect.poll(bubble).toEqual(other);
		await all();
		await expectAvatar(rows, 'C', other.color!);
		await expect(rows.locator('.ash-comment-author')).toHaveText('Casey');
		await expect(rows.locator('p')).toHaveText('You · Reply from another account');
		await rows.getByRole('button', { name: /!A1/ }).click();
		await expectAvatar(rows, 'G', '#4b9f37');
		await expect(panel.getByRole('article')).toHaveCount(1);
		await expect(panel).toContainText('Reply from another account');
		await panel.getByRole('button', { name: 'Resolve thread' }).click();
		await expect(pin).toHaveCount(0);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', 'casey'));
		await expect.poll(cursor).toBe('C');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', '  Zoë'));
		await expect.poll(cursor).toBe('Z');
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.profile.fullName', undefined));
		await expect.poll(cursor).toBe('G');
		await expect(button.locator('.ash-icon-shape-comment-filled')).toBeVisible();
		await button.click();
		await expect(surface).toHaveCount(0);
	});

	test('Sheet comments restore the selected cell and append only on Ask Ash', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const sheet = page.locator('.ash-sheets-editor:visible');
		const header = page.locator('.ash-artifact-editor-header:visible');
		const comment = header.getByRole('button', { name: 'Comment', exact: true });
		const options = header.getByRole('button', { name: 'Comment options' });
		const all = async () => {
			await options.click();
			await page.getByRole('menuitem', { name: 'Show all comments' }).click();
		};
		await comment.press('ArrowDown');
		await expect(page.getByRole('menuitem', { name: 'Hide comment pins' })).toBeVisible();
		await page.keyboard.press('Escape');
		await all();
		await expect(comment).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('Escape');
		await expect(comment).toBeFocused();
		const panel = page.getByRole('dialog', { name: 'Comments', exact: true });
		const draft = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		await all();
		await panel.getByRole('button', { name: 'Close comments' }).click();
		await expect(comment).toBeFocused();
		await sheet.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		const input = panel.getByRole('textbox', { name: 'Comment text' });
		await input.fill('Check this total');
		await input.press('Enter');
		await expect(sheet.locator('.has-comment')).toHaveCount(1);
		await sheet.getByRole('button', { name: 'Comments at A1' }).click();
		await expect(panel).toContainText('Check this total');
		await input.press('Escape');
		await expect(draft).not.toContainText('Check this total');
		await all();
		await panel.getByRole('article').getByRole('button', { name: /!A1/ }).click();
		await panel.getByRole('button', { name: 'Ask Ash', exact: true }).click();
		await expect(draft).toContainText('Check this total');
		await expect(draft).toContainText('!A1');
	});

	test('Artifact and worksheet titles validate and rename independently with focus restored to each owner', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const activeTab = page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
		await expect(activeTab).toHaveAccessibleName('Sheets example');
		const menu = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'More Actions', exact: true });
		await menu.press('ContextMenu');
		await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toBeVisible();
		await expect(menu).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(menu).toBeFocused();
		await menu.click();
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		const artifact = page.getByRole('textbox', { name: 'Rename artifact' });
		await expect(artifact).toBeFocused();
		await expectInlineInput(artifact);
		await artifact.fill(' ');
		await artifact.press('Enter');
		await expect(artifact).toHaveAttribute('aria-invalid', 'true');
		await artifact.fill(' Expenses ');
		await artifact.press('Enter');
		await expect(activeTab).toHaveAccessibleName('Expenses');
		await expect(menu).toBeFocused();

		const tabs = page.getByRole('tablist', { name: 'Worksheets' });
		const original = tabs.getByRole('tab', { name: 'Sheet1', exact: true });
		await original.dblclick();
		const sheet = page.getByRole('textbox', { name: 'Rename sheet' });
		await expect(sheet).toHaveValue('Sheet1');
		await expectInlineInput(sheet);
		await sheet.fill('Discard');
		await sheet.press('Escape');
		await expect(original).toBeFocused();
		await original.dblclick();
		await sheet.fill(' Sales ');
		await sheet.press('Enter');
		await expect(tabs.getByRole('tab', { name: 'Sales', exact: true })).toBeFocused();
		await expect(activeTab).toHaveAccessibleName('Expenses');
	});

	test('Sheet grid reuses ScrollableElement overlay scrollbars without reserving viewport layout space', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&artifactExamples');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
		await page.locator('.ash-artifacts-card.sheet').filter({ hasText: 'Sheets example' }).click();
		const sheet = page.locator('.ash-sheets-editor:visible');
		const host = sheet.locator('.ash-sheet-grid-host');
		const grid = sheet.getByRole('grid');
		const vertical = host.locator('> .ash-scrollbar-track-vertical');
		const horizontal = host.locator('> .ash-scrollbar-track-horizontal');

		await expect(host).toHaveClass(/ash-scrollable-element/);
		await expect(grid).toHaveClass(/ash-scrollbar-viewport/);
		await expect(grid).toHaveCSS('scrollbar-width', 'none');
		await expect(grid).toHaveCSS('overscroll-behavior', 'contain');
		await expect(vertical).toHaveAttribute('role', 'scrollbar');
		await expect(horizontal).toHaveAttribute('role', 'scrollbar');
		await expect(vertical).toHaveJSProperty('tabIndex', -1);
		await expect(horizontal).toHaveJSProperty('tabIndex', -1);
		await expect(host).toHaveJSProperty('tabIndex', -1);

		const metrics = await host.evaluate(node => {
			const viewport = node.querySelector<HTMLElement>('.ash-sheet-grid')!;
			const header = node.querySelector<HTMLElement>('.ash-sheet-header')!;
			const corner = node.querySelector<HTMLElement>('.ash-sheet-corner')!;
			const vTrack = node.querySelector<HTMLElement>('.ash-scrollbar-track-vertical')!;
			const hTrack = node.querySelector<HTMLElement>('.ash-scrollbar-track-horizontal')!;
			const hostRect = node.getBoundingClientRect();
			const headerRect = header.getBoundingClientRect();
			const cornerRect = corner.getBoundingClientRect();
			const vRect = vTrack.getBoundingClientRect();
			const hRect = hTrack.getBoundingClientRect();
			return {
				hostWidth: node.clientWidth,
				hostHeight: node.clientHeight,
				viewportWidth: viewport.clientWidth,
				viewportHeight: viewport.clientHeight,
				headerHeight: Math.round(headerRect.height),
				gutterWidth: Math.round(cornerRect.width),
				vTopOffset: Math.round(vRect.top - hostRect.top),
				hLeftOffset: Math.round(hRect.left - hostRect.left),
				vHidden: vTrack.hidden,
				hHidden: hTrack.hidden,
			};
		});
		expect(metrics.viewportWidth).toBe(metrics.hostWidth);
		expect(metrics.viewportHeight).toBe(metrics.hostHeight);
		expect(metrics.vHidden).toBe(false);
		expect(metrics.hHidden).toBe(false);
		expect(metrics.vTopOffset).toBe(metrics.headerHeight);
		expect(metrics.hLeftOffset).toBe(metrics.gutterWidth);

		// Hover reveals overlay tracks and clicking them scrolls both axes without stealing focus from cells.
		await host.hover();
		await expect(vertical).toHaveAttribute('data-visibility', 'visible');
		await expect(horizontal).toHaveAttribute('data-visibility', 'visible');
		const vBox = (await vertical.boundingBox())!;
		await page.mouse.click(vBox.x + vBox.width / 2, vBox.y + vBox.height * 0.5);
		await expect.poll(() => grid.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
		const hBox = (await horizontal.boundingBox())!;
		await page.mouse.click(hBox.x + hBox.width * 0.5, hBox.y + hBox.height / 2);
		await expect.poll(() => grid.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);

		// Scrolling to both ends keeps each thumb inside its inset track bounds.
		await grid.evaluate(el => {
			el.scrollTop = el.scrollHeight;
			el.scrollLeft = el.scrollWidth;
		});
		await expect.poll(() => host.evaluate(node => {
			const vTrack = node.querySelector<HTMLElement>('.ash-scrollbar-track-vertical')!.getBoundingClientRect();
			const vThumb = node.querySelector<HTMLElement>('.ash-scrollbar-track-vertical > .ash-scrollbar-thumb')!.getBoundingClientRect();
			const hTrack = node.querySelector<HTMLElement>('.ash-scrollbar-track-horizontal')!.getBoundingClientRect();
			const hThumb = node.querySelector<HTMLElement>('.ash-scrollbar-track-horizontal > .ash-scrollbar-thumb')!.getBoundingClientRect();
			return vThumb.top >= vTrack.top - 0.5 && vThumb.bottom <= vTrack.bottom + 0.5
				&& hThumb.left >= hTrack.left - 0.5 && hThumb.right <= hTrack.right + 0.5
				&& Math.abs(vThumb.bottom - vTrack.bottom) <= 1 && Math.abs(hThumb.right - hTrack.right) <= 1;
		})).toBe(true);

		// Comment review mode targets the viewport, leaving overlay scrollbars draggable.
		await grid.evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0; });
		const comment = page.locator('.ash-artifact-editor-header:visible').getByRole('button', { name: 'Comment', exact: true });
		await comment.click();
		await expect(grid).toHaveClass(/ash-comment-review/);
		await host.hover();
		await page.mouse.click(vBox.x + vBox.width / 2, vBox.y + vBox.height * 0.4);
		await expect.poll(() => grid.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
		await expect(page.getByRole('dialog', { name: 'Comments', exact: true })).toHaveCount(0);
		await comment.click();
		await expect(grid).not.toHaveClass(/ash-comment-review/);

		// Shift+Tab from Cell A1 moves to the formula bar without stopping on the scrollbar host or tracks.
		await grid.evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0; });
		await grid.getByRole('textbox', { name: 'Cell A1', exact: true }).click();
		await page.keyboard.press('Shift+Tab');
		await expect(page.getByRole('textbox', { name: 'Formula bar' })).toBeFocused();
	});
});
