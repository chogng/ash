import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { expectFloatingToolbarLayout } from '../../../../../../../test/automation/floatingToolbar.js';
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

		const catalog = page.locator('.ash-meetings-view');
		await expect(catalog.locator('.ash-meetings-toolbar-actions').getByRole('button', { name: 'New Meeting', exact: true })).toBeVisible();
		await expect(catalog.getByRole('button', { name: 'Join Call', exact: true })).toHaveCount(0);
		await expect(catalog.getByRole('button', { name: 'More meeting options', exact: true })).toHaveCount(0);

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

		await page.locator('.ash-meetings-empty').getByRole('button', { name: 'New Meeting', exact: true }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		await expect(workspace).toBeVisible();
		const toolbar = workspace.locator('.ash-floating-toolbar');
		await expectFloatingToolbarLayout(toolbar);
		await expect(toolbar.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
		await expect(toolbar.getByRole('button', { name: 'End Meeting', exact: true })).toHaveCount(0);
		await expect(workspace).toContainText('Not recording');

		// Returning to the catalog before recording shows no live banner or Paused badge
		await workspace.getByRole('button', { name: 'Meetings', exact: true }).click();
		await expect(page.locator('.ash-meetings-live')).toBeHidden();
		await expect(page.locator('.ash-meetings-view .ash-meeting-pill', { hasText: 'Paused' })).toHaveCount(0);
		await page.locator('.ash-meetings-view .ash-meeting-row-open').first().click();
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

		// Switch side tabs with floating toolbar and keyboard
		await toolbar.getByRole('button', { name: 'Ask Ash', exact: true }).click();
		await expect(workspace.getByRole('tab', { name: 'Ask Ash', exact: true })).toHaveAttribute('aria-selected', 'true');
		await toolbar.getByRole('button', { name: 'Details', exact: true }).click();
		await expect(workspace.getByRole('tab', { name: 'Details', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(workspace).toContainText('Saved locally in your Ash profile');

		const detailsTab = workspace.getByRole('tab', { name: 'Details', exact: true });
		await detailsTab.focus();
		await page.keyboard.press('ArrowLeft');
		await expect(workspace.getByRole('tab', { name: 'Ask Ash', exact: true })).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('ArrowLeft');
		await expect(workspace.getByRole('tab', { name: 'Transcript', exact: true })).toHaveAttribute('aria-selected', 'true');

		// End meeting via bottom floating toolbar and return to catalog
		await toolbar.getByRole('button', { name: 'End Meeting', exact: true }).click();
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

	test('Live call workspace supports mute, screen sharing with spotlight, participants, focus-preserving chat, transcript, and leave', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&meetingsCall');
		const navigation = page.locator('.ash-sessions-navigation');
		await navigation.getByRole('button', { name: 'Meetings', exact: true }).click();

		const catalog = page.locator('.ash-meetings-view');
		await expect(catalog).toBeVisible();
		await expect(catalog.getByRole('button', { name: 'Join Call', exact: true })).toHaveCount(0);
		await expect(catalog.getByRole('button', { name: 'More meeting options', exact: true })).toHaveCount(0);
		await catalog.locator('.ash-meetings-toolbar-actions').getByRole('button', { name: 'New Meeting', exact: true }).click();
		await page.locator('.ash-meeting-workspace .ash-floating-toolbar').getByRole('button', { name: 'Invite', exact: true }).click();
		await page.getByRole('option', { name: /#general/ }).click();

		const workspace = page.locator('.ash-meeting-call-layout');
		await expect(workspace).toBeVisible();
		const toolbar = page.locator('.ash-meeting-workspace', { has: workspace }).locator('.ash-floating-toolbar');
		await expectFloatingToolbarLayout(toolbar);

		// Mic starts muted, remote participant display name renders, and mute toggles cleanly
		await expect(workspace).toContainText('Mic muted');
		await expect(workspace).toContainText('Alice');
		await toolbar.getByRole('button', { name: 'Unmute', exact: true }).click();
		await expect(workspace).toContainText('Mic live');
		await toolbar.getByRole('button', { name: 'Mute', exact: true }).click();
		await expect(workspace).toContainText('Mic muted');

		// Share screen with source & FPS pickers, toggle spotlight, then stop from notice banner
		await toolbar.getByRole('button', { name: 'Share', exact: true }).click();
		await expect(page.getByRole('option', { name: /Current Window/ })).toBeVisible();
		await page.getByRole('option', { name: /Built-in Retina Display/ }).click();
		await page.getByRole('option', { name: '60 FPS', exact: true }).click();

		await expect(workspace).toContainText('You are sharing your screen.');
		const screenCard = workspace.locator('.ash-meeting-call-screen');
		await expect(screenCard.locator('img')).toBeVisible();
		await expect(screenCard.locator('figcaption')).toContainText('Alice');
		await screenCard.getByRole('button', { name: 'Spotlight screen', exact: true }).click();
		await expect(workspace.locator('.ash-meeting-call-screens')).toHaveClass(/spotlight/);
		await screenCard.getByRole('button', { name: 'Exit spotlight', exact: true }).click();
		await expect(workspace.locator('.ash-meeting-call-screens')).not.toHaveClass(/spotlight/);

		await workspace.locator('.ash-meeting-call-notice').getByRole('button', { name: 'Stop sharing', exact: true }).click();
		await expect(screenCard).toHaveCount(0);

		// Participants drawer
		await toolbar.getByRole('button', { name: 'Participants', exact: true }).click();
		const drawer = workspace.locator('.ash-meeting-call-drawer');
		await expect(drawer).toBeVisible();
		await expect(drawer).toContainText('You');
		await expect(drawer).toContainText('Lance');
		await expect(drawer).toContainText('Alice');

		// Chat drawer preserves input focus while loading messages and supports sending
		await toolbar.getByRole('button', { name: 'Chat', exact: true }).click();
		const chatInput = drawer.getByRole('textbox', { name: 'Message', exact: true });
		await chatInput.click();
		await chatInput.fill('Hello from live call');
		await expect(drawer.getByRole('log')).toContainText('Project update');
		await expect(chatInput).toBeFocused();
		await expect(chatInput).toHaveValue('Hello from live call');
		await chatInput.press('Enter');
		await expect(drawer.getByRole('log')).toContainText('Hello from live call');

		// Transcript drawer mounts MeetingWidget
		await toolbar.getByRole('button', { name: 'Transcript', exact: true }).click();
		await expect(drawer.locator('.ash-meeting')).toBeVisible();

		// Leave call
		await toolbar.getByRole('button', { name: 'Leave', exact: true }).click();
		await expect(workspace).toContainText('Call ended');
		await workspace.getByRole('button', { name: 'Back to Meetings', exact: true }).click();
		await expect(catalog).toBeVisible();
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
		await expect(catalog.locator('.ash-meetings-empty').getByRole('button', { name: '新建会议', exact: true })).toBeVisible();
		await expect(catalog.getByRole('button', { name: '加入通话', exact: true })).toHaveCount(0);
		await expect(catalog.getByRole('button', { name: '更多会议选项', exact: true })).toHaveCount(0);

		await catalog.locator('.ash-meetings-empty').getByRole('button', { name: '新建会议', exact: true }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		await expect(workspace).toBeVisible();
		await expect(workspace).toContainText('未录制');
		await expect(workspace.locator('.ash-floating-toolbar').getByRole('button', { name: '录制', exact: true })).toBeVisible();
		await expect(workspace.getByRole('tab', { name: '问 Ash', exact: true })).toBeVisible();
		await expect(workspace.getByRole('tab', { name: '详情', exact: true })).toBeVisible();
		await expect(workspace.getByRole('textbox', { name: '随手笔记', exact: true })).toBeVisible();
	});
});
