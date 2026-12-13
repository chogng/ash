import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../../automation/test.js';
import { Menus } from '../../../automation/menus.js';
import { Editor } from '../../../automation/editor.js';
import { QuickAccess } from '../../../automation/quickaccess.js';
import { Workbench } from '../../../automation/workbench.js';
import { readStorageEntries, seedStorageOnNextLoad } from '../../../automation/storage.js';
import { URI } from '../../../../src/ash/base/common/uri.js';
import { FileKind } from '../../../../src/ash/platform/files/common/files.js';
import { getSingleFolderWorkspaceIdentifier } from '../../../../src/ash/platform/workspaces/node/workspaces.js';
import { StorageScope, StorageTarget } from '../../../../src/ash/platform/storage/common/storage.js';

test('Chat and Code scope the command palette and user shortcuts to the active mode', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, workbench }) => {
	if (!('windows' in application)) throw new Error('Expected Electron');
	const profile = await application.evaluate(() => process.env.ASH_HOME!);
	await writeFile(join(profile, 'keybindings.json'), JSON.stringify([
		{ key: 'ctrl+alt+shift+f8', command: 'sessions.open.bots' },
		{ key: 'ctrl+alt+shift+f9', command: 'sessions.artifacts.open.design' },
		{ key: 'ctrl+alt+shift+f10', command: 'workbench.action.chat.openAgentPicker' },
	]));
	const page = await workbench.openAgentsWindow(target.kind);
	const mode = page.locator('.ash-window-mode-control');
	const code = mode.getByRole('button', { name: 'Code', exact: true });
	const chat = mode.getByRole('button', { name: 'Chat / Agents', exact: true });
	const checkCommand = async (id: string, count: number) => {
		const commands = new QuickAccess(page);
		await commands.open(`>${id}`);
		await expect(commands.items.filter({ has: page.locator('.ash-quick-pick-row-description').getByText(id, { exact: true }) })).toHaveCount(count);
		await commands.close();
	};
	const codeCommands = [
		'sessions.open.bots',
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
	await expect(page.locator('.ash-bots-page')).toBeVisible();
	await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true }).click();
	expect(await workbench.openAgentsWindow(target.kind, 'chat')).toBe(page);
	await expect(chat).toHaveAttribute('aria-pressed', 'true');
	await page.keyboard.press('Control+Alt+Shift+F9');
	await expect(page.locator('.ash-sessions-design-view')).toBeVisible();
});

const sidebarActivityBarTest = test.extend({ electronUserSettings: { 'sessions.activityBar.location': 'default' } });

sidebarActivityBarTest('Activity Bar keeps pointer focus on navigation and transfers keyboard focus to the page', { tag: ['@browser-ui', '@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'chat');
	const navigation = page.locator('.ash-sessions-activity-content');
	const more = navigation.getByRole('button', { name: 'More', exact: true });
	const openFromMore = async (name: string) => {
		await more.click();
		await page.getByRole('menuitemradio', { name, exact: true }).click();
	};
	const openPage = async (name: string, selector: string) => {
		const button = navigation.getByRole('button', { name, exact: true });
		await button.click();
		await expect(page.locator(selector)).toBeVisible();
		await expect(button).toHaveAttribute('aria-current', 'page');
		await expect(button).toBeFocused();
	};
	await openPage('Projects', '.ash-projects');
	await openPage('Artifacts', '.ash-artifacts-home');
	await navigation.getByRole('button', { name: 'Artifacts', exact: true }).press('Enter');
	await expect(page.locator('.ash-artifacts')).toBeFocused();
	await openFromMore('Collab');
	await expect(page.locator('[data-part="sidebar"] .ash-sidebar-title-label')).toHaveText('Collab');
	await expect(more).toBeFocused();
	if (target.appServerMode !== 'disabled') {
		await openPage('Scheduled', '[data-custom-view-id="sessions.customView.scheduled"]');
	}
	await openPage('Customize', '.ash-customize');
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await openPage('Bots', '.ash-bots-page');
	if (target.appServerMode !== 'disabled') {
		await openFromMore('Routines');
		await expect(page.locator('[data-custom-view-id="sessions.customView.automations"]')).toBeVisible();
		await expect(more).toBeFocused();
	}
	await openFromMore('Symphony');
	await expect(page.locator('.ash-symphony-monitor')).toBeVisible();
	await expect(more).toBeFocused();
});

test('Symphony, Customize and Bots stay out of editor tabs when switching pages', { tag: ['@browser-ui', '@electron-ui'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const quick = new QuickAccess(page);
	const tabs = page.locator('.ash-editor-tab-strip');
	const monitor = page.locator('[data-part="editor"]').getByRole('region', { name: 'Symphony', exact: true });
	const expectNoProductTabs = async (): Promise<void> => {
		await expect(tabs.getByRole('tab', { name: /^(Symphony|Customize|Bots)$/u, includeHidden: true })).toHaveCount(0);
	};

	await quick.runCommand('sessions.open.customize');
	await expect(page.locator('.ash-customize')).toBeVisible();
	await quick.runCommand('sessions.open.bots');
	await expect(page.locator('.ash-bots-page')).toBeVisible();
	await quick.runCommand('sessions.open.symphony');
	await expect(monitor).toBeVisible();
	await expectNoProductTabs();

	await quick.runCommand('sessions.open.trace');
	const traceTab = tabs.getByRole('tab', { name: 'Agent Debug Logs', exact: true });
	await expect(traceTab).toBeVisible();
	await expectNoProductTabs();

	await page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true }).click();
	await expect(monitor).toBeVisible();
	await expect(traceTab).toBeHidden();
});

sidebarActivityBarTest('Bots replaces the Code sessions view below the Activity Bar', { tag: ['@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind, 'code');
	const modeControl = page.locator('.ash-window-mode-control');
	const code = modeControl.getByRole('button', { name: 'Code', exact: true });
	const navigation = page.locator('.ash-sessions-activity-content');
	const sidebarPart = page.locator('[data-part="sidebar"]');
	const sessionsView = sidebarPart.locator('.ash-sessions-navigation-view:visible');
	const botsButton = navigation.getByRole('button', { name: 'Bots', exact: true });
	await expect(sessionsView).toBeVisible();
	await botsButton.click();
	const sidebar = sidebarPart.getByRole('region', { name: 'Bots', exact: true });
	const back = page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Back', exact: true });
	const tree = sidebar.getByRole('tree');
	const bot = tree.getByRole('treeitem', { name: 'Reviewer', exact: true });
	await expect(back).toBeEnabled();
	await expect(sidebarPart.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
	await expect(sidebarPart.locator('.ash-sidebar-title-label')).toHaveText('Bots');
	await expect(sidebar.getByRole('heading', { name: 'Bots', exact: true })).toHaveCount(0);
	const reviewer = page.getByRole('region', { name: 'Reviewer', exact: true });
	await expect(reviewer.getByRole('textbox')).toBeVisible();
	await bot.click({ button: 'right' });
	await page.getByRole('menuitem', { name: 'Change avatar', exact: true }).click();
	await page.getByRole('dialog', { name: 'Change avatar' }).getByRole('button', { name: 'Panda' }).click();
	await expect(reviewer.locator('.ash-bots-welcome .ash-bot-avatar')).toHaveAttribute('data-portrait', '🐼');
	await expect(bot.locator('.ash-bot-avatar')).toHaveAttribute('data-portrait', '🐼');
	await reviewer.getByRole('button', { name: 'Add context', exact: true }).press('Enter');
	const addContext = page.getByRole('menu', { name: 'Add content or context' });
	await expect(addContext.getByRole('menuitem', { name: 'Review current changes' })).toBeVisible();
	await addContext.getByRole('menuitem', { name: 'Check test coverage' }).press('Enter');
	const composer = new Editor(reviewer.locator('.ash-chat-input-part'));
	await expect(composer.input).toBeFocused();
	await composer.waitForEditorContents(text => text === 'Which tests are missing for these changes?');

	await expect(sessionsView).toHaveCount(0);
	await expect(botsButton).toHaveAttribute('aria-current', 'page');
	await expect(navigation.getByRole('button', { name: 'Search', exact: true })).toHaveCount(0);
	const navigationBounds = (await navigation.boundingBox())!;
	expect((await tree.boundingBox())!.y).toBeGreaterThanOrEqual(navigationBounds.y + navigationBounds.height);
	await expect(page.getByRole('toolbar', { name: 'Chat and Code', exact: true })).toBeVisible();
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	const titlebar = page.locator('[data-part="titlebar"]');
	await expect(titlebar.getByRole('button', { name: 'Global Search', exact: true })).toBeVisible();
	await titlebar.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
	await expect(sidebar).toBeHidden();
	await expect(modeControl).toBeHidden();
	await titlebar.getByRole('button', { name: 'Show sidebar', exact: true }).click();
	await expect(back).toBeVisible();
	await expect(modeControl).toBeVisible();
	await expect(bot).toBeVisible();
	await expect(bot).not.toHaveAttribute('aria-expanded');
	await expect(sidebar.getByText('No review threads yet.', { exact: true })).toHaveCount(0);
	await expect(sidebar.getByRole('searchbox', { includeHidden: true })).toHaveCount(0);
	await tree.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Select a role to open its session/);
	await page.keyboard.press('Escape');
	await expect(tree).toBeFocused();
	await back.click();
	await expect(sidebar).toBeHidden();
	await expect(sessionsView).toBeVisible();
	await expect(botsButton).toBeVisible();
	await expect(code).toBeVisible();
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	await navigation.getByRole('button', { name: 'Bots', exact: true }).click();
	await code.press('Enter');
	await expect(page.locator('.ash-bots-page')).toBeHidden();
	await expect(code).toHaveAttribute('aria-pressed', 'true');
	await navigation.getByRole('button', { name: 'Bots', exact: true }).click();
	const chat = await new Workbench(page).switchAgentWindowMode('chat');
	await expect(chat.locator('.ash-bots-page')).toBeHidden();
	await expect(chat.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(chat.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Bots', exact: true })).toHaveCount(0);
});

test.describe('Bots with Side navigation', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN', 'sessions.activityBar.location': 'default' } });

	test('opening Bots preserves Side navigation and its Code actions', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind, 'code');
		const sidebar = page.locator('[data-part="sidebar"]');
		const rail = sidebar.locator(':scope > .ash-sessions-activity-host.side');
		const navigation = rail.locator('.ash-sessions-activity-content');
		const actions = () => navigation.getByRole('button').evaluateAll(buttons => buttons.map(button => button.closest<HTMLElement>('[data-action-id]')?.dataset.actionId));
		const bots = navigation.getByRole('button', { name: '机器人', exact: true });
		const newConversation = navigation.locator('[data-action-id="sessions.newSession"]').getByRole('button');
		const botsPage = page.locator('.ash-bots-page');
		await expect(bots).toBeVisible();
		await expect(bots).toHaveClass(/\bicon-only\b/u);
		const railBounds = (await rail.boundingBox())!;
		const listBounds = (await sidebar.locator('.ash-sessions-list:visible').boundingBox())!;
		expect(railBounds.x + railBounds.width).toBeLessThanOrEqual(listBounds.x);
		const order = await actions();
		await bots.press('Enter');
		await expect(botsPage).toBeVisible();
		await expect(page.getByRole('toolbar', { name: '聊天与代码', exact: true })
			.getByRole('button', { name: '代码', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(bots).toHaveAttribute('aria-current', 'page');
		await expect.poll(actions).toEqual(order);
		await expect(rail.getByRole('button', { name: '账户', exact: true })).toBeVisible();
		await testInfo.attach('bots-activity-bar-side', { body: await sidebar.screenshot(), contentType: 'image/png' });
		await newConversation.press('Enter');
		await expect(botsPage).toBeHidden();
	});
});

test.describe('Window Edge Activity Bar', () => {
	test.use({ electronUserSettings: { 'workbench.locale': 'zh-CN', 'sessions.activityBar.location': 'default' } });

	test('keeps Agent Window navigation, Inbox and Accounts outside the collapsed sidebar', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
		const page = await workbench.openAgentsWindow(target.kind);
		const sidebar = page.locator('[data-part="sidebar"]');
		const edge = page.locator('[data-part="window-edge-activitybar"]');
		const projects = edge.locator('[data-action-id="sessions.open.projects"]').getByRole('button');
		const defaultProjects = sidebar.locator('[data-action-id="sessions.open.projects"]').getByRole('button');
		const hideSidebar = page.getByRole('button', { name: '隐藏侧边栏', exact: true });
		await expect(edge).toBeHidden();
		if (!('windows' in application)) throw new Error('Expected Electron');
		const owner = await application.browserWindow(page);
		const bounds = await owner.evaluate(window => window.getBounds());
		const screenLeft = await application.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).workArea.x, bounds);
		await owner.evaluate((window, x) => window.setBounds({ ...window.getBounds(), x }), screenLeft);
		await new Menus(page).select(application, () => sidebar.getByRole('button', { name: '账户', exact: true }).click(), ['侧边导航坞', '浮动']);
		await expect(projects).toBeVisible();
		await expect(defaultProjects).toHaveCount(0);
		await expect.poll(() => edge.evaluate(element => {
			const rail = element.getBoundingClientRect();
			const sidebar = document.querySelector('[data-part="sidebar"]')!.getBoundingClientRect();
			const titlebar = document.querySelector('[data-part="titlebar"]')!.getBoundingClientRect();
			return { positiveWidth: rail.width > 0, besideSidebar: Math.abs(rail.right - sidebar.left) < 1, belowTitlebar: Math.abs(rail.top - titlebar.bottom) < 1 };
		})).toEqual({ positiveWidth: true, besideSidebar: true, belowTitlebar: true });
		await projects.press('Enter');
		await expect(page.locator('.ash-projects')).toBeVisible();
		await hideSidebar.click();
		await expect(sidebar).toBeHidden();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(page.locator('.ash-projects')).toBeVisible();
		await edge.locator('[data-action-id="sessions.newSession"]').getByRole('button').press('Enter');
		await expect(page.locator('.ash-projects')).toBeHidden();
		await projects.press('Enter');
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(sidebar).toBeHidden();
		await projects.press('Alt+F1');
		const help = page.getByRole('dialog', { name: '无障碍帮助', exact: true });
		await expect(help.getByRole('textbox')).toHaveValue(/浮动时，收件箱和账户位于导航下方/u);
		await expect(help.getByRole('textbox')).toHaveValue(/收起侧栏后仍可使用浮动导航/u);
		await help.press('Escape');
		await expect(projects).toBeFocused();
		const inbox = edge.getByRole('button', { name: '收件箱', exact: true });
		const accounts = edge.getByRole('button', { name: '账户', exact: true });
		await inbox.press('Enter');
		await expect(inbox).toHaveAttribute('aria-expanded', 'true');
		await expect(sidebar).toBeHidden();
		await page.keyboard.press('Escape');
		await expect(inbox).toBeFocused();
		await accounts.press('Enter');
		await expect(accounts).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
		await testInfo.attach('window-edge-with-sidebar-collapsed', { body: await page.screenshot(), contentType: 'image/png' });
		const restored = await workbench.reopenAgentsWindow(application, page);
		const restoredSidebar = restored.locator('[data-part="sidebar"]');
		const restoredEdge = restored.locator('[data-part="window-edge-activitybar"]');
		const restoredProjects = restoredEdge.locator('[data-action-id="sessions.open.projects"]').getByRole('button');
		await expect(restoredSidebar).toBeHidden();
		await expect(restoredProjects).toBeVisible();
		await new Menus(restored).select(application, () => restoredProjects.press('Shift+F10'), ['侧边导航坞', '侧边']);
		await expect(restoredEdge).toBeHidden();
		await expect(restoredSidebar).toBeHidden();
		await restored.getByRole('button', { name: '显示侧边栏', exact: true }).click();
		await expect(restoredSidebar.locator('[data-action-id="sessions.open.projects"]').getByRole('button')).toBeVisible();
	});
});

test.describe('Outside Window Activity Bar', () => {
	test.use({
		electronWindowMode: 'active',
		electronUserSettings: { 'workbench.locale': 'zh-CN', 'workbench.colorTheme': 'ash-light' },
		electronArgs: process.platform === 'linux' ? ['--ozone-platform=x11'] : [],
	});

	test('Outside Window Activity Bar fits its items and stays centered without taking focus', { tag: ['@electron-ui', '@electron-app-server'] }, async ({ application, target, workbench }, testInfo) => {
		if (!('windows' in application)) throw new Error('Expected Electron');
		const page = await workbench.openAgentsWindow(target.kind);
		const owner = await application.browserWindow(page);
		const ownerId = await owner.evaluate(window => window.id);
		const workArea = await application.evaluate(({ BrowserWindow, screen }, id) => screen.getDisplayMatching(BrowserWindow.fromId(id)!.getBounds()).workArea, ownerId);
		const outsideX = workArea.x + 160;
		const focusOwner = async (): Promise<void> => {
			await application.evaluate(({ app, BrowserWindow }, id) => {
				if (process.platform === 'darwin') app.focus({ steal: true });
				BrowserWindow.fromId(id)!.focus();
			}, ownerId);
			await expect.poll(() => owner.evaluate(window => window.isFocused())).toBe(true);
		};
		await owner.evaluate((window, x) => window.setBounds({ ...window.getBounds(), x }), outsideX);
		await focusOwner();

		let discoveredRail: Page | undefined;
		await expect.poll(async () => {
			for (const candidate of application.windows()) {
				if (candidate.url() !== 'about:blank') continue;
				if (await candidate.evaluate(() => window.name.startsWith('ash-sessions-activity-bar-')).catch(() => false)) {
					discoveredRail = candidate;
					return true;
				}
			}
			return false;
		}).toBe(true);
		const rail = discoveredRail;
		if (!rail) throw new Error('Activity Bar window not found');
		const nativeRail = await application.browserWindow(rail);
		const surface = rail.locator('.ash-sessions-external-activity-bar .ash-sessions-window');
		const inside = page.locator('[data-part="window-edge-activitybar"]');
		const projects = rail.locator('[data-action-id="sessions.open.projects"]').getByRole('button');
		await expect(projects).toBeVisible();
		await expect(inside).toBeHidden();
		if (process.platform === 'darwin') {
			await expect(surface).toHaveCSS('box-shadow', 'none');
			await expect.poll(() => surface.evaluate(element => {
				const { x, y, right, bottom } = element.getBoundingClientRect();
				return Math.max(Math.abs(x), Math.abs(y), Math.abs(innerWidth - right), Math.abs(innerHeight - bottom));
			})).toBeLessThanOrEqual(1);
		} else {
			await expect(surface).not.toHaveCSS('box-shadow', 'none');
			expect((await surface.boundingBox())!.x).toBeGreaterThan(0);
		}
		const railBounds = await nativeRail.evaluate(window => ({ bounds: window.getBounds(), owner: window.getParentWindow()?.id, focusable: window.isFocusable() }));
		expect(railBounds.owner).toBe(ownerId);
		expect(railBounds.focusable).toBe(false);
		const ownerBounds = await owner.evaluate(window => window.getBounds());
		const expectCenteredFit = async () => {
			await expect.poll(async () => {
				const main = await owner.evaluate(window => window.getBounds());
				const child = await nativeRail.evaluate(window => ({ bounds: window.getBounds(), zoom: window.webContents.getZoomFactor() }));
				const frame = await surface.evaluate(element => {
					const { x, y, width, height } = element.getBoundingClientRect();
					const border = height - element.clientHeight;
					return { x, y, width, height, contentHeight: (element.firstElementChild?.getBoundingClientRect().height ?? 0) + border };
				});
				const right = child.bounds.x + (frame.x + frame.width) * child.zoom;
				const center = child.bounds.y + (frame.y + frame.height / 2) * child.zoom;
				return Math.max(Math.abs(main.x - right - 8), Math.abs(main.y + main.height / 2 - center), Math.abs(frame.height - frame.contentHeight));
			}).toBeLessThanOrEqual(1);
		};
		await expectCenteredFit();

		const railFocus = await nativeRail.evaluateHandle(window => {
			const observed = { focused: window.isFocused() };
			window.once('focus', () => { observed.focused = true; });
			return observed;
		});
		await test.step('The floating dock leaves native focus on the owner', async () => {
			const focus = await application.evaluateHandle(({ app, BrowserWindow }, id) => {
				const owner = BrowserWindow.fromId(id)!;
				let ownerBlurred = false;
				let appDeactivated = false;
				const onBlur = () => { ownerBlurred = true; };
				const onDeactivate = () => { appDeactivated = true; };
				owner.on('blur', onBlur);
				app.on('did-resign-active', onDeactivate);
				return {
					begin: () => { ownerBlurred = appDeactivated = false; return owner.isFocused(); },
					read: () => ({ ownerFocused: owner.isFocused(), ownerBlurred, appDeactivated }),
					dispose: () => { owner.off('blur', onBlur); app.off('did-resign-active', onDeactivate); },
				};
			}, ownerId);
			try {
				for (let attempt = 0; attempt < 2; attempt++) {
					await focusOwner();
					if (!await focus.evaluate(observed => observed.begin())) continue;
					await nativeRail.evaluate(window => window.focus());
					const afterFocusRequest = await focus.evaluate(observed => observed.read());
					if (afterFocusRequest.appDeactivated) continue;
					expect(afterFocusRequest).toMatchObject({ ownerFocused: true, ownerBlurred: false });
					await projects.click();
					await expect(page.locator('.ash-projects')).toBeVisible();
					const afterClick = await focus.evaluate(observed => observed.read());
					// A foreground application switch invalidates this sample. Repeat the idempotent click with Ash active.
					if (afterClick.appDeactivated) continue;
					expect(afterClick).toMatchObject({ ownerFocused: true, ownerBlurred: false });
					return;
				}
				throw new Error('The Agents Window could not stay foregrounded during the dock focus check');
			} finally {
				await focus.evaluate(observed => observed.dispose());
				await focus.dispose();
			}
		});
		await page.getByRole('button', { name: '隐藏侧边栏', exact: true }).click();
		await expect(page.locator('[data-part="sidebar"]')).toBeHidden();
		await expect(projects).toHaveAttribute('aria-current', 'page');

		const accounts = rail.getByRole('button', { name: '账户', exact: true });
		const inbox = rail.getByRole('button', { name: '收件箱', exact: true });
		const lastNavigationButton = rail.locator('.ash-sessions-navigation').getByRole('button').last();
		const footer = surface.locator('.ash-sessions-sidebar-footer');
		await expect(inbox).toBeVisible();
		await expect(accounts).toBeVisible();
		const navigationBox = (await lastNavigationButton.boundingBox())!;
		const inboxBox = (await inbox.boundingBox())!;
		const accountsBox = (await accounts.boundingBox())!;
		const gap = inboxBox.y - (navigationBox.y + navigationBox.height);
		expect(gap).toBeGreaterThan(0);
		expect(gap).toBeLessThanOrEqual(20);
		expect(accountsBox.y - (inboxBox.y + inboxBox.height)).toBe(8);
		const divider = await footer.evaluate(element => {
			const divider = getComputedStyle(element, '::before');
			return { display: divider.display, height: divider.height, width: parseFloat(divider.width), color: divider.backgroundColor };
		});
		expect(divider).toMatchObject({ display: 'block', height: '1px' });
		expect(divider.width).toBeGreaterThan(0);
		expect(divider.width).toBeLessThan(inboxBox.width);
		expect(divider.color).not.toBe('rgba(0, 0, 0, 0)');
		const menus = new Menus(page);
		const initialHeight = (await surface.boundingBox())!.height;
		const navigation = rail.locator('.ash-sessions-navigation');
		const more = navigation.getByRole('button', { name: '更多', exact: true });
		const unpinnedMore = navigation.locator('[role="separator"] + [data-action-id="sessions.activity.more"]').getByRole('button');
		await expect(unpinnedMore).toBeVisible();
		const pinSelector = '[data-action-id="sessions.open.collaboration"]';
		const pinLayout = await surface.evaluateHandle((element, selector) => {
			// Sample the first DOM change, before the toolbar's ResizeObserver requests new native bounds.
			const result: { overflowY?: string; tallerThanViewport?: boolean; } = {};
			const observer = new MutationObserver(() => {
				if (!element.querySelector(selector)) return;
				result.overflowY = getComputedStyle(element).overflowY;
				result.tallerThanViewport = element.scrollHeight > element.clientHeight;
				observer.disconnect();
			});
			observer.observe(element, { childList: true, subtree: true });
			return result;
		}, pinSelector);
		await more.click();
		await page.getByRole('menuitemradio', { name: 'Collab', exact: true }).press('ArrowRight');
		await page.getByRole('menuitem', { name: '将 Collab 固定到侧栏', exact: true }).press('Enter');
		await page.keyboard.press('Escape');
		const pinned = navigation.locator(pinSelector).getByRole('button');
		await expect(pinned).toBeVisible();
		expect(await pinLayout.jsonValue()).toEqual({ overflowY: 'hidden', tallerThanViewport: true });
		await pinLayout.dispose();
		await expect(navigation.locator('[role="separator"] + [data-action-id="sessions.open.collaboration"] + [data-action-id="sessions.activity.more"]')).toBeVisible();
		const pinnedBox = (await pinned.boundingBox())!;
		expect((await more.boundingBox())!.y - (pinnedBox.y + pinnedBox.height)).toBe(8);
		await expect.poll(async () => (await surface.boundingBox())!.height).toBeGreaterThan(initialHeight);
		await expectCenteredFit();
		await expect(surface).toHaveCSS('overflow-y', 'hidden');
		await testInfo.attach('activity-bar-with-pinned-item', { body: await rail.screenshot({ omitBackground: true }), contentType: 'image/png' });

		await owner.evaluate((window, top) => window.setBounds({ ...window.getBounds(), y: top, height: window.getMinimumSize()[1] }), workArea.y);
		await expect(surface).toHaveCSS('overflow-y', 'auto');
		await surface.hover();
		await rail.mouse.wheel(0, 200);
		await expect.poll(() => surface.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
		await owner.evaluate((window, bounds) => window.setBounds(bounds), ownerBounds);
		await expectCenteredFit();
		await expect(surface).toHaveCSS('overflow-y', 'hidden');

		await menus.select(application, () => pinned.click({ button: 'right' }), ['从侧栏取消固定']);
		await expect(pinned).toHaveCount(0);
		await expect(unpinnedMore).toBeVisible();
		await expect.poll(async () => (await surface.boundingBox())!.height).toBe(initialHeight);
		await expectCenteredFit();
		await accounts.click();
		await expect(page.getByRole('menu')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(accounts).toHaveAttribute('aria-expanded', 'false');
		await inbox.click();
		await expect(inbox).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(inbox).toHaveAttribute('aria-expanded', 'false');
		await new QuickAccess(page).runCommand('sessions.action.activityBar.focus');
		const picker = new QuickAccess(page);
		await expect(page.locator('.ash-quick-input-title')).toHaveText('活动栏');
		await picker.search('新建聊天');
		await expect(picker.items).toHaveCount(1);
		await page.keyboard.press('Enter');
		await expect(page.locator('.ash-projects')).toBeHidden();
		await projects.click();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await testInfo.attach('external-activity-bar', { body: await rail.screenshot({ omitBackground: true }), contentType: 'image/png' });
		await testInfo.attach('agent-window-with-external-activity-bar', { body: await page.screenshot(), contentType: 'image/png' });
		await testInfo.attach('native-window-bounds', { body: JSON.stringify({ main: ownerBounds, rail: railBounds.bounds }, null, 2), contentType: 'application/json' });

		await owner.evaluate((window, x) => {
			const bounds = window.getBounds();
			window.setBounds({ ...bounds, x, y: bounds.y + 24, height: bounds.height - 96 });
		}, outsideX + 32);
		await expectCenteredFit();
		expect((await surface.boundingBox())!.height).toBe(initialHeight);

		await owner.evaluate((window, x) => window.setBounds({ ...window.getBounds(), x }), workArea.x);
		await expect(inside.locator('[data-action-id="sessions.open.projects"] button')).toHaveAttribute('aria-current', 'page');
		await expect.poll(() => nativeRail.evaluate(window => window.isVisible())).toBe(false);
		const insideFooter = inside.locator('.ash-sessions-sidebar-footer');
		await expect(insideFooter).toBeVisible();
		expect(await insideFooter.evaluate(element => getComputedStyle(element, '::before').content)).toBe('none');
		const insideAccountsBox = (await inside.getByRole('button', { name: '账户', exact: true }).boundingBox())!;
		const insideBox = (await inside.boundingBox())!;
		expect(insideBox.y + insideBox.height - (insideAccountsBox.y + insideAccountsBox.height)).toBeLessThanOrEqual(10);
		await owner.evaluate((window, x) => window.setBounds({ ...window.getBounds(), x }), outsideX);
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expectCenteredFit();
		await accounts.click();
		await page.getByRole('menuitem', { name: '侧边导航坞', exact: true }).click();
		const positions = page.getByRole('menuitemradio');
		await expect(positions).toHaveText(['浮动', '侧边', '顶部', '底部']);
		await expect(positions.and(page.locator('[aria-checked="true"]'))).toHaveText('浮动');
		await testInfo.attach('navigation-dock-menu', { body: await page.screenshot(), contentType: 'image/png' });
		const closed = rail.waitForEvent('close');
		await page.getByRole('menuitemradio', { name: '侧边', exact: true }).click();
		await closed;
		await expect(inside).toBeHidden();
		await page.getByRole('button', { name: '显示侧边栏', exact: true }).click();
		await expect(page.locator('[data-part="sidebar"] [data-action-id="sessions.open.projects"] button')).toHaveAttribute('aria-current', 'page');
		expect(await railFocus.jsonValue()).toEqual({ focused: false });
		await railFocus.dispose();
	});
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
	const chatMode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true });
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
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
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
	await expect(page.getByRole('toolbar', { name: 'Project actions', exact: true }).getByRole('button', { name: 'Create project', exact: true })).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await chatEditor().waitForEditorContents(text => text === draft);
});

test('Artifacts creation cards select a Chat draft type without creating an artifact', { tag: ['@browser-ui', '@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	const artifacts = page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true });
	const home = page.locator('.ash-artifacts-home');
	const sessions = page.locator('[data-part="sessions"]');
	const conversation = new Editor(sessions.locator(':is(.chat-composer, .native-chat-composer):visible'));
	const pill = sessions.locator('.ash-chat-input-artifact-pill:visible');
	for (const kind of ['docs', 'slides', 'design', 'sheet', 'whiteboard', 'data', 'motion']) {
		await artifacts.click();
		const card = home.locator(`.ash-new-artifact-button[data-creation-kind="${kind}"]`);
		if (kind === 'docs') await card.click();
		else await card.press('Enter');
		await expect(home).toBeHidden();
		await expect(page.locator('[data-part="editor"]')).toBeHidden();
		await expect(conversation.input).toBeFocused();
		await expect(pill).toHaveAttribute('data-artifact-kind', kind);
	}
	await conversation.waitForTypeInEditor('Animate this draft');
	await pill.getByRole('button', { name: 'Remove Ash Motion', exact: true }).press('Enter');
	await expect(pill).toHaveCount(0);
	await expect(conversation.input).toBeFocused();
	await conversation.waitForEditorContents(text => text === 'Animate this draft');
	await artifacts.click();
	await home.locator('.ash-new-artifact-button[data-creation-kind="docs"]').press('Enter');
	await expect(pill).toHaveAttribute('data-artifact-kind', 'docs');
	const mode = page.locator('.ash-window-mode-control');
	await mode.getByRole('button', { name: 'Code', exact: true }).click();
	const code = sessions.locator('.ash-sessions-chat-slot.active:visible .chat-composer');
	await expect(code.locator('.ash-chat-input-model-action')).toBeVisible();
	await expect(code.locator('.ash-chat-input-artifact-pill')).toHaveCount(0);
	await mode.getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await expect(pill).toHaveAttribute('data-artifact-kind', 'docs');
	await artifacts.click();
	await home.getByRole('tab', { name: 'Yours', exact: true }).press('Enter');
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(0);
});

test('Artifact editors keep the same conversation when opening Docs and canvas workspaces', { tag: ['@browser-ui', '@electron-ui', '@electron-app-server'] }, async ({ target, workbench }) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.setViewportSize({ width: 1440, height: 860 });
	const navigation = page.locator('.ash-sessions-activity-content');
	const artifacts = navigation.getByRole('button', { name: 'Artifacts', exact: true });
	const editor = page.locator('[data-part="editor"] .ash-code-page-group');
	const titlebar = page.locator('[data-part="titlebar"]');
	const header = titlebar.locator('.ash-sessions-titlebar-editor-page');
	const sessions = page.locator('[data-part="sessions"]');
	const sidebar = page.locator('[data-part="sidebar"]');
	const details = page.locator('[data-part="auxiliarybar"]');
	const conversation = new Editor(sessions.locator(':is(.chat-composer, .native-chat-composer):visible'));
	await conversation.waitForTypeInEditor('Keep this conversation alongside Artifacts');
	const retained = await sessions.elementHandle();
	const cases = [
		['workbench.action.document.new', '.stanza-arkdown-prose', 'Reload from disk'],
		['sessions.artifacts.open.slides', '.ash-sessions-design-stage', 'Show Secondary Side Bar'],
		['sessions.artifacts.open.design', '.ash-sessions-design-stage', 'Show Secondary Side Bar'],
		['sessions.artifacts.open.whiteboard', '.ash-sessions-design-stage', 'Show Secondary Side Bar'],
	] as const;
	const quick = new QuickAccess(page);
	for (const [command, bodySelector, toolsLabel] of cases) {
		await artifacts.click();
		await quick.runCommand(command);
		const body = editor.locator(`${bodySelector}:visible`);
		await expect(header.getByRole('heading')).toBeVisible();
		await expect(body).toBeVisible();
		await expect(editor.locator('.ash-editor-tabs')).toBeHidden();
		await expect(editor.locator('.stanza-editor-pane:visible')).toHaveCount(0);
		await expect(sidebar).toBeVisible();
		await expect(sessions).toBeVisible();
		await expect(details).toBeHidden();
		const titlebarBounds = (await titlebar.boundingBox())!;
		const headerBounds = (await header.boundingBox())!;
		expect(headerBounds.y).toBe(titlebarBounds.y);
		expect(headerBounds.x).toBeCloseTo((await editor.boundingBox())!.x, 0);
		expect(headerBounds.y + headerBounds.height).toBeLessThanOrEqual((await body.boundingBox())!.y);
		await expect(editor.getByRole('button', { name: /^(Close artifact|Document tools|Show Secondary Side Bar)$/u })).toHaveCount(0);
		const toggle = header.getByRole('button', { name: toolsLabel, exact: true });
		if (command === 'workbench.action.document.new') {
			await expect(toggle).toBeVisible();
			await expect(body.locator('p[contenteditable]').first()).toBeEditable();
			continue;
		}
		await toggle.click();
		await expect(details).toBeVisible();
		expect(await details.evaluate(element => element.closest('[data-part="editor"]') !== null)).toBe(true);
		const hideLabel = 'Hide Secondary Side Bar';
		await header.getByRole('button', { name: hideLabel, exact: true }).click();
		await expect(details).toBeHidden();
	}

	expect(await sessions.evaluate((element, original) => element === original, retained)).toBe(true);
	await retained!.dispose();
	await conversation.waitForEditorContents(text => text === 'Keep this conversation alongside Artifacts');
});

test('Artifacts restores editable Sheet and Data drafts after reopening', { tag: ['@electron-ui', '@browser-ui', '@electron-app-server'] }, async ({ target, application, workbench, testWorkspace }) => {
	let page = await workbench.openAgentsWindow(target.kind);
	const drafts = [['sheet', 'Quarterly budget'], ['data', 'Pilot cohort']] as const;
	const files = drafts.map(([kind, value]) => ({
		name: `${randomUUID()}.json`, content: JSON.stringify({ kind, rows: [[value, '', '']] }),
	}));
	if ('windows' in application) {
		const profile = await application.evaluate(() => process.env.ASH_HOME!);
		const workspaceId = getSingleFolderWorkspaceIdentifier(URI.file(await realpath(testWorkspace.directory))).id;
		const directory = join(profile, 'creator', workspaceId, 'tables');
		await mkdir(directory, { recursive: true });
		await Promise.all(files.map(file => writeFile(join(directory, file.name), file.content)));
	} else {
		const workspaceId = await page.evaluate(() => globalThis.ashWebWorkbenchHost?.workspace?.id ?? 'sessions');
		const directory = URI.from({ scheme: 'ash-userdata', path: '/user/creator' }).joinPathSegment(encodeURIComponent(workspaceId)).joinPathSegment('tables');
		await page.evaluate(async ({ directory, files, directoryKind, fileKind }) => {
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
					put(directory, directoryKind, new Uint8Array());
					for (const { resource, content } of files) put(resource, fileKind, new TextEncoder().encode(content));
					transaction.oncomplete = () => resolve();
					transaction.onabort = () => reject(transaction.error);
				});
			} finally { database.close(); }
		}, {
			directory: directory.toString(), directoryKind: FileKind.Directory, fileKind: FileKind.File,
			files: files.map(file => ({ ...file, resource: directory.joinPathSegment(file.name).toString() })),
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
	const openArtifacts = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	const openTable = (kind: string) => page.locator(`.ash-artifacts-card.${kind}[data-artifact-workspace]`).press('Enter');
	const table = (kind: string) => page.locator(`.ash-artifact-table-editor[data-artifact-mode="${kind}"]:visible`);
	const title = () => page.locator('.ash-sessions-titlebar-editor-page h1').getByRole('button');
	const exportMenu = () => page.locator('[data-part="titlebar"]').getByRole('button', { name: 'Export', exact: true });
	const pin = () => page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Budget sheet', exact: true });
	for (const [kind, value] of drafts) {
		await openArtifacts();
		await openTable(kind);
		const body = table(kind);
		await expect(exportMenu()).toBeVisible();
		await expect(body.getByRole('textbox', { name: 'Cell A1', exact: true })).toHaveValue(value);
		await body.getByRole('button', { name: 'Add row', exact: true }).press('Enter');
		const cell = body.getByRole('textbox', { name: 'Cell A2', exact: true });
		await expect(cell).toBeFocused();
		await cell.fill(`${value} details`);
		await body.getByRole('button', { name: 'Add column', exact: true }).press('Enter');
		await expect(body.getByRole('textbox', { name: 'Cell D2', exact: true })).toBeFocused();
		if (kind === 'sheet' && target.appServerMode === 'required' && 'windows' in application) {
			await title().click();
			await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
			const name = page.getByRole('textbox', { name: 'Rename artifact', exact: true });
			await name.fill('Budget sheet');
			await name.press('Enter');
			await expect(title()).toHaveText('Budget sheet');
			await title().click();
			await page.getByRole('menuitem', { name: 'Pin to sidebar', exact: true }).click();
			await expect(pin()).toBeVisible();
			const output = join(await realpath(testWorkspace.directory), 'artifact-sheet.csv');
			await application.evaluate(({ dialog }, filePath) => {
				dialog.showSaveDialog = async () => ({ canceled: false, filePath });
			}, output);
			await exportMenu().click();
			await page.getByRole('menuitem', { name: 'Export CSV', exact: true }).click();
			await expect.poll(() => readFile(output, 'utf8').catch(() => '')).toBe('"Quarterly budget","","",""\r\n"Quarterly budget details","","",""');
		}
	}

	await waitForBrowserSave('Pilot cohort details');
	page = await workbench.reopenAgentsWindow(application, page);
	for (const [kind, value] of drafts) {
		await openArtifacts();
		await page.getByRole('tab', { name: 'Yours', exact: true }).press('Enter');
		if (kind === 'sheet' && target.appServerMode === 'required' && 'windows' in application) {
			await pin().click();
			await expect(title()).toHaveText('Budget sheet');
			await expect(pin()).toBeFocused();
		} else {
			await openTable(kind);
		}
		const body = table(kind);
		await expect(body.getByRole('textbox', { name: 'Cell A1', exact: true })).toHaveValue(value);
		await expect(body.getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue(`${value} details`);
		await body.getByRole('textbox', { name: 'Cell A2', exact: true }).fill(`Edited ${value}`);
	}
	await waitForBrowserSave('Edited Pilot cohort');
	page = await workbench.reopenAgentsWindow(application, page);
	await openArtifacts();
	await openTable('data');
	await expect(table('data').getByRole('textbox', { name: 'Cell A2', exact: true })).toHaveValue('Edited Pilot cohort');
});

test('Artifacts home shows its own type navigation and offers seven creation types', async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.setViewportSize({ width: 1280, height: 860 });
	const navigation = page.locator('.ash-sessions-activity-content');
	const sidebar = page.locator('[data-part="sidebar"]');
	const conversations = sidebar.locator('.ash-sessions-navigation-view');
	await expect(conversations).toBeVisible();
	await navigation.getByRole('button', { name: 'Artifacts', exact: true }).click();
	const home = page.locator('.ash-artifacts-home');
	await expect(home).toBeVisible();
	await expect(page.locator('[data-part="titlebar"] .ash-sessions-titlebar-editor-page')).toHaveCount(0);
	const types = sidebar.getByRole('navigation', { name: 'Type', exact: true });
	await expect(types).toBeVisible();
	await expect(conversations).toBeHidden();
	await types.getByRole('button', { name: 'Slides', exact: true }).press('Enter');
	await expect(types.getByRole('button', { name: 'Slides', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(types.getByRole('button', { name: 'Slides', exact: true })).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await types.getByRole('button', { name: 'All', exact: true }).click();
	await expect(types.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
	const tiles = home.locator('.ash-new-artifact-button');
	await expect(tiles).toHaveText(['Docs', 'Slides', 'Design', 'Sheet', 'Whiteboard', 'Data', 'Motion']);
	if (process.env.ASH_PLAYWRIGHT_SERVER === 'development') {
		await expect(home.locator('[data-artifact-example]')).toHaveCount(7);
	} else {
		await expect(home.locator('[data-artifact-example]')).toHaveCount(0);
		await expect(home.getByText('Your work will appear here.')).toBeVisible();
		await tiles.first().press('Alt+F1');
		await expect(page.locator('.ash-accessible-view-content')).not.toHaveValue(/Slides example/);
		await page.keyboard.press('Escape');
	}
	await expect.poll(() => tiles.evaluateAll(elements => new Set(elements.map(element => element.getBoundingClientRect().top)).size)).toBe(1);
	await expect(home.locator('.ash-new-artifact-button > .ash-new-artifact-illustration').first()).toHaveCSS('height', '88px');
	const docs = home.getByRole('button', { name: 'Docs', exact: true });
	const preview = docs.locator('.ash-new-artifact-illustration');
	await expect(home.getByRole('button', { name: 'Choose Docs editor', exact: true })).toHaveCount(0);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	const restingWidth = (await preview.boundingBox())!.width;
	await docs.hover();
	await expect.poll(async () => (await preview.boundingBox())!.width).toBeGreaterThan(restingWidth);
	await expect(docs).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await expect(preview).toHaveCSS('transform', 'none');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-editor-tabs')).toBeHidden();
	await home.getByRole('tab', { name: 'All', exact: true }).focus();
	await page.keyboard.press('ArrowRight');
	await expect(home.getByRole('tab', { name: 'Yours', exact: true })).toBeFocused();
	await page.keyboard.press('ArrowRight');
	const shared = home.getByRole('tab', { name: 'Shared with you', exact: true });
	await expect(shared).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(shared).toHaveAttribute('aria-selected', 'true');
	await expect(home.getByText('No artifacts have been shared with you.')).toBeVisible();
	await home.getByRole('tab', { name: 'All', exact: true }).click();
	const design = home.getByRole('button', { name: 'Design', exact: true });
	await design.focus();
	await page.keyboard.press('Alt+F1');
	await expect(page.locator('.ash-accessible-view-content')).toHaveValue(/Press Enter on a creation card[\s\S]*Sheet\s+Whiteboard\s+Data\s+Motion/);
	await page.keyboard.press('Escape');
	await expect(design).toBeFocused();
	await page.screenshot({ path: testInfo.outputPath('artifacts-home.png') });
	await home.getByRole('tab', { name: 'Yours', exact: true }).click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
	await canvas.press('r');
	await navigation.getByRole('button', { name: 'Artifacts', exact: true }).click();
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(1);
	await home.getByRole('button', { name: 'Search artifacts', exact: true }).click();
	await home.getByRole('searchbox').fill('missing_artifact');
	await expect(home.locator('.ash-artifacts-card')).toHaveCount(0);
	await expect(home.getByText('No artifacts match these filters.')).toBeVisible();
	await home.getByRole('searchbox').fill('');
	await home.getByRole('button', { name: 'Layout grid', exact: true }).click();
	await expect(home.locator('.ash-artifacts-results')).toHaveClass(/list-view/);
	await home.locator('.ash-artifacts-card').click();
	await expect(canvas.locator('[data-shape-id]')).toHaveCount(1);
	await navigation.getByRole('button', { name: 'Artifacts', exact: true }).click();
	const quick = new QuickAccess(page);
	await quick.runCommand('workbench.action.document.new');
	const paragraph = page.locator('.ash-docs-workspace:visible .stanza-arkdown-prose').first();
	await paragraph.click();
	await page.keyboard.insertText('Retained artifact document');
	await navigation.getByRole('button', { name: 'Artifacts', exact: true }).click();
	await expect(home.locator('.ash-artifacts-card:not([data-artifact-example])')).toHaveCount(2);
	await home.locator('.ash-artifacts-card.docs:not([data-artifact-example])').click();
	await expect(paragraph).toHaveText('Retained artifact document');
	await navigation.getByRole('button', { name: 'Artifacts', exact: true }).click();
	await page.setViewportSize({ width: 620, height: 860 });
	await expect.poll(() => home.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
	await page.screenshot({ path: testInfo.outputPath('artifacts-narrow.png') });
});

test('Artifacts keeps creation and ownership controls legible across themes', { tag: ['@electron-app-server'] }, async ({ target, workbench }, testInfo) => {
	const page = await workbench.openAgentsWindow(target.kind);
	await page.locator('.ash-sessions-activity-content').getByRole('button', { name: 'Artifacts', exact: true }).click();
	for (const [label, id] of [['Ash Dark', 'ash-dark'], ['Ash High Contrast Dark', 'ash-high-contrast-dark'], ['Ash High Contrast Light', 'ash-high-contrast-light']] as const) {
		await workbench.quickaccess.runCommand('workbench.action.selectTheme');
		const picker = workbench.page.locator('.ash-quick-pick').getByRole('combobox');
		await picker.fill(label);
		await workbench.quickaccess.select(label);
		await expect(workbench.page.locator('.ash-quick-pick')).toHaveCount(0);
		await expect(page.locator('#app')).toHaveAttribute('data-color-theme', id);
		const home = page.locator('.ash-artifacts-home');
		await expect(home.getByRole('tab', { name: 'All', exact: true })).toHaveAttribute('aria-selected', 'true');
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
	const creator = navigation.getByRole('button', { name: 'Artifacts', exact: true });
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
	await expect(page.locator('.ash-projects-empty').getByRole('heading', { name: 'No project selected', exact: true })).toBeVisible();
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
	const readOrder = () => items.evaluateAll(elements => elements.map(element => (element as HTMLElement).dataset.actionId)
		.filter(id => id !== 'sessions.activity.more' && id !== 'sessions.open.collaboration'));
	const trace = navigation.getByRole('button', { name: 'Trace', exact: true });
	await expect(trace).toHaveCount(0);
	const chat = navigation.getByRole('button', { name: 'New Chat', exact: true });
	const creator = navigation.getByRole('button', { name: 'Artifacts', exact: true });
	const editor = new Editor(page.locator('.ash-native-chat-widget:visible'));
	await editor.waitForEditorFocus();
	await page.keyboard.insertText('Retain the navigation draft');
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	const retainedChat = await chat.elementHandle();
	const currentBeforeDrag = await chat.getAttribute('aria-current');
	const [first, ...remaining] = await readOrder();
	expect(first).toBe('sessions.newSession');
	const otherActions = remaining.filter(id => id !== 'sessions.open.artifacts');
	await navigation.locator('[data-action-id="sessions.open.artifacts"]').dragTo(navigation.locator('[data-action-id="sessions.newSession"]'), { targetPosition: { x: 8, y: 2 } });
	await expect(items.first()).toHaveAttribute('draggable', 'true');
	await expect.poll(readOrder).toEqual(['sessions.open.artifacts', first, ...otherActions]);
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeDrag);
	expect(await chat.evaluate((element, retained) => element === retained, retainedChat)).toBe(true);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await new QuickAccess(page).runCommand('workbench.action.files.newUntitledFile');
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await creator.click();
	await new QuickAccess(page).runCommand('sessions.artifacts.open.design');
	await expect(creator).toHaveAttribute('aria-current', 'page');
	await expect(page.locator('[data-part="sessions"]')).toBeVisible();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid)')).toBeVisible();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-artifacts')).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Untitled design', exact: true })).toHaveCount(0);
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	await expect(page.locator('[data-part="panel"]')).toBeHidden();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await navigation.getByRole('button', { name: 'Projects', exact: true }).click();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid) .ash-projects')).toBeVisible();
	await expect(page.locator('[data-part="sidebar"]')).toBeVisible();
	await expect(page.locator('[data-part="editor"]:not(.ash-sessions-chat-grid)')).toBeVisible();
	await expect(page.locator('[data-part="auxiliarybar"]')).toBeHidden();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	await creator.focus();
	const currentBeforeKeyboardMove = await chat.getAttribute('aria-current');
	await new Menus(page).select(application, () => page.keyboard.press('Shift+F10'), ['Move later']);
	await expect(creator).toBeFocused();
	await expect.poll(readOrder).toEqual([first, 'sessions.open.artifacts', ...otherActions]);
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeKeyboardMove);
	await page.keyboard.press('Home');
	await expect(chat).toBeFocused();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await navigation.getByRole('button', { name: 'New Session', exact: true }).focus();
	const codeAuxiliary = page.locator('[data-part="auxiliarybar"]');
	const codeAuxiliaryWasVisible = await codeAuxiliary.isVisible();
	await page.keyboard.press('End');
	const more = navigation.getByRole('button', { name: 'More', exact: true });
	await expect(more).toBeFocused();
	await page.keyboard.press('Enter');
	await page.getByRole('menuitemradio', { name: 'Symphony', exact: true }).press('ArrowRight');
	await expect(page.getByRole('menuitem', { name: 'Pin Symphony to Sidebar', exact: true })).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('menuitem', { name: 'Unpin Symphony from Sidebar', exact: true })).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(more).toBeFocused();
	const pinnedSymphony = navigation.getByRole('button', { name: 'Symphony', exact: true });
	await expect(navigation.locator('[role="separator"] + [data-action-id="sessions.open.symphony"] + [data-action-id="sessions.activity.more"]')).toBeVisible();
	await pinnedSymphony.press('End');
	await expect(more).toBeFocused();
	await pinnedSymphony.click();
	await expect(page.locator('.ash-symphony-monitor')).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await expect(pinnedSymphony).toHaveCount(0);
	await expect(navigation.locator('[role="separator"] + [data-action-id="sessions.activity.more"]')).toBeVisible();
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(pinnedSymphony).toBeVisible();
	await expect(page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('[data-part="sessions"]')).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect.poll(() => codeAuxiliary.isVisible()).toBe(codeAuxiliaryWasVisible);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Chat / Agents', exact: true }).click();
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	await new Menus(page).select(application, () => chat.click({ button: 'right' }), ['Navigation Dock', 'Top']);
	await expect(page.locator('.ash-sessions-activity-host.top')).toBeVisible();
	await expect(navigation.locator('.ash-sessions-navigation[role="toolbar"]')).toHaveAttribute('aria-orientation', 'horizontal');
	const currentBeforeHorizontalDrag = await chat.getAttribute('aria-current');
	await navigation.locator('[data-action-id="sessions.open.projects"]').dragTo(navigation.locator('[data-action-id="sessions.open.artifacts"]'), { targetPosition: { x: 2, y: 8 } });
	const horizontalOrder = [first, 'sessions.open.projects', 'sessions.open.artifacts', ...otherActions.filter(id => id !== 'sessions.open.projects')];
	await expect.poll(readOrder).toEqual(horizontalOrder);
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeHorizontalDrag);
	await chat.focus();
	await page.keyboard.press('ArrowRight');
	await expect(navigation.getByRole('button', { name: 'Projects', exact: true })).toBeFocused();
	await page.reload();
	await expect(page.locator('.ash-sessions-activity-host.top')).toBeVisible();
	await expect.poll(() => chat.getAttribute('aria-current')).toBe(currentBeforeHorizontalDrag);
	await expect.poll(readOrder).toEqual(horizontalOrder);
	await editor.waitForEditorContents(text => text === 'Retain the navigation draft');
	await new QuickAccess(page).runCommand('sessions.trace.import');
	await expect(trace).toHaveCount(0);
	const viewer = page.locator('.ash-agent-trace:visible');
	await expect(viewer).toBeVisible();
	const offline = { formatVersion: 3, sessionId: 'shell-navigation-offline', historyPrefixes: [], threads: [{ threadId: 'shell-thread', events: [{ eventId: 'shell-event', sequence: 1, recordedAt: 1, event: { type: 'threadCreated', threadId: 'shell-thread', title: 'Shell navigation offline fixture' } }] }] };
	await viewer.locator('input[type=file]').setInputFiles({ name: 'shell-navigation.trace.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(offline)) });
	await expect(viewer.getByRole('status')).toContainText('Imported');
	// Debug Logs hides its unused sidebar, including the Top navigation host.
	await new Menus(page).select(application, () => page.getByRole('button', { name: 'Accounts', exact: true }).click({ button: 'right' }), ['Navigation Dock', 'Side']);
	await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
	await expect(viewer).toBeHidden();
	await expect(page.getByRole('tab', { name: 'Untitled-1', exact: true })).toBeVisible();
	await new QuickAccess(page).runCommand('sessions.open.trace');
	await expect(viewer).toBeVisible();
	await expect(trace).toHaveCount(0);
	await expect(page.getByRole('tab', { name: 'Agent Debug Logs', exact: true })).toHaveAttribute('aria-selected', 'true');
	await expect(viewer.getByRole('status')).toContainText('Imported');
	await retainedChat!.dispose();
});
