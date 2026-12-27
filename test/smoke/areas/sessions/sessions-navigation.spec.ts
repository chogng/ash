import { customizeSidebar, openSidebarItem } from '../../../automation/sidebar.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openArtifactExportMenu } from '../../../automation/artifacts.js';
import { expect, test } from '../../../automation/test.js';
import { sessionsSettingsNavigation } from '../../../automation/sessionsSettings.js';
import { Menus } from '../../../automation/menus.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Workbench } from '../../../automation/workbench.js';
import { readStorageEntries, seedStorageOnNextLoad } from '../../../automation/storage.js';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { FileKind } from '../../../../src/ash/platform/files/common/files.js';
import { artifactFilesRoot } from '../../../../src/ash/platform/artifactCatalog/common/artifactFiles.js';
import { StorageScope, StorageTarget } from '../../../../src/ash/platform/storage/common/storage.js';

test('Chat and Code scope the command palette and user shortcuts to the active mode', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, workbench }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const profile = await application.evaluate(() => process.env.ASH_HOME!);
	await writeFile(join(profile, 'keybindings.json'), JSON.stringify([
		{ key: 'ctrl+alt+shift+f8', command: 'sessions.open.discussions' },
		{ key: 'ctrl+alt+shift+f9', command: 'sessions.artifacts.open.design' },
		{ key: 'ctrl+alt+shift+f10', command: 'workbench.action.chat.openAgentPicker' },
	]));
	const page = await workbench.openAgentsWindow(target.kind);
	const mode = page.locator('.ash-window-mode-control');
	const code = mode.getByRole('button', { name: 'Code', exact: true });
	const chat = mode.getByRole('button', { name: 'Ash', exact: true });
	const checkCommand = async (id: string, count: number) => {
		const commands = new QuickAccess(page);
		await commands.open(`>${id}`);
		await expect(commands.items.filter({ has: page.locator('.ash-quick-pick-row-description').getByText(id, { exact: true }) })).toHaveCount(count);
		await commands.close();
	};
	const codeCommands = [
		'sessions.open.discussions',
		'sessions.showConversationRecap',
		'sessionsViewPane.closeSession',
		'workbench.action.sessions.newSession.pickFolderQuickPick',
		'search.action.openNewEditor',
		'ash.sessions.togglePanel',
		'workbench.action.quickOpenTerm',
		'workbench.action.browser.open',
		'ash.sessions.toggleSessionActivityBar',
		'workbench.files.action.refreshFilesExplorer',
		'workbench.action.files.newUntitledFile',
		'workbench.action.chat.openPermissionPicker',
		'workbench.action.chat.sendPendingImmediately',
	];
	const chatCommands = ['sessions.artifacts.open.design', 'sessions.toggleArchivedProjects', 'workbench.action.document.new'];
	const serverCommands = ['workbench.action.terminal.new', 'workbench.action.terminal.newInNewWindow'];
	const removedAgentPicker = 'workbench.action.chat.openAgentPicker';
	for (const id of [...codeCommands, ...serverCommands]) await checkCommand(id, 0);
	for (const id of chatCommands) await checkCommand(id, 1);
	await checkCommand(removedAgentPicker, 0);
	await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+E' : 'Control+Shift+E');
	await expect(page.locator('.ash-sessions-files-view')).toBeHidden();
	await page.keyboard.press('Control+Alt+Shift+F8');
	await expect(chat).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('.ash-bots-page')).toBeHidden();

	await chat.focus();
	await chat.press('ArrowRight');
	await expect(code).toBeFocused();
	await code.press('Enter');
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	for (const id of codeCommands) await checkCommand(id, 1);
	if (target.appServerMode !== 'disabled') for (const id of serverCommands) await checkCommand(id, 1);
	for (const id of chatCommands) await checkCommand(id, 0);
	await checkCommand(removedAgentPicker, 0);
	const composer = page.locator('.ash-sessions-chat-slot.active:visible .chat-composer');
	const input = new Editor(composer).input;
	await input.focus();
	await expect(composer.locator('[data-action-id="ash.chat.input.agent"]')).toHaveCount(0);
	await input.press('Control+Alt+Shift+F10');
	await expect(page.locator('.ash-chat-input-agent-menu')).toHaveCount(0);
	await expect(input).toBeFocused();
	await page.keyboard.press('Control+Alt+Shift+F9');
	await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('.ash-sessions-design-view')).toBeHidden();

	await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+E' : 'Control+Shift+E');
	await expect(page.locator('.ash-sessions-files-view')).toBeVisible();
	// Exercise the same user bindings in their owning modes.
	await page.keyboard.press('Control+Alt+Shift+F8');
	await expect(page.locator('.ash-contacts-directory')).toBeVisible();
	await expect(page.locator('.ash-bots-page')).toBeHidden();
	expect(await workbench.openAgentsWindow(target.kind, 'chat')).toBe(page);
	await expect(chat).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Control+Alt+Shift+F9');
	await expect(page.locator('.ash-sessions-design-view')).toBeVisible();
});

test('Session Activity Bar drags only while floating and restores its position after docking', { tag: ['@electron-ui'] }, async ({ application, target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await page.getByRole('button', { name: 'Accounts', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
	const settings = page.getByRole('region', { name: 'Settings', exact: true });
	const navigation = sessionsSettingsNavigation(settings);
	await navigation.getByRole('button', { name: 'Appearance', exact: true }).click();
	await expect(settings.locator('[data-settings-item-id="workbench.modernUIFrostedGlass"]')).toBeVisible();
	const row = settings.locator('[data-settings-item-id="sessions.showSessionActivityBar"]');
	await expect(row).toHaveCount(0);
	await navigation.getByRole('group', { name: 'Tools', exact: true }).getByRole('button', { name: 'Code', exact: true }).click();
	await row.locator('.ash-switch-track').click();
	await expect(row.getByRole('switch')).toBeChecked();
	await expect(settings.getByRole('button', { name: 'Floating', exact: true })).toHaveAttribute('aria-pressed', 'true');
	const dismiss = page.locator('[data-notification-close]:visible').first();
	if (await dismiss.isVisible()) await dismiss.click();
	await page.mouse.move(0, 0);
	await page.screenshot({ path: testInfo.outputPath('code-settings.png') });
	await navigation.getByRole('button', { name: 'Return to App', exact: true }).click();
	const grip = page.locator('.ash-session-activity-grip');
	const strip = page.locator('.ash-session-activity-strip');
	await expect(grip).toBeVisible();
	const top = () => strip.evaluate(element => element.getBoundingClientRect().top);
	const initial = await top();
	const handle = (await grip.boundingBox())!;
	await grip.hover();
	await page.mouse.down();
	await page.mouse.move(handle.x - 60, handle.y + 120, { steps: 10 });
	await page.mouse.up();
	await expect.poll(top).toBeGreaterThan(initial + 100);
	const moved = await top();
	await page.screenshot({ path: testInfo.outputPath('session-activity-floating.png') });
	const menus = new Menus(page);
	await menus.select(application, () => grip.click({ button: 'right' }), ['Position', 'Docked']);
	await expect(grip).toBeHidden();
	await expect(page.locator('.ash-session-activity-column .ash-menu-activity-bar')).toBeVisible();
	const docked = await top();
	await strip.hover({ position: { x: 12, y: 150 } });
	await page.mouse.down();
	await page.mouse.move(handle.x - 60, handle.y + 270, { steps: 5 });
	await page.mouse.up();
	expect(await top()).toBe(docked);
	await page.screenshot({ path: testInfo.outputPath('session-activity-docked.png') });
	await menus.select(application, () => strip.click({ button: 'right', position: { x: 12, y: 150 } }), ['Position', 'Floating']);
	await expect(grip).toBeVisible();
	await expect.poll(top).toBe(moved);
	await grip.hover();
	await page.mouse.down();
	await page.mouse.move(handle.x, await page.evaluate(() => window.innerHeight - 2), { steps: 8 });
	await page.mouse.up();
	await expect.poll(top).toBeGreaterThan(moved);
	await grip.dblclick();
	await expect.poll(top).toBe(initial);
});

test('Activity Bar keeps pointer focus on navigation and transfers keyboard focus to the page', { tag: ['@browser-ui', '@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const navigation = page.locator('.ash-sessions-activity-content');
	const openPage = async (name: string, selector: string) => {
		const button = navigation.getByRole('button', { name, exact: true });
		await button.click();
		await expect(page.locator(selector)).toBeVisible();
		await expect(button).toHaveAttribute('aria-current', 'page');
		await expect(button).toBeFocused();
	};
	await openPage('Projects', '.ash-projects');
	await openPage('Your library', '.ash-library-home');
	await navigation.getByRole('button', { name: 'Your library', exact: true }).press('Enter');
	await expect(page.locator('.ash-library')).toBeFocused();
	if (target.appServerMode !== 'disabled') {
		await openPage('Scheduled', '[data-custom-view-id="sessions.customView.scheduled"]');
	}
	await openPage('Customize', '.ash-customize');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await openSidebarItem(page, 'Discussions');
	await page.getByRole('button', { name: 'Discussion Space', exact: true }).click();
	await expect(page.locator('[data-part="editor"] .ash-collab-content')).toBeVisible();
	await navigation.getByRole('button', { name: 'Discussions', exact: true }).click();
	await expect(page.locator('.ash-contacts-directory')).toBeVisible();
	if (target.appServerMode !== 'disabled') {
		await openSidebarItem(page, 'Scheduled');
		await expect(page.locator('[data-custom-view-id="sessions.customView.scheduled"]')).toBeVisible();
	}
	await openSidebarItem(page, 'Symphony');
	await expect(page.locator('.ash-symphony-monitor')).toBeVisible();
});

test('Symphony, Customize and Discussions stay out of editor tabs when switching pages', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const quick = new QuickAccess(page);
	const tabs = page.locator('.ash-editor-tab-strip');
	const monitor = page.locator('[data-part="editor"]').getByRole('region', { name: 'Symphony', exact: true });
	const expectNoProductTabs = async (): Promise<void> => {
		await expect(tabs.getByRole('tab', { name: /^(Symphony|Customize|Discussions)$/u, includeHidden: true })).toHaveCount(0);
	};

	await quick.runCommand('sessions.open.customize');
	await expect(page.locator('.ash-customize')).toBeVisible();
	await quick.runCommand('sessions.open.discussions');
	await expect(page.locator('.ash-contacts-directory')).toBeVisible();
	await quick.runCommand('sessions.open.symphony');
	await expect(monitor).toBeVisible();
	await expectNoProductTabs();

	await quick.runCommand('workbench.action.chat.openAgentDebugPanel');
	const traceTab = tabs.getByRole('tab', { name: 'Agent Debug Logs', exact: true });
	await expect(traceTab).toBeVisible();
	await expectNoProductTabs();

	await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true }).click();
	await expect(monitor).toBeVisible();
	await expect(traceTab).toBeHidden();
});

test('Discussions keeps the Code session list beside the conversation and Contacts', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const modeControl = page.locator('.ash-window-mode-control');
	const code = modeControl.getByRole('button', { name: 'Code', exact: true });
	const navigation = page.locator('.ash-sessions-activity-content');
	const sidebarPart = page.locator('[data-part="sidebar"]');
	const sessionsView = sidebarPart.locator('.ash-sessions-navigation-view:visible');
	const botsButton = navigation.getByRole('button', { name: 'Discussions', exact: true });
	await expect(sessionsView).toBeVisible();
	await botsButton.click();
	const contacts = page.locator('[data-part="editor"] .ash-contacts-editor');
	const back = page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true });
	const tree = contacts.getByRole('tree');
	const bot = tree.getByRole('treeitem', { name: 'Reviewer', exact: true });
	await expect(sessionsView).toBeVisible();
	await expect(contacts.getByRole('searchbox')).toBeVisible();
	await bot.click();
	await expect(back).toBeEnabled();
	const reviewer = page.getByRole('region', { name: 'Reviewer', exact: true });
	await expect(reviewer.getByRole('textbox')).toBeVisible();
	await bot.click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Change avatar', exact: true }).click();
	const avatarDialog = page.getByRole('dialog', { name: 'Change avatar' });
	await avatarDialog.getByRole('option', { name: 'Stairs, Periwinkle' }).click();
	await avatarDialog.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(reviewer.locator('.ash-bots-welcome .ash-bot-avatar [data-avatar]')).toHaveAttribute('data-avatar', 'ink:stairs:periwinkle');
	await expect(bot.locator('.ash-bot-avatar [data-avatar]')).toHaveAttribute('data-avatar', 'ink:stairs:periwinkle');
	await reviewer.getByRole('button', { name: 'Add context', exact: true }).press('Enter');
	const addContext = page.getByRole('menu', { name: 'Add content or context' });
	await expect(addContext.getByRole('menuitem', { name: 'Review current changes' })).toBeVisible();
	await addContext.getByRole('menuitem', { name: 'Check test coverage' }).press('Enter');
	const composer = new Editor(reviewer.locator('.ash-chat-input-part'));
	await expect(composer.input).toBeFocused();
	await composer.waitForEditorContents(text => text === 'Which tests are missing for these changes?');

	await expect(sessionsView).toBeVisible();
	const recent = sessionsView.getByRole('button', { name: 'Reviewer', exact: true });
	await expect(recent).toHaveAttribute('aria-current', 'page');
	expect((await contacts.boundingBox())!.x).toBeGreaterThan((await reviewer.boundingBox())!.x);
	await expect(page.getByRole('toolbar', { name: 'Chat and Code', exact: true })).toBeVisible();
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	const titlebar = page.locator('[data-part="titlebar"]');
	await expect(navigation.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
	await titlebar.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	await expect(sessionsView).toBeHidden();
	await expect(contacts).toBeVisible();
	await expect(modeControl).toBeHidden();
	await titlebar.getByRole('button', { name: 'Show sidebar', exact: true }).click();
	await expect(back).toBeVisible();
	await expect(modeControl).toBeVisible();
	await expect(bot).toBeVisible();
	await expect(bot).not.toHaveAttribute('aria-expanded');
	await expect(contacts.getByRole('searchbox')).toBeVisible();
	await tree.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Up and Down Arrow to move between roles/);
	await page.keyboard.press('Escape');
	await expect(tree).toBeFocused();
	await back.click();
	await expect(reviewer).toBeHidden();
	await expect(sessionsView).toBeVisible();
	await expect(botsButton).toBeVisible();
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	await recent.click();
	await composer.waitForEditorContents(text => text === 'Which tests are missing for these changes?');
	const chat = await new Workbench(page).switchAgentWindowMode('chat');
	await expect(chat.locator('.ash-bots-page')).toBeHidden();
	await expect(chat.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(chat.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Discussions', exact: true })).toHaveCount(0);
});

test('Sessions discards an unavailable saved entry and completes restoration without losing the draft', async ({ application, target, workbench }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const draft = 'Keep this draft when a saved entry disappears';
	const editor = new Editor(page.locator('.ash-sessions-chat-slot.active:visible'));
	await editor.waitForEditorFocus();
	await page.keyboard.insertText(draft);
	const identity = { scope: StorageScope.WORKSPACE, id: 'sessions' };
	const readEntryCommand = async () => (await readStorageEntries(application, page, identity))['sessions.layout.activeEntry']?.value;
	await expect.poll(readEntryCommand).toBeTruthy();
	const initialChatEntry = await readEntryCommand();
	await seedStorageOnNextLoad(application, page, identity, {
		'sessions.layout.activeEntry': { value: 'sessions.show.library', target: StorageTarget.MACHINE },
	});
	const errors: string[] = [];
	page.on('pageerror', error => errors.push(error.message));
	await workbench.reloadWindow(page);
	const navigation = page.locator('.ash-sessions-activity-content');
	const chatMode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true });
	await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
	await new Editor(page.locator('.ash-sessions-chat-slot.active:visible')).waitForEditorContents(text => text === draft);
	await expect.poll(readEntryCommand).toBe(initialChatEntry);
	await chatMode.click();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(page.locator('.ash-projects')).toBeVisible();
	page = await workbench.reopenAgentsWindow(application, page);
	await expect(page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('.ash-projects')).toBeVisible();
	expect(errors).toEqual([]);
});

test('Sessions New opens Ash Chat in the retained Sessions Part', { tag: ['@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const navigation = page.locator('.ash-sessions-activity-content');
	const newChat = navigation.getByRole('button', { name: 'New Chat', exact: true });
	await expect(navigation.getByRole('button', { name: 'Chat', exact: true })).toHaveCount(0);
	await expect(navigation.getByRole('button', { name: 'ChatGPT', exact: true })).toHaveCount(0);
	await newChat.click();
	const chat = page.locator('[data-part="sessions"] .ash-sessions-chat-grid .ash-sessions-chat-slot .ash-native-chat-widget');
	const sidebar = page.locator('[data-part="sidebar"] [data-view-container-id="sessions.chat.navigation"]');
	await expect(chat).toBeVisible();
	await expect(sidebar).toBeVisible();
	await expect(newChat).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('[data-part="editor"] .ash-native-chat-widget')).toHaveCount(0);
	await expect(sidebar.getByRole('searchbox')).toHaveCount(0);
	const retained = await chat.elementHandle();
	await expect(sidebar.locator('details')).toHaveCount(0);
	const input = chat.getByRole('textbox', { name: 'Describe a task or ask a question', exact: true });
	await input.focus();
	await input.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Ash Chat has its own chat history and drafts/);
	await page.keyboard.press('Escape');
	await expect(input).toBeFocused();
	await testInfo.attach('ash-chat-parts', { body: await page.screenshot(), contentType: 'image/png' });
	await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	await expect(sidebar).toBeHidden();
	await expect(chat).toBeVisible();
	await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Show sidebar', exact: true }).click();
	await expect(sidebar).toBeVisible();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(chat).toBeHidden();
	await newChat.click();
	await expect(chat).toBeVisible();
	await expect(sidebar).toBeVisible();
	expect(await chat.evaluate((element, previous) => element === previous, retained)).toBe(true);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(page.locator('.ash-projects')).toBeVisible();
});

test.describe('Code conversation navigation', () => {
	test.use({ electronWindowMode: 'active' });

	test('Search opens and focuses the Code draft from Customize', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const sidebar = page.locator('[data-part="sidebar"] .ash-sessions-list[data-mode="code"]');
		const modes = page.locator('.ash-window-mode-control');
		const code = modes.getByRole('button', { name: 'Code', exact: true });
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await expect(sidebar).toBeVisible();
		const editor = new Editor(page.locator('.ash-sessions-chat-slot.active:visible'));
		await editor.waitForEditorFocus();
		const draft = 'Retain the Code draft from Customize';
		await editor.waitForTypeInEditor(draft);
		const draftId = await page.locator('.ash-sessions-chat-slot.active:visible [data-untitled-session-id]').getAttribute('data-untitled-session-id');
		const rows = sidebar.locator(`[data-item="untitled:${draftId}"]`);
		await expect(rows).toHaveCount(0);

		await new QuickAccess(page).runCommand('sessions.open.customize');
		const customize = page.getByRole('heading', { name: 'Customize', exact: true });
		await expect(customize).toBeVisible();
		await expect(code).toHaveAttribute('aria-pressed', 'true');
		await page.locator('[data-action-id="sessions.search"] button').click();
		const search = page.getByRole('dialog', { name: 'Search', exact: true });
		await search.locator(`[role="option"][data-list-id="draft:${draftId}"]`).click();
		await expect(search).toBeHidden();
		await expect(customize).toBeHidden();
		await expect(rows).toHaveCount(0);
		await expect(editor.input).toBeFocused();
		await editor.waitForEditorContents(text => text === draft);
	});
});

test('Sessions restores the Projects entry and its pane visibility through entry startup', async ({ application, target, workbench }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const chatEditor = () => new Editor(page.locator(':is(.chat-composer, .native-chat-composer):visible'));
	const draft = 'Keep the conversation when Projects is restored';
	await chatEditor().waitForEditorFocus();
	await chatEditor().waitForTypeInEditor(draft);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-projects')).toBeVisible();
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	page = await workbench.reopenAgentsWindow(application, page);
	const navigation = page.locator('.ash-sessions-activity-content');
	await expect(navigation.getByRole('button', { name: 'Projects', exact: true })).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-projects')).toBeVisible();
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	await expect(page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'New project', exact: true })).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await chatEditor().waitForEditorContents(text => text === draft);
});

test('Artifacts creation cards select a toolbar icon without saving a blank artifact', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const artifacts = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true });
	const home = page.locator('.ash-library-home');
	const sessions = page.locator('[data-part="sessions"]');
	const conversation = new Editor(sessions.locator(':is(.chat-composer, .native-chat-composer):visible'));
	const pill = sessions.locator('.ash-chat-input-artifact-pill:visible');
	for (const kind of ['docs', 'slides', 'design', 'sheet', 'whiteboard', 'data', 'motion']) {
		await artifacts.click();
		const card = home.locator(`.ash-new-artifact-button[data-creation-kind="${kind}"]`);
		const glyph = await card.locator('.ash-new-artifact-illustration > .ash-icon').getAttribute('data-ash-icon-id');
		if (kind === 'docs') await card.click();
		else await card.press('Enter');
		await expect(home).toBeHidden();
		await expect(page.locator('.ash-sessions-design-stage:visible')).toHaveCount(0);
		await expect(pill.locator('button')).toHaveText('');
		const icon = pill.locator('button .ash-button-content .ash-icon');
		await expect(icon).toHaveCSS('font-size', '20px');
		await expect(icon).toHaveAttribute('data-ash-icon-id', glyph!);
		await pill.screenshot({ path: testInfo.outputPath(`${kind}-icon.png`) });
		await expect(sessions.locator('[data-action-id="ash.chat.input.attach"] ~ .ash-chat-input-artifact-pill:visible')).toHaveCount(1);
		if (target.kind === 'electron' && kind === 'design') {
			await expect(sessions.locator('[data-action-id="sessions.chat.projectPicker"] + .ash-chat-input-artifact-pill:visible')).toHaveCount(1);
			await page.screenshot({ path: testInfo.outputPath('design-toolbar.png') });
			await pill.hover();
			await expect(pill.locator('.ash-icon-close')).toBeVisible();
			await expect(pill.locator('.ash-button-content')).toBeHidden();
			await page.mouse.move(0, 0);
		}
		await expect(conversation.input).toBeFocused();
		await expect(pill).toHaveAttribute('data-artifact-kind', kind);
	}
	await conversation.waitForTypeInEditor('Animate this draft');
	await pill.getByRole('button', { name: 'Remove Ash Motion', exact: true }).press('Enter');
	await expect(pill).toHaveCount(0);
	await expect(conversation.input).toBeFocused();
	await conversation.waitForEditorContents(text => text === 'Animate this draft');
	await artifacts.click();
	await page.locator('.ash-artifacts-sort').click();
	await page.getByRole('menuitem', { name: 'Owner', exact: true }).press('ArrowRight');
	await page.getByRole('menuitemradio', { name: 'You', exact: true }).click();
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(0);
});

test('Artifacts creation cards show Chinese keyboard help and the selected Chat pill', { tag: ['@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const input = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await input.fill('简体中文');
	await input.press('Enter');
	await expect(workbench.page.locator('html')).toHaveAttribute('lang', /^zh/i);
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: '资源库', exact: true }).click();
	const cards = page.locator('.ash-new-artifact');
	await expect(cards.locator('.ash-new-artifact-button')).toHaveText(['文档', '幻灯片', '设计', '电子表格', '白板', '数据可视化', '动效']);
	const motion = cards.getByRole('button', { name: '动效', exact: true });
	await motion.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/首次保存作品内容后打开编辑器/u);
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/返回创建它的聊天/u);
	await page.keyboard.press('Escape');
	await expect(motion).toBeFocused();
	await motion.press('Enter');
	const pill = page.locator('[data-part="sessions"] .ash-chat-input-artifact-pill:visible');
	await expect(pill).toHaveText('');
	await expect(pill.getByRole('button', { name: '移除 Ash 动效', exact: true })).toBeVisible();
	await expect(page.locator('.ash-sessions-design-stage:visible')).toHaveCount(0);
	await page.screenshot({ path: testInfo.outputPath('artifact-pill-zh-CN.png') });
});

test('Artifact editors keep the same conversation when opening Docs and canvas workspaces', { tag: ['@browser-ui', '@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.setViewportSize({ width: 1440, height: 860 });
	const navigation = page.locator('.ash-sessions-activity-content');
	const artifacts = navigation.getByRole('button', { name: 'Your library', exact: true });
	const editor = page.locator('[data-part="editor"] [data-editor-tool="artifacts"]');
	const titlebar = page.locator('[data-part="titlebar"]');
	const header = editor.locator('.ash-artifact-editor-header:visible');
	const sessions = page.locator('[data-part="sessions"]');
	const sidebar = page.locator('[data-part="sidebar"]');
	const details = page.locator('[data-part="auxiliarybar"]');
	const conversation = new Editor(sessions.locator(':is(.chat-composer, .native-chat-composer):visible'));
	await conversation.waitForTypeInEditor('Keep this conversation alongside Artifacts');
	const retained = await sessions.elementHandle();
	const cases = [
		['workbench.action.document.new', '.stanza-arkdown-prose', 'Show Properties'],
		['sessions.artifacts.open.slides', '.ash-sessions-design-stage', 'Show Canvas Properties'],
		['sessions.artifacts.open.design', '.ash-sessions-design-stage', 'Show Canvas Properties'],
		['sessions.artifacts.open.whiteboard', '.ash-sessions-design-stage', 'Show Canvas Properties'],
	] as const;
	const quick = new QuickAccess(page);
	for (const [index, [command, bodySelector, toolsLabel]] of cases.entries()) {
		await artifacts.click();
		await quick.runCommand(command);
		const body = editor.locator(`${bodySelector}:visible`);
		await expect(header.getByRole('heading')).toBeHidden();
		await expect(body).toBeVisible();
		const surface = editor.locator('.ash-artifact-surface:visible');
		for (const pseudo of ['before', 'after'] as const) {
			await expect(surface).toHaveCSS('height', '24px', { pseudo });
			await expect(surface).toHaveCSS('mask-image', /linear-gradient/, { pseudo });
			await expect(surface).toHaveCSS('pointer-events', 'none', { pseudo });
		}
		const tabs = titlebar.locator('.ash-editor-tab-strip-hosted').getByRole('tab');
		await expect(tabs).toHaveCount(index + 1);
		await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
		await expect(editor.locator('.stanza-editor-pane:visible')).toHaveCount(0);
		await expect(sidebar).toBeVisible();
		await expect(sessions).toBeVisible();
		await expect(details).toBeHidden();
		const titlebarBounds = (await titlebar.boundingBox())!;
		const floating = command === 'sessions.artifacts.open.slides';
		const host = editor.locator(floating ? '.ash-editor-pane-host:has(> .ash-artifact-editor-header:visible)' : '.ash-editor-group-header:visible');
		const bounds = (await host.boundingBox())!;
		expect(bounds.y).toBeCloseTo(titlebarBounds.y + titlebarBounds.height, 0);
		expect(bounds.x).toBeCloseTo((await editor.boundingBox())!.x, 0);
		expect(bounds.y + (floating ? 0 : bounds.height)).toBeLessThanOrEqual((await body.boundingBox())!.y);
		await expect(titlebar.getByRole('button', { name: /^(Close artifact|Document tools|Show Canvas Properties)$/u })).toHaveCount(0);
		const toggle = header.getByRole('button', { name: toolsLabel, exact: true });
		if (command === 'workbench.action.document.new') {
			await expect(toggle).toBeVisible();
			await expect(body).toBeEditable();
			continue;
		}
		await toggle.click();
		await expect(details).toBeVisible();
		expect(await details.evaluate(element => element.closest('[data-part="editor"]') !== null)).toBe(true);
		const hideLabel = 'Hide Canvas Properties';
		await header.getByRole('button', { name: hideLabel, exact: true }).click();
		await expect(details).toBeHidden();
	}

	expect(await sessions.evaluate((element, original) => element === original, retained)).toBe(true);
	await retained!.dispose();
	await conversation.waitForEditorContents(text => text === 'Keep this conversation alongside Artifacts');
});

test('Artifacts restores Sheet edits and Data dashboard notes after reopening', { tag: ['@electron-ui', '@browser-ui', '@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const drafts = [['sheet', 'Quarterly budget'], ['data', 'Pilot cohort']] as const;
	const files = drafts.map(([kind, value]) => ({
		directory: kind === 'sheet' ? 'sheets' : 'data', name: `${randomUUID()}.json`, content: JSON.stringify(kind === 'sheet' ? { kind, rows: [[value, '', '']] } : {
			kind, data: {
				schema: 'data-v1', activeSourceId: 'source', sources: [
					{ id: 'source', header: null, automatic: false, rows: [[value, '', '']] },
				], queries: [], dashboard: { widgets: [], controls: [] }
			},
		}),
	}));
	if ('windows' in application) {
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const home = artifactFilesRoot(URI.file(profile)).fsPath;
		for (const file of files) {
			const directory = join(home, file.directory);
			await mkdir(directory, { recursive: true });
			await writeFile(join(directory, file.name), file.content);
		}
	} else {
		const home = artifactFilesRoot(URI.from({ scheme: 'ash-userdata', path: '/user' }));
		await page.evaluate(async ({ files, directoryKind, fileKind }) => {
			const database = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('ash-user-data-files', 1);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			try {
				await new Promise<void>((resolve, reject) => {
					const transaction = database.transaction('files', 'readwrite');
					const store = transaction.objectStore('files');
					const put = (key: string, kind: FileKind, bytes: Uint8Array) =>
						store.put({ kind, bytes, revision: crypto.randomUUID(), modifiedAtMillis: Date.now() }, key);
					for (const { directory, resource, content } of files) {
						put(directory, directoryKind, new Uint8Array());
						put(resource, fileKind, new TextEncoder().encode(content));
					}
					transaction.oncomplete = () => resolve();
					transaction.onabort = () => reject(transaction.error);
				});
			} finally { database.close(); }
		}, {
			directoryKind: FileKind.Directory, fileKind: FileKind.File,
			files: files.map(file => {
				const directory = home.joinPathSegment(file.directory);
				return { directory: directory.toString(), resource: directory.joinPathSegment(file.name).toString(), content: file.content };
			}),
		});
	}

	const waitForBrowserSave = async (value: string) => {
		if (target.kind !== 'browser') { return; }
		// Browser reload cannot join a native shutdown. Wait for the background write.
		await expect.poll(() => page.evaluate(async expected => {
			const database = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open('ash-user-data-files', 1);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			try {
				return await new Promise<boolean>((resolve, reject) => {
					const request = database.transaction('files').objectStore('files').getAll();
					request.onsuccess = () => resolve(request.result.some(entry => entry.kind === 'file' && new TextDecoder().decode(entry.bytes).includes(JSON.stringify(expected))));
					request.onerror = () => reject(request.error);
				});
			} finally { database.close(); }
		}, value)).toBe(true);
	};
	const openArtifacts = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	const openDraft = async (kind: string) => {
		await page.locator(`.ash-artifacts-card.${kind}[data-artifact-workspace]`).press('Enter');
	};
	const addNote = async (text: string) => {
		await page.getByRole('button', { name: 'Add to dashboard', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Text', exact: true }).click();
		const input = page.locator('.ash-quick-input-host input:visible');
		await input.fill(text);
		await input.press('Enter');
		await expect(page.locator('.ash-data-text:visible').filter({ hasText: text })).toBeVisible();
	};
	const draftBody = (kind: string) => page.locator(`[data-artifact-mode="${kind}"]:visible`);
	const activeTab = () => page.locator('[data-part="titlebar"]').getByRole('tab', { selected: true });
	const toolbar = () => page.locator('.ash-artifact-editor-header:visible');
	const artifactMenu = () => toolbar().getByRole('button', { name: 'Artifact menu', exact: true });
	const pin = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Budget sheet', exact: true });
	for (const [kind, value] of drafts) {
		await openArtifacts();
		await openDraft(kind);
		const body = draftBody(kind);
		await expect(artifactMenu()).toBeVisible();
		if (kind === 'data') {
			await toolbar().getByRole('button', { name: 'Source data', exact: true }).click();
			await expect(body.getByRole('cell', { name: value })).toBeVisible();
			await expect(body.locator('.ash-data-source-preview textarea')).toHaveCount(0);
			await toolbar().getByRole('button', { name: 'Dashboard', exact: true }).click();
			await addNote(`${value} details`);
			continue;
		}
		await expect(body.getByRole('textbox', { name: 'Cell A1', exact: true })).toHaveValue(value);
		const insert = async (group: string, name: string) => {
			await body.getByRole('button', { name: 'More Actions', exact: true }).press('Enter');
			await page.getByRole('menuitem', { name: group, exact: true }).press('ArrowRight');
			await page.getByRole('menuitem', { name, exact: true }).press('Enter');
		};
		await insert('Insert rows', 'Row below');
		const cell = body.getByRole('textbox', { name: 'Cell A2', exact: true });
		await expect(cell).toBeFocused();
		await cell.fill(`${value} details`);
		await body.getByRole('textbox', { name: 'Cell C2', exact: true }).click();
		await insert('Insert columns', 'Column right');
		await expect(body.getByRole('textbox', { name: 'Cell D2', exact: true })).toBeFocused();
		if (kind === 'sheet' && target.appServerMode === 'required' && 'windows' in application) {
			await artifactMenu().click();
			await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
			const name = page.getByRole('textbox', { name: 'Rename artifact', exact: true });
			await name.fill('Budget sheet');
			await name.press('Enter');
			await expect(activeTab()).toHaveAccessibleName('Budget sheet');
			await artifactMenu().click();
			await page.getByRole('menuitem', { name: 'Pin to sidebar', exact: true }).click();
			await expect(pin()).toBeVisible();
			const output = join(await realpath(testWorkspace.directory), 'artifact-sheet.csv');
			await application.evaluate(({ dialog }, filePath) => {
				dialog.showSaveDialog = async () => ({ canceled: false, filePath });
			}, output);
			await openArtifactExportMenu(page);
			await page.getByRole('menuitem', { name: 'Export CSV', exact: true }).click();
			await expect.poll(() => readFile(output, 'utf8').catch(() => '')).toBe('"Quarterly budget","","",""\r\n"Quarterly budget details","","",""');
		}
	}

	await waitForBrowserSave('Pilot cohort details');
	page = await workbench.reopenAgentsWindow(application, page);
	for (const [kind, value] of drafts) {
		await openArtifacts();
		await page.locator('.ash-artifacts-sort').click();
		await page.getByRole('menuitem', { name: 'Owner', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: 'You', exact: true }).click();
		if (kind === 'sheet' && target.appServerMode === 'required' && 'windows' in application) {
			await pin().click();
			await expect(activeTab()).toHaveAccessibleName('Budget sheet');
			await expect(pin()).toBeFocused();
		} else {
			await openDraft(kind);
		}
		const body = draftBody(kind);
		if (kind === 'data') {
			await expect(body.locator('.ash-data-text')).toHaveText(`${value} details`);
			await addNote(`Edited ${value}`);
			continue;
		}
		await expect(body.getByRole('textbox', { name: 'Cell A1', exact: true })).toHaveValue(value);
		await expect(body.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue(`${value} details`);
		await body.getByRole('textbox', { name: 'Cell A2', exact: true }).fill(`Edited ${value}`);
	}
	await waitForBrowserSave('Edited Pilot cohort');
	page = await workbench.reopenAgentsWindow(application, page);
	await openArtifacts();
	await openDraft('data');
	await expect(draftBody('data').locator('.ash-data-text')).toHaveText(['Pilot cohort details', 'Edited Pilot cohort']);
	await toolbar().getByRole('button', { name: 'Source data', exact: true }).click();
	await expect(draftBody('data').getByRole('cell', { name: 'Pilot cohort' })).toBeVisible();
});

test('Artifacts home keeps the chat list and offers seven creation types', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.setViewportSize({ width: 1280, height: 860 });
	const navigation = page.locator('.ash-sessions-activity-content');
	const sidebar = page.locator('[data-part="sidebar"]');
	const conversations = sidebar.locator('.ash-sessions-navigation-view');
	await expect(conversations).toBeVisible();
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	const home = page.locator('.ash-library-home');
	await expect(home).toBeVisible();
	await expect(page.locator('.ash-artifact-editor-header:visible')).toHaveCount(0);
	await expect(conversations).toBeVisible();
	await expect(sidebar.getByRole('navigation', { name: 'Type', exact: true })).toHaveCount(0);
	const tiles = home.locator('.ash-new-artifact-button');
	await expect(tiles).toHaveText(['Docs', 'Slides', 'Design', 'Sheets', 'Whiteboard', 'Data', 'Motion']);
	await expect(home.getByText('Your work will appear here.')).toBeVisible();
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(0);
	await tiles.first().press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).not.toHaveValue(/Slides example|Sheets example/);
	await page.keyboard.press('Escape');
	await expect.poll(() => tiles.evaluateAll(elements => new Set(elements.map(element => element.getBoundingClientRect().top)).size)).toBe(1);
	const docs = home.getByRole('button', { name: 'Docs', exact: true });
	const preview = docs.locator('.ash-new-artifact-illustration');
	await expect(home.getByRole('button', { name: 'Choose Docs editor', exact: true })).toHaveCount(0);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	const restingBounds = (await preview.boundingBox())!;
	expect(restingBounds).toMatchObject({ width: 120, height: 84 });
	await docs.hover();
	await expect.poll(async () => (await preview.boundingBox())!.width).toBeGreaterThan(restingBounds.width);
	await expect(docs).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await expect(preview).toHaveCSS('transform', 'none');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-editor-tabs')).toBeHidden();
	await home.getByRole('tab', { name: 'Artifacts', exact: true }).focus();
	await page.keyboard.press('ArrowRight');
	const chats = home.getByRole('tab', { name: 'Chats', exact: true });
	await expect(chats).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(chats).toHaveAttribute('aria-selected', 'true');
	await expect(tiles.first()).toBeHidden();
	await home.getByRole('tab', { name: 'Artifacts', exact: true }).click();
	const design = home.getByRole('button', { name: 'Design', exact: true });
	await design.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Press Enter on a creation card[\s\S]*Sheets\s+Whiteboard\s+Data\s+Motion/);
	await page.keyboard.press('Escape');
	await expect(design).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('artifacts-home.png') });
	await page.locator('.ash-artifacts-sort').click();
	await page.getByRole('menuitem', { name: 'Owner', exact: true }).press('ArrowRight');
	await page.getByRole('menuitemradio', { name: 'You', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await canvas.press('r');
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(1);
	await home.getByRole('searchbox').fill('missing_artifact');
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(0);
	await expect(home.getByText('No artifacts match these filters.')).toBeVisible();
	await home.getByRole('searchbox').fill('');
	await home.getByRole('button', { name: 'List view', exact: true }).click();
	await expect(home.locator('.ash-artifacts-results')).toHaveClass(/list-view/);
	await home.locator('.ash-artifacts-card').click();
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(1);
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	const quick = new QuickAccess(page);
	await quick.runCommand('workbench.action.document.new');
	const paragraph = page.locator('.ash-docs-workspace:visible .stanza-arkdown-prose').first();
	await paragraph.click();
	await page.keyboard.insertText('Retained artifact document');
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(2);
	await home.locator('.ash-artifacts-card.docs').click();
	await expect(paragraph).toHaveText('Retained artifact document');
	await navigation.getByRole('button', { name: 'Your library', exact: true }).click();
	await page.setViewportSize({ width: 620, height: 860 });
	await expect.poll(() => home.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
	await page.screenshot({ path: testInfo.outputPath('artifacts-narrow.png') });
});

test('Your library keeps creation shortcuts and tabs legible across themes', { tag: ['@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Your library', exact: true }).click();
	for (const [label, id] of [['Ash Dark', 'ash-dark'], ['Ash High Contrast Dark', 'ash-high-contrast-dark'], ['Ash High Contrast Light', 'ash-high-contrast-light']] as const) {
		await workbench.quickaccess.runCommand('workbench.action.selectTheme');
		const picker = workbench.page.locator('.ash-quick-pick').getByRole('combobox');
		await picker.fill(label);
		await workbench.quickaccess.select(label);
		await expect(workbench.page.locator('.ash-quick-pick')).toHaveCount(0);
		await expect(page.locator('#app')).toHaveAttribute('data-color-theme', id);
		const home = page.locator('.ash-library-home');
		await expect(home.getByRole('tab', { name: 'Artifacts', exact: true })).toHaveAttribute('aria-selected', 'true');
		await expect(home.locator('.ash-new-artifact-button')).toHaveCount(7);
		for (const illustration of await home.locator('.ash-new-artifact-button > .ash-new-artifact-illustration').all()) {
			await expect(illustration).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
			if (id.includes('contrast')) { await expect(illustration).toHaveCSS('border-top-width', '1px'); }
		}
		await page.screenshot({ path: testInfo.outputPath(`artifacts-${id}.png`) });
	}
});

test('Sessions pages keep Code tabs separate and retain dirty files and Design state', async ({ target, workbench }) => {
	const code = await workbench.openAgentsWindow(target.kind, 'code');
	await new QuickAccess(code).runCommand('workbench.action.files.newUntitledFile');
	const codeEditor = code.locator('[data-part="editor"]:not(.ash-sessions-chat-grid)');
	const file = new Editor(codeEditor);
	await file.waitForEditorFocus();
	await file.waitForTypeInEditor('Keep this unsaved Code file');
	const page = await new Workbench(code).switchAgentWindowMode('chat');
	await page.setViewportSize({ width: 1440, height: 860 });
	const navigation = page.locator('.ash-sessions-activity-content');
	const creator = navigation.getByRole('button', { name: 'Your library', exact: true });
	const projects = navigation.getByRole('button', { name: 'Projects', exact: true });
	await creator.click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await expect(creator).toHaveAttribute('aria-current', 'page');
	await expect(page.getByRole('tab', { name: /^Untitled-1/u })).toHaveCount(0);
	const canvas = page.getByRole('region', { name: 'Design canvas' });
	await expect(canvas).toBeVisible();
	await canvas.focus();
	await page.keyboard.press('r');
	await page.keyboard.press('+');
	const world = canvas.locator('.ash-canvas-world');
	const transform = await world.evaluate(element => (element as HTMLElement).style.transform);
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(1);
	await expect(page.getByRole('tab', { name: 'Untitled design', exact: true, includeHidden: true })).toHaveCount(0);
	await expect(codeEditor.locator('.ash-code-page-group').getByRole('tab', { name: /^Untitled-1/u, includeHidden: true })).toHaveCount(0);
	await projects.click();
	await expect(projects).toHaveAttribute('aria-current', 'page');
	await expect(canvas).toBeHidden();
	await expect(page.locator('.ash-projects-empty').getByRole('heading', { name: 'No projects', exact: true })).toBeVisible();
	expect(await new Workbench(page).switchAgentWindowMode('code')).toBe(code);
	await expect(codeEditor).toBeVisible();
	await file.waitForEditorContents(text => text === 'Keep this unsaved Code file');
	expect(await new Workbench(code).switchAgentWindowMode('chat')).toBe(page);
	await creator.press('Enter');
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await expect(canvas).toBeVisible();
	await expect.poll(() => world.evaluate(element => (element as HTMLElement).style.transform)).toBe(transform);
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(1);
	await new QuickAccess(page).runCommand('sessions.artifacts.toggleDetails');
	await expect(page.locator('[data-part="auxiliarybar"]').getByRole('spinbutton', { name: 'X', exact: true })).toBeVisible();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await projects.click();
	await expect(page.locator('.ash-projects-view')).toBeVisible();
});

test('Sessions registered pages coordinate Parts and retain drafts through drag and keyboard ordering', async ({ application, target, workbench }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const navigation = page.locator('.ash-sessions-activity-content');
	const items = navigation.locator('.ash-sessions-navigation > .ash-action-view-item:not([role="separator"])');
	const readOrder = () => items.evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.actionId));
	const trace = navigation.getByRole('button', { name: /^(?:Trace|Agent Debug Logs)$/ });
	await expect(trace).toHaveCount(0);
	const chat = navigation.getByRole('button', { name: 'New Chat', exact: true });
	const creator = navigation.getByRole('button', { name: 'Your library', exact: true });
	const editor = new Editor(page.locator('.ash-native-chat-widget:visible'));
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('Retain the navigation draft');
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	const retainedChat = await chat.elementHandle();
	const currentBeforeDrag = await chat.getAttribute('aria-current');
	const [first, ...remaining] = await readOrder();
	expect(first).toBe('sessions.newSession');
	const otherActions = remaining.filter(id => id !== 'sessions.open.artifacts');
	await navigation.locator('[data-action-id="sessions.open.artifacts"]').dragTo(navigation.locator('[data-action-id="sessions.search"]'), { targetPosition: { x: 8, y: 2 } });
	await expect(items.first()).not.toHaveAttribute('draggable', 'true');
	await expect.poll(readOrder).toEqual([first, 'sessions.open.artifacts', ...otherActions]);
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeDrag);
	expect(await chat.evaluate((element, retained) => element === retained, retainedChat)).toBe(true);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await new QuickAccess(page).runCommand('workbench.action.files.newUntitledFile');
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await creator.click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await expect(creator).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('[data-part="sessions"]')).toBeVisible();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid)')).toBeVisible();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid)').getByRole('region', { name: 'Untitled design', exact: true })).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Untitled design', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	await expect(page.locator('[data-part="panel"]')).toBeHidden();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-projects')).toBeVisible();
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid)')).toBeVisible();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	await creator.focus();
	const currentBeforeKeyboardMove = await chat.getAttribute('aria-current');
	await new Menus(page).select(application, () => page.keyboard.press('Shift+F10'), ['Move later']);
	await expect(creator).toBeFocused();
	await expect.poll(readOrder).toEqual([first, otherActions[0], 'sessions.open.artifacts', ...otherActions.slice(1)]);
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeKeyboardMove);
	await page.keyboard.press('Home');
	await expect(chat).toBeFocused();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await navigation.getByRole('button', { name: 'New Session', exact: true }).focus();
	const codeAuxiliary = page.locator('[data-part="auxiliarybar"]');
	const codeAuxiliaryWasVisible = await codeAuxiliary.isVisible();
	const dialog = await customizeSidebar(page);
	await dialog.getByRole('button', { name: 'Pin Symphony to Sidebar', exact: true }).click();
	await page.keyboard.press('Escape');
	const pinnedSymphony = navigation.getByRole('button', { name: 'Symphony', exact: true });
	await expect(navigation.locator('[role="separator"]')).toHaveCount(0);
	await pinnedSymphony.click();
	await expect(page.locator('.ash-symphony-monitor')).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await expect(pinnedSymphony).toHaveCount(0);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(pinnedSymphony).toBeVisible();
	await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('[data-part="sessions"]')).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect.poll(() => codeAuxiliary.isVisible()).toBe(codeAuxiliaryWasVisible);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	await expect(page.locator('.ash-sessions-activity-host.top')).toBeVisible();
	await expect(navigation.locator('.ash-sessions-navigation[role="toolbar"]')).toHaveAttribute('aria-orientation', 'vertical');
	const currentBeforeTopDrag = await chat.getAttribute('aria-current');
	await navigation.locator('[data-action-id="sessions.open.projects"]').dragTo(navigation.locator('[data-action-id="sessions.open.artifacts"]'), { targetPosition: { x: 2, y: 8 } });
	const topOrder = [first, 'sessions.search', 'sessions.open.projects', 'sessions.open.artifacts', ...otherActions.slice(1).filter(id => id !== 'sessions.open.projects')];
	await expect.poll(readOrder).toEqual(topOrder);
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeTopDrag);
	await navigation.getByRole('button', { name: 'Search', exact: true }).focus();
	await page.keyboard.press('ArrowDown');
	await expect(navigation.getByRole('button', { name: 'Projects', exact: true })).toBeFocused();
	await page.reload();
	await expect(page.locator('.ash-sessions-activity-host.top')).toBeVisible();
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeTopDrag);
	await expect.poll(readOrder).toEqual(topOrder);
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	await new QuickAccess(page).runCommand('workbench.action.chat.openAgentDebugPanel');
	await expect(trace).toHaveCount(0);
	const viewer = page.locator('.ash-chat-debug:visible');
	await expect(viewer).toBeVisible();
	const offline = { formatVersion: 3, sessionId: 'shell-navigation-offline', historyPrefixes: [], threads: [{ threadId: 'shell-thread', events: [{ eventId: 'shell-event', sequence: 1, recordedAt: 1, event: { type: 'threadCreated', threadId: 'shell-thread', title: 'Shell navigation offline fixture' } }] }] };
	await viewer.locator('input[type=file]').setInputFiles({ name: 'shell-navigation.trace.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(offline)) });
	await expect(viewer.getByRole('status')).toContainText('Imported');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(viewer).toBeHidden();
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
	await new QuickAccess(page).runCommand('workbench.action.chat.openAgentDebugPanel');
	await expect(viewer).toBeVisible();
	await expect(trace).toHaveCount(0);
	await expect(page.getByRole('tab', { name: 'Agent Debug Logs', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect(viewer.getByRole('status')).toContainText('Imported');
	await retainedChat!.dispose();
});
