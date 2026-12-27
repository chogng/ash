import { expect } from '@playwright/test';
import { suite, setup, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { Editor } from '../../../../../../../test/automation/editor.js';

suite('Sessions list toolbar', () => {
	const browser = useBrowserTests();

	test('empty Chat and Code lists keep only Recents and its list actions', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		for (const mode of ['chat', 'code']) {
			if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
			await expect(list.getByRole('tree')).toHaveAttribute('aria-busy', 'false');
			await expect(list.getByRole('heading', { level: 3 })).toHaveText(['Recents']);
			const recents = list.locator('[data-section="recent"]');
			await expect(recents.getByRole('toolbar').getByRole('button')).toHaveCount(1);
			const more = recents.getByRole('button', { name: mode === 'chat' ? 'More Chat Actions' : 'More Sessions Actions' });
			const row = list.getByRole('treeitem').filter({ has: page.locator('[data-section="recent"]') });
			const idle = await row.evaluate(element => getComputedStyle(element).backgroundColor);
			await recents.hover();
			await more.click();
			await expect(page.getByRole('menuitem', { name: 'Group By Projects', exact: true })).toBeVisible();
			const sidebar = (await page.locator('[data-part="sidebar"]').boundingBox())!;
			const trigger = (await more.boundingBox())!;
			const popup = (await page.locator('.ash-context-view-menu:visible').boundingBox())!;
			expect(popup.x).toBeCloseTo(sidebar.x + sidebar.width + 4, 0);
			expect(popup.y).toBeCloseTo(trigger.y, 0);
			await page.getByRole('menuitem', { name: 'Find in Sessions', exact: true }).hover();
			await expect(row).not.toHaveCSS('background-color', idle);
			await expect(more).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
			await expect(row).toHaveCSS('background-color', idle);
		}
	});

	for (const mode of ['chat', 'code']) {
		test(`${mode} aligns plain Recents and Pinned titles and omits icon customization`, async () => {
			const { page } = browser;
			await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&locale=en');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
			const chat = list.locator('.ash-sessions-list-row').filter({ hasText: 'Task from Host B' });
			const title = chat.locator('.ash-sessions-list-label');
			await expect(chat).toHaveAttribute('data-parent-section', 'recent');
			const start = (await list.locator('[data-section="recent"] .ash-sessions-list-section-label').boundingBox())!.x;
			for (const [section, action] of [['recent', 'Pin'], ['pinned', 'Unpin']]) {
				await expect(chat).toHaveAttribute('data-parent-section', section);
				await expect(chat.locator('.ash-session-leading-icon')).toHaveCount(0);
				expect((await title.boundingBox())!.x).toBeCloseTo(start, 0);
				await chat.hover();
				const toolbar = chat.locator('.ash-sessions-list-actions');
				await expect(toolbar.getByRole('button')).toHaveCount(1);
				await toolbar.getByRole('button', { name: 'More actions', exact: true }).click();
				await expect(page.getByRole('menuitem', { name: action, exact: true })).toBeVisible();
				await expect(page.getByRole('menuitem', { name: 'Change icon', exact: true })).toHaveCount(0);
				await page.getByRole('menuitem', { name: action, exact: true }).click();
			}
			await expect(chat).toHaveAttribute('data-parent-section', 'recent');
			await chat.locator('.ash-sessions-list-item').press('Shift+F10');
			await expect(page.getByRole('menuitem', { name: 'Pin', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Change icon', exact: true })).toHaveCount(0);
			await page.keyboard.press('Escape');
		});
	}

	test('pinning the only project replaces Projects with Pinned and keeps empty Recents', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&codeProjectEdit&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const headings = list.locator('.ash-sessions-list-section > h3');
		const project = list.getByRole('button', { name: 'Code project', exact: true });
		const create = list.getByRole('button', { name: 'Create project', exact: true });
		await expect(headings).toHaveText(['Projects', 'Recents']);
		await expect(create).toBeVisible();
		await project.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(headings).toHaveText(['Pinned', 'Recents']);
		await expect(create).toHaveCount(0);
		await expect(list.locator('[data-section="recent"]').getByRole('button', { name: 'More Sessions Actions' })).toBeVisible();
		await project.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(headings).toHaveText(['Projects', 'Recents']);
		await expect(create).toBeVisible();
	});

	test('Code scopes results by workspace and resets without altering project membership', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const more = list.getByRole('button', { name: 'More Sessions Actions', exact: true });
		const hostB = list.getByRole('button', { name: 'Task from Host B', exact: true }).first();
		await expect(hostB).toBeVisible();
		await more.press('Enter');
		await page.getByRole('menuitem', { name: 'Workspace All Workspaces', exact: true }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: /host-a$/ }).click();
		await expect(hostB).toHaveCount(0);
		await expect(list.locator('[data-parent-project-id]').getByRole('button', { name: 'Task from Host A', exact: true })).toBeVisible();
		await more.press('Enter');
		await page.getByRole('menuitem', { name: 'Reset Filters', exact: true }).click();
		await expect(hostB).toBeVisible();
		const notice = list.locator('.ash-sessions-list-notification');
		await expect(notice).toBeVisible();
		await notice.getByRole('button', { name: /^Undo/ }).press('Enter');
		await expect(hostB).toHaveCount(0);
		await expect(notice).toHaveCount(0);
		await more.press('Enter');
		await page.getByRole('menuitem', { name: 'Reset Filters', exact: true }).click();
		await notice.getByRole('button', { name: 'Dismiss' }).press('Escape');
		await expect(notice).toHaveCount(0);
		await expect(hostB).toBeVisible();
	});

	test('list find reveals matching collapsed descendants without changing stored expansion', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const project = list.getByRole('button', { name: 'Search project fixture', exact: true });
		const conversation = list.locator('[data-parent-project-id]').getByRole('button', { name: 'Task from Host A', exact: true });
		await expect(conversation).toBeVisible();
		const guide = list.locator('.ash-tree-row:has([data-parent-project-id])').filter({ hasText: 'Task from Host A' }).locator('.ash-tree-indent-guide').last();
		await expect(guide).toBeVisible();
		await project.press('ArrowLeft');
		await expect(conversation).toHaveCount(0);
		await project.press('ControlOrMeta+f');
		const input = list.locator('.ash-tree-find-widget input');
		await expect(input).toBeFocused();
		await input.fill('fixture tásk');
		await expect(conversation).toBeVisible();
		await expect(project).toHaveAttribute('aria-expanded', 'true');
		await input.fill('nonexistent-123');
		await expect(conversation).toHaveCount(0);
		await input.press('Escape');
		await expect(input).toBeHidden();
		await expect(project).toHaveAttribute('aria-expanded', 'false');
		await expect(conversation).toHaveCount(0);
	});

	test('keeps actions visible on devices without hover', async () => {
		const { page } = browser;
		const session = await page.context().newCDPSession(page);
		try {
			await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
			await page.goto('/sessions.html?catalog&search&locale=en');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
			const toolbar = page.locator('[data-section="projects"]').getByRole('toolbar', { name: 'Chat List Actions', exact: true });
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(toolbar).toHaveCSS('pointer-events', 'auto');
		} finally {
			await session.detach();
		}
	});

	test('tapping a session status selects the row before More can open on touch', async () => {
		const { page } = browser;
		const session = await page.context().newCDPSession(page);
		try {
			await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
			await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&projectNeedsInput&locale=en');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
			await list.getByRole('button', { name: 'Task from Host B', exact: true }).click();
			const row = list.locator('.ash-sessions-list-row[data-parent-project-id="search-project"]');
			const item = row.locator('.ash-sessions-list-item');
			const status = row.locator('.ash-sessions-list-status');
			const toolbar = row.locator('.ash-sessions-list-actions');
			await expect(item).toHaveAttribute('aria-current', 'false');
			await expect(status).toHaveCSS('opacity', '1');
			await expect(toolbar).toHaveCSS('pointer-events', 'none');
			const { x, y, width, height } = (await status.boundingBox())!;
			const tap = async () => {
				await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
				await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			};
			await tap();
			await expect(item).toHaveAttribute('aria-current', 'page');
			await expect(page.getByRole('menu')).toHaveCount(0);
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(toolbar).toHaveCSS('pointer-events', 'auto');
			await tap();
			await expect(page.getByRole('menu')).toBeVisible();
		} finally {
			await session.detach();
		}
	});

	test('project and conversation menus open below More and keep their row highlighted', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto('/sessions.html?multiHost&search&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const sidebar = page.locator('[data-part="sidebar"]');
		const project = sidebar.locator('[data-tree-id="section:project:search-project"]');
		const chat = sidebar.locator('.ash-sessions-list-row').filter({ hasText: 'Task from Host B' });
		for (const [row, name] of [[project, 'More project actions'], [chat, 'More actions']] as const) {
			const more = row.getByRole('button', { name, exact: true });
			const idle = await row.evaluate(node => getComputedStyle(node).backgroundColor);
			await row.hover();
			await expect(row).not.toHaveCSS('background-color', idle);
			const highlight = await row.evaluate(node => getComputedStyle(node).backgroundColor);
			await more.click();
			const menu = page.getByRole('menu');
			await expect(menu).toBeFocused();
			const popup = (await menu.locator('..').boundingBox())!;
			const trigger = (await more.boundingBox())!;
			expect(popup.y).toBeCloseTo(trigger.y + trigger.height + 4, 0);
			expect(popup.x + popup.width).toBeCloseTo(trigger.x + trigger.width, 0);
			await menu.getByRole('menuitem').first().hover();
			await expect(row).toHaveCSS('background-color', highlight);
			await expect(more).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(more).toHaveAttribute('aria-expanded', 'true');
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
			await expect(more).toHaveAttribute('aria-expanded', 'false');
		}
	});

	test('the project menu keeps a visible divider when the theme has a transparent contrast border', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const project = page.locator('.ash-sessions-list:visible').getByRole('treeitem', { name: 'Search project fixture', exact: true });
		await page.addStyleTag({ content: '.ash-sessions-window { --ash-contrastBorder: transparent; }' });
		await project.hover();
		await project.getByRole('button', { name: 'More project actions', exact: true }).click();
		const menu = page.getByRole('menu');
		const divider = menu.getByRole('separator');
		await expect(divider).toBeVisible();
		const edit = (await menu.getByRole('menuitem', { name: 'Edit', exact: true }).boundingBox())!;
		const archive = (await menu.getByRole('menuitem', { name: 'Archive', exact: true }).boundingBox())!;
		const line = (await divider.boundingBox())!;
		expect(line.y).toBeGreaterThan(edit.y + edit.height);
		expect(line.y + line.height).toBeLessThan(archive.y);
		await expect(divider).toHaveCSS('border-bottom-style', 'solid');
		expect(await divider.evaluate(element => getComputedStyle(element).borderBottomColor)).not.toBe('rgba(0, 0, 0, 0)');
	});

	test('collapsed projects show the pending session status across themes', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&projectNeedsInput&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const project = list.getByRole('button', { name: 'Search project fixture', exact: true });
		const status = project.locator('.ash-sessions-list-project-status .ash-icon');
		await expect(project).toHaveAttribute('aria-expanded', 'true');
		const row = list.locator('[data-parent-project-id="search-project"].ash-sessions-list-row');
		const pending = row.locator('.ash-sessions-list-status');
		await expect(pending).toHaveCSS('opacity', '1');
		await row.locator('.ash-sessions-list-item').press('Shift+F10');
		await expect(page.getByRole('menu')).toBeVisible();
		await expect(pending).toHaveCSS('opacity', '0');
		await page.keyboard.press('Escape');
		await expect(row.locator('.ash-sessions-list-actions')).toHaveCSS('opacity', '1');
		await project.press('ArrowLeft');
		await expect(project).toHaveAccessibleDescription(/Needs input/);
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect(status).toBeVisible();
			const bounds = (await project.boundingBox())!;
			const icon = (await status.boundingBox())!;
			expect(icon.x + icon.width).toBeLessThanOrEqual(bounds.x + bounds.width);
		}
		await project.press('ArrowRight');
		await expect(status).toHaveCount(0);
		await expect(project).not.toHaveAccessibleDescription(/Needs input/);
		await expect(project).toBeFocused();
	});

	for (const locale of ['en', 'zh-CN']) {
		const chinese = locale === 'zh-CN';
		const projectsName = chinese ? '项目' : 'Projects';
		const recentsName = chinese ? '最近' : 'Recents';
		const moreName = chinese ? '更多会话操作' : 'More Sessions Actions';
		const createName = chinese ? '创建项目' : 'Create project';

		test(`centers single-character shortcuts and submenu arrows on the same axis (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const row = page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true });
			await row.click({ button: 'right' });
			const menu = page.getByRole('menu');
			const shortcuts = menu.locator('.ash-menu-keybinding kbd');
			const copy = menu.getByRole('menuitem', { name: chinese ? '复制' : 'Copy', exact: true });
			await expect(shortcuts).toHaveText(['P', 'R', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
			const arrow = (await copy.locator('.ash-submenu-indicator > .ash-icon').boundingBox())!;
			// Measure the rendered text, since the delete glyph can be wider than its slot.
			const centers = await shortcuts.evaluateAll(keys => keys.filter(key => key.textContent.length === 1).map(key => {
				const range = document.createRange();
				range.selectNodeContents(key);
				const bounds = range.getBoundingClientRect();
				return bounds.left + bounds.width / 2;
			}));
			for (const center of centers) expect(center).toBeCloseTo(arrow.x + arrow.width / 2, 0);
		});

		test(`opens the matching draft above Projects when switching from Chat to Code (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?catalog&search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const list = page.locator('.ash-sessions-list:visible');
			const chat = chinese ? '新建聊天' : 'New Chat';
			const session = chinese ? '新建会话' : 'New Session';
			for (const mode of ['chat', 'code']) {
				if (mode === 'code') {
					await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
				}
				const navigation = page.locator('.ash-sessions-activity-content');
				const create = navigation.getByRole('button', { name: mode === 'chat' ? chat : session, exact: true });
				await expect(navigation.getByRole('button', { name: mode === 'chat' ? session : chat, exact: true })).toHaveCount(0);
				await expect(list.locator('.ash-sessions-list-items').getByRole('treeitem', { name: mode === 'chat' ? chat : session, exact: true })).toHaveCount(0);
				const icon = create.locator('[data-ash-icon-id="add"]');
				await expect(icon).toBeVisible();
				await expect(icon).toHaveCSS('font-size', '20px');
				const projectIcon = list.locator('[data-project-id="search-project"] .ash-sessions-list-project-icon > .ash-icon:visible');
				await expect(projectIcon).toHaveCSS('font-size', '20px');
				expect((await create.boundingBox())!.y).toBeLessThan((await list.locator('[data-section="projects"]').boundingBox())!.y);
				const bounds = (await list.boundingBox())!;
				await page.screenshot({
					animations: 'disabled',
					path: browser.info.outputPath(`new-${mode}-${locale}.png`),
					clip: { x: 0, y: 0, width: bounds.x + bounds.width, height: bounds.y + 180 },
				});
				const resting = await create.boundingBox();
				const shortcut = create.locator('.ash-sessions-activity-shortcut');
				await expect(create).toHaveAccessibleDescription(/N$/iu);
				await create.hover();
				await expect(shortcut).toBeVisible();
				await expect(shortcut).toHaveText(/N$/iu);
				expect(await create.boundingBox()).toEqual(resting);
				await page.mouse.move(0, 0);
				await expect(shortcut).toBeHidden();
				await create.focus();
				await page.keyboard.press('ArrowDown');
				await expect(create).not.toBeFocused();
				await page.keyboard.press('ArrowUp');
				await expect(create).toBeFocused();
				if (mode === 'chat') await create.press('Enter');
				else await create.click();
				const input = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-editor').getByRole('textbox');
				await expect(input).toBeFocused();
				await create.press('ControlOrMeta+Alt+n');
				await expect(input).toBeFocused();

				// Constrain only the tree so a single fixture project can exercise scrolling.
				const tree = list.locator('.ash-sessions-list-items');
				await tree.evaluate(element => { element.style.maxHeight = '48px'; });
				const viewport = tree.locator(':scope > .ash-scrollbar-viewport');
				const before = await create.boundingBox();
				await viewport.evaluate(element => { element.scrollTop = element.scrollHeight; });
				await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
				expect(await create.boundingBox()).toEqual(before);
				await tree.evaluate(element => element.style.removeProperty('max-height'));
			}
		});

		test(`folds project rows from the heading toolbar (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&sidebarGroups&projectPicker&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await expect(page.locator('.ash-sessions-list[data-mode="chat"]:visible').getByRole('button', { name: 'Search project fixture', exact: true })).toBeVisible();
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
			const projects = list.locator('[data-section="projects"]');
			const toggle = projects.getByRole('button', { name: projectsName, exact: true });
			const toolbar = projects.getByRole('toolbar');
			const project = list.getByRole('button', { name: 'Search project fixture', exact: true });
			const conversation = list.locator('[data-parent-project-id]').getByRole('button', { name: 'Task from Host A', exact: true });
			const collapse = toolbar.getByRole('button', { name: chinese ? '收起所有项目' : 'Collapse All Projects', exact: true });
			const expand = toolbar.getByRole('button', { name: chinese ? '展开所有项目' : 'Expand All Projects', exact: true });
			const more = toolbar.getByRole('button', { name: moreName, exact: true });

			await expect(conversation).toBeVisible();
			await more.focus();
			await page.keyboard.press('ArrowLeft');
			await expect(collapse).toBeFocused();
			await expect(collapse).toHaveAttribute('aria-pressed', 'true');
			await expect(collapse.locator('[data-ash-icon-id="fold"]')).toBeVisible();
			const bounds = (await collapse.boundingBox())!;
			expect(bounds).toMatchObject({ width: 24, height: 24 });
			expect((await more.boundingBox())!.x - bounds.x - bounds.width).toBeCloseTo(4);
			await page.keyboard.press('Enter');
			await expect(expand).toBeFocused();
			await expect(expand).toHaveAttribute('aria-pressed', 'false');
			await expect(expand.locator('[data-ash-icon-id="unfold"]')).toBeVisible();
			await expect(toggle).toHaveAttribute('aria-expanded', 'true');
			await expect(project).toHaveAttribute('aria-expanded', 'false');
			await expect(conversation).toHaveCount(0);
			await expect(list.locator('[data-parent-section="recent"]').getByRole('button', { name: 'Task from Host A', exact: true })).toBeVisible();

			await page.keyboard.press('Space');
			await expect(collapse).toBeFocused();
			await expect(conversation).toBeVisible();
			await project.press('ArrowLeft');
			await expect(expand).toBeVisible();
			await toggle.press('ArrowLeft');
			await expect(expand).toHaveCount(0);
			await expect(more).toBeVisible();
			await toggle.press('ArrowRight');
			await expect(project).toHaveAttribute('aria-expanded', 'false');
			await expect(expand).toBeVisible();

			const group = page.locator('.ash-sessions-list-menu').getByRole('menuitem', { name: chinese ? '分组方式 项目' : 'Group By Projects', exact: true });
			await more.press('Enter');
			await group.press('ArrowRight');
			await page.getByRole('menuitemradio', { name: chinese ? '平铺' : 'Flat List', exact: true }).press('Enter');
			const flatToolbar = list.locator('[data-section="recent"]').getByRole('toolbar');
			const flatMore = flatToolbar.getByRole('button', { name: moreName, exact: true });
			await expect(flatMore).toBeFocused();
			await expect(flatToolbar.getByRole('button')).toHaveCount(1);
		});

		for (const mode of ['chat', 'code']) {
			const toolbarName = mode === 'chat' ? (chinese ? '聊天列表操作' : 'Chat List Actions') : (chinese ? '会话列表操作' : 'Sessions List Actions');
			const moreName = mode === 'chat' ? (chinese ? '更多聊天操作' : 'More Chat Actions') : (chinese ? '更多会话操作' : 'More Sessions Actions');
			suite(`${mode} (${locale})`, () => {
				setup(async () => {
					const { page } = browser;
					await page.goto(`/sessions.html?catalog&search&locale=${locale}`);
					await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
					if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
					if (mode === 'code') {
						await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
					}
				});

				test('reveals New Session after More and focuses the project draft', async () => {
					const { page } = browser;
					const row = page.locator(`.ash-sessions-list[data-mode="${mode}"] [data-project-id="search-project"]`);
					const toolbar = row.getByRole('toolbar');
					const moreName = chinese ? '更多项目操作' : 'More project actions';
					const newName = mode === 'code' ? (chinese ? '在此项目中新建会话' : 'New session in this project')
						: (chinese ? '在此项目中新建聊天' : 'New chat in this project');
					const start = toolbar.getByRole('button', { name: newName, exact: true });
					await expect(toolbar).toHaveCSS('opacity', '0');
					await row.hover();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await expect(toolbar.getByRole('button')).toHaveCount(2);
					await expect(toolbar.getByRole('button').first()).toHaveAccessibleName(moreName);
					await expect(toolbar.getByRole('button').last()).toHaveAccessibleName(newName);
					await expect(start.locator('[data-ash-icon-id="add"]')).toBeVisible();
					await expect(start).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
					await start.hover();
					await expect(start).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
					expect(await start.boundingBox()).toMatchObject({ width: 24, height: 24 });
					await expect(start).toHaveCSS('border-radius', '6px');
					await page.mouse.move(0, 0);
					await row.getByRole('button', { name: 'Search project fixture', exact: true }).press('Tab');
					await expect(toolbar.getByRole('button').first()).toBeFocused();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await page.keyboard.press('Tab');
					await expect(start).toBeFocused();
					await page.keyboard.press('Enter');
					const composer = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-part');
					await expect(new Editor(composer).input).toBeFocused();
				});

				test('keeps actions beside the Projects heading after collapsing it', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[data-section="projects"]');
					const heading = projects.getByRole('heading', { level: 3, name: projectsName, exact: true });
					const toggle = projects.getByRole('button', { name: projectsName, exact: true });
					const projectRow = list.locator('[data-project-id="search-project"]');
					const title = page.locator('[data-part="sidebar"] .ash-pane-composite-title');
					const toolbar = projects.getByRole('toolbar', { name: toolbarName, exact: true });
					const more = toolbar.getByRole('button', { name: moreName, exact: true });
					const create = toolbar.getByRole('button', { name: createName, exact: true });

					await expect(title).toBeHidden();
					await expect(list.getByRole('heading', { level: 2 })).toHaveCount(0);
					await expect(heading).toBeVisible();
					await expect(title.locator('.ash-sessions-list-more')).toHaveCount(0);
					await expect(toolbar.getByRole('button')).toHaveCount(mode === 'code' ? 3 : 2);
					await page.mouse.move(0, 0);
					await expect(toolbar).toHaveCSS('opacity', '0');
					await expect(toolbar).toHaveCSS('pointer-events', 'none');
					await heading.hover();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await expect(toolbar).toHaveCSS('pointer-events', 'auto');
					await expect(create.locator('[data-ash-icon-id="add"]')).toBeVisible();
					await expect(toolbar.locator('[data-ash-icon-id="list-filter"]')).toBeVisible();
					await expect(more.locator('.ash-dropdown-menu-indicator')).toBeHidden();

					await toggle.click();
					await expect(toggle).toHaveAttribute('aria-expanded', 'false');
					await expect(projectRow).toHaveCount(0);
					await page.mouse.move(0, 0);
					await expect(toolbar).toHaveCSS('opacity', '0');
					const headingBounds = (await heading.boundingBox())!;
					const actionBounds = (await more.boundingBox())!;
					const createBounds = (await create.boundingBox())!;
					const sectionBounds = (await projects.boundingBox())!;
					expect(actionBounds.width).toBe(24);
					expect(actionBounds.height).toBe(24);
					expect(actionBounds.x - (headingBounds.x + headingBounds.width)).toBeCloseTo(4);
					expect(headingBounds.y + headingBounds.height / 2).toBeCloseTo(actionBounds.y + actionBounds.height / 2, 0);
					expect(sectionBounds.x + sectionBounds.width - (createBounds.x + createBounds.width)).toBeGreaterThanOrEqual(4);
					await heading.hover();
					for (const action of [more, create]) {
						await action.hover();
						await expect(action).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
						await expect(action).toHaveCSS('border-width', '0px');
						await expect(action).toHaveCSS('border-radius', '6px');
					}
				});

				test('the grouping menu keeps Projects highlighted while shielding it from hover and dismissal clicks', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[role="treeitem"][data-tree-id="section:projects"]');
					const toggle = projects.getByRole('button', { name: projectsName, exact: true });
					const more = projects.getByRole('button', { name: moreName, exact: true });
					const menu = page.getByRole('menu');

					const background = await projects.evaluate(row => getComputedStyle(row).backgroundColor);
					await toggle.hover();
					await expect(toggle).toHaveAttribute('aria-expanded', 'true');
					await expect(projects).not.toHaveCSS('background-color', background);
					const highlight = await projects.evaluate(row => getComputedStyle(row).backgroundColor);
					const { x, y, width, height } = (await toggle.boundingBox())!;
					await more.click();
					await expect(menu).toBeFocused();
					expect(await more.evaluate(button => button.matches(':hover'))).toBe(true);
					await expect(projects).toHaveCSS('background-color', highlight);
					await menu.getByRole('menuitem', { name: chinese ? '分组方式 项目' : 'Group By Projects', exact: true }).hover();
					await expect(page.getByRole('menuitemradio', { name: chinese ? '状态' : 'Status', exact: true })).toBeVisible();
					await page.mouse.move(x + width / 2, y + height / 2);
					expect(await projects.evaluate(row => row.matches(':hover'))).toBe(false);
					await expect(projects).toHaveCSS('background-color', highlight);
					await expect(page.locator('[role="menu"]:focus')).toHaveCount(1);
					await page.mouse.down();
					await page.mouse.up();
					await expect(menu).toHaveCount(0);
					await expect(toggle).toHaveAttribute('aria-expanded', 'true');
					await toggle.click();
					await expect(toggle).toHaveAttribute('aria-expanded', 'false');
				});

				test('expands and collapses the addressed section without moving focus', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[role="treeitem"][data-tree-id="section:projects"]');
					const projectRow = list.locator('[data-project-id="search-project"]');
					const more = page.locator('[data-part="sidebar"]').getByRole('button', { name: moreName, exact: true });
					const tree = list.getByRole('tree');
					await tree.press('End');
					await more.focus();
					await expect(projectRow).toBeVisible();
					const activeRow = await tree.getAttribute('aria-activedescendant');
					expect(activeRow).toBeTruthy();
					expect(activeRow).not.toBe(await projects.getAttribute('id'));
					await projects.dispatchEvent('keydown', { key: 'ArrowRight' });
					await expect(tree).toHaveAttribute('aria-activedescendant', activeRow!);
					for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowRight', 'ArrowRight']) {
						await projects.dispatchEvent('keydown', { key });
						const expanded = key === 'ArrowRight';
						await expect(projects).toHaveAttribute('aria-expanded', String(expanded));
						if (expanded) await expect(projectRow).toBeVisible();
						else await expect(projectRow).toHaveCount(0);
						await expect(more).toBeFocused();
					}
				});

				test('opens Global Search from the sidebar shortcut and title bar', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[data-section="projects"]');
					const projectRow = list.locator('[data-project-id="search-project"]');
					const toolbar = projects.getByRole('toolbar', { name: toolbarName, exact: true });
					const create = toolbar.getByRole('button', { name: createName, exact: true });
					const titlebar = page.locator('.ash-sessions-titlebar');
					const globalSearch = titlebar.getByRole('button', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
					const sidebarTitle = page.locator('[data-part="sidebar"] .ash-pane-composite-title');
					const searchDialog = page.locator('.ash-sessions-search-dialog');
					const globalSearchField = searchDialog.getByRole('combobox');

					await expect(sidebarTitle.locator('[data-ash-icon-id="search"]')).toHaveCount(0);
					await expect(globalSearch).toHaveCount(0);
					await expect(projectRow).toBeVisible();
					await create.press('ControlOrMeta+f');
					await expect(globalSearchField).toBeFocused();
					await expect(list.getByRole('searchbox')).toHaveCount(0);
					await globalSearchField.press('Escape');
					await expect(create).toBeFocused();
					await expect(projectRow).toBeVisible();

					await titlebar.getByRole('button', { name: chinese ? '隐藏侧边栏' : 'Hide sidebar', exact: true }).click();
					await expect(globalSearch).toBeVisible();
					await globalSearch.press('ControlOrMeta+f');
					await expect(searchDialog).toHaveCount(0);
					await globalSearch.press('Enter');
					await expect(globalSearchField).toBeFocused();
					await globalSearchField.press('Escape');
					await expect(globalSearch).toBeFocused();
				});

				test('navigates the grouping menu and returns focus as its button moves to Recents', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[data-section="projects"]');
					const toggle = projects.getByRole('button', { name: projectsName, exact: true });
					const toolbar = projects.getByRole('toolbar', { name: toolbarName, exact: true });
					const more = toolbar.getByRole('button', { name: moreName, exact: true });
					const create = toolbar.getByRole('button', { name: createName, exact: true });

					await toggle.press('ArrowLeft');
					await create.focus();
					await page.keyboard.press('ArrowRight');
					await expect(more).toBeFocused();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await expect(more).toHaveCSS('outline-style', 'solid');
					await page.keyboard.press('Enter');
					await expect(more).toHaveAttribute('aria-expanded', 'true');
					await expect(toolbar).toHaveCSS('opacity', '1');
					const filterMenu = page.locator('.ash-sessions-list-menu');
					const groupName = chinese ? '分组方式 项目' : 'Group By Projects';
					const sortName = chinese ? '排序方式 最近更新' : 'Sort By Last Updated';
					const showName = chinese ? '显示' : 'Show';
					const menuItems = filterMenu.getByRole('menuitem');
					const resetName = chinese ? '重置筛选器' : 'Reset Filters';
					const names = [groupName, sortName, showName, chinese ? '在会话列表中查找' : 'Find in Sessions', resetName];
					await expect(menuItems).toHaveCount(names.length);
					for (const [index, name] of names.entries()) await expect(menuItems.nth(index)).toHaveAccessibleName(name);
					const group = filterMenu.getByRole('menuitem', { name: groupName, exact: true });
					const sort = filterMenu.getByRole('menuitem', { name: sortName, exact: true });
					const groupValue = (await group.locator('.ash-icon-label-description').boundingBox())!;
					const sortValue = (await sort.locator('.ash-icon-label-description').boundingBox())!;
					const arrow = (await group.locator('.ash-submenu-indicator').boundingBox())!;
					expect(groupValue.x + groupValue.width).toBeCloseTo(sortValue.x + sortValue.width);
					expect(groupValue.x + groupValue.width).toBeLessThan(arrow.x);
					await expect(group).toBeFocused();
					await group.press('ArrowRight');
					await expect(page.getByRole('menuitemradio', { name: chinese ? '状态' : 'Status', exact: true })).toBeVisible();
					await expect(page.getByRole('menuitemradio', { name: chinese ? '平铺' : 'Flat List', exact: true })).toBeVisible();
					const selected = page.getByRole('menuitemradio', { name: chinese ? '项目' : 'Projects', exact: true, checked: true });
					await expect(selected).toBeVisible();
					const parent = await group.evaluate(row => row.closest('.ash-context-view')!.getBoundingClientRect());
					const submenu = await selected.evaluate(row => row.closest('.ash-context-view')!.getBoundingClientRect());
					expect(submenu.left - parent.right).toBeCloseTo(2, 0);
					expect(submenu.top).toBeCloseTo(parent.top, 0);
					const label = (await selected.locator('.ash-button-label').boundingBox())!;
					const check = (await selected.locator('.ash-menu-trailing-slot [data-ash-icon-id="check"]').boundingBox())!;
					const inset = await selected.evaluate(row => parseFloat(getComputedStyle(row).paddingInlineStart));
					expect(label.x - (await selected.boundingBox())!.x).toBeCloseTo(inset);
					expect(check.x).toBeGreaterThan(label.x + label.width);
					await page.keyboard.press('ArrowLeft');
					await expect(group).toBeFocused();
					await page.keyboard.press('Escape');
					await expect(more).toHaveAttribute('aria-expanded', 'false');
					await expect(more).toBeFocused();
					await expect(toggle).toHaveAttribute('aria-expanded', 'false');

					await more.press('Enter');
					await group.press('ArrowRight');
					await page.getByRole('menuitemradio', { name: chinese ? '平铺' : 'Flat List', exact: true }).press('Enter');
					const recents = list.locator('[data-section="recent"]');
					await expect(projects).toHaveCount(0);
					await expect(recents.getByRole('heading', { level: 3, name: recentsName, exact: true })).toBeVisible();
					const flatMore = recents.getByRole('button', { name: moreName, exact: true });
					await expect(flatMore).toBeInViewport();
					await expect(flatMore).toBeFocused();
					await expect(recents.getByRole('toolbar').getByRole('button')).toHaveCount(1);
					await expect(recents.getByRole('toolbar')).toHaveCSS('opacity', '1');
				});
			});
		}
	}
});
