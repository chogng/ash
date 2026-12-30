import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { expectFloatingToolbarLayout } from '../../../../../../../test/automation/floatingToolbar.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';

suite('Canvas text toolbar', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Canvas text menus and shortcuts retain the selected characters and edit a single URL', async () => {
		const { page, context } = browserTests;
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await page.setViewportSize({ width: 1440, height: 960 });
		await openSessionsPage(page, 'multiHost');
		await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
		const canvas = page.getByRole('region', { name: 'Design canvas' });
		await canvas.press('t');
		await canvas.locator('.ash-canvas-viewport').click();
		const text = canvas.getByRole('textbox', { name: 'Edit text' });
		const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
		const prompt = page.getByRole('combobox', { name: /Insert link|Edit link/ });
		await page.keyboard.type('Read more');
		for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft');
		await text.press('Shift+F10');
		await expect(item('Copy')).toBeEnabled();
		await expect(item('Ask Ash')).toBeEnabled();
		await expect(item('Delete')).toHaveCount(0);
		await item('Insert link').click();
		await prompt.fill('https://example.org/');
		await prompt.press('Enter');
		const link = text.locator('[data-canvas-text-link]');
		await expect(link).toHaveText('more');
		await text.press('ControlOrMeta+k');
		await expect(prompt).toHaveValue('https://example.org/');
		await prompt.fill('https://example.org/new');
		await prompt.press('Enter');
		await link.click({ button: 'right' });
		await item('Link').press('ArrowRight');
		await expect(item('Open link')).toBeEnabled();
		await expect(item('Edit link')).toBeEnabled();
		await item('Copy link').click();
		await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://example.org/new');
		await text.press('Shift+F10');
		await item('Link').press('ArrowRight');
		await item('Remove link').click();
		await expect(link).toHaveCount(0);
		await expect(text).toHaveText('Read more');
		await text.press('ControlOrMeta+z');
		await expect(link).toHaveText('more');
		await text.press('ControlOrMeta+a');
		await text.press('Shift+F10');
		await item('Link').press('ArrowRight');
		await expect(item('Copy link')).toHaveCount(0);
		await expect(item('Open link')).toHaveCount(0);
		await expect(item('Remove link')).toBeEnabled();
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await expect(text).toBeFocused();
		await text.press('ArrowRight');
		for (let i = 0; i < 4; i++) await text.press('Shift+ArrowLeft');
		await text.press('ControlOrMeta+j');
		const draft = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor');
		await expect(draft).toContainText('more');
		await expect(draft).not.toContainText('Read more');
	});

	for (const kind of ['design', 'whiteboard']) {
		test(`Canvas text toolbar keeps the editable range in ${kind}`, async () => {
			const { page } = browserTests;
			await page.setViewportSize({ width: 1440, height: 900 });
			await openSessionsPage(page, 'multiHost');
			await new QuickAccess(page).runCommand('sessions.artifacts.open.' + kind);
			const canvas = page.getByRole('region', { name: 'Design canvas' });
			const toolbar = canvas.getByRole('toolbar', { name: 'Text formatting' });
			await expect(toolbar).toHaveCount(0);
			if (kind === 'whiteboard') {
				await canvas.getByRole('button', { name: 'Add note', exact: true }).click();
				await canvas.press('Enter');
			} else {
				await canvas.press('t');
				await canvas.locator('.ash-canvas-viewport').click();
			}
			const text = canvas.getByRole('textbox', { name: 'Edit text' });
			await expect(text).toBeFocused();
			await expect(toolbar).toBeVisible();
			await expectFloatingToolbarLayout(toolbar);
			await page.keyboard.type('Hello');
			await page.keyboard.press('Shift+ArrowLeft');
			await toolbar.getByRole('button', { name: 'Bold', exact: true }).click();
			await expect(text).toBeFocused();
			await expect(text.locator('span').last()).toHaveText('o');
			await expect(text.locator('span').last()).toHaveCSS('font-weight', '700');
			await expect(text.locator('span').first()).toHaveCSS('font-weight', '400');
			await page.keyboard.press('ControlOrMeta+b');
			await expect(text.locator('span').last()).toHaveCSS('font-weight', '400');
			const finish = toolbar.getByRole('button', { name: 'Finish editing text' });
			if (kind === 'whiteboard') {
				await finish.click();
			} else {
				await expect(finish).toHaveCount(0);
				await page.keyboard.press('Escape');
				await expect(toolbar).toBeVisible();
				await page.keyboard.press('Escape');
			}
			await expect(toolbar).toHaveCount(0);
			await expect(canvas).toBeFocused();
		});
	}
});
