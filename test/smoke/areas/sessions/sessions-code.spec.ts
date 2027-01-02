import { expect, test } from '../../../automation/test.js';
import { Editor } from '../../../automation/editor.js';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { test as browserTest, type Page } from '@playwright/test';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Workbench } from '../../../automation/workbench.js';
import { installMainChannelTestClient } from '../../../automation/mainProcessIpc.js';
import { readUserSettings } from '../../../automation/settings.js';
import type { IBrowserViewInfo } from '../../../../src/ash/platform/browserView/common/browserView.js';
import { OPEN_SESSION_FILE_COMMAND_ID } from '../../../../src/ash/sessions/common/sessionCommands.js';
import { NEW_UNTITLED_FILE_COMMAND_ID } from '../../../../src/ash/workbench/contrib/files/browser/fileConstants.js';

// Native application menus follow OS focus on macOS.
const focusTest = test.extend({ electronWindowMode: process.platform === 'darwin' ? 'active' : undefined });

focusTest('opens an SVG from Agent Window Files in the shared image preview', { tag: ['@electron-app-server'] }, async ({ target, workbench, testWorkspace }) => {
	await writeFile(join(testWorkspace.directory, 'preview.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="green"/></svg>');
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const code = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
	await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
	const files = page.locator('.ash-desktop-auxiliarybar:visible');
	const tree = files.getByRole('tree');
	const file = tree.getByRole('treeitem', { name: 'preview.svg', exact: true });
	await file.dblclick();
	const preview = page.getByRole('dialog', { name: 'Preview preview.svg', exact: true });
	await expect(preview).toHaveClass('ash-image-preview-popup');
	const image = preview.getByRole('img', { name: 'preview.svg', exact: true });
	await expect(image).toBeVisible();
	await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(80);
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('tab', { name: 'preview.svg', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await expect(preview).toHaveCount(0);
	await expect(tree).toBeFocused();
});

test('Code Sessions consumes the shared JSON extension for settings completion, hover, formatting and diagnostics', { tag: ['@browser-app-server', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await installMainChannelTestClient(page);
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.openSettingsJson');
	const content = page.locator('[data-part="editor"] .ash-editor-group:visible > .ash-editor-group-content');
	const editor = new Editor(content);
	const replace = async (text: string): Promise<void> => {
		await editor.input.press('ControlOrMeta+A');
		await editor.input.evaluate((element, text) => {
			const clipboardData = new DataTransfer();
			clipboardData.setData('text/plain', text);
			element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
		}, text);
	};
	await replace('{\n// shared JSON extension\n/* 💡 */ "editor.fo",\n}');
	await editor.input.press('ControlOrMeta+Home');
	await editor.input.press('ArrowDown');
	await editor.input.press('ArrowDown');
	await editor.input.press('End');
	await editor.input.press('ArrowLeft');
	await editor.input.press('ArrowLeft');
	await editor.input.press(process.platform === 'darwin' ? 'Control+Space' : 'ControlOrMeta+Space');
	await page.locator('.stanza-editor-completion-option').filter({ has: page.locator('.stanza-editor-completion-label').getByText('editor.fontSize', { exact: true }) }).click();
	await commands.runCommand('editor.action.formatDocument');
	await editor.input.press('ControlOrMeta+S');
	await expect.poll(async () => (await readUserSettings(page)).content).toMatch(/\n\s+(?:\/\* 💡 \*\/\s*)?"editor.fontSize"\s*:\s*\d+/u);
	expect((await readUserSettings(page)).content).toContain('// shared JSON extension');
	expect((await readUserSettings(page)).content).toContain('/* 💡 */');
	await replace('{ "editor.fontSize": "invalid" }');
	await expect(editor.element.locator('.squiggly-warning')).not.toHaveCount(0);
	await replace('{// shared JSON extension\n"editor.fontSize":19,}');
	await expect(editor.element.locator('.squiggly-warning, .squiggly-error')).toHaveCount(0);
	await editor.input.press('ControlOrMeta+S');
	await expect.poll(async () => (await readUserSettings(page)).content).toContain('"editor.fontSize":19');
	await editor.element.getByText('"editor.fontSize"', { exact: true }).hover();
	await expect(page.locator('.stanza-editor-hover:visible')).toContainText('Set the editor text size in pixels');
});


test.extend({ openWorkspace: false })('Code offers New Session from Pull Request in the Chinese Command Palette', { tag: ['@electron-app-server'] }, async ({ target, workbench, restartWorkbench }) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ workbench } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const commands = new QuickAccess(page);
	await commands.open('>sessions.newSessionFromPullRequest');
	await expect(commands.items.filter({ hasText: '从拉取请求新建会话' })).toHaveCount(1);
	await commands.close();
});

for (const locale of ['en', 'zh-CN']) {
	test(`Sessions browser tabs support keyboard selection, reload and Main cleanup in ${locale}`, { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench, application, restartWorkbench }) => {
		if (locale === 'zh-CN') {
			await workbench.quickaccess.runCommand('workbench.action.configureLocale');
			const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
			await language.fill('简体中文');
			await language.press('Enter');
			({ workbench, application } = await restartWorkbench());
		}
		const copy = locale === 'zh-CN'
			? { code: '代码', browser: '浏览器', tabs: '浏览器标签页', newTab: '打开新的浏览器标签页', openAddress: '打开地址…', history: '历史记录' }
			: { code: 'Code', browser: 'Browser', tabs: 'Browser tabs', newTab: 'Open new browser tab', openAddress: 'Open Address…', history: 'History' };
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		await installMainChannelTestClient(page);
		const commands = new QuickAccess(page);
		const tabs = page.getByRole('tab', { name: copy.browser, exact: true });
		const readPages = () => page.evaluate(() => globalThis.ashTestMainProcess.call<readonly IBrowserViewInfo[]>('browserView', 'getBrowserViews', []));
		await commands.runCommand('workbench.action.browser.open');
		await expect(tabs).toHaveCount(1);
		await commands.runCommand('workbench.action.showAllEditors');
		await expect(commands.items.filter({ hasText: copy.browser })).toHaveCount(1);
		await commands.close();
		const browser = page.locator('[data-editor-tool="browser"]');
		const titleTabs = page.locator('[data-part="titlebar"]').getByRole('tab', { name: copy.browser, exact: true });
		await expect(titleTabs).toHaveCount(1);
		await expect(browser.getByRole('tab', { name: copy.browser, exact: true })).toHaveCount(0);
		const toolbar = browser.locator('.ash-editor-group-header > .ash-editor-pane-toolbar-host .ash-browser-toolbar');
		const address = toolbar.getByRole('textbox', { name: locale === 'zh-CN' ? '浏览器地址' : 'Browser address', exact: true });
		await expect(address).toBeVisible();
		await expect(address).toHaveAccessibleDescription(locale === 'zh-CN' ? /打开浏览器帮助/ : /for browser help/);
		const firstAddress = await address.elementHandle();
		if (!firstAddress) {
			throw new Error('The first browser tab lost its address field before it could be captured.');
		}
		await expect(browser.locator('.ash-browser-editor .ash-browser-toolbar:visible')).toHaveCount(0);
		const blankPage = browser.locator('.ash-browser-welcome');
		await blankPage.getByRole('button', { name: copy.openAddress, exact: true }).press('Enter');
		await expect(address).toBeFocused();
		const more = toolbar.getByRole('button', { name: locale === 'zh-CN' ? '更多操作' : 'More Actions', exact: true });
		if (!('windows' in application)) throw new Error('Browser tabs require Electron');
		const menuReady = application.waitForEvent('window', {
			predicate: candidate => candidate.evaluate(() => window.name.startsWith('ash-context-menu-')),
		});
		await more.press('Enter');
		const menu = await menuReady;
		const history = menu.getByRole('menuitem', { name: copy.history, exact: true });
		const [{ session }] = await readPages();
		if (session.scope === 'ephemeral' || session.scope === 'agent') {
			await expect(history).toBeDisabled();
			// Escape destroys the native menu window on keydown, before a keyup could arrive.
			await menu.keyboard.down('Escape');
		} else {
			await history.click();
			await expect(page.getByRole('dialog', { name: copy.history, exact: true })).toBeVisible();
			await page.keyboard.press('Escape');
		}
		await expect.poll(() => menu.isClosed()).toBe(true);
		await expect(more).toBeFocused();
		await commands.runCommand('workbench.action.browser.quickOpen');
		const picker = page.getByRole('dialog', { name: copy.tabs, exact: true });
		const search = picker.getByRole('combobox');
		await search.fill(copy.newTab);
		await search.press('Enter');
		await expect(tabs).toHaveCount(2);
		await expect(titleTabs).toHaveCount(2);
		await expect(address).toHaveCount(1);
		await expect.poll(() => firstAddress.evaluate(element => ({
			hosted: !!element.closest('.ash-editor-pane-toolbar-host'),
			visible: element.getClientRects().length > 0,
		}))).toEqual({ hosted: true, visible: false });
		await firstAddress.dispose();
		const ids = (await readPages()).map(view => view.id).sort();
		expect(ids).toHaveLength(2);
		await page.reload();
		await expect(tabs).toHaveCount(2);
		await expect(titleTabs).toHaveCount(2);
		expect((await readPages()).map(view => view.id).sort()).toEqual(ids);
		await commands.runCommand('workbench.action.browser.quickOpen');
		await search.fill('about:blank');
		await expect(picker.getByRole('option')).toHaveCount(3);
		await search.press('Enter');
		await expect(picker).toBeHidden();
		await tabs.last().press('Delete');
		await expect.poll(async () => (await readPages()).length).toBe(1);
		await tabs.press('Delete');
		await expect.poll(async () => (await readPages()).length).toBe(0);
	});
}

test('Code Search runs from the editor group toolbar and restores query focus after help', { tag: ['@electron-app-server'] }, async ({ target, workbench, testWorkspace }) => {
	await writeFile(join(testWorkspace.directory, 'toolbar-search.txt'), 'line before\ncode_search_toolbar_fixture\nline after\n');
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await new QuickAccess(page).runCommand('search.action.openNewEditor');
	const search = page.locator('[data-editor-tool="search"]');
	const toolbar = search.locator('.ash-editor-group-header > .ash-editor-pane-toolbar-host');
	const query = toolbar.getByRole('textbox', { name: 'Search editor query', exact: true });
	await expect(query).toBeVisible();
	await expect(search.locator('.ash-search-editor .ash-search-editor-form:visible')).toHaveCount(0);
	const details = toolbar.getByRole('button', { name: 'Toggle Search Details', exact: true });
	await expect(details).toHaveAttribute('aria-expanded', 'false');
	await details.click();
	await expect(details).toHaveAttribute('aria-expanded', 'true');
	await toolbar.getByRole('spinbutton', { name: 'Context lines', exact: true }).fill('1');
	await toolbar.getByRole('textbox', { name: 'Files to include', exact: true }).fill('toolbar-search.txt');
	await query.fill('code_search_toolbar_fixture');
	await query.press('ControlOrMeta+Enter');
	await expect(search.locator('.ash-search-editor-status')).toHaveText(/1 result/);
	await expect(search.locator('.ash-search-editor-results')).toContainText('toolbar-search.txt');
	await expect(search.locator('.ash-search-editor-results')).toContainText('line before');
	await expect(search.locator('.ash-search-editor-results')).toContainText('line after');
	await expect(search.locator('.ash-search-editor-match')).toHaveText('code_search_toolbar_fixture');
	await expect(search.locator('.ash-search-editor-results')).not.toContainText('# Search:');
	await query.press('Alt+F1');
	await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(/search editor[\s\S]*\.code-search/);
	await page.keyboard.press('Escape');
	await expect(query).toBeFocused();
});

test('Code Sessions runs Quick Diff commands through its editor services', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.files.newUntitledFile');
	const content = page.locator('[data-part="editor"] .ash-editor-group:visible > .ash-editor-group-content');
	const editor = new Editor(content);
	const status = editor.element.locator('.stanza-editor-accessibility-status');
	const peek = content.locator('.ash-quick-diff-peek');
	await editor.waitForEditorFocus();
	await commands.runCommand('scm.quickDiff.next');
	await expect(status).toHaveText('No Quick Diff changes');
	await expect(peek).toHaveCount(0);
	await editor.waitForEditorFocus();
	await commands.runCommand('scm.quickDiff.previous');
	await expect(status).toHaveText('No Quick Diff changes');
	await commands.runCommand('scm.quickDiff.close');
	await expect(peek).toHaveCount(0);
});

test('Sessions waits for the unsaved-file decision across the native reload deadline', { tag: ['@electron-ui'] }, async ({ application, workbench }, testInfo) => {
	test.setTimeout(90_000);
	if (!('windows' in application)) throw new Error('Electron is required');
	const page = await workbench.openAgentsWindow('electron', 'code');
	await new QuickAccess(page).runCommand('workbench.action.files.newUntitledFile');
	const input = page.locator('[data-part="editor"] .stanza-editor-input');
	await input.focus();
	await input.pressSequentially('Keep this unsaved draft');
	const window = await application.browserWindow(page);
	try {
		const id = await window.evaluate(window => window.id);
		const logs = join(await application.evaluate(({ app }) => app.getPath('userData')), 'logs');
		const [session] = await readdir(logs);
		const rendererLog = join(logs, session!, `window-${id}.log`);
		const mainLog = join(logs, session!, 'main.log');
		await window.evaluate(window => window.webContents.reload());
		const dialog = page.getByRole('dialog', { name: 'Save Changes', exact: true });
		await expect(dialog).toBeVisible();
		// Four live participant reports cover the original 30 s deadline on both processes.
		await expect.poll(async () => (await readFile(rendererLog, 'utf8')).split('Sessions unsaved files').length - 1, { timeout: 50_000 }).toBeGreaterThanOrEqual(4);
		await testInfo.attach('renderer-log', { path: rendererLog });
		await testInfo.attach('main-log', { path: mainLog });
		expect(await readFile(mainLog, 'utf8')).not.toMatch(/Renderer window shutdown response timed out|Window is unresponsive/);
		await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await expect(page.locator('[data-part="editor"] .stanza-editor-line-text').first()).toHaveText('Keep this unsaved draft');
	} finally {
		await window.dispose();
	}
});

test('Code Sessions starts with dialog dependencies and confirms closing a dirty editor', async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.files.newUntitledFile');
	const editors = page.locator('[data-part="editor"]');
	const input = editors.locator('.stanza-editor-input');
	await expect(input).toBeVisible();
	await input.focus();
	await input.pressSequentially('Keep this unsaved draft');
	const tab = page.getByRole('tab', { name: /^Untitled-1(?:,|$)/u });
	await tab.press('Delete');
	const dialog = page.getByRole('dialog', { name: 'Save Changes', exact: true });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(tab).toBeVisible();
	await expect(editors.locator('.stanza-editor-line-text').first()).toHaveText('Keep this unsaved draft');
	await tab.press('Delete');
	await dialog.getByRole('button', { name: "Don't Save", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await expect(tab).toHaveCount(0);
});

test('Code sessions restore editor tabs through Back, Forward and reopening without focusing the editor', async ({ application, target, workbench }) => {
	const chat = await workbench.openAgentsWindow(target.kind);
	let page = await new Workbench(chat).switchAgentWindowMode('code');
	const code = () => page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
	const draft = () => page.locator('[data-part="sessions"] .ash-sessions-chat-slot.active[data-conversation-kind="code"] [data-untitled-session-id]');
	const firstTab = () => page.getByRole('tab', { name: 'Untitled-1', exact: true });
	const secondTab = () => page.getByRole('tab', { name: 'Untitled-2', exact: true });
	const editorFocus = () => page.locator('[data-editor-tool="files"]:focus-within');
	await expect(code()).toHaveAttribute('aria-pressed', 'true');
	await expect(draft().locator('.stanza-editor-input')).toBeFocused();
	const firstDraft = (await draft().getAttribute('data-untitled-session-id'))!;
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.files.newUntitledFile');
	await expect(firstTab()).toBeVisible();
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await expect(draft()).not.toHaveAttribute('data-untitled-session-id', firstDraft);
	await expect(draft().locator('.stanza-editor-input')).toBeFocused();
	const secondDraft = (await draft().getAttribute('data-untitled-session-id'))!;
	await firstTab().press('Delete');
	await expect(firstTab()).toHaveCount(0);
	await commands.runCommand('workbench.action.files.newUntitledFile');
	await expect(secondTab()).toBeVisible();
	const back = page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true });
	await back.press('Enter');
	await expect(draft()).toHaveAttribute('data-untitled-session-id', firstDraft);
	await expect(firstTab()).toBeVisible();
	await expect(secondTab()).toHaveCount(0);
	await expect(editorFocus()).toHaveCount(0);
	const forward = page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Forward', exact: true });
	await forward.press('Enter');
	await expect(draft()).toHaveAttribute('data-untitled-session-id', secondDraft);
	await expect(secondTab()).toBeVisible();
	await expect(firstTab()).toHaveCount(0);
	await expect(editorFocus()).toHaveCount(0);
	page = await workbench.reopenAgentsWindow(application, page);
	await expect(code()).toHaveAttribute('aria-pressed', 'true');
	await expect(draft()).toHaveAttribute('data-untitled-session-id', secondDraft);
	await expect(secondTab()).toBeVisible();
});

test('Output does not reveal the Agent Window terminal panel', async ({ application, target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.output.show');
	await expect(page.locator('[data-part="panel"]')).toHaveCount(0);
	const chatPage = await new Workbench(page).switchAgentWindowMode('chat');
	await new QuickAccess(chatPage).runCommand('workbench.action.output.show');
	await expect(chatPage.locator('[data-part="panel"]')).toHaveCount(0);
	const reopened = await workbench.reopenAgentsWindow(application, chatPage);
	await expect(reopened.locator('[data-part="panel"]')).toHaveCount(0);
});

focusTest('Code connects tool commands to the shared editor groups', async ({ application, target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const editor = page.locator('[data-part="editor"]');
	const files = editor.locator('.ash-desktop-auxiliarybar');
	const commands = new QuickAccess(page);
	await page.getByRole('button', { name: 'Toggle Side Panel', exact: true, pressed: false }).click();
	await expect(editor).toBeVisible();
	await editor.getByRole('button', { name: 'Files', exact: true }).click();
	await expect(files).toBeVisible();
	await commands.runCommand('workbench.action.files.newUntitledFile');
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
	const content = editor.locator('[data-editor-tool="files"] .ash-editor-group:not(.ash-editor-group-locked) > .ash-editor-group-content');
	await expect(content).toBeVisible();
	await commands.runCommand('ash.sessions.toggleDetails');
	await expect(files).toBeHidden();
	await expect(content).toBeVisible();
	await commands.runCommand('ash.sessions.hideEditor');
	await expect(files).toBeVisible();
	await expect(content).toBeHidden();
	await commands.runCommand('ash.sessions.showEditor');
	await expect(content).toBeVisible();
	await commands.runCommand('workbench.agentSessions.action.viewChanges');
	await expect(editor.locator('.ash-session-changes-editor')).toBeVisible();
	await expect(editor.locator('.ash-editor-group:visible')).toHaveCount(1);
	const untitled = page.getByRole('tab', { name: 'Untitled-1', exact: true });
	if (await untitled.isVisible()) await untitled.click();
	else {
		await page.getByRole('button', { name: 'More Tabs', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Untitled-1', exact: true }).click();
	}
	await expect(untitled).toHaveAttribute('aria-selected', 'true');
	await expect(page.locator('[data-code-card], .ash-code-editor-card')).toHaveCount(0);
	if (target.appServerMode === 'required') {
		await commands.runCommand('ash.sessions.togglePanel');
		const terminal = editor.locator('.ash-terminal-editor:visible .xterm-helper-textarea');
		await expect(terminal).toBeFocused();
		// Toggle requests coalesce while the shell is still opening.
		await expect(editor.locator('.ash-terminal-editor:visible .xterm-rows')).toContainText(/\S/u);
		await page.keyboard.press('Control+' + String.fromCharCode(96));
		await expect(terminal).toHaveCount(0);
	}
	await expect(page.locator('[data-part="panel"]')).toHaveCount(0);
});

test('Code keeps Files open until its tab closes', async ({ application, target, workbench }, testInfo) => {
	let page = await workbench.openAgentsWindow(target.kind, 'code');
	const editor = () => page.locator('[data-part="editor"]');
	const files = () => editor().locator('.ash-desktop-auxiliarybar');
	await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
	const group = () => editor().locator('[data-editor-tool="files"] .ash-editor-group:visible');
	const header = () => group().locator('.ash-editor-group-header');
	const expectFilesBelowToolbar = async (): Promise<void> => {
		await expect(header().getByRole('button', { name: 'Toggle File Tree', exact: true })).toBeVisible();
		await expect(files()).toBeVisible();
		await expect.poll(async () => {
			const [bounds, toolbar, tree, separator] = await Promise.all([
				group().boundingBox(), header().boundingBox(), files().boundingBox(),
				header().evaluate(element => {
					const style = getComputedStyle(element, '::after');
					return { width: parseFloat(style.width), bottom: style.bottom, borderWidth: style.borderBottomWidth, borderStyle: style.borderBottomStyle };
				}),
			]);
			if (!bounds || !toolbar || !tree) return;
			return {
				fullWidth: Math.abs(toolbar.x - bounds.x) <= 1 && Math.abs(toolbar.width - bounds.width) <= 1,
				treeBelowToolbar: Math.abs(toolbar.y + toolbar.height - tree.y) <= 1,
				separatorAcrossToolbar: separator.bottom === '0px' && separator.borderWidth === '1px'
					&& separator.borderStyle === 'solid' && Math.abs(separator.width - toolbar.width) <= 1,
			};
		}).toEqual({ fullWidth: true, treeBelowToolbar: true, separatorAcrossToolbar: true });
	};
	await expectFilesBelowToolbar();
	await expect(files().locator('.ash-pane-view-header')).toBeHidden();
	await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true');
	await new QuickAccess(page).runCommand('workbench.action.files.newUntitledFile');
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
	await expectFilesBelowToolbar();
	await new QuickAccess(page).runCommand('workbench.action.closeActiveEditor');
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toHaveCount(0);
	await expectFilesBelowToolbar();
	await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true');
	page = await workbench.reopenAgentsWindow(application, page);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expectFilesBelowToolbar();
	await expect(editor()).toBeVisible();
	await expect(files().locator('.ash-pane-view-header')).toBeHidden();
	await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveAttribute('aria-selected', 'true');
	await testInfo.attach('code-group-file-navigation', { body: await page.screenshot(), contentType: 'image/png' });
	await new QuickAccess(page).runCommand('workbench.action.closeActiveEditor');
	await expect(editor()).toBeHidden();
	await expect(files()).toBeHidden();
	const toggle = page.getByRole('button', { name: 'Toggle Side Panel', exact: true, pressed: false });
	await toggle.click();
	await expect(page.locator('.ash-empty-editor-group-add-tab:visible')).toHaveCount(1);
	await expect(page.getByRole('tab', { name: 'Files', exact: true })).toHaveCount(0);
	await expect(files()).toBeHidden();
});

test.describe('Sessions from an Electron Workbench', () => {
	test.skip(({ target }) => target.kind === 'browser', 'The browser Sessions page has its own launch test below.');

	test('Sessions Code reuses Files and retains its Workbench editor across pages', async ({ application, target, workbench, testWorkspace }) => {
		if (target.appServerMode === 'required') {
			await mkdir(join(testWorkspace.directory, 'nested'), { recursive: true });
			await writeFile(join(testWorkspace.directory, 'nested', 'child.ts'), 'export const child = 1;\n');
		}
		const chatPage = await workbench.openAgentsWindow(target.kind);
		await expect(chatPage.locator('.ash-desktop-auxiliarybar')).toBeHidden();
		await expect(chatPage.getByText('Session details', { exact: true })).toHaveCount(0);
		const page = await new Workbench(chatPage).switchAgentWindowMode('code');
		const failures: string[] = [];
		page.on('pageerror', error => failures.push(error.message));
		const auxiliary = page.locator('.ash-desktop-auxiliarybar');
		const editors = page.locator('[data-part="editor"]');
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await expect(auxiliary).toBeVisible();
		await expect(editors).toBeVisible();
		await expect(page.getByRole('tab', { name: 'Files', exact: true })).toBeVisible();
		if (target.appServerMode === 'required' && target.kind === 'electron') {
			const nested = auxiliary.getByRole('treeitem', { name: 'nested', exact: true });
			await nested.click();
			await expect(auxiliary.getByRole('treeitem', { name: /child\.ts$/u })).toBeVisible();
			await new QuickAccess(page).runCommand('sessions.files.action.collapseExplorerFolders');
			const root = auxiliary.getByRole('treeitem', { name: basename(testWorkspace.directory), exact: true });
			await expect(root).toHaveAttribute('aria-expanded', 'false');
			await expect(nested).toBeHidden();
			await root.click();
			await expect(nested).toHaveAttribute('aria-expanded', 'false');
			await expect(auxiliary.getByRole('treeitem', { name: /child\.ts$/u })).toBeHidden();
			await auxiliary.getByRole('treeitem', { name: 'main.ts', exact: true }).dblclick();
			await expect(editors).toBeVisible();
			const editor = new Editor(editors);
			await editor.waitForEditorFocus();
			await editor.waitForEditorContents(text => text === 'const value = 1;\n');
			await page.keyboard.press('ControlOrMeta+A');
			await page.keyboard.insertText('const value = 42;\n');
			await page.keyboard.press('ControlOrMeta+S');
			await expect.poll(() => readFile(testWorkspace.file, 'utf8')).toBe('const value = 42;\n');
			const input = await editor.input.elementHandle();
			await new QuickAccess(page).runCommand('ash.sessions.toggleDetails');
			await expect(auxiliary).toBeHidden();
			await expect(editors).toBeVisible();
			await new QuickAccess(page).runCommand('ash.sessions.toggleDetails');
			await expect(auxiliary).toBeVisible();
			expect(await editor.input.evaluate((element, original) => element === original, input)).toBe(true);
			// The working set retains live dirty inputs when switching between Chat and Code.
			await editor.waitForEditorFocus();
			await page.keyboard.press('ControlOrMeta+A');
			await page.keyboard.insertText('const value = 43;\n');
			await editor.waitForEditorContents(text => text === 'const value = 43;\n');
			expect(await new Workbench(page).switchAgentWindowMode('chat')).toBe(chatPage);
			await expect(chatPage.locator('.ash-desktop-auxiliarybar')).toBeHidden();
			await expect(chatPage.locator('.ash-native-chat-widget')).toBeVisible();
			expect(await new Workbench(chatPage).switchAgentWindowMode('code')).toBe(page);
			await expect(editors).toBeVisible();
			await expect(auxiliary).toBeVisible();
			await editor.waitForEditorContents(text => text === 'const value = 43;\n');
			expect(await editor.input.evaluate((element, original) => element === original, input)).toBe(true);
			await editor.input.press('ControlOrMeta+S');
			await expect.poll(() => readFile(testWorkspace.file, 'utf8')).toBe('const value = 43;\n');
			await input?.dispose();
		} else {
			expect(await new Workbench(page).switchAgentWindowMode('chat')).toBe(chatPage);
			await expect(chatPage.locator('.ash-desktop-auxiliarybar')).toBeHidden();
			expect(await new Workbench(chatPage).switchAgentWindowMode('code')).toBe(page);
			await expect(editors).toBeVisible();
			await expect(auxiliary).toBeVisible();
		}
		expect(failures).toEqual([]);
	});
});

browserTest('Browser Sessions production embedder owns its container and releases both ready and opening instances', { tag: ['@browser-ui'] }, async ({ page }) => {
	browserTest.skip(process.env.ASH_PLAYWRIGHT_SERVER === 'development', 'Exercises exported production assets; development uses the generated Vite host.');
	const failures: string[] = [];
	page.on('pageerror', error => failures.push((error.stack ?? error.message).slice(0, 5000)));
	await page.goto('/browser/sessions/sessions.html');
	await expect(page.locator('[data-action-id="sessions.newSession"] button')).toBeVisible();
	const moduleUrl = await page.evaluate(() => performance.getEntriesByType('resource').find(entry =>
		/\/sessions\.web\.main\.internal-[^/]+\.js$/u.test(entry.name),
	)?.name);
	expect(moduleUrl).toBeTruthy();
	// Production extracts imported CSS into entry stylesheets; the embedder must load them too.
	const stylesheets = await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => `<link rel="stylesheet" href="${(link as HTMLLinkElement).href}">`).join(''));
	await page.route('**/browser/sessions/embedder.html', route => route.fulfill({
		contentType: 'text/html',
		body: `<!doctype html><html><head>${stylesheets}<style>body { margin: 0; } #sessions-host { position: fixed; inset: 0; }</style></head><body><main id="app">Host content</main><section id="sessions-host"></section></body></html>`,
	}));
	await page.goto('/browser/sessions/embedder.html');
	const mount = async (closeDuringStartup: boolean): Promise<void> => {
		await page.evaluate(async ({ moduleUrl, closeDuringStartup }) => {
			const { create } = await import(moduleUrl!);
			const container = document.getElementById('sessions-host')!;
			const lifetime = create(container, {
				id: 'code-sessions', label: 'Code Sessions', titlebarActionId: 'ash.code.open-sessions', workbenchRelativePath: '../workbench/workbench.html',
			});
			if (closeDuringStartup) {
				const observer = new MutationObserver(() => {
					if (!container.querySelector('.ash-sessions-window')) { return; }
					container.dataset.mounted = 'true';
					observer.disconnect();
				});
				observer.observe(container, { childList: true });
				lifetime.dispose();
			} else {
				document.addEventListener('close-sessions', () => { lifetime.dispose(); lifetime.dispose(); }, { once: true });
			}
		}, { moduleUrl, closeDuringStartup });
	};
	await mount(false);
	const container = page.locator('#sessions-host');
	await expect(container.locator('[data-action-id="sessions.newSession"] button')).toBeVisible();
	await expect(page.locator('#app')).toHaveText('Host content');
	await page.evaluate(() => document.dispatchEvent(new Event('close-sessions')));
	await expect(container).toBeEmpty();
	await mount(true);
	await expect(container).toHaveAttribute('data-mounted', 'true');
	await expect(container).toBeEmpty();
	await expect(page.locator('#app')).toHaveText('Host content');
	expect(failures).toEqual([]);
});

browserTest('Browser Sessions Code shows Files and Changes and retains the selected view across pages and reload', { tag: ['@browser-ui'] }, async ({ page }) => {
	const failures: string[] = [];
	page.on('pageerror', error => failures.push(error.message));
	await page.goto('/browser/sessions/sessions.html');
	const auxiliary = page.locator('.ash-desktop-auxiliarybar');
	const tabs = page.getByRole('tablist').filter({ has: page.getByRole('tab', { name: 'Files', exact: true }) });
	await expect(auxiliary).toBeHidden();
	await expect(page.getByText('Session details', { exact: true })).toHaveCount(0);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
	await expect(page.locator('[data-part="editor"]')).toBeVisible();
	await expect(tabs.getByRole('tab', { name: 'Files', exact: true })).toBeVisible();
	await expect(auxiliary.getByRole('status')).toHaveText('Open a folder to browse files.');
	await expect(auxiliary.locator('[data-view-id="ash.explorer"]')).toBeVisible();
	const emptyMessage = auxiliary.getByRole('status');
	expect(parseFloat(await emptyMessage.evaluate(element => getComputedStyle(element).fontSize))).toBeGreaterThan(0);
	await page.keyboard.press('ControlOrMeta+Shift+E');
	await expect(auxiliary.getByRole('tree')).toBeFocused();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Add Tab opens a tool in the current editor group/u);
	await page.keyboard.press('Escape');
	await expect(auxiliary.getByRole('tree')).toBeFocused();
	// This empty, disconnected embedder uses the host's bootstrap palette.
	// Installed extension themes are covered by the connected theme scenarios.
	for (const [scheme, colorScheme, forcedColors] of [
		['light', 'light', 'none'], ['dark', 'dark', 'none'],
		['hcDark', 'dark', 'active'], ['hcLight', 'light', 'active'],
	] as const) {
		await page.emulateMedia({ colorScheme, forcedColors });
		await page.goto('/browser/workbench/workbench.html');
		await expect(page.locator('#app')).toHaveAttribute('data-color-scheme', scheme);
		await page.goto('/browser/sessions/sessions.html');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
		await expect(page.locator('#app')).toHaveAttribute('data-color-scheme', scheme);
		const colors = await emptyMessage.evaluate(element => ({
			text: getComputedStyle(element).color,
			background: getComputedStyle(element.closest('.ash-desktop-auxiliarybar')!).backgroundColor,
		}));
		expect(colors.background).not.toBe('rgba(0, 0, 0, 0)');
		expect(colors.text).not.toBe(colors.background);
	}
	await page.locator('[data-action-id="sessions.newSession"] button').click();
	await new QuickAccess(page).runCommand('workbench.action.agentSessions.newFileTab');
	await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
	const comparison = page.locator('.ash-session-changes-editor');
	await expect(comparison).toBeVisible();
	await expect(comparison.getByRole('status')).toHaveCount(0);
	await comparison.focus();
	await page.keyboard.press('Alt+F2');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue('No changes in this session.');
	await page.keyboard.press('Escape');
	await expect(comparison).toBeFocused();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
	await expect(auxiliary).toBeHidden();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(tabs.getByRole('tab', { name: 'Changes', exact: true })).toHaveAttribute('aria-selected', 'true');
	await page.setViewportSize({ width: 1_000, height: 760 });
	await expect(auxiliary).toBeHidden();
	await page.reload();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(tabs.getByRole('tab', { name: 'Changes', exact: true })).toHaveAttribute('aria-selected', 'true');
	expect(failures).toEqual([]);
});

async function openCodeTabsForDrag(page: Page, maximize = false): Promise<void> {
	const commands = new QuickAccess(page);
	await commands.runCommand(NEW_UNTITLED_FILE_COMMAND_ID);
	await new Editor(page.locator('[data-part="editor"] .ash-editor-group:visible')).waitForEditorFocus();
	// Native window controls can push the first tab into the overflow menu.
	if (maximize) await page.locator('.ash-editor-header-layout:visible [data-action-id="sessions.toggleSessionPart"] button').press('Enter');
	await commands.runCommand(NEW_UNTITLED_FILE_COMMAND_ID);
}

for (const locale of ['en', 'zh-CN']) {
	const dropTest = test.extend({ electronUserSettings: { 'workbench.locale': locale } });
	dropTest(`Code fits split Files and Changes tabs around native window controls in ${locale}`, { tag: ['@electron-ui'] }, async ({ application, target, workbench }) => {
		if (!('windows' in application)) throw new Error('Expected an Electron window');
		const labels = locale === 'en' ? { files: 'Files', changes: 'Changes', split: 'Split right' } : { files: '文件', changes: '更改', split: '向右拆分' };
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const main = await application.browserWindow(page);
		try {
			await main.evaluate(win => win.setSize(1296, 800));
		} finally {
			await main.dispose();
		}
		const commands = new QuickAccess(page);
		await commands.runCommand('workbench.action.agentSessions.newFileTab');
		await commands.runCommand('workbench.agentSessions.action.viewChanges');
		const titlebar = page.locator('.ash-sessions-titlebar');
		const editor = page.locator('[data-part="editor"]');
		const groups = editor.locator('.ash-editor-group:visible');
		await expect(titlebar.getByRole('tab')).toHaveText([labels.files, labels.changes]);
		await expect(groups).toHaveCount(1);
		const tab = (await titlebar.getByRole('tab', { name: labels.changes, exact: true }).boundingBox())!;
		const group = (await groups.boundingBox())!;
		await page.mouse.move(tab.x + tab.width / 3, tab.y + tab.height / 2);
		await page.mouse.down();
		try {
			await page.mouse.move(group.x + group.width - 20, group.y + group.height / 2, { steps: 16 });
			await expect(editor.locator('.ash-editor-drop-label')).toHaveText(labels.split);
		} finally {
			await page.mouse.up();
		}
		await expect(groups).toHaveCount(2);
		await expect.poll(() => groups.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width))).toEqual([280, 280]);
		const captions = await titlebar.evaluate(node => parseFloat(getComputedStyle(node).paddingRight));
		const tabs = captions ? editor : titlebar;
		await expect(tabs.getByRole('tab')).toHaveText([labels.files, labels.changes]);
		await expect(editor.locator('.ash-editor-group-header:visible')).toHaveCount(2);
		const toolbar = (await groups.last().locator('.ash-editor-group-header').boundingBox())!;
		const changes = (await tabs.getByRole('tab', { name: labels.changes, exact: true }).boundingBox())!;
		expect(changes.y + changes.height).toBeLessThanOrEqual(toolbar.y);
		const window = await application.browserWindow(page);
		try {
			const width = await page.evaluate(() => innerWidth);
			await window.evaluate(win => win.webContents.setZoomFactor(1.1));
			await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(width);
			await expect(tabs.getByRole('tab')).toHaveText([labels.files, labels.changes]);
			const add = tabs.locator('.ash-editor-add-tab button');
			await expect(add).toHaveCount(2);
			for (const control of await tabs.getByRole('tab').or(add).all()) await expect(control).toBeInViewport({ ratio: 1 });
		} finally {
			await window.evaluate(win => win.webContents.setZoomFactor(1));
			await window.dispose();
		}
	});

	dropTest(`Code tab drop hints cover the hosted tab strip in ${locale}`, { tag: locale === 'en' ? ['@browser-ui', '@electron-ui'] : ['@electron-ui'] }, async ({ target, workbench }, testInfo) => {
		if (target.kind === 'browser') await workbench.page.emulateMedia({ colorScheme: 'dark' });
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		if (target.kind === 'browser') await expect(page.locator('#app')).toHaveAttribute('data-color-scheme', 'dark');
		await openCodeTabsForDrag(page, target.kind === 'electron');
		const titlebar = page.locator('[data-part="titlebar"]');
		const tabs = titlebar.getByRole('tab');
		const groups = page.locator('[data-part="editor"] .ash-editor-group:visible');
		const indicator = groups.locator('.ash-editor-drop-indicator');
		const label = indicator.locator('.ash-editor-drop-label');
		const moveHint = locale === 'en' ? 'Move here' : '移动到此处';
		await expect(tabs).toHaveCount(2);
		const dragImage = page.locator('.ash-tab-drag-image .ash-drag-image-label');
		const nativeDrag = await page.evaluateHandle(() => {
			const state = { started: false };
			document.addEventListener('dragstart', () => { state.started = true; }, { once: true, capture: true });
			return state;
		});
		const title = await tabs.first().innerText();
		const source = (await tabs.first().boundingBox())!;
		const group = (await groups.boundingBox())!;
		const centerX = group.x + group.width / 2;
		const top = (await titlebar.boundingBox())!.y;
		await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
		await page.mouse.down();
		try {
			await page.mouse.move(centerX, group.y + group.height * 0.8, { steps: 16 });
			await expect(label).toHaveText(locale === 'en' ? 'Split down' : '向下拆分');
			await expect(label).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(dragImage).toHaveText(title);
			await expect(dragImage).toBeVisible();
			expect((await nativeDrag.jsonValue()).started).toBe(false);
			const image = await dragImage.evaluate(element => ({
				height: element.getBoundingClientRect().height,
				radius: getComputedStyle(element).borderTopLeftRadius,
			}));
			expect(parseFloat(image.radius)).toBeGreaterThanOrEqual(image.height / 2);
			await expect(label).toHaveCSS('border-top-left-radius', image.radius);
			await expect(label.locator('.ash-icon')).toBeHidden();
			expect((await label.boundingBox())!.height).toBeCloseTo(image.height, 0);
			const before = (await dragImage.boundingBox())!;
			await page.mouse.move(centerX + 30, group.y + group.height * 0.8);
			expect((await dragImage.boundingBox())!.x).toBeCloseTo(before.x + 30, 0);
			await expect.poll(async () => {
				const box = (await label.boundingBox())!;
				return box.y + box.height / 2;
			}).toBeCloseTo(group.y + group.height * 0.75, 0);
			await page.screenshot({ path: testInfo.outputPath(`code-tab-split-${locale}.png`), scale: 'css' });
		} finally {
			await nativeDrag.dispose();
			await page.mouse.up();
		}

		await expect(dragImage).toHaveCount(0);
		await expect(groups).toHaveCount(2);
		await expect(tabs).toHaveCount(1);
		const lowerTab = (await groups.getByRole('tab').boundingBox())!;
		const upper = (await groups.first().boundingBox())!;
		const centerY = (top + upper.y + upper.height) / 2;
		await page.mouse.move(lowerTab.x + lowerTab.width / 2, lowerTab.y + lowerTab.height / 2);
		await page.mouse.down();
		try {
			await page.mouse.move(centerX, centerY, { steps: 16 });
			await expect(label).toHaveText(moveHint);
			const copyKey = process.platform === 'darwin' ? 'Alt' : 'Control';
			await page.keyboard.down(copyKey);
			try { await expect(label).toHaveText(locale === 'en' ? 'Copy here' : '复制到此处'); }
			finally { await page.keyboard.up(copyKey); }
			await expect(label).toHaveText(moveHint);
			await page.mouse.move(upper.x - 40, centerY, { steps: 8 });
			await expect(indicator).toHaveCount(0);
			await page.mouse.move(centerX, centerY, { steps: 8 });
			await expect(label).toHaveText(moveHint);
			await expect(indicator).toHaveCSS('opacity', '1');
			await expect.poll(async () => {
				const box = (await label.boundingBox())!;
				return [box.x + box.width / 2, box.y + box.height / 2];
			}).toEqual([expect.closeTo(centerX, 0), expect.closeTo(centerY, 0)]);
			const frame = (await indicator.boundingBox())!;
			expect(frame.y).toBeLessThan(source.y);
			expect(frame.y + frame.height).toBeGreaterThan(upper.y + upper.height - 8);
			expect(frame.width).toBeGreaterThan(upper.width - 16);
			await page.screenshot({ path: testInfo.outputPath(`code-tab-move-${locale}.png`), scale: 'css' });
		} finally {
			await page.mouse.up();
		}
		await expect(tabs).toHaveCount(2);
		await expect(indicator).toHaveCount(0);
	});
}

test('Code tab pointer capture follows a detached chat window and returns the editor', { tag: ['@browser-ui', '@electron-ui'] }, async ({ application, target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	// Expose the popup's bottom edge below the main window, with the main editor to its right.
	let origin = { x: 0, y: 0 };
	if ('windows' in application) {
		const main = await application.browserWindow(page);
		try {
			origin = await main.evaluate(win => {
				win.setBounds({ x: 0, y: 0, width: 1440, height: 620 });
				return win.getContentBounds();
			});
		} finally { await main.dispose(); }
	} else {
		await page.setViewportSize({ width: 1440, height: 620 });
	}
	await openCodeTabsForDrag(page);
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.chat.newChat');
	await page.locator('.ash-sessions-chat-slot.active:visible .stanza-editor-input').focus();
	await page.keyboard.insertText('Window drag draft');
	const [popup] = await Promise.all([
		'windows' in application ? application.waitForEvent('window') : page.context().waitForEvent('page'),
		commands.runCommand('sessions.openInNewWindow'),
	]);
	try {
		const grid = popup.locator('.ash-part-grid');
		await expect(grid).toBeVisible();
		let dx = 0;
		let dy = 0;
		if ('windows' in application) {
			const auxiliary = await application.browserWindow(popup);
			try {
				const other = await auxiliary.evaluate(win => {
					win.setBounds({ x: 30, y: 120, width: 900, height: 760 });
					return win.getContentBounds();
				});
				dx = other.x - origin.x;
				dy = other.y - origin.y;
			} finally { await auxiliary.dispose(); }
		}
		await page.bringToFront();
		const tabs = page.locator('[data-part="titlebar"]').getByRole('tab');
		await expect(tabs).toHaveText(['Untitled-1', 'Untitled-2']);
		const source = (await tabs.first().boundingBox())!;
		const area = (await grid.boundingBox())!;
		const preview = '.ash-tab-drag-image';
		const edge = grid.locator('.ash-part-grid-edge-drop[data-edge="bottom"]');
		await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
		await page.mouse.down();
		try {
			await page.mouse.move(dx + area.x + area.width / 2, dy + area.y + area.height - 8, { steps: 16 });
			await expect(edge).toBeVisible();
			await expect(popup.locator(preview)).toHaveText('Untitled-1');
			await expect(page.locator(preview)).toHaveCount(0);
			await expect(tabs).toHaveCount(2);
		} finally { await page.mouse.up(); }
		const received = popup.getByRole('tab', { name: 'Untitled-1', exact: true });
		await expect(received).toBeVisible();
		await expect(tabs).toHaveText(['Untitled-2']);
		await expect(edge).toHaveCount(0);
		await popup.bringToFront();
		const from = (await received.boundingBox())!;
		const group = page.locator('[data-part="editor"] .ash-editor-group:visible');
		const to = (await group.boundingBox())!;
		await popup.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
		await popup.mouse.down();
		try {
			await popup.mouse.move(to.x + to.width / 2 - dx, to.y + to.height / 2 - dy, { steps: 3 });
			await expect(group.locator('.ash-editor-drop-label')).toHaveText('Move here');
			await expect(page.locator(preview)).toHaveText('Untitled-1');
			await expect(popup.locator(preview)).toHaveCount(0);
		} finally { await popup.mouse.up(); }
		await expect(tabs).toHaveText(['Untitled-2', 'Untitled-1']);
		await expect(received).toHaveCount(0);
		await expect(popup.locator('.ash-chat-window-editor:visible')).toContainText('Window drag draft');
		for (const host of [page, popup]) {
			await expect(host.locator('.ash-drag-image, .ash-editor-drop-overlay, .ash-editor-drop-preview, .ash-dnd-dragging')).toHaveCount(0);
		}
	} finally { await popup.close(); }
});

test('Code tab dragged into Chat attaches the unsaved editor without moving it', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await new QuickAccess(page).runCommand(NEW_UNTITLED_FILE_COMMAND_ID);
	const editor = new Editor(page.locator('[data-part="editor"] .ash-editor-group:visible'));
	await editor.waitForEditorFocus();
	await editor.waitForTypeInEditor('Unsaved tab snapshot');
	const tab = page.locator('[data-part="titlebar"]').getByRole('tab');
	const composer = page.locator('.ash-chat-input-container:visible');
	const source = (await tab.boundingBox())!;
	const targetArea = (await composer.boundingBox())!;
	const overlay = composer.locator('.ash-chat-drop-overlay');
	await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
	await page.mouse.down();
	try {
		await page.mouse.move(targetArea.x + targetArea.width / 2, targetArea.y + targetArea.height / 2, { steps: 12 });
		await expect(overlay).toBeVisible();
		await expect(page.locator('.ash-editor-drop-preview')).toHaveCount(0);
	} finally { await page.mouse.up(); }
	await expect(overlay).toBeHidden();
	await expect(composer.locator('.ash-chat-attachment-remove')).toHaveAccessibleName('Remove Untitled-1');
	await expect(tab).toHaveText('Untitled-1');
	await editor.waitForEditorContents(contents => contents.includes('Unsaved tab snapshot'));
});

test('Code tab Escape clears feedback and suppresses the release click', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openCodeTabsForDrag(page, target.kind === 'electron');
	const tabs = page.locator('[data-part="titlebar"]').getByRole('tab');
	await expect(tabs).toHaveCount(2);
	const box = (await tabs.first().boundingBox())!;
	const group = page.locator('[data-part="editor"] .ash-editor-group:visible');
	const area = (await group.boundingBox())!;
	const source = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	const clicks = await tabs.first().evaluateHandle(element => {
		const state = { count: 0 };
		element.addEventListener('click', () => { state.count++; }, true);
		return state;
	});
	await page.mouse.move(source.x, source.y);
	await page.mouse.down();
	try {
		await page.mouse.move(source.x + 2, source.y);
		await expect(page.locator('.ash-drag-image')).toHaveCount(0);
		await page.mouse.move(area.x + 20, area.y + area.height / 2);
		await expect(group.locator('.ash-editor-drop-label')).toHaveText('Split left');
		await page.keyboard.press('Escape');
		await expect(page.locator('.ash-drag-image, .ash-editor-drop-preview, .ash-editor-drop-overlay, .ash-dnd-dragging')).toHaveCount(0);
		await page.mouse.move(source.x, source.y);
	} finally { await page.mouse.up(); }
	await expect(tabs).toHaveText(['Untitled-1', 'Untitled-2']);
	await expect(group).toHaveCount(1);
	expect((await clicks.jsonValue()).count).toBe(0);
	await tabs.first().click();
	expect((await clicks.jsonValue()).count).toBe(1);
	await clicks.dispose();
	await tabs.last().click();
	await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
});

test('Code tab hover previews a stationary target and reorders the original tab on release', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openCodeTabsForDrag(page, target.kind === 'electron');
	const tabs = page.locator('.ash-editor-tab-strip:visible').getByRole('tab');
	await expect(tabs).toHaveText(['Untitled-1', 'Untitled-2']);
	await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
	const source = (await tabs.last().boundingBox())!;
	const destination = (await tabs.first().boundingBox())!;
	await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
	await page.mouse.down();
	try {
		await page.mouse.move(destination.x + destination.width / 4, destination.y + destination.height / 2);
		await expect(page.locator('.ash-tab-drag-image')).toHaveText('Untitled-2');
		await expect(tabs.first()).toHaveAttribute('aria-selected', 'false');
		// No further pointer events arrive while the user waits for the tab to open.
		await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
		await expect(page.locator('.ash-tab-drag-image')).toHaveText('Untitled-2');
		await expect(tabs).toHaveText(['Untitled-1', 'Untitled-2']);
	} finally { await page.mouse.up(); }
	await expect(tabs).toHaveText(['Untitled-2', 'Untitled-1']);
	await expect(page.locator('.ash-drag-image, .ash-dnd-dragging')).toHaveCount(0);
});

test('Dragging onto Add Tab moves an editor to the end of the Code tab strip', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await openCodeTabsForDrag(page, target.kind === 'electron');
	const strip = page.locator('.ash-editor-tab-strip').filter({ has: page.getByRole('tab', { name: 'Untitled-1', exact: true }) });
	const tabs = strip.getByRole('tab');
	const addTab = strip.getByRole('button', { name: 'Add Tab', exact: true });
	const addTabToolbar = strip.getByRole('toolbar', { name: 'Add Tab', exact: true });
	await expect(tabs).toHaveText(['Untitled-1', 'Untitled-2']);
	await expect(addTab).toBeVisible();
	const group = page.locator('[data-part="editor"] .ash-editor-group:visible');
	const indicator = group.locator('.ash-editor-drop-indicator');
	const groupBox = (await group.boundingBox())!;
	const source = await tabs.first().boundingBox();
	const destination = await addTab.boundingBox();
	if (!source || !destination) throw new Error('Editor tab and Add Tab button must be visible to drag');
	const startX = source.x + source.width / 2;
	const startY = source.y + source.height / 2;
	const endX = destination.x + destination.width / 2;
	const endY = destination.y + destination.height / 2;
	await page.mouse.move(startX, startY);
	await page.mouse.down();
	let marker = 'none';
	try {
		await page.mouse.move(groupBox.x + groupBox.width / 2, groupBox.y + groupBox.height / 2, { steps: 12 });
		await expect(group.locator('.ash-editor-drop-overlay')).toBeVisible();
		await expect(indicator).toHaveCount(0);

		await page.mouse.move(endX, endY, { steps: 12 });
		await page.mouse.move(endX + 1, endY);
		await expect(indicator).toHaveCount(0);
		marker = await addTabToolbar.evaluate(element => getComputedStyle(element, '::before').content);
	} finally {
		await page.mouse.up();
	}
	await expect(tabs).toHaveText(['Untitled-2', 'Untitled-1']);
	expect(marker).toBe('""');
	await expect(addTabToolbar).not.toHaveClass(/ash-dnd-drop-before/u);
	await addTab.click();
	await expect(page.getByRole('menuitem', { name: 'Files', exact: true })).toBeVisible();
	await page.keyboard.press('Escape');
	await addTab.drop({ files: { name: 'dropped.txt', mimeType: 'text/plain', buffer: Buffer.from('Dropped editor contents') } });
	await expect(tabs).toHaveText(['Untitled-2', 'Untitled-1', 'dropped.txt']);
	await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
});

test('The empty Code editor area opens Files and Browser through their own actions', { tag: ['@electron-app-server'] }, async ({ target, workbench, testWorkspace }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const toggle = page.getByRole('button', { name: 'Toggle Side Panel', exact: true });
	await toggle.press('Enter');
	const empty = page.locator('.ash-empty-editor-group-add-tab:visible');
	const editorTabs = page.locator('.ash-editor-tab-strip:visible').getByRole('tab');
	const files = page.getByRole('tab', { name: 'Files', exact: true });
	await expect(editorTabs).toHaveCount(0);
	const header = page.locator('[data-part="editor"] [data-editor-tool="files"] .ash-editor-group:visible .ash-editor-group-header');
	await expect(header).toBeHidden();
	await expect(empty.getByRole('button', { name: 'New File', exact: true })).toHaveCount(0);
	await expect(empty.getByRole('button', { name: 'Search Session Files', exact: true })).toHaveCount(0);
	await expect(empty.getByRole('button', { name: 'Search', exact: true })).toBeVisible();
	await expect(empty.getByRole('button', { name: 'Changes', exact: true })).toBeVisible();
	await expect(empty.getByRole('button', { name: 'Browser', exact: true })).toHaveText('Browser');
	await expect(empty.getByRole('button', { name: 'Contacts', exact: true })).toBeEnabled();
	const terminalIcon = '[data-ash-icon-id="terminal-session"]';
	await expect(empty.getByRole('button', { name: 'Terminal', exact: true }).locator(terminalIcon)).toBeVisible();
	await page.screenshot({ path: testInfo.outputPath('empty-editor-area.png') });

	const picker = new QuickAccess(page);
	await empty.getByRole('button', { name: 'Files', exact: true }).click();
	await expect(files).toHaveAttribute('aria-selected', 'true');
	await expect(header.getByRole('button', { name: 'Toggle File Tree', exact: true })).toBeVisible();
	await expect(empty).toHaveCount(0);
	const fileActions = page.locator('.ash-empty-file-editor-actions:visible');
	const openFile = fileActions.getByRole('button', { name: 'Search Session Files', exact: true });
	await openFile.click();
	await expect(picker.input).toBeFocused();
	await picker.input.press('Escape');
	await expect(openFile).toBeFocused();

	const addTab = page.locator('.ash-editor-tab-strip:visible').getByRole('button', { name: 'Add Tab', exact: true });
	await addTab.click();
	await expect(page.getByRole('menuitem', { name: 'New File', exact: true })).toHaveCount(0);
	await expect(page.getByRole('menuitem', { name: 'Search Session Files', exact: true })).toHaveCount(0);
	await page.keyboard.press('Escape');
	await openFile.click();
	await expect(picker.input).toBeFocused();
	await picker.input.fill(basename(testWorkspace.file));
	const file = picker.element.locator('.ash-quick-pick-row-label', { hasText: /^main\.ts$/u });
	await expect(file).toBeVisible();
	await picker.input.press('Enter');
	await expect(page.getByRole('tab', { name: 'main.ts', exact: true })).toHaveAttribute('aria-selected', 'true');

	await files.click();
	await fileActions.getByRole('button', { name: 'New File', exact: true }).click();
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toHaveAttribute('aria-selected', 'true');
	await files.click();
	await fileActions.getByRole('button', { name: 'New File', exact: true }).click();
	await expect(page.getByRole('tab', { name: 'Untitled-2', exact: true })).toHaveAttribute('aria-selected', 'true');

	const primary = process.platform === 'darwin' ? 'Meta' : 'Control';
	await picker.open('>Search Session Files');
	await picker.select('Search Session Files');
	await expect(picker.input).toBeFocused();
	await expect(picker.input).toHaveAccessibleName('Search files');
	await picker.input.press('Escape');
	await expect(page.getByRole('tab', { name: 'Untitled-2', exact: true })).toHaveAttribute('aria-selected', 'true');
	await files.click();
	await page.getByRole('textbox', { name: 'Search files', exact: true }).press(`${primary}+p`);
	await expect(picker.input).toHaveAccessibleName('Search files');
	await picker.input.press('Escape');
	await page.keyboard.press(`${primary}+n`);
	await expect(page.getByRole('tab', { name: 'Untitled-3', exact: true })).toHaveAttribute('aria-selected', 'true');
	await picker.open('>New File');
	await picker.select('New File');
	await expect(page.getByRole('tab', { name: 'Untitled-4', exact: true })).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press(`${primary}+o`);
	await expect(picker.input).toBeFocused();
	await expect(picker.input).toHaveAccessibleName('Select a folder to start a new session in');
	await picker.input.press('Escape');
	await expect(page.getByRole('tab', { name: 'Untitled-4', exact: true })).toHaveAttribute('aria-selected', 'true');

	await addTab.click();
	await expect(page.getByRole('menuitem', { name: 'Terminal', exact: true }).locator(terminalIcon)).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'iOS Simulator', exact: true })).toBeDisabled();
	await expect(page.getByRole('menuitem', { name: 'Contacts', exact: true })).toBeEnabled();
	await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
	await expect(page.getByRole('tab', { name: 'Browser', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('tabpanel', { name: 'Browser', exact: true }).getByRole('heading', { name: 'Browser', exact: true })).toBeVisible();
	await expect(files).toBeVisible();
	await expect(empty).toHaveCount(0);

	await picker.runCommand('workbench.action.openKeyboardShortcuts');
	const shortcutEditor = page.locator('.ash-keybindings-editor:visible');
	const shortcutSearch = shortcutEditor.getByRole('searchbox');
	const commandLabels = shortcutEditor.locator('.ash-keybindings-command-label');
	await shortcutSearch.fill(`@command:${OPEN_SESSION_FILE_COMMAND_ID}`);
	await expect(commandLabels).toHaveText(['Search Session Files']);
	await shortcutSearch.fill(`@command:${NEW_UNTITLED_FILE_COMMAND_ID}`);
	await expect(commandLabels).toHaveText(['New File']);
});

test('Files, Changes and a document share one editor group', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const editor = page.locator('[data-part="editor"]');
	const commands = new QuickAccess(page);
	await commands.runCommand('workbench.action.agentSessions.newFileTab');
	await commands.runCommand('workbench.action.files.newUntitledFile');
	const document = editor.getByRole('tabpanel', { name: 'Untitled-1', exact: true });
	await expect(document).toBeVisible();
	await commands.runCommand('workbench.agentSessions.action.viewChanges');
	const review = editor.locator('.ash-session-changes-editor');
	await expect(review).toBeVisible();
	await expect(document).toBeHidden();
	await expect(editor.locator('.ash-editor-group:visible')).toHaveCount(1);
	const tabList = page.getByRole('tablist').filter({ has: page.getByRole('tab', { name: /^Changes\b/u }) });
	await expect(tabList.getByRole('tab', { name: 'Files', exact: true })).toBeVisible();
	await tabList.getByRole('tab', { name: 'Untitled-1', exact: true }).click();
	await expect(document).toBeVisible();
	await expect(review).toBeHidden();
	await tabList.getByRole('tab', { name: /^Changes\b/u }).click();
	await expect(review).toBeVisible();
	await testInfo.attach('shared-editor-tabs', { body: await page.screenshot(), contentType: 'image/png' });
});

test('Changes editor places dropdown checks after the labels and exposes review help in Chinese', async ({ target, workbench, restartWorkbench }) => {
	await workbench.quickaccess.runCommand('workbench.action.configureLocale');
	const language = workbench.page.getByRole('dialog', { name: 'Select Display Language' }).getByRole('combobox');
	await language.fill('简体中文');
	await language.press('Enter');
	({ workbench } = await restartWorkbench());
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	await new QuickAccess(page).runCommand('workbench.agentSessions.action.viewChanges');
	const editor = page.locator('[data-editor-tool="files"]');
	const changesPane = editor.locator('.ash-session-changes-editor');
	await expect(changesPane).toBeVisible();
	await expect(changesPane.getByRole('status')).toHaveCount(0);
	await expect(editor.getByRole('button', { name: /预览提交/u })).toHaveCount(0);
	const scope = editor.locator('[data-action-id="submenu.SessionsChangesScope"]').getByRole('button', { name: '更改', exact: true });
	await scope.press('Enter');
	const scopes = page.getByRole('menu').filter({ has: page.getByRole('menuitemcheckbox', { name: '全部更改', exact: true }) });
	const selectedScope = scopes.getByRole('menuitemcheckbox', { name: '全部更改', checked: true });
	const otherScope = scopes.getByRole('menuitemcheckbox', { name: '选择回合更改', checked: false });
	const assertTrailingCheck = async (row: typeof selectedScope) => {
		const check = row.locator('[data-ash-icon-id="check-large"]');
		await expect(check).toBeVisible();
		await expect(row.locator('.ash-menu-leading-slot')).toBeHidden();
		const [labelBounds, checkBounds] = await Promise.all([row.locator('.ash-button-label').boundingBox(), check.boundingBox()]);
		expect(labelBounds!.x + labelBounds!.width).toBeLessThanOrEqual(checkBounds!.x);
	};
	await assertTrailingCheck(selectedScope);
	await expect(otherScope.locator('[data-ash-icon-id="check-large"]')).toBeHidden();
	await page.keyboard.press('Escape');
	await expect(scope).toBeFocused();
	const moreActions = editor.locator('.ash-editor-title-actions').getByRole('button', { name: '更多操作', exact: true });
	const diffView = page.getByRole('menuitem', { name: '差异视图', exact: true });
	const inline = page.getByRole('menuitemcheckbox', { name: '行内', exact: true });
	await moreActions.click();
	await diffView.press('ArrowRight');
	await inline.click();
	await moreActions.click();
	await diffView.press('ArrowRight');
	await expect(inline).toHaveAttribute('aria-checked', 'true');
	await assertTrailingCheck(inline);
	await page.keyboard.press('Escape');
	await page.keyboard.press('Escape');
	await changesPane.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/如果“全部更改”或回合更改中有可提交的文件，可以使用“预览提交”/u);
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/更改编辑器[\s\S]*按空格预览并保留列表焦点[\s\S]*“更改”和“文件”是同一编辑器组中的两个标签页[\s\S]*打开“差异视图”/u);
	await page.keyboard.press('Escape');
	await expect(changesPane).toBeFocused();
});

test.describe('Code terminal tabs', () => {
	test.use({ electronUserSettings: { 'terminal.integrated.defaultLocation': 'view' } });

	test('Add Tab, Focus Terminal and New Terminal use the editor even when the IDE prefers the panel', { tag: ['@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const commands = new QuickAccess(page);
		await commands.runCommand('workbench.action.files.newUntitledFile');
		const session = page.locator('[data-part="sessions"]');
		const bounds = await session.boundingBox();
		await page.locator('.ash-editor-tab-strip:visible').getByRole('button', { name: 'Add Tab', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Terminal', exact: true }).click();
		const terminal = page.locator('[data-part="editor"] .ash-terminal-editor:visible');
		const input = terminal.locator('.xterm-helper-textarea');
		await expect(input).toBeFocused();
		const titlebar = page.locator('[data-part="titlebar"]');
		const more = titlebar.locator('.ash-editor-title-actions').getByRole('button', { name: 'More Actions', exact: true });
		await expect(more).toBeVisible();
		await expect.poll(async () => {
			const bar = (await titlebar.boundingBox())!;
			return (await terminal.boundingBox())!.y - bar.y - bar.height;
		}).toBe(0);
		await page.screenshot({ path: testInfo.outputPath('terminal-titlebar.png'), scale: 'css' });
		await input.pressSequentially('echo ASH_PENDING');
		await expect(terminal.locator('.xterm-rows')).toContainText('ASH_PENDING');
		await page.screenshot({ path: testInfo.outputPath('code-editor-terminal.png'), scale: 'css' });
		await more.click();
		await expect(page.getByRole('menuitem', { name: 'Clear', exact: true })).toBeEnabled();
		await page.keyboard.press('Escape');
		const tabs = titlebar.getByRole('tab');
		await tabs.first().click();
		await expect(more).toHaveCount(0);
		await tabs.last().click();
		await expect(more).toBeVisible();
		await commands.runCommand('ash.sessions.togglePanel');
		await expect(terminal).toHaveCount(0);
		await commands.runCommand('ash.sessions.togglePanel');
		await expect(terminal.locator('.xterm-rows')).toContainText('ASH_PENDING');
		await commands.runCommand('workbench.action.terminal.focus');
		await expect(input).toBeFocused();
		await commands.runCommand('workbench.action.terminal.new');
		await expect(input).toBeFocused();
		await expect(terminal.locator('.xterm-rows')).not.toContainText('ASH_PENDING');
		await expect(page.locator('[data-part="panel"]')).toHaveCount(0);
		await expect(page.locator('.ash-sessions-titlebar-side-pane [data-ash-icon-id^="layout-panel"]')).toHaveCount(0);
		expect((await session.boundingBox())!.height).toBe(bounds!.height);
	});
});
