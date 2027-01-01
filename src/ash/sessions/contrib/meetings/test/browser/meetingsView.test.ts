import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

suite('Meetings', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Meetings is available in both Chat and Code while Discussions lives under More', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const navigation = page.locator('.ash-sessions-navigation');

		await expect(navigation.getByRole('button', { name: 'Meetings', exact: true })).toBeVisible();
		await expect(navigation.getByRole('button', { name: 'Discussions', exact: true })).toHaveCount(0);

		await navigation.getByRole('button', { name: 'Meetings', exact: true }).click();
		await expect(page.locator('.ash-meetings-view')).toBeVisible();
		await expect(page.locator('.ash-meetings-footer')).toHaveCount(0);
		await expect(page.getByRole('heading', { name: 'No meetings yet', exact: true })).toBeVisible();

		const moreButton = page.locator('.ash-meetings-view').getByRole('button', { name: 'More meeting options', exact: true });
		await moreButton.click();
		await expect(page.getByRole('menuitem', { name: 'Create or Join Team Space…', exact: true })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: 'Dictation Settings…', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(moreButton).toBeFocused();

		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(navigation.getByRole('button', { name: 'Meetings', exact: true })).toBeVisible();
		await expect(navigation.getByRole('button', { name: 'Discussions', exact: true })).toHaveCount(0);

		await navigation.getByRole('button', { name: 'More', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		await expect(dialog.getByRole('button', { name: 'Discussions', exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
	});

	test('Local solo meetings support notes, manual transcript lines, tabs, search, and deletion', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		const navigation = page.locator('.ash-sessions-navigation');

		await navigation.getByRole('button', { name: 'Meetings', exact: true }).click();
		await expect(page.locator('.ash-meetings-view')).toBeVisible();

		await page.locator('.ash-meetings-view').getByRole('button', { name: 'New Meeting', exact: true }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		await expect(workspace).toBeVisible();

		// Rename inline
		await workspace.getByRole('button', { name: 'Rename Meeting', exact: true }).click();
		const titleInput = workspace.getByRole('textbox', { name: 'Meeting title', exact: true });
		await expect(titleInput).toBeFocused();
		await titleInput.fill('Architecture Review');
		await titleInput.press('Enter');
		await expect(workspace.getByRole('heading', { name: 'Architecture Review', exact: true })).toBeVisible();

		// Add multi-line transcript
		const composer = workspace.getByRole('textbox', { name: 'Add transcript lines', exact: true });
		await composer.fill('Alice: Ship the Meetings view today.\nBob: Confirm keyboard navigation.');
		await workspace.getByRole('button', { name: 'Add', exact: true }).click();
		await expect(workspace.locator('.meeting-line')).toHaveCount(2);
		await expect(workspace.getByRole('log')).toContainText('Alice');
		await expect(workspace.getByRole('log')).toContainText('Ship the Meetings view today.');

		// Update personal notes
		const notes = workspace.getByRole('textbox', { name: 'Scratchpad notes', exact: true });
		await notes.fill('Follow up on desktop dictation settings.');

		// Switch side tabs with keyboard
		const transcriptTab = workspace.getByRole('tab', { name: 'Transcript', exact: true });
		await transcriptTab.focus();
		await page.keyboard.press('ArrowRight');
		await expect(workspace.getByRole('tab', { name: 'Ask Ash', exact: true })).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('ArrowRight');
		await expect(workspace.getByRole('tab', { name: 'Details', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(workspace).toContainText('Saved locally in your Ash profile');

		// End meeting and return to catalog
		await workspace.getByRole('button', { name: 'End Meeting', exact: true }).click();
		await workspace.getByRole('button', { name: 'Meetings', exact: true }).click();

		const catalog = page.locator('.ash-meetings-view');
		await expect(catalog).toBeVisible();
		await expect(catalog.getByRole('button', { name: /Architecture Review/ })).toBeVisible();

		// Filter via search
		const search = catalog.getByRole('searchbox');
		await search.fill('nonexistent-topic');
		await expect(catalog.getByRole('status')).toContainText('No meetings match');
		await search.press('Escape');
		await expect(catalog.getByRole('button', { name: /Architecture Review/ })).toBeVisible();

		// Reopen and delete
		await catalog.getByRole('button', { name: /Architecture Review/ }).click();
		await expect(workspace.getByRole('textbox', { name: 'Scratchpad notes', exact: true })).toHaveValue('Follow up on desktop dictation settings.');
		await workspace.getByRole('button', { name: 'Delete Meeting', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Delete Meeting', exact: true }).click();
		await expect(catalog.getByRole('heading', { name: 'No meetings yet', exact: true })).toBeVisible();
	});

	test('Meetings renders localized Chinese strings across catalog and workspace', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&locale=zh-CN');
		const navigation = page.locator('.ash-sessions-navigation');

		await expect(navigation.getByRole('button', { name: '会议', exact: true })).toBeVisible();
		await expect(navigation.getByRole('button', { name: '讨论', exact: true })).toHaveCount(0);

		await navigation.getByRole('button', { name: '会议', exact: true }).click();
		const catalog = page.locator('.ash-meetings-view');
		await expect(catalog).toBeVisible();
		await expect(catalog.getByRole('heading', { name: '暂无会议', exact: true })).toBeVisible();
		await expect(catalog.getByRole('button', { name: '新建本地会议', exact: true })).toBeVisible();

		await catalog.getByRole('button', { name: '新建会议', exact: true }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		await expect(workspace).toBeVisible();
		await expect(workspace.getByRole('tab', { name: '问 Ash', exact: true })).toBeVisible();
		await expect(workspace.getByRole('tab', { name: '详情', exact: true })).toBeVisible();
		await expect(workspace.getByRole('textbox', { name: '随手笔记', exact: true })).toBeVisible();
	});
});
