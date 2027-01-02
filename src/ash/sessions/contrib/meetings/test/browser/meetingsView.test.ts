import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { expectFloatingToolbarLayout } from '../../../../../../../test/automation/floatingToolbar.js';
import { sessionsSettingsCloseButton, sessionsSettingsNavigation } from '../../../../../../../test/automation/sessionsSettings.js';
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

	test('Meeting settings link to shared Voice controls and preserve the meeting preference', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Meetings', exact: true }).click();
		const catalog = page.locator('.ash-meetings-view');
		await expect(catalog).toHaveAttribute('aria-description', /accessibility help/i);
		await page.getByRole('button', { name: 'Accounts', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();

		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		const navigation = sessionsSettingsNavigation(settings);
		const search = navigation.getByRole('searchbox');
		const meetings = navigation.getByRole('button', { name: 'Meetings', exact: true });
		await meetings.click();
		const hints = settings.locator('[data-settings-item-id="accessibility.verbosity.meetings"]').getByRole('switch');
		const voice = settings.getByRole('button', { name: 'Open voice settings' });
		const backend = settings.locator('[data-settings-item-id="dictation.backend"]');
		await expect(meetings).toHaveAttribute('aria-current', 'page');
		await expect(search).toHaveValue('');
		await expect(backend).toHaveCount(0);
		const generation = settings.getByRole('combobox', { name: 'Generate minutes', exact: true });
		const language = settings.getByRole('combobox', { name: 'Minutes language', exact: true });
		const template = settings.getByRole('combobox', { name: 'Minutes template', exact: true });
		await expect(generation).toHaveText('Ask each time');
		await expect(language).toHaveText('Match the meeting');
		await expect(template).toHaveText('Standard');
		await generation.press('Enter');
		await page.getByRole('option', { name: 'Automatically at the end' }).click();
		await language.click();
		await page.getByRole('option', { name: 'English', exact: true }).click();
		await template.click();
		await page.getByRole('option', { name: 'Summary and action items' }).click();
		await expect(hints).toBeChecked();
		await hints.press('Space');
		await expect(hints).not.toBeChecked();
		await expect(catalog).not.toHaveAttribute('aria-description');
		await search.fill('@id:accessibility.verbosity.meetings');
		await expect(hints).toBeVisible();
		await expect(voice).toHaveCount(0);
		await search.fill('@id:meetings.transcription');
		await voice.press('Enter');
		await expect(search).toHaveValue('');
		await expect(navigation.getByRole('button', { name: 'Voice', exact: true })).toHaveAttribute('aria-current', 'page');
		await expect(backend.getByRole('combobox')).toBeFocused();
		await expect(hints).toHaveCount(0);
		await meetings.click();
		await expect(hints).not.toBeChecked();
		await sessionsSettingsCloseButton(settings).click();

		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Meetings', exact: true }).click();
		await page.locator('.ash-meetings-empty').getByRole('button', { name: 'New Meeting', exact: true }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		await workspace.getByRole('tab', { name: 'Details', exact: true }).click();
		await workspace.getByRole('button', { name: 'Meeting settings' }).click();
		await expect(meetings).toHaveAttribute('aria-current', 'page');
		await expect(generation).toHaveText('Automatically at the end');
		await expect(language).toHaveText('English');
		await expect(template).toHaveText('Summary and action items');
		await expect(hints).not.toBeChecked();
		await hints.press('Space');
		await expect(workspace).toHaveAttribute('aria-description', /accessibility help/i);
	});

	test('The meeting menu opens settings and missing transcription setup opens Voice directly', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Meetings', exact: true }).click();
		await page.locator('.ash-meetings-empty').getByRole('button', { name: 'New Meeting', exact: true }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		const toolbar = workspace.locator('.ash-floating-toolbar');
		const settings = page.getByRole('region', { name: 'Settings', exact: true });
		await page.getByRole('button', { name: 'Meeting menu', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Meeting settings' }).click();
		await expect(settings.getByRole('heading', { name: 'Meetings', level: 1 })).toBeVisible();
		await sessionsSettingsCloseButton(settings).click();

		await toolbar.getByRole('button', { name: 'Record', exact: true }).click();
		const alert = workspace.getByRole('alert');
		await expect(alert).toContainText('Settings → Voice');
		await alert.getByRole('button', { name: 'Open voice settings' }).click();
		await expect(settings.getByRole('heading', { name: 'Voice', level: 1 })).toBeVisible();
		await expect(sessionsSettingsNavigation(settings).getByRole('searchbox')).toHaveValue('');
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

		const trail = page.getByRole('navigation', { name: 'Meeting breadcrumbs' });
		const menu = trail.getByRole('button', { name: 'Meeting menu', exact: true });
		await expect(trail).toBeVisible();
		await expect(toolbar.getByRole('button', { name: /^(Transcript|Ask Ash|Details|More Actions)$/ })).toHaveCount(0);
		await expect(workspace.getByRole('heading', { name: 'Meeting minutes' })).toHaveCount(0);

		// Returning to the catalog before recording shows no live banner or Paused badge
		await trail.getByRole('button', { name: 'Meetings', exact: true }).click();
		await expect(trail).toBeHidden();
		await expect(page.locator('.ash-meetings-live')).toBeHidden();
		await expect(page.locator('.ash-meetings-view .ash-meeting-pill', { hasText: 'Paused' })).toHaveCount(0);
		await page.locator('.ash-meetings-view .ash-meeting-row-open').first().click();
		await expect(workspace).toBeVisible();

		// Rename inline
		await menu.click();
		await page.getByRole('menuitem', { name: 'Rename meeting', exact: true }).click();
		const titleInput = trail.getByRole('textbox', { name: 'Meeting title', exact: true });
		await expect(titleInput).toBeFocused();
		await titleInput.fill('Architecture Review');
		await titleInput.press('Enter');
		await expect(trail.getByRole('heading', { name: 'Architecture Review', exact: true })).toBeVisible();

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

		// Switching panels preserves both drafts and uses the same manual activation as Projects.
		await composer.fill('Draft transcript line');
		await workspace.getByRole('tab', { name: 'Ask Ash', exact: true }).click();
		await expect(workspace.getByRole('tab', { name: 'Ask Ash', exact: true })).toHaveAttribute('aria-selected', 'true');
		await workspace.getByRole('tab', { name: 'Details', exact: true }).click();
		await expect(workspace.getByRole('tab', { name: 'Details', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(workspace).toContainText('Saved locally in your Ash profile');

		const detailsTab = workspace.getByRole('tab', { name: 'Details', exact: true });
		await detailsTab.focus();
		await page.keyboard.press('ArrowLeft');
		await expect(workspace.getByRole('tab', { name: 'Ask Ash', exact: true })).toBeFocused();
		await expect(detailsTab).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('Enter');
		await expect(workspace.getByRole('tab', { name: 'Ask Ash', exact: true })).toHaveAttribute('aria-selected', 'true');
		await page.keyboard.press('ArrowLeft');
		await page.keyboard.press('Space');
		await expect(workspace.getByRole('tab', { name: 'Transcript', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(composer).toHaveValue('Draft transcript line');
		await expect(notes).toHaveValue('Follow up on desktop dictation settings.');

		// End meeting via bottom floating toolbar and return to catalog
		await toolbar.getByRole('button', { name: 'End Meeting', exact: true }).click();
		await trail.getByRole('button', { name: 'Meetings', exact: true }).click();
		await expect(trail).toBeHidden();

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
		await menu.click();
		await page.getByRole('menuitem', { name: 'Delete meeting…', exact: true }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Delete Meeting', exact: true }).click();
		await expect(catalog.getByRole('heading', { name: 'No meetings yet', exact: true })).toBeVisible();
	});

	test('The title bar switches meetings and the detail panel stacks below notes in a narrow editor', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Meetings', exact: true }).click();
		const create = page.locator('.ash-meetings-toolbar-actions').getByRole('button', { name: 'New Meeting' });
		await create.click();
		const trail = page.getByRole('navigation', { name: 'Meeting breadcrumbs' });
		const title = trail.getByRole('heading');
		const input = trail.getByRole('textbox', { name: 'Meeting title' });
		await title.dblclick();
		await input.fill('Release review');
		await input.press('Enter');
		await expect(title).toHaveText('Release review');
		const workspace = page.getByRole('region', { name: 'Meeting Workspace', exact: true });
		const notes = workspace.getByRole('textbox', { name: 'Scratchpad notes' });
		await notes.fill('Review the release checklist.');
		await trail.getByRole('button', { name: 'Meetings', exact: true }).click();
		await create.click();
		await expect(notes).toHaveValue('');
		await trail.getByRole('button', { name: 'Switch meeting' }).click();
		await page.getByRole('searchbox', { name: 'Search meetings' }).fill('Release');
		await page.getByRole('group', { name: 'Search meetings' }).getByText('Release review', { exact: true }).click();
		await expect(title).toHaveText('Release review');
		await expect(notes).toHaveValue('Review the release checklist.');
		await trail.getByRole('button', { name: 'Meeting menu' }).click();
		await page.getByRole('menuitem', { name: 'Rename meeting' }).click();
		await expect(input).toHaveValue('Release review');
		await input.fill('Discarded title');
		await input.press('Escape');
		await expect(title).toHaveText('Release review');

		const composer = workspace.getByRole('textbox', { name: 'Add transcript lines' });
		await composer.fill(Array.from({ length: 40 }, (_, i) => `Alice: Review item ${i + 1}.`).join('\n'));
		await composer.press('Enter');
		await expect(workspace.locator('.meeting-line')).toHaveCount(40);
		const layout = () => workspace.evaluate(element => {
			const main = element.querySelector('.ash-meeting-main-pane')!.getBoundingClientRect();
			const side = element.querySelector('.ash-meeting-side-pane')!.getBoundingClientRect();
			const tabs = element.querySelector('.ash-meeting-tabs')!;
			const tab = tabs.querySelector('[role="tab"]')!;
			const log = element.querySelector('[role="log"]')!;
			return {
				beside: main.right < side.left, below: main.bottom < side.top,
				fits: element.scrollWidth <= element.clientWidth && tabs.clientHeight >= tab.clientHeight,
				scrolls: log.scrollHeight > log.clientHeight,
			};
		});
		await expect.poll(layout).toEqual({ beside: true, below: false, fits: true, scrolls: true });
		const log = workspace.getByRole('log');
		await log.evaluate(element => { element.scrollTop = 240; });
		await notes.fill('Review open issues.');
		expect(await log.evaluate(element => element.scrollTop)).toBe(240);
		await page.setViewportSize({ width: 800, height: 620 });
		await expect.poll(layout).toEqual({ beside: false, below: true, fits: true, scrolls: true });
		await workspace.getByRole('tab', { name: 'Details' }).click();
		await expect(workspace.getByRole('button', { name: 'Meeting settings' })).toBeVisible();
	});

	test('Recording keeps the notes draft focused and completed minutes link back to the transcript', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&meetingsCall&meetingSpeech');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Meetings', exact: true }).click();
		await page.locator('.ash-meetings-empty').getByRole('button', { name: 'New Meeting' }).click();
		const workspace = page.locator('.ash-meeting-workspace');
		const toolbar = workspace.locator('.ash-floating-toolbar');
		const notes = workspace.getByRole('textbox', { name: 'Scratchpad notes' });
		const log = workspace.getByRole('log');
		await toolbar.getByRole('button', { name: 'Record', exact: true }).click();
		await expect(toolbar.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
		await expect(log).toHaveText('Listening…');
		await notes.fill('Ask about the release.');
		await page.evaluate(() => window.ashSessionsIntegration.emitMeetingSpeech('Ship on', false));
		await expect(log).toContainText('Ship on');
		await expect(notes).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.emitMeetingSpeech('Ship on Friday.', true));
		await expect(log).toContainText('Ship on Friday.');
		await expect(notes).toBeFocused();
		await toolbar.getByRole('button', { name: 'End Meeting' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Generate minutes' }).click();
		await expect(workspace.getByRole('heading', { name: 'Summary' })).toBeVisible();
		await expect(workspace.getByText('Release on Friday.', { exact: true })).toBeVisible();
		await expect(workspace.getByText('Send the release notes.')).toBeVisible();
		await expect(notes).toHaveValue('Ask about the release.');
		const minutes = workspace.getByRole('heading', { name: 'Meeting minutes' });
		expect((await minutes.boundingBox())!.y).toBeLessThan((await notes.boundingBox())!.y);
		await workspace.getByRole('tab', { name: 'Details' }).click();
		await workspace.getByRole('button', { name: /^You · / }).first().click();
		await expect(workspace.getByRole('tab', { name: 'Transcript' })).toHaveAttribute('aria-selected', 'true');
		await expect(log.locator('.meeting-line', { hasText: 'Ship on Friday.' })).toBeFocused();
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

		// Room policy is available before transcription starts.
		const settings = async () => {
			await toolbar.getByRole('button', { name: 'More Actions' }).click();
			await page.getByRole('menuitem', { name: 'Room settings' }).click();
			await expect(drawer.getByRole('heading', { name: 'Meeting permissions' })).toBeVisible();
		};
		await settings();
		await expect(drawer.getByRole('switch')).toHaveCount(4);
		const transcription = drawer.getByRole('switch', { name: 'Allow meeting transcription' });
		const minutes = drawer.getByRole('switch', { name: 'Allow AI minutes' });
		await expect(transcription).toBeChecked();
		await minutes.press('Space');
		await expect(minutes).not.toBeChecked();
		await expect(minutes).toBeFocused();
		await drawer.locator('label', { has: page.getByRole('switch', { name: 'Allow meeting transcription' }) }).locator('.ash-switch-track').click();
		await expect(transcription).not.toBeChecked();
		await toolbar.getByRole('button', { name: 'Transcript', exact: true }).click();
		await expect(drawer).toContainText('The room owner has disabled transcription.');
		await expect(drawer.getByRole('button', { name: 'Start meeting transcription' })).toHaveCount(0);
		await settings();
		await expect(minutes).not.toBeChecked();
		await transcription.press('Space');
		await expect(transcription).toBeChecked();

		// The room owner retains takeover access while the guest controls transcription.
		await toolbar.getByRole('button', { name: 'Transcript', exact: true }).click();
		await drawer.getByRole('button', { name: 'Start meeting transcription' }).click();
		await drawer.getByRole('button', { name: 'Agree and start' }).click();
		await drawer.getByRole('button', { name: 'Transfer host' }).click();
		await page.getByRole('option', { name: /Alice/ }).click();
		await expect(drawer).toContainText('Host · Alice');
		await expect(drawer.getByRole('button', { name: 'Stop transcription' })).toHaveCount(0);
		await settings();
		await expect(minutes).not.toBeChecked();
		await transcription.press('Space');
		await expect(transcription).not.toBeChecked();
		await toolbar.getByRole('button', { name: 'Transcript', exact: true }).click();
		await drawer.getByRole('button', { name: 'Take over as host' }).click();
		await expect(drawer).toContainText('Host · Lance');
		await expect(drawer.getByRole('button', { name: 'Resume', exact: true })).toHaveCount(0);
		await settings();
		await transcription.press('Space');
		await expect(transcription).toBeChecked();
		await toolbar.getByRole('button', { name: 'Transcript', exact: true }).click();
		await expect(drawer.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();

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
		await expect(page.getByRole('navigation', { name: '会议导航' }).getByRole('button', { name: '会议菜单' })).toBeVisible();
		await expect(workspace.getByRole('heading', { name: '会议笔记' })).toBeVisible();
		await expect(workspace).toContainText('未录制');
		await expect(workspace.locator('.ash-floating-toolbar').getByRole('button', { name: '录制', exact: true })).toBeVisible();
		await expect(workspace.getByRole('tab', { name: '问 Ash', exact: true })).toBeVisible();
		await expect(workspace.getByRole('tab', { name: '详情', exact: true })).toBeVisible();
		await expect(workspace.getByRole('textbox', { name: '随手笔记', exact: true })).toBeVisible();

		await workspace.getByRole('tab', { name: '详情', exact: true }).click();
		await workspace.getByRole('button', { name: '会议设置', exact: true }).click();
		const settings = page.getByRole('region', { name: '设置', exact: true });
		await expect(settings.getByRole('heading', { name: '会议', level: 1 })).toBeVisible();
		await expect(settings.getByRole('button', { name: '打开语音设置' })).toBeVisible();
		await expect(settings.getByRole('combobox', { name: '生成时机', exact: true })).toHaveText('每次询问');
		await expect(settings.getByRole('combobox', { name: '纪要语言', exact: true })).toHaveText('跟随会议语言');
		await expect(settings.getByRole('combobox', { name: '纪要模板', exact: true })).toHaveText('标准');
		await expect(settings.getByRole('switch', { name: '无障碍帮助' })).toBeChecked();
		await sessionsSettingsCloseButton(settings).click();
	});
});
