import { expect, type Locator } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from './sessionsBrowserTest.js';
import { expectActivityIconSize, expectAccountMenuAlignment } from './sessionsLayoutAssertions.js';

suite('Sessions sidebar', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('light sidebar keeps hover lighter than selection on warm and cool backgrounds', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const navigation = page.locator('.ash-sessions-navigation');
		const projects = navigation.getByRole('button', { name: 'Projects', exact: true });
		const search = navigation.getByRole('button', { name: 'Search', exact: true });
		await projects.click();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		for (const value of ['warm', 'cool']) {
			await page.evaluate(value => window.ashSessionsIntegration.updateConfiguration('sessions.backgroundColor', value), value);
			await search.hover();
			await expect(search).toHaveCSS('background-color', 'color(srgb 0 0 0 / 0.05)');
			await expect(projects).toHaveCSS('background-color', 'color(srgb 0 0 0 / 0.1)');
		}
	});

	test('sidebar add buttons keep the row highlighted and have their own hover feedback', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'catalog');
		const navigation = page.locator('.ash-sessions-navigation');
		const button = (name: string) => navigation.getByRole('button', { name, exact: true });
		const background = (target: Locator) => target.evaluate(element => getComputedStyle(element).backgroundColor);
		const search = button('Search');
		await search.hover();
		const hover = await background(search);
		expect(hover).not.toBe('rgba(0, 0, 0, 0)');
		for (const [label, action] of [['Projects', 'New project'], ['Your library', 'New artifact']]) {
			const row = button(label);
			const add = button(action);
			await row.hover();
			await expect(row).toHaveCSS('background-color', hover);
			await expect(add).toHaveCSS('background-color', /, 0\.05\)$/);
			await navigation.screenshot({ path: info.outputPath(`${label}-row.png`) });
			await add.hover();
			await expect(row).toHaveCSS('background-color', hover);
			await expect(add).toHaveCSS('background-color', /, 0\.08\)$/);
			await navigation.screenshot({ path: info.outputPath(`${label}-add.png`) });
			await row.click();
			await expect(row).toHaveAttribute('aria-current', 'page');
			await search.hover();
			const selected = await background(row);
			expect(selected).not.toBe('rgba(0, 0, 0, 0)');
			await row.hover();
			await add.hover();
			await expect(row).toHaveCSS('background-color', selected);
		}
	});

	test('update download becomes Restart to Update above Accounts and supports retry', async function () {
		const { page } = browserTests;
		await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
		await openSessionsPage(page, 'update&locale=zh-CN');
		const download = page.locator('.ash-sessions-update-status');
		const spinner = download.locator('.ash-loading-spinner');
		const account = page.locator('.ash-sessions-sidebar-footer');
		await expect(download).toBeHidden();
		await expect(account).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.setUpdateState('downloading'));
		await expect(download.locator('.ash-sessions-update-row')).toHaveText('正在下载更新...');
		await expect(download).toHaveAttribute('role', 'status');
		await expect(spinner).toHaveCSS('inline-size', '20px');
		await expect(spinner).toHaveCSS('background-image', /conic-gradient/);
		await expect(spinner).toHaveCSS('mask-image', /radial-gradient.*1\.5px/);
		await expect(spinner).toHaveCSS('animation-name', 'ash-loading-spinner-spin');
		const statusBounds = (await download.boundingBox())!;
		const accountBounds = (await account.boundingBox())!;
		expect(Math.abs(statusBounds.y + statusBounds.height - accountBounds.y)).toBeLessThan(1);
		expect(Math.abs(statusBounds.x - accountBounds.x)).toBeLessThan(1);
		expect(Math.abs(statusBounds.width - accountBounds.width)).toBeLessThan(1);
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('sessions.reduceMotion', 'on'));
		await expect(spinner).toHaveCSS('animation-name', 'none');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await expect(download).toBeVisible();
		await page.evaluate(() => window.ashSessionsIntegration.setUpdateState('ready'));
		const restart = download.getByRole('button', { name: '重启更新', exact: true });
		await expect(restart).toBeEnabled();
		await expect(download.locator('.ash-sessions-update-row')).toBeHidden();
		expect(await download.boundingBox()).toEqual(statusBounds);
		await restart.focus();
		await restart.press('Enter');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.getUpdateInstallCount())).toBe(1);
		await expect(download.getByRole('button', { name: '正在重启...' })).toBeDisabled();
		await page.evaluate(() => window.ashSessionsIntegration.finishUpdateInstall(true));
		await expect(page.locator('.ash-notification-message:visible').filter({ hasText: '无法安装更新。' })).toBeVisible();
		await expect(restart).toBeEnabled();
		await expect(restart).toBeFocused();
		await restart.press('Space');
		await expect.poll(() => page.evaluate(() => window.ashSessionsIntegration.getUpdateInstallCount())).toBe(2);
		await page.evaluate(() => window.ashSessionsIntegration.finishUpdateInstall(false));
		await expect(download.getByRole('button', { name: '正在重启...' })).toBeDisabled();
		await expect(download).toBeVisible();
		await expect(account).toBeVisible();
	});

	test('a newly opened window retains Restart to Update when the update is ready', async function () {
		const { page } = browserTests;
		await openSessionsPage(page, 'update=ready');
		await expect(page.getByRole('button', { name: 'Restart to Update', exact: true })).toBeEnabled();
		await expect(page.locator('.ash-sessions-update-status .ash-loading-spinner')).toBeHidden();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`sidebar group headings reserve hover previews for projects (${locale})`, async () => {
			const { page } = browserTests;
			await openSessionsPage(page, `projectCreation&projectSidebarTree&pinnedProject=g-p-research&locale=${locale}`);
			await page.clock.install();
			for (const section of ['catalog-project:g-p-research', 'recent']) {
				const heading = page.locator(`[data-part="sidebar"] [data-section="${section}"] > h3 .ash-sessions-list-section-label`);
				await expect(heading).toHaveCSS('font-size', section === 'recent' ? '13px' : '14px');
				await expect(heading).toHaveCSS('font-weight', section === 'recent' ? '500' : '400');
				await heading.hover();
				await page.clock.runFor(500);
				if (section === 'recent') await expect(page.getByRole('tooltip')).toHaveCount(0);
				else await expect(page.getByRole('tooltip')).toContainText('Remote research');
			}
		});

		test(`suppresses repeated navigation labels but keeps the create hint (${locale})`, async () => {
			const { page } = browserTests;
			await openSessionsPage(page, `search&locale=${locale}`);
			const item = page.locator('[data-action-id="sessions.open.projects"]');
			const projects = item.locator('> .ash-sessions-activity-item');
			const create = locale === 'zh-CN' ? '新建项目' : 'New project';
			await projects.click();
			await expect(projects).toHaveAttribute('aria-current', 'page');
			await page.clock.install();
			await page.mouse.move(0, 0);
			for (const id of ['projects', 'artifacts', 'customize']) {
				await page.locator(`[data-action-id="sessions.open.${id}"] > .ash-sessions-activity-item`).hover();
				await page.clock.runFor(500);
				await expect(page.getByRole('tooltip')).toHaveCount(0);
			}
			await projects.hover();
			await item.getByRole('button', { name: create, exact: true }).hover();
			await page.clock.runFor(500);
			await expect(page.getByRole('tooltip')).toHaveText(create);
		});

		test(`shares the New activity icon and updates the label when switching modes (${locale})`, async () => {
			const { page } = browserTests;
			const chinese = locale === 'zh-CN';
			await openSessionsPage(page, `catalog&locale=${locale}`);
			const button = page.locator('[data-action-id="sessions.newSession"] > button');
			const modes = page.locator('.ash-window-mode-control');
			await page.clock.install();
			const checkLabel = async (label: string) => {
				await expect(button.locator('[data-ash-icon-id="add-large"]')).toBeVisible();
				await expect(button).toHaveAccessibleName(label);
				await expect(button.locator('.ash-button-label')).toHaveText(label);
				const shortcut = button.locator('kbd').last();
				await expect(button).toHaveAccessibleDescription(/N$/);
				await expect(shortcut).toBeHidden();
				await button.hover();
				await expect(shortcut).toBeVisible();
				await expect(shortcut).toHaveText('N');
				await page.clock.runFor(500);
				await expect(page.getByRole('tooltip')).toHaveCount(0);
				await page.mouse.move(400, 180);
				await expect(shortcut).toBeHidden();
				await button.press('ArrowDown');
				await page.keyboard.press('ArrowUp');
				await expect(button).toBeFocused();
				await expect(shortcut).toBeVisible();
			};
			await checkLabel(chinese ? '新建聊天' : 'New Chat');
			const original = await button.elementHandle();
			await modes.getByRole('button', { name: 'Code', exact: true }).click();
			await checkLabel(chinese ? '新建会话' : 'New Session');
			expect(await button.evaluate((element, initial) => element === initial, original)).toBe(true);
			await modes.getByRole('button', { name: 'Ash', exact: true }).click();
			await checkLabel(chinese ? '新建聊天' : 'New Chat');
			await original?.dispose();
		});
	}

	test('renders Sessions navigation with window-owned icons', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const activityBar = page.locator('[data-part="activitybar"]');
		await expect(activityBar).toHaveCount(0);
		await expect(page.locator('.ash-workbench-activitybar')).toHaveCount(0);
		const activityNavigation = page.locator('.ash-sessions-activity-content');
		await expectActivityIconSize(activityNavigation, 20, 6);
		const newSession = activityNavigation.getByRole('button', { name: 'New Chat', exact: true });
		const codeMode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true });
		await expect(newSession.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'add-large');
		await expect(activityNavigation.getByRole('button', { name: 'Customize', exact: true }).locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'briefcase');
		await expect(newSession).toHaveAttribute('aria-current', 'page');
		await expect(codeMode.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'code');
		await expect(codeMode).toHaveAttribute('aria-pressed', 'false');
		await page.mouse.move(400, 180);
		await expect(page.getByRole('button', { name: 'Hide sidebar' })).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	});

	test('sidebar customization highlights only the row when hovering its label', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'More', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		const search = dialog.getByRole('button', { name: 'Search', exact: true });
		await search.hover();
		await expect(dialog.locator('.ash-sidebar-item').filter({ hasText: 'Search' })).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	});

	test('sidebar customization scrolls only its body in a short window', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'More', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		const viewport = dialog.locator('.ash-scrollbar-viewport');
		await expect(dialog).toBeVisible();
		const overflow = (target: Locator) => target.evaluate(node => [
			node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight,
		]);
		expect(await overflow(viewport)).toEqual([0, 0]);
		await page.setViewportSize({ width: 390, height: 310 });
		expect(await overflow(dialog)).toEqual([0, 0]);
		const [horizontal, vertical] = await overflow(viewport);
		expect(horizontal).toBe(0);
		expect(vertical).toBeGreaterThan(0);
		const last = dialog.getByRole('button', { name: /^Unpin .* from Sidebar$/ }).last();
		await last.focus();
		await expect(last).toBeInViewport();
		expect(await viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
		await expect(dialog.getByRole('heading')).toBeInViewport();
		await expect(dialog.getByRole('button', { name: 'Restore Default Layout' })).toBeInViewport();
	});

	test('sidebar footer visibility survives remount and both actions can be restored from navigation', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const footer = page.locator('.ash-sessions-sidebar-footer');
		const accounts = footer.getByRole('button', { name: 'Accounts', exact: true });
		const inbox = footer.getByRole('button', { name: /^Inbox/ });
		const search = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Search', exact: true });
		const toggle = async (name: string, checked: boolean) => {
			const item = page.getByRole('menuitemcheckbox', { name, exact: true });
			await expect(item).toHaveAttribute('aria-checked', String(checked));
			await item.click();
		};
		await accounts.click({ button: 'right' });
		await toggle('Accounts', true);
		await expect(accounts).toHaveCount(0);
		await inbox.press('Shift+F10');
		await toggle('Inbox', true);
		await expect(footer).toBeHidden();
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect(footer).toBeHidden();
		await search.press('Shift+F10');
		await toggle('Inbox', false);
		await expect(inbox).toBeVisible();
		await expect(accounts).toHaveCount(0);
		await search.click({ button: 'right' });
		await toggle('Accounts', false);
		await expect(accounts).toBeVisible();
		await expect(inbox).toBeVisible();
		await accounts.press('Shift+F10');
		await expect(page.getByRole('menuitemcheckbox', { name: 'Accounts', exact: true })).toHaveAttribute('aria-checked', 'true');
		await expect(accounts).toHaveAttribute('aria-expanded', 'false');
		await page.keyboard.press('Escape');
	});

	test('customizes sidebar order and pins independently in Chat and Code', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const navigation = page.locator('.ash-sessions-navigation');
		const items = navigation.locator('.ash-sessions-activity-item .ash-button-label');
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		const more = navigation.getByRole('button', { name: 'More', exact: true });
		const open = async () => {
			await more.click();
			await expect(dialog).toBeVisible();
			await expect(dialog.locator('[data-action-id="sessions.newSession"], [data-action-id="sessions.customizeSidebar"]')).toHaveCount(0);
		};
		await expect(items).toHaveText(['New Chat', 'Search', 'Projects', 'Your library', 'Customize', 'More']);
		await expect(more).toHaveAttribute('aria-haspopup', 'dialog');
		await expect(more.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'ellipsis-large');
		await open();
		await dialog.getByRole('button', { name: 'Unpin Projects from Sidebar' }).click();
		await dialog.getByRole('button', { name: 'Customize', exact: true }).press('Alt+ArrowUp');
		await expect(items).toHaveText(['New Chat', 'Search', 'Customize', 'Your library', 'More']);
		await dialog.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(dialog.getByRole('button', { name: 'Collab', exact: true })).toHaveCount(0);
		const discussions = dialog.locator('[data-action-id="sessions.open.discussions"]');
		await discussions.locator('.ash-sidebar-drag').dragTo(dialog.locator('[data-action-id="sessions.search"]'), { targetPosition: { x: 10, y: 3 } });
		await page.keyboard.press('Escape');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(items).toHaveText(['New Session', 'Discussions', 'Search', 'Projects', 'Customize', 'More']);
		await page.evaluate(() => window.ashSessionsIntegration.remountAfterDirectDispose());
		await expect(items).toHaveText(['New Session', 'Discussions', 'Search', 'Projects', 'Customize', 'More']);
		await navigation.getByRole('button', { name: 'Discussions' }).click();
		await page.getByRole('button', { name: 'Discussion Space', exact: true }).click();
		await expect(page.locator('[data-part="editor"] .ash-collab-content')).toBeVisible();
		await open();
		await expect(dialog.getByRole('button', { name: 'Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await dialog.getByRole('button', { name: 'Restore Default Layout' }).click();
		await page.keyboard.press('Escape');
		await expect(items).toHaveText(['New Session', 'Search', 'Discussions', 'Projects', 'Customize', 'More']);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(items).toHaveText(['New Chat', 'Search', 'Customize', 'Your library', 'More']);
		await navigation.getByRole('button', { name: 'Search', exact: true }).press('Shift+F10');
		await expect(page.getByRole('menuitem', { name: 'Navigation Dock' })).toHaveCount(0);
		await page.getByRole('menuitem', { name: 'Customize Sidebar…' }).click();
		await dialog.getByRole('button', { name: 'Code', exact: true }).click();
		await expect(dialog.locator('[data-action-id="sessions.newSession"]')).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Discussions', exact: true }).click();
		await expect(dialog).toBeHidden();
		await expect(page.locator('[data-part="editor"] .ash-contacts-directory')).toBeVisible();
		await expect(items).toHaveText(['New Session', 'Search', 'Discussions', 'Projects', 'Customize', 'More']);
	});

	test('More can restore the sidebar after every optional item is unpinned', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const navigation = page.locator('.ash-sessions-navigation');
		const more = navigation.getByRole('button', { name: 'More', exact: true });
		const dialog = page.getByRole('dialog', { name: 'Customize Sidebar', exact: true });
		await more.press('Enter');
		const pins = dialog.getByRole('button', { name: /^Unpin .* from Sidebar$/ });
		for (let remaining = await pins.count(); remaining > 0; remaining--) await pins.first().click();
		await page.keyboard.press('Escape');
		await expect(more).toBeFocused();
		await expect(navigation.locator('.ash-sessions-activity-item .ash-button-label')).toHaveText(['New Chat', 'More']);
		await more.press('Enter');
		await dialog.getByRole('button', { name: 'Pin Search to Sidebar', exact: true }).click();
		await page.keyboard.press('Escape');
		await expect(navigation.locator('.ash-sessions-activity-item .ash-button-label')).toHaveText(['New Chat', 'Search', 'More']);
	});

	test('previews the sidebar without moving the conversation and pins it in place', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const sidebar = page.locator('[data-part="sidebar"]');
		const conversation = page.locator('[data-part="sessions"]');
		const show = page.getByRole('button', { name: 'Show sidebar', exact: true });
		const hide = page.getByRole('button', { name: 'Hide sidebar', exact: true });
		const modes = page.locator('.ash-window-mode-control');
		const pinnedModes = await modes.boundingBox();
		const pinned = await sidebar.boundingBox();
		const expanded = await conversation.boundingBox();
		await hide.click();
		await conversation.hover();
		await expect(sidebar).toBeHidden();
		const collapsed = await conversation.boundingBox();
		await show.hover();
		await expect(sidebar).toBeVisible();
		await modes.hover();
		await expect.poll(() => modes.boundingBox()).toEqual(pinnedModes);
		await sidebar.hover();
		await expect.poll(() => sidebar.boundingBox()).toEqual(pinned);
		await page.screenshot({ path: browserTests.info.outputPath('sidebar-peek.png') });
		expect(await conversation.boundingBox()).toEqual(collapsed);
		await conversation.hover();
		await expect(sidebar).toBeHidden();
		await show.hover();
		await expect(sidebar).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sidebar).toBeHidden();
		await conversation.hover();
		await show.hover();
		await expect(sidebar).toBeVisible();
		await show.click();
		await expect(hide).toBeVisible();
		await conversation.hover();
		await expect(sidebar).toBeVisible();
		expect(await sidebar.boundingBox()).toEqual(pinned);
		expect(await modes.boundingBox()).toEqual(pinnedModes);
		await expect.poll(() => conversation.boundingBox()).toEqual(expanded);
		await page.screenshot({ path: browserTests.info.outputPath('sidebar-pinned.png') });

		await page.emulateMedia({ reducedMotion: 'reduce' });
		await hide.click();
		await conversation.hover();
		await show.hover();
		await expect(sidebar).toBeVisible();
		expect(await sidebar.boundingBox()).toEqual(pinned);
		await conversation.hover();
		await expect(sidebar).toBeHidden();
	});

	test('sidebar preview shares the floating background with its titlebar until docked', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const sidebar = page.locator('[data-part="sidebar"]');
		const band = page.locator('.ash-sessions-sidebar-band');
		const overlay = page.locator('.ash-sessions-sidebar-peek');
		const show = page.getByRole('button', { name: 'Show sidebar', exact: true });
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await page.locator('[data-part="sessions"]').hover();
		await show.hover();
		await expect(sidebar).toBeVisible();

		const expectBackground = async (color: string) => {
			await expect(band).toHaveCSS('background-color', color);
			await expect(overlay).toHaveCSS('background-color', color);
			await expect(sidebar).toHaveCSS('background-color', color);
			await expect(sidebar.locator('.ash-sessions-list:visible')).toHaveCSS('background-color', color);
		};
		for (const [theme, color] of [
			['ash-dark', 'rgb(31, 31, 30)'],
			['ash-high-contrast-dark', 'rgb(0, 0, 0)'],
			['ash-high-contrast-light', 'rgb(255, 255, 255)'],
			['ash-light', 'rgb(255, 255, 255)'],
		] as const) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expectBackground(color);
			if (theme.includes('high-contrast')) {
				await expect(overlay).toHaveCSS('box-shadow', 'none');
				await expect(band).toHaveCSS('border-right-color', await sidebar.evaluate(element => getComputedStyle(element).borderRightColor));
			} else {
				await expect(overlay).not.toHaveCSS('box-shadow', 'none');
			}
		}
		await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('workbench.colorCustomizations', {
			'menu.background': '#fff5e9', 'sideBar.background': '#ebeff4',
		}));
		await expectBackground('rgb(255, 245, 233)');
		await show.click();
		await expect(sidebar).toHaveCSS('background-color', 'rgb(235, 239, 244)');
		await expect(band).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
	});

	test('sidebar preview keeps the account menu anchor and restores keyboard focus on Escape', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const sidebar = page.locator('[data-part="sidebar"]');
		const show = page.getByRole('button', { name: 'Show sidebar', exact: true });
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await page.locator('[data-part="sessions"]').hover();
		await show.hover();
		const accounts = sidebar.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.click();
		const menu = page.locator('.ash-sessions-account-menu');
		await menu.getByRole('menuitem', { name: 'Open IDE', exact: true }).hover();
		await expectAccountMenuAlignment(menu, accounts);
		await expect(sidebar).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(menu).toBeHidden();
		await expect(accounts).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(sidebar).toBeHidden();
		await expect(show).toBeFocused();
	});

	test('sidebar preview retains the Inbox dialog until Escape returns focus', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const sidebar = page.locator('[data-part="sidebar"]');
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await page.locator('[data-part="sessions"]').hover();
		await page.getByRole('button', { name: 'Show sidebar', exact: true }).hover();
		const inbox = sidebar.getByRole('button', { name: /^Inbox/ });
		await inbox.click();
		const panel = page.getByRole('dialog', { name: 'Inbox', exact: true });
		await panel.hover();
		await expect(panel).toBeVisible();
		await expect(sidebar).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(inbox).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(sidebar).toBeHidden();
	});

	test('narrow sidebar stays open on click and docks when space returns', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		const sidebar = page.locator('[data-part="sidebar"]');
		const conversation = page.locator('[data-part="sessions"]');
		const show = page.getByRole('button', { name: 'Show sidebar', exact: true });
		const hide = page.getByRole('button', { name: 'Hide sidebar', exact: true });
		await page.clock.install();
		await hide.click();
		await page.setViewportSize({ width: 470, height: 720 });
		await page.mouse.move(445, 380);
		await expect(sidebar).toBeHidden();
		await show.hover();
		await expect(sidebar).toBeVisible();
		await show.click();
		await expect(hide).toBeVisible();
		await page.mouse.move(445, 380);
		await page.clock.runFor(400);
		await expect(sidebar).toBeVisible();
		await expect(sidebar).toHaveCSS('background-color', 'rgb(255, 255, 255)');
		expect((await conversation.boundingBox())!.x).toBe(0);
		// The reveal animation runs on the compositor, independently of the page clock.
		await expect.poll(async () => (await sidebar.boundingBox())?.x).toBe(0);
		const accounts = sidebar.getByRole('button', { name: 'Accounts', exact: true });
		await accounts.press('Enter');
		await expectAccountMenuAlignment(page.locator('.ash-sessions-account-menu'), accounts);
		await page.keyboard.press('Escape');
		await expect(accounts).toBeFocused();
		await page.setViewportSize({ width: 1280, height: 720 });
		await expect(accounts).toBeFocused();
		await expect.poll(async () => (await conversation.boundingBox())!.x).toBeGreaterThan(0);
		await expect(hide).toBeVisible();
		await expect(sidebar).toBeVisible();
		await expect(sidebar).toHaveCSS('background-color', 'rgb(245, 243, 240)');

		await page.setViewportSize({ width: 470, height: 720 });
		await expect(show).toBeVisible();
		await show.press('Enter');
		await expect(hide).toBeVisible();
		await expect(sidebar).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sidebar).toBeHidden();
		await expect(show).toBeVisible();
		await page.setViewportSize({ width: 1280, height: 720 });
		await expect(sidebar).toBeHidden();
	});

	test('restores the Projects page after toggling the sidebar', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const activityNavigation = page.locator('.ash-sessions-activity-content');
		const projects = activityNavigation.getByRole('button', { name: 'Projects', exact: true });
		const chatMode = page.locator('.ash-window-mode-control').getByRole('button', { name: 'Ash', exact: true });
		const projectsPage = page.locator('.ash-projects');
		const chats = page.locator('[data-part="sidebar"] .ash-sessions-list:visible');
		await expect(chats).toBeVisible();
		const list = await chats.elementHandle();
		await projects.click();
		await expect(page.locator('[data-part="editor"] .ash-projects-view')).toBeVisible();
		expect(await chats.evaluate((element, before) => element === before, list)).toBe(true);
		await expect(projectsPage).toBeVisible();
		await expect(chatMode).toHaveAttribute('aria-pressed', 'true');
		await expect(projects.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'projects');
		await projects.click();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(activityNavigation.getByRole('button', { name: 'More', exact: true })).toBeVisible();
		await expect(page.locator('.ash-window-mode-control')).toBeVisible();
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await expect(activityNavigation).toBeHidden();
		await expect(projectsPage).toBeVisible();
		await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(projectsPage).toBeVisible();
	});

	test('New uses a plus in the sidebar across Chat and Code', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const button = page.locator('[data-action-id="sessions.newSession"] button');
		const icon = button.locator('.ash-icon');
		await expect(button).toHaveAttribute('aria-current', 'page');
		await expect(button).toHaveCSS('font-size', '14px');
		await expect(button).toHaveCSS('font-weight', '400');
		await expect(icon).toHaveAttribute('data-ash-icon-id', 'add-large');
		const projects = page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true });
		await projects.click();
		await expect(projects).toHaveAttribute('aria-current', 'page');
		await expect(projects.locator('.ash-icon')).toHaveAttribute('data-ash-icon-id', 'projects');
		await expect(button).not.toHaveAttribute('aria-current');
		await expect(icon).toHaveAttribute('data-ash-icon-id', 'add-large');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await expect(button).toHaveAccessibleName('New Session');
		await expect(icon).toHaveAttribute('data-ash-icon-id', 'add-large');
	});

	for (const [label, selector] of [['Projects', '.ash-projects-view'], ['Your library', '.ash-library-home']]) test(`Top navigation retains the chat list when opening ${label} and returning through a saved chat`, async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat&sidebarGroups&projectPicker&pinnedProject=search-project');
		const sidebar = page.locator('[data-part="sidebar"]');
		const chat = sidebar.getByRole('button', { name: 'Task from Host B', exact: true });
		const groupStyle = (group: string) => sidebar.locator(`[data-section="${group}"] > h3 .ash-sessions-list-section-label`).evaluate(label => {
			const { fontSize, fontWeight, color } = getComputedStyle(label);
			const leading = label.previousElementSibling ?? label;
			const left = leading.getBoundingClientRect().left - label.closest('[data-part="sidebar"]')!.getBoundingClientRect().left;
			return { fontSize, fontWeight, color, left };
		});
		const heading = await groupStyle('recent');
		expect(heading).toMatchObject({ fontSize: '13px', fontWeight: '500', left: 18 });
		expect(await groupStyle('project:search-project')).toEqual({ fontSize: '14px', fontWeight: '400', color: heading.color, left: 16 });
		await expect(chat).toBeVisible();
		await sidebar.locator('.ash-sessions-activity-host.top').getByRole('button', { name: label, exact: true }).click();
		const home = page.locator(`[data-part="editor"] ${selector}`);
		await expect(home.getByRole('button', { name: label === 'Projects' ? 'Search project fixture' : 'Docs', exact: true })).toBeVisible();
		await expect(sidebar.locator('.ash-pane-composite-title')).toBeHidden();
		await expect(chat).toBeVisible();
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await expect(home).toBeVisible();
		await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
		await chat.click();
		await expect(home).toBeHidden();
		await expect(page.locator('[data-part="sessions"]')).toBeVisible();
		await expect(chat).toHaveAttribute('aria-current', 'page');
		await expect(sidebar.locator('[data-action-id="sessions.newSession"] button')).not.toHaveAttribute('aria-current');
	});

	test('Top navigation keeps search reachable when collapsed and scrolls above the sidebar list', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const top = page.locator('.ash-sessions-activity-host.top');
		const search = top.getByRole('button', { name: 'Search', exact: true });
		const titleSearch = page.locator('[data-part="titlebar"] [data-action-id="sessions.search"] button');
		await expect(titleSearch).toBeHidden();
		await search.press('Enter');
		await expect(page.locator('.ash-sessions-search-dialog')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(search).toBeFocused();
		await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click();
		await expect(titleSearch).toBeVisible();
		await page.getByRole('button', { name: 'Show sidebar', exact: true }).click();
		await expect(titleSearch).toBeHidden();
		await page.setViewportSize({ width: 1100, height: 330 });
		await expect.poll(() => top.evaluate(host => host.scrollHeight > host.clientHeight)).toBe(true);
		await search.press('End');
		const more = top.getByRole('button', { name: 'More', exact: true });
		await expect(more).toBeFocused();
		await expect(more).toBeInViewport({ ratio: 1 });
		await expect(page.locator('.ash-sessions-list:visible')).toBeInViewport();
		await expect(page.getByRole('button', { name: 'Accounts', exact: true })).toBeInViewport();
	});

	test('shows the selected activity and keyboard focus across themes', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog');
		const activityNavigation = page.locator('.ash-sessions-activity-content');
		const projects = activityNavigation.getByRole('button', { name: 'Projects', exact: true });
		const chat = activityNavigation.getByRole('button', { name: 'New Chat', exact: true });
		await expect(page.locator('.ash-sessions-list[data-mode="chat"]')).toBeVisible();
		await expect(page.locator('.ash-sessions-list [data-item^="untitled:"]')).toHaveCount(0);
		await page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor .stanza-editor').getByRole('textbox').focus();
		await page.keyboard.insertText('Navigation draft');
		const current = activityNavigation.locator('[aria-current="page"]');
		await expect(current).toHaveCount(1);
		await expect(chat).toHaveAttribute('aria-current', 'page');
		await expect(chat).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
		await expect(page.locator('.ash-sessions-list [data-item^="untitled:"]')).toHaveCount(0);
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(page.locator('html')).toHaveAttribute('data-color-theme', theme);
			await chat.click();
			await page.mouse.move(400, 180);
			await expect(current).toHaveCount(1);
			await expect(chat).toHaveAttribute('aria-current', 'page');
			const chatBackground = await chat.evaluate(element => getComputedStyle(element).backgroundColor);
			await chat.hover();
			if (theme.includes('high-contrast')) await expect(chat).toHaveCSS('outline-style', 'solid');
			else expect(chatBackground).not.toBe('rgba(0, 0, 0, 0)');
			await expect(chat).toHaveCSS('background-color', chatBackground);
			await projects.hover();
			await expect(projects).not.toHaveAttribute('aria-current');
			const rowHover = await projects.evaluate(element => getComputedStyle(element).backgroundColor);
			const add = activityNavigation.getByRole('button', { name: 'New project', exact: true });
			await add.hover();
			await expect(projects).toHaveCSS('background-color', rowHover);
			await chat.press('ArrowDown');
			const search = activityNavigation.getByRole('button', { name: 'Search', exact: true });
			await expect(search).toBeFocused();
			await search.press('ArrowDown');
			await expect(projects).toBeFocused();
			await expect(chat).toHaveAttribute('aria-current', 'page');
			if (theme.includes('high-contrast')) {
				await expect(projects).toHaveCSS('outline-style', 'solid');
			}
			await projects.click();
			await expect(page.locator('.ash-projects')).toBeVisible();
			await expect(current).toHaveCount(1);
			await expect(projects).toHaveAttribute('aria-current', 'page');
			await page.mouse.move(400, 180);
			const selectedBackground = await projects.evaluate(element => getComputedStyle(element).backgroundColor);
			if (theme.includes('high-contrast')) await expect(projects).toHaveCSS('outline-style', 'solid');
			else expect(selectedBackground).not.toBe('rgba(0, 0, 0, 0)');
			await add.hover();
			await expect(projects).toHaveCSS('background-color', selectedBackground);
			await expect(activityNavigation).toBeVisible();
		}
	});

	test('navigation context menus highlight their row and respect pointer and keyboard anchors', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'artifacts&locale=en');
		const sidebar = page.locator('[data-part="sidebar"]');
		const item = sidebar.getByRole('button', { name: 'Your library', exact: true });
		const idle = await item.evaluate(node => getComputedStyle(node).backgroundColor);
		await item.hover();
		await expect(item).not.toHaveCSS('background-color', idle);
		const highlight = await item.evaluate(node => getComputedStyle(node).backgroundColor);
		const button = (await item.boundingBox())!;
		await item.click({ button: 'right', position: { x: 40, y: 14 } });
		const menu = page.getByRole('menu');
		await expect(menu).toBeVisible();
		const pointerMenu = (await menu.locator('..').boundingBox())!;
		expect(Math.abs(pointerMenu.x - (button.x + 40))).toBeLessThanOrEqual(1);
		expect(Math.abs(pointerMenu.y - (button.y + 14))).toBeLessThanOrEqual(1);
		await page.mouse.move(800, 400);
		await expect(item).toHaveCSS('background-color', highlight);
		await page.keyboard.press('Escape');
		await expect(item).toHaveCSS('background-color', idle);
		await item.press('Shift+F10');
		await expect(menu).toBeVisible();
		const bounds = (await sidebar.boundingBox())!;
		const keyboardMenu = (await menu.locator('..').boundingBox())!;
		expect(keyboardMenu.x).toBeCloseTo(bounds.x + bounds.width + 4, 0);
		await expect(item).toHaveCSS('background-color', highlight);
		await page.keyboard.press('Escape');
		await expect(item).toBeFocused();
		await expect(item).toHaveCSS('background-color', idle);
	});

	test('customizes sidebar in Chinese from the navigation context menu', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'catalog&locale=zh-CN');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: '搜索', exact: true }).click({ button: 'right' });
		await page.getByRole('menuitem', { name: '自定义侧边栏…' }).click();
		const dialog = page.getByRole('dialog', { name: '自定义侧边栏', exact: true });
		await dialog.getByRole('button', { name: '代码', exact: true }).click();
		await expect(dialog.getByRole('button', { name: '讨论', exact: true })).toBeVisible();
		await expect(dialog.getByRole('button', { name: '恢复默认布局' })).toBeVisible();
	});
});
