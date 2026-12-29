import { expect, test, type Page } from '@playwright/test';
import libraryMessages from '../../../localization/zh-CN/library.json' with { type: 'json' };

async function library(page: Page, enabled = true) {
	await page.goto('/sessions.html?artifacts' + (enabled ? '&learning' : ''));
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
	const home = page.locator('.ash-library-home');
	await expect(home).toBeVisible();
	return home;
}

test.afterEach(async ({ page }) => {
	expect(await page.evaluate(() => [...window.ashSessionsIntegration.errors])).toEqual([]);
});

test('Library hides knowledge when the profile has no learning capability', async ({ page }) => {
	const home = await library(page, false);
	await expect(home.getByRole('tab', { name: 'Assets' })).toBeVisible();
	await expect(home.getByRole('tab', { name: 'Knowledge' })).toHaveCount(0);
});

test('Knowledge preserves a draft, copies the Brand template and keeps Chat and Code scopes separate', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1360, height: 860 });
	const home = await library(page);
	const tab = home.getByRole('tab', { name: 'Knowledge', exact: true });
	const button = (name: string) => home.getByRole('button', { name, exact: true });
	await tab.click();
	await expect(home.getByText('Automatic learning is off')).toBeVisible();
	await expect(home.getByLabel('Search knowledge')).toBeVisible();
	await button('From source or template…').click();
	await page.getByRole('option', { name: /Brand guidelines/ }).click();
	const body = home.getByRole('textbox', { name: 'Page content' });
	await expect(body).toHaveValue(/Audience and positioning/);
	await expect.poll(() => body.evaluate(input => input.clientHeight)).toBeGreaterThan(130);
	await expect(home.getByLabel('Search knowledge')).toBeHidden();
	await page.screenshot({ path: testInfo.outputPath('knowledge-draft.png') });
	await body.fill('Use plain language and show a real example.');
	await home.getByRole('tab', { name: 'Assets' }).click();
	await tab.click();
	await expect(body).toHaveValue('Use plain language and show a real example.');
	await button('Save page').click();
	await expect(home.getByText('Protected from automatic edits', { exact: false })).toBeVisible();
	await expect(home.getByText('Use plain language and show a real example.')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('knowledge-review.png') });
	await button('All knowledge').click();
	await expect(home.getByText('Brand guidelines', { exact: true })).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('knowledge-library.png') });
	const picker = (name: string) => home.getByRole('combobox', { name: new RegExp(name) });
	await picker('Mode').click();
	await page.getByRole('option', { name: 'Code' }).click();
	await expect(home.getByText('Brand guidelines', { exact: true })).toHaveCount(0);
	await picker('Project').click();
	await expect(page.getByRole('option', { name: 'Chat project' })).toHaveCount(0);
	await page.getByRole('option', { name: 'Backend' }).click();
	await expect(picker('Project')).toContainText('Backend');
});

test('Knowledge settings persist only the requested switch and fit a narrow window', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1180, height: 830 });
	const home = await library(page);
	await home.getByRole('tab', { name: 'Knowledge' }).click();
	const settings = home.getByRole('button', { name: 'Learning settings', exact: true });
	await settings.click();
	const organize = home.getByRole('switch', { name: 'Organize knowledge' });
	await expect(organize).not.toBeChecked();
	await expect(home.getByLabel('Search knowledge')).toBeHidden();
	await organize.press('Space');
	await expect(home.getByRole('button', { name: 'Organize now' })).toBeEnabled();
	await home.getByRole('button', { name: 'All knowledge' }).click();
	await settings.click();
	await expect(organize).toBeChecked();
	await expect(home.getByRole('switch', { name: 'Use knowledge in conversations' })).not.toBeChecked();
	await expect(home.getByRole('switch', { name: 'Update memories' })).toBeDisabled();
	await page.setViewportSize({ width: 820, height: 810 });
	const section = home.locator('.ash-learning');
	await expect.poll(() => section.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
	await page.screenshot({ path: testInfo.outputPath('knowledge-settings.png') });
});

test('The Chat project overview opens its own Library knowledge, without changing the window mode', async ({ page }) => {
	await page.goto('/sessions.html?artifacts&learning&projectCreation&chatProject');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
	await page.getByText('Chat project', { exact: true }).first().click();
	await page.getByRole('button', { name: 'View knowledge', exact: true }).click();
	const home = page.locator('.ash-library-home');
	await expect(home.getByRole('tab', { name: 'Knowledge', selected: true })).toBeVisible();
	await expect(home.getByRole('combobox', { name: /Mode/ })).toContainText('Chat');
	await expect(home.getByRole('combobox', { name: /Project/ })).toContainText('Chat project');
});

test('A project method is reviewed, approved and disabled from the version inspector', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1360, height: 960 });
	const home = await library(page);
	await home.getByRole('tab', { name: 'Knowledge' }).click();
	await home.getByRole('combobox', { name: /Mode/ }).click();
	await page.getByRole('option', { name: 'Code' }).click();
	await home.getByRole('combobox', { name: /Project/ }).click();
	await page.getByRole('option', { name: 'Backend' }).click();
	await home.getByText('release-review', { exact: true }).click();
	await expect(home.getByText('Current version', { exact: true })).toBeVisible();
	await expect(home.getByText('Proposed version', { exact: true })).toBeVisible();
	await expect(home.getByText('Evaluation passed')).toBeVisible();
	await expect(home.getByText(/Previous · Fail.*Candidate · Pass/)).toBeVisible();
	await expect(home.getByText('Use of this version')).toBeVisible();
	await expect(home.getByText('Write a welcome message')).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('skill-review.png') });
	await home.getByRole('button', { name: 'Approve and enable' }).click();
	await expect(home.getByText('Proposed version')).toHaveCount(0);
	await expect(home.getByText('Check the changelog, confirm dates', { exact: false })).toBeVisible();
	await home.getByRole('button', { name: 'Disable and archive' }).click();
	await expect(home.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
	await home.getByRole('button', { name: 'All knowledge', exact: true }).click();
	await home.getByRole('button', { name: 'Learning settings', exact: true }).click();
	await expect(home.getByRole('switch', { name: 'Update memories' })).toBeDisabled();
	await expect(home.getByText('Manage memory permissions for this scope in Code settings.')).toBeVisible();
});

test('Chinese learning settings show usage, consent and independent switches in a narrow window', async ({ page }, testInfo) => {
	const zh = libraryMessages.ash;
	await page.setViewportSize({ width: 920, height: 880 });
	await page.goto('/sessions.html?artifacts&learning&locale=zh-CN');
	await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
	await page.locator('.ash-sessions-navigation').getByRole('button', { name: zh['sessions.library.title'], exact: true }).click();
	const home = page.locator('.ash-library-home');
	await home.getByRole('tab', { name: zh['learning.knowledge'], exact: true }).click();
	await expect(home.getByText(zh['learning.off'])).toBeVisible();
	await home.getByRole('button', { name: zh['learning.settings'], exact: true }).click();
	await expect(home.getByText(zh['learning.notice'])).toBeVisible();
	const toggle = (name: string) => home.getByRole('switch', { name, exact: true });
	await expect(toggle(zh['learning.memory'])).toBeDisabled();
	await toggle(zh['learning.organize']).press('Space');
	await expect(toggle(zh['learning.organize'])).toBeChecked();
	await expect(toggle(zh['learning.recall'])).not.toBeChecked();
	await expect(toggle(zh['learning.suggest'])).not.toBeChecked();
	await expect(home.getByText(zh['learning.scheduleHelp'])).toBeVisible();
	await expect(home.getByRole('button', { name: zh['learning.run'], exact: true })).toBeEnabled();
	expect(await home.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
	await page.screenshot({ path: testInfo.outputPath('learning-zh.png') });
});
