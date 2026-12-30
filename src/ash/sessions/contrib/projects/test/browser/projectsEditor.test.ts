import { expectFloatingToolbarLayout } from '../../../../../../../test/automation/floatingToolbar.js';
import { expect } from '@playwright/test';
import { suite, test, teardown, setup } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { expectInlineInput } from '../../../../../../../test/automation/inlineEdit.js';
import { Editor } from '../../../../../../../test/automation/editor.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { URI } from '../../../../../base/common/uri.js';

suite('Projects toolbar', () => {
	const browser = useBrowserTests();
	teardown(async () => {
		expect(await browser.page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	test('keyboard navigation outlines the first toolbar control without framing the Projects page', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'search&locale=en');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').press('Enter');
		const projects = page.locator('.ash-projects');
		await expect(projects).toBeFocused();
		await expect(projects).toHaveCSS('outline-style', 'none');
		await page.keyboard.press('Tab');
		const search = projects.getByRole('button', { name: 'Search projects' });
		await expect(search).toBeFocused();
		await expect(search).toHaveCSS('outline-style', 'solid');
	});

	test('Back and Forward restore the project editor and its list in separate Parts', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'projectCreation&chatProject');
		const list = page.locator('[data-part="customview"] .ash-projects-view');
		const detail = page.locator('[data-part="editor"] .ash-projects:visible');
		await page.locator('[data-action-id="sessions.open.projects"] button').first().click();
		await list.getByRole('button', { name: 'Chat project', exact: true }).click();
		await expect(detail).toHaveAccessibleName('Chat project');
		await page.getByRole('navigation', { name: 'Project breadcrumbs' }).getByRole('button', { name: 'Projects', exact: true }).click();
		await expect(list).toBeVisible();
		await expect(detail).toHaveCount(0);
		await page.locator('[data-action-id="ash.sessions.back"] button').first().click();
		await expect(detail).toHaveAccessibleName('Chat project');
		await expect(list).toHaveCount(0);
		await page.locator('[data-action-id="ash.sessions.forward"] button').first().click();
		await expect(list).toBeVisible();
		await expect(detail).toHaveCount(0);
	});

	test('Code project details switch between thread layouts and editable context without exposing Chat or another project', async () => {
		const { page, info } = browser;
		await page.goto('/sessions.html?projectCreation&projectThreads&codeProjectPrimary&multiHost&sideThreads&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const modes = page.locator('.ash-window-mode-control');
		await modes.getByRole('button', { name: 'Code', exact: true }).click();
		const entry = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
		await entry.click();
		const catalog = page.locator('.ash-projects-view');
		const dock = page.locator('.ash-editor-docked-auxiliarybar.ash-desktop-auxiliarybar');
		const bar = dock.locator('.ash-workbench-part-title .ash-composite-bar');
		const threads = bar.getByRole('tab', { name: 'Threads', exact: true });
		const context = bar.getByRole('tab', { name: 'Context', exact: true });
		await expect(threads).toHaveCount(0);
		await catalog.getByRole('button', { name: 'Code project', exact: true }).click();
		await page.screenshot({ path: info.outputPath('code-project-threads.png') });
		await expect(threads).toHaveAttribute('aria-selected', 'true');
		await expect(dock).toHaveAttribute('data-active-composite', 'workbench.sessions.auxiliaryBar.projectThreads');
		await expect(bar.getByRole('tab')).toHaveCount(2);
		const panel = dock.getByRole('tabpanel', { name: 'Threads' });
		await expect(panel.getByText('Task from Host A', { exact: true })).toBeVisible();
		await expect(panel.getByText('Follow-up chat', { exact: true })).toBeVisible();
		await expect(panel.getByText('Verify release notes', { exact: true })).toBeVisible();
		await expect(panel).not.toContainText('Host B');
		await expect(panel).not.toContainText('Unrelated issue');
		await page.getByRole('button', { name: 'Kanban view' }).click();
		await expect(panel.locator('.ash-project-kanban button')).toHaveCount(3);
		await page.screenshot({ path: info.outputPath('code-project-kanban.png') });
		const review = panel.getByRole('button', { name: /^Verify release notes/ });
		await review.press('ArrowRight');
		await expect(panel.getByRole('button', { name: 'Task from Host A' })).toBeFocused();
		await threads.press('ArrowRight');
		await expect(context).toBeFocused();
		await context.press('Enter');
		await expect(panel).toBeHidden();
		await expect(dock).toHaveAttribute('data-active-composite', 'workbench.sessions.auxiliaryBar.projectContext');
		const sources = dock.getByRole('tabpanel', { name: 'Context' });
		await expect(sources).toContainText('Check the release before publishing.');
		await expect(sources).toContainText('github.com/example/research');
		await expect(sources.getByRole('heading', { name: 'Sources' })).toBeVisible();
		await expect(sources.getByRole('button', { name: 'View memory' })).toBeEnabled();
		await page.screenshot({ path: info.outputPath('code-project-context.png') });
		await page.setViewportSize({ width: 1050, height: 650 });
		await expect(context).toHaveAttribute('aria-selected', 'true');
		const toggle = page.locator('[data-action-id="sessions.projects.toggleDetails"]');
		await toggle.click();
		await expect(dock).toBeHidden();
		await toggle.click();
		await expect(sources).toBeVisible();
		await sources.getByRole('button', { name: 'Edit instructions' }).click();
		await expect(page.getByRole('dialog')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sources.getByRole('button', { name: 'Edit instructions' })).toBeFocused();
		await threads.click();
		await page.getByRole('button', { name: 'List view', exact: true }).click();
		await expect(panel.locator('.ash-task-list button')).toHaveCount(3);
		await entry.click();
		await expect(threads).toBeHidden();
		await catalog.getByRole('button', { name: 'Another project', exact: true }).click();
		await expect(panel).toContainText('No threads in this project yet.');
		await modes.getByRole('button', { name: 'Ash', exact: true }).click();
		await expect(threads).toBeHidden();
		await expect(context).toBeHidden();
	});

	test('Code project details reuse the dock, tabs and views with independent selections, visibility and layouts', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectThreads&multiHost&locale=en');
		const entry = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
		const dock = page.locator('.ash-editor-docked-auxiliarybar.ash-desktop-auxiliarybar');
		const threads = dock.getByRole('tab', { name: 'Threads', exact: true });
		const context = dock.getByRole('tab', { name: 'Context', exact: true });
		const panel = dock.getByRole('tabpanel', { name: 'Threads' });
		const list = dock.getByRole('button', { name: 'List view', exact: true });
		const board = dock.getByRole('button', { name: 'Kanban view' });
		const toggle = page.locator('[data-action-id="sessions.projects.toggleDetails"]');
		const open = async (name: string) => {
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await entry.click();
			await page.locator('.ash-projects-view').getByRole('button', { name, exact: true }).click();
		};
		const switchTo = async (name: string) => {
			await page.getByRole('button', { name: 'Switch project' }).click();
			await page.getByRole('group', { name: 'Search projects' }).getByText(name, { exact: true }).click();
			await expect(page.locator('[aria-current="page"]', { hasText: name })).toBeVisible();
			await expect(page.locator('.ash-projects-body')).toHaveAttribute('aria-busy', 'false');
			await expect(toggle).toBeVisible();
		};
		await open('Code project');
		await expect(list).toHaveAttribute('aria-pressed', 'true');
		const remainedDocked = await dock.evaluateHandle(node => {
			let detached = false;
			const observer = new MutationObserver(records => {
				if (records.some(record => [...record.removedNodes].includes(node))) detached = true;
			});
			observer.observe(node.parentElement!, { childList: true });
			return () => { observer.disconnect(); return node.isConnected && !detached; };
		});
		const view = dock.locator('.ash-project-details');
		const threadsTab = await threads.elementHandle();
		const contextTab = await context.elementHandle();
		const threadsView = await view.elementHandle();
		await board.click();
		await context.click();
		await expect(view).toContainText('Check the release before publishing.');
		const contextView = await view.elementHandle();
		await switchTo('Another project');
		await expect(threads).toHaveAttribute('aria-selected', 'true');
		await expect(list).toHaveAttribute('aria-pressed', 'true');
		await expect(panel).toContainText('No threads in this project yet.');
		expect(await remainedDocked.evaluate(check => check())).toBe(true);
		expect(await threads.evaluate((node, previous) => node === previous, threadsTab)).toBe(true);
		expect(await context.evaluate((node, previous) => node === previous, contextTab)).toBe(true);
		expect(await view.evaluate((node, previous) => node === previous, threadsView)).toBe(true);
		await context.click();
		await expect(view.getByRole('button', { name: 'Add instructions' })).toBeVisible();
		await expect(view).not.toContainText('Check the release before publishing.');
		expect(await view.evaluate((node, previous) => node === previous, contextView)).toBe(true);
		await threads.click();
		await toggle.click();
		await expect(dock).toBeHidden();
		await switchTo('Code project');
		await expect(context).toHaveAttribute('aria-selected', 'true');
		await threads.click();
		await expect(board).toHaveAttribute('aria-pressed', 'true');
		await expect(panel.locator('.ash-project-kanban')).toContainText('Verify release notes');
		await context.click();
		await switchTo('Another project');
		await expect(dock).toBeHidden();
		await toggle.click();
		await expect(threads).toHaveAttribute('aria-selected', 'true');
		await expect(list).toHaveAttribute('aria-pressed', 'true');
		await toggle.click();
		await expect(dock).toBeHidden();
		await page.reload();
		await open('Code project');
		await expect(context).toHaveAttribute('aria-selected', 'true');
		await threads.click();
		await expect(board).toHaveAttribute('aria-pressed', 'true');
		await switchTo('Another project');
		await expect(dock).toBeHidden();
		await toggle.click();
		await expect(list).toHaveAttribute('aria-pressed', 'true');
	});

	test('Code project details retain the dock across Chinese thread and context tabs', async () => {
		const { page, info } = browser;
		await page.setViewportSize({ width: 1024, height: 700 });
		await page.goto('/sessions.html?projectCreation&projectThreads&codeProjectPrimary&multiHost&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.locator('.ash-window-mode-control').getByRole('button').nth(1).click();
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Code project', exact: true }).click();
		const dock = page.locator('.ash-editor-docked-auxiliarybar.ash-desktop-auxiliarybar');
		await dock.getByRole('tab', { name: '线程', exact: true }).click();
		await dock.getByRole('button', { name: '看板视图' }).click();
		await expect(dock.getByRole('tabpanel', { name: '线程' })).toContainText('Verify release notes');
		await page.screenshot({ path: info.outputPath('code-project-zh-dock.png') });
		await dock.getByRole('tab', { name: '上下文' }).click();
		await expect(dock.getByRole('heading', { name: '来源' })).toBeVisible();
		await expect(dock.getByRole('heading', { name: '仓库' })).toBeVisible();
		await expect(dock.getByRole('button', { name: '看板视图' })).toBeHidden();
	});

	test('keeps Code projects and Chat projects separate in Projects and the sidebar', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&catalogCreation&projectRecents=local');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const modes = page.locator('.ash-window-mode-control');
		const sidebar = page.locator('.ash-sessions-list:visible');
		const chatProject = sidebar.getByRole('button', { name: 'Local research', exact: true });
		const codeProject = sidebar.getByRole('button', { name: 'Code research', exact: true });
		const entry = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
		await entry.click();
		const catalog = page.locator('.ash-projects-view');
		const chatCard = catalog.getByRole('button', { name: 'Local research', exact: true });
		await expect(chatCard).toBeVisible();
		await expect(chatProject).toHaveCount(0);
		await chatCard.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(chatProject).toBeVisible();
		await modes.getByRole('button', { name: 'Code', exact: true }).click();
		const add = page.locator('[data-action-id="sessions.open.projects"] .ash-sessions-activity-actions button');
		await entry.hover();
		await add.click();
		await expect(page.getByRole('dialog', { name: 'Create a project' })).toBeVisible();
		await page.keyboard.press('Escape');
		await entry.click();
		await catalog.getByRole('button', { name: 'New project', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Create a project' });
		await expect(dialog.getByText(/^(Lead or team|Members|Pin to sidebar)$/)).toHaveCount(0);
		await dialog.getByLabel('What are you working on?').fill('Code research');
		const save = dialog.getByRole('button', { name: 'Create', exact: true });
		await expect(save).toBeEnabled();
		await expect(dialog.getByRole('textbox', { name: 'Repository URL 1' })).toHaveCount(0);
		await dialog.getByRole('button', { name: 'Add repository URL' }).click();
		await dialog.getByRole('textbox', { name: 'Repository URL 1', exact: true }).fill('https://github.com/example/research');
		await dialog.getByRole('button', { name: 'Add folder' }).click();
		await save.click();
		await expect(dialog).toHaveCount(0);
		const card = catalog.getByRole('button', { name: 'Code research', exact: true });
		await expect(card).toBeVisible();
		await expect(codeProject).toHaveCount(0);
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(codeProject).toBeVisible();
		await expect(chatProject).toHaveCount(0);
		await expect(chatCard).toHaveCount(0);
		await expect(catalog.getByRole('button', { name: 'Remote research', exact: true })).toHaveCount(0);
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Add to Symphony' }).click();
		const icon = codeProject.locator('.ash-sessions-list-appearance-icon > .ash-icon');
		await expect(icon).toHaveAttribute('data-ash-icon-id', 'kanban');
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Remove from Symphony' }).click();
		await expect(icon).toHaveAttribute('data-ash-icon-id', /^folder/);
		await expect(card).toBeVisible();
		await expect(page.locator('.ash-sessions-navigation').getByRole('button', { name: 'New Session', exact: true })).toBeVisible();
		await modes.getByRole('button', { name: 'Ash', exact: true }).click();
		await entry.click();
		await expect(chatCard).toBeVisible();
		await expect(chatProject).toBeVisible();
		await expect(card).toHaveCount(0);
		await expect(codeProject).toHaveCount(0);
		await catalog.getByRole('button', { name: 'New project', exact: true }).click();
		await expect(page.getByRole('dialog', { name: 'Create a project' })).toBeVisible();
		await page.keyboard.press('Escape');
	});

	test('Chat and Code create numbered projects with their own shared folder from either entry', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&defaultProjectFolders&codeProjectPrimary');
		const body = page.locator('body');
		await expect(body).toHaveAttribute('data-ready', 'true');
		const projects = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
		const add = page.getByRole('toolbar', { name: 'Project actions' }).getByRole('button', { name: 'New project', exact: true });
		const dialog = page.getByRole('dialog', { name: 'Create a project' });
		const name = dialog.getByRole('textbox', { name: 'What are you working on?' });
		const create = dialog.getByRole('button', { name: 'Create', exact: true });
		await projects.click();
		await add.click();
		await expect(name).toHaveValue('');
		await expect(name).toHaveAttribute('placeholder', 'New project');
		await expect(create).toBeEnabled();
		await name.fill('Draft');
		await expect(dialog.getByText('Ash will create /Documents/Ash/Draft')).toBeVisible();
		await name.clear();
		await name.press('Escape');
		await expect(body).not.toHaveAttribute('data-allocated-folder');
		await add.click();
		await create.click();
		await expect(body).toHaveAttribute('data-saved-project', 'chat|New project|/Documents/Ash/New project');
		await expect(dialog).toHaveCount(0);

		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await projects.click();
		await add.click();
		await expect(name).toHaveAttribute('placeholder', 'New project 2');
		await name.fill('   ');
		await create.click();
		await expect(body).toHaveAttribute('data-saved-project', 'code|New project 2|/Documents/Ash/New project 2');
		await expect(dialog).toHaveCount(0);
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		await list.getByRole('button', { name: 'Group and sort', exact: true }).press('Enter');
		await page.getByRole('menuitem', { name: 'Create project', exact: true }).press('Enter');
		await expect(name).toHaveAttribute('placeholder', 'New project 3');
		await name.press('Enter');
		await expect(body).toHaveAttribute('data-saved-project', 'code|New project 3|/Documents/Ash/New project 3');
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker')).toHaveAttribute('aria-label', /New project 3$/u);
	});

	test('saves a new project name through the card Edit action', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectRecents=local');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		const catalog = page.locator('.ash-projects-view');
		await catalog.getByRole('button', { name: 'Local research', exact: true }).press('Shift+F10');
		await page.keyboard.press('e');
		const edit = page.getByRole('dialog', { name: 'Edit', exact: true });
		const name = edit.getByRole('textbox', { name: 'What are you working on?', exact: true });
		await expect(name).toHaveValue('Local research');
		await name.fill('Renamed research');
		await edit.getByRole('button', { name: 'Save changes', exact: true }).click();
		await expect(edit).toHaveCount(0);
		await expect(catalog.getByRole('button', { name: 'Renamed research', exact: true })).toBeFocused();
	});

	test('unpinning a Chat project restores its rows to their sections and preserves membership', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?compactChat&projectCreation&projectRecents=local&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		const card = page.locator('.ash-projects-view').getByRole('button', { name: 'Local research', exact: true });
		const sidebar = page.locator('.ash-sessions-list[data-mode="chat"]:visible');
		const project = sidebar.getByRole('button', { name: 'Local research', exact: true });
		const older = sidebar.locator('.ash-sessions-list-row').filter({ hasText: 'Older chat' });
		const recent = sidebar.locator('.ash-sessions-list-row').filter({ hasText: 'Recent chat' });
		await expect(older).toHaveAttribute('data-parent-section', 'recent');
		await expect(recent).toHaveAttribute('data-parent-section', 'pinned');
		await expect(sidebar.locator('[data-ash-icon-id="code-review"]')).toHaveCount(0);
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(project.locator('.ash-sessions-list-appearance-icon')).toBeVisible();
		await project.click();
		await expect(older).toHaveAttribute('data-parent-project-id', /.+/);
		await expect(older.locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'needsInput');
		await project.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(project).toHaveCount(0);
		await expect(older).toHaveAttribute('data-parent-section', 'recent');
		await expect(recent).toHaveAttribute('data-parent-section', 'pinned');
		await expect(recent.locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'idle');
		await card.click();
		await expect(page.locator('.ash-project-recent-title')).toHaveText(['Recent chat', 'Older chat']);
	});

	test('project Recents shows pinned and unpinned chats below the composer by activity', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectRecents=local');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Local research', exact: true }).click();
		const recents = page.locator('.ash-projects-composer + .ash-projects-recents');
		await expect(recents.locator('.ash-project-recent-title')).toHaveText(['Recent chat', 'Older chat']);
		const headings = recents.locator('.ash-project-recent-heading');
		await expect(headings.first()).toHaveAttribute('data-session-state', 'idle');
		await expect(headings.last()).toHaveAttribute('data-session-state', 'needsInput');
		expect(await headings.evaluateAll(rows => rows.map(row => getComputedStyle(row, '::before').width))).toEqual(['6px', '6px']);
		const older = recents.getByRole('button', { name: 'Older chat', exact: true });
		await expect(older).toHaveCSS('height', '36px');
		await expect(older).toHaveCSS('border-radius', '8px');
		await older.click({ button: 'right' });
		await expect(page.getByRole('menu').getByText('Remove from project', { exact: true })).toBeVisible();
		await page.keyboard.press('Escape');
	});

	test('project Recents opens chats and shares the conversation menu', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectRecents=remote');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Remote research', exact: true }).click();
		const recents = page.locator('.ash-projects-recents');
		const chat = recents.getByRole('button', { name: 'Recent chat', exact: true });
		const more = recents.getByRole('button', { name: 'More chat actions' });
		await expect(recents.locator('time')).toBeVisible();
		await chat.hover();
		await expect(more).toHaveCSS('opacity', '1');
		await expect(more).toHaveCSS('border-radius', '6px');
		await expect(recents.locator('time')).toBeHidden();
		await more.click();
		const menu = page.getByRole('menu');
		await expect(menu.getByText('Unpin', { exact: true })).toBeVisible();
		await more.click();
		await expect(menu).toBeHidden();
		await expect(more).toHaveAttribute('aria-expanded', 'false');
		await expect(more).toHaveCSS('opacity', '1');
		await more.press('Shift+F10');
		await menu.getByText('Rename', { exact: true }).click();
		await expect(recents.getByRole('textbox')).toHaveValue('Recent chat');
		await expectInlineInput(recents.getByRole('textbox'));
		await page.keyboard.press('Escape');
		await expect(chat).toBeFocused();
		await chat.click();
		await expect(page.locator('body')).toHaveAttribute('data-opened-conversation', 'recent');
		await chat.press('Shift+F10');
		await menu.getByText('Remove from project', { exact: true }).click();
		await expect(recents).toBeHidden();
	});

	test('opens a PDF material in a modal editor and returns focus to the card', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectPdfPreview');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'PDF project', exact: true }).click();
		await page.getByRole('tab', { name: 'Sources', exact: true }).click();
		const context = page.locator('.ash-projects').getByRole('region', { name: 'Context', exact: true });
		const card = context.getByRole('button', { name: 'report.pdf', exact: true });
		await expect(page.locator('.ash-projects-view').getByRole('button', { name: 'report.pdf', exact: true })).toHaveCount(0);
		await card.press('Enter');
		const preview = page.getByRole('dialog', { name: 'report.pdf', exact: true });
		await expect(preview).toHaveAttribute('aria-modal', 'true');
		const controls = preview.getByRole('group', { name: 'PDF controls', exact: true });
		await expect(controls.getByRole('button', { name: 'Add note', exact: true })).toBeEnabled();
		await expect(preview.getByText('Page 1 of 1', { exact: true })).toBeVisible();
		const readingArea = preview.locator('.ash-sessions-pdf-reading-area');
		const reader = readingArea.locator('.ash-sessions-pdf-page:visible');
		const readingFocusMark = () => readingArea.evaluate(element => getComputedStyle(element, '::after').borderBlockStartWidth);
		await expect(reader).toBeFocused();
		await expect(reader).toHaveCSS('outline-style', 'none');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await expect.poll(readingFocusMark).toBe('2px');
		}
		await preview.getByRole('button', { name: 'Close', exact: true }).press('Enter');
		await expect(preview).toBeHidden();
		await expect(card).toBeFocused();
		await card.click();
		await expect(reader).toBeFocused();
		await expect.poll(readingFocusMark).toBe('0px');
		await page.keyboard.press('Home');
		await expect(reader).toBeFocused();
		await expect.poll(readingFocusMark).toBe('2px');
	});

	test('a missing PDF material is reported by the window notification service', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectPdfPreview&missingProjectPdf&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const projects = page.locator('.ash-projects');
		await page.locator('.ash-projects-view').getByRole('button', { name: 'PDF project', exact: true }).click();
		await projects.getByRole('tab', { name: '来源', exact: true }).click();
		await projects.getByRole('button', { name: 'report.pdf', exact: true }).click();
		const message = '无法打开此资料。请检查源文件是否仍然可用。';
		await expect(page.locator('.ash-notification-host').getByText(message, { exact: true })).toBeVisible();
		await expect(projects.getByText(message, { exact: true })).toHaveCount(0);
	});

	test('the PDF card removes a project file with keyboard confirmation', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&projectPdfPreview&locale=zh-CN');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const projects = page.locator('.ash-projects');
		await page.locator('.ash-projects-view').getByRole('button', { name: 'PDF project', exact: true }).click();
		await projects.getByRole('tab', { name: '来源', exact: true }).click();
		const context = projects.getByRole('region', { name: '上下文', exact: true });
		const card = context.getByRole('button', { name: 'report.pdf', exact: true });
		const remove = context.getByRole('button', { name: '从项目中移除 report.pdf', exact: true });
		await expect(remove).toBeVisible();
		await card.press('Shift+F10');
		const menu = page.getByRole('menu');
		await expect(menu.getByRole('menuitem').first()).toBeFocused();
		await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
		const deleteKey = process.platform === 'darwin' ? 'Backspace' : 'Delete';
		await expect(menu.getByRole('menuitem').last()).toHaveAttribute('aria-keyshortcuts', deleteKey);
		await page.keyboard.press(deleteKey);
		const dialog = page.getByRole('dialog').filter({ hasText: '从此项目移除 report.pdf？' });
		await expect(dialog.getByText('同时删除 Ash 为这些项目文件保存的副本和未保存的修改。磁盘上的原文件会保留。')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(card).toBeVisible();
		await remove.press('Enter');
		await dialog.getByRole('button', { name: '移除', exact: true }).click();
		await expect(card).toHaveCount(0);
	});

	test('a project card ignores rename and duplicates without opening the original', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&chatProject');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const catalog = page.locator('.ash-projects-view');
		await catalog.getByRole('button', { name: 'Chat project', exact: true }).press('Shift+F10');
		await page.keyboard.press('r');
		await expect(page.getByRole('menu')).toBeVisible();
		await expect(catalog.locator('.ash-inline-edit-input')).toHaveCount(0);
		await page.keyboard.press('d');
		await expect(page.getByRole('navigation', { name: 'Project breadcrumbs' }).locator('[aria-current="page"]')).toHaveText('Chat project copy');
	});

	test('keeps the filled pin visible in the toolbar color and highlights it only on direct hover', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?search');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const row = page.locator('.ash-projects-view .ash-project-card');
		const toolbar = row.getByRole('toolbar');
		const more = toolbar.getByRole('button', { name: 'More Actions', exact: true });
		const pinButton = toolbar.locator('button[aria-pressed]');
		await page.locator('.ash-projects-home h1').click();
		await expect(more).toHaveCSS('opacity', '0');
		await expect(pinButton).toHaveCSS('opacity', '0');
		await expect(pinButton).toHaveCSS('pointer-events', 'none');
		await row.hover();
		await expect(more).toHaveCSS('opacity', '1');
		await expect(pinButton).toHaveCSS('opacity', '1');
		const actionColor = await more.evaluate(element => getComputedStyle(element).color);
		const transparent = 'rgba(0, 0, 0, 0)';
		await pinButton.click();
		await expect(pinButton.locator('[data-ash-icon-id="pin-filled"]')).toBeVisible();
		await page.mouse.move(0, 0);
		await expect(more).toHaveCSS('opacity', '0');
		await expect(more).toHaveCSS('pointer-events', 'none');
		await expect(pinButton).toHaveCSS('opacity', '1');
		await expect(pinButton).toHaveCSS('pointer-events', 'auto');
		await expect(pinButton).toHaveCSS('color', actionColor);
		await expect(pinButton).toHaveCSS('background-color', transparent);
		const pinnedBounds = await pinButton.boundingBox();
		await row.hover();
		await expect(more).toHaveCSS('opacity', '1');
		await expect(pinButton).toHaveCSS('color', actionColor);
		await expect(pinButton).toHaveCSS('background-color', transparent);
		expect(await pinButton.boundingBox()).toEqual(pinnedBounds);
		await pinButton.hover();
		await expect(pinButton).toHaveCSS('color', actionColor);
		await expect(pinButton).not.toHaveCSS('background-color', transparent);
		await pinButton.click();
		await page.mouse.move(0, 0);
		await expect(pinButton).toHaveCSS('opacity', '0');
	});

	test('keeps a short project title in place for pointer and keyboard rename', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&chatProject');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'Chat project', exact: true }).click();
		const trail = page.getByRole('navigation', { name: 'Project breadcrumbs' });
		const title = trail.locator('[aria-current="page"]');
		const toggle = trail.getByRole('button', { name: 'Project menu' });
		const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
		const input = trail.getByRole('textbox', { name: 'Project name' });

		await toggle.press('Shift+F10');
		await expect(rename).toBeVisible();
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await page.keyboard.press('Escape');
		await expect(toggle).toBeFocused();
		await toggle.press('Enter');
		await rename.click();
		await expect(input).toBeFocused();
		await expectInlineInput(input);
		await input.press('1');
		await expectInlineInput(input);
		await input.press('Enter');
		await expect(title).toHaveText('1');
		const bounds = await title.boundingBox();

		await title.dblclick();
		await expect(input).toBeFocused();
		expect(await input.boundingBox()).toEqual(bounds);
		await expect(input).toHaveCSS('text-align', 'center');
		await expectInlineInput(input);
		await input.press('Escape');

		await toggle.click();
		await rename.press('Enter');
		await expect(input).toBeFocused();
		expect(await input.boundingBox()).toEqual(bounds);
		await expectInlineInput(input);
	});

	test('keeps project navigation and sources reachable with a long name and a tall draft', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		await page.locator('.ash-projects-view').getByRole('button', { name: 'New project', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Create a project' });
		const name = 'Research project '.repeat(8).trim();
		await dialog.getByRole('textbox').first().fill(name);
		await dialog.getByRole('button', { name: 'Create', exact: true }).click();
		const trail = page.getByRole('navigation', { name: 'Project breadcrumbs' });
		const current = trail.locator('[aria-current="page"]');
		await expect(current).toHaveText(name);
		await page.setViewportSize({ width: 600, height: 400 });
		await expect(current).toBeInViewport({ ratio: 1 });
		await expect.poll(() => current.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
		await expect(current).toHaveCSS('text-overflow', 'ellipsis');
		const sidebar = (await page.locator('[data-part="sidebar"]').boundingBox())!;
		expect((await trail.boundingBox())!.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
		const menu = trail.getByRole('button', { name: 'Project menu' });
		await expect(menu).toBeInViewport({ ratio: 1 });
		await current.hover();
		await expect(page.getByRole('tooltip')).toContainText(name);
		await expect(page.getByRole('tooltip')).toContainText('Double-click to rename');
		await current.dblclick();
		const input = trail.getByRole('textbox');
		await expect(input).toBeInViewport({ ratio: 1 });
		await expect(input).toHaveJSProperty('scrollLeft', 0);
		await input.press('Escape');
		await expect(menu).toBeFocused();
		const switcher = trail.getByRole('button', { name: 'Switch project' });
		await switcher.click();
		const search = page.getByRole('searchbox', { name: 'Search projects' });
		await expect(search).toBeInViewport({ ratio: 1 });
		const choices = page.getByRole('group', { name: 'Search projects' }).getByRole('menu');
		await expect(choices).toBeInViewport({ ratio: 1 });
		expect(await choices.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
		await page.screenshot({ path: browser.info.outputPath('project-title-narrow.png') });
		await search.press('Escape');
		await expect(switcher).toBeFocused();
		const editor = new Editor(page.locator('.ash-projects-composer'));
		await editor.input.focus();
		await page.keyboard.insertText('Draft line\n'.repeat(24));
		await editor.waitForEditorContents(text => text.includes('Draft line'));
		await page.getByRole('tab', { name: 'Sources' }).click();
		const add = page.getByRole('button', { name: 'Add project materials' });
		await add.focus();
		await expect(add).toBeInViewport({ ratio: 1 });
		await trail.getByRole('button', { name: 'Projects' }).click();
		await expect(page.locator('.ash-projects-view').getByRole('button', { name, exact: true })).toBeFocused();
	});

	test('Chat project tabs follow each project across navigation and reload', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&chatProject&projectPdfPreview&locale=en');
		const catalog = page.locator('.ash-projects-view');
		const projects = page.locator('.ash-projects');
		const open = async (name: string) => {
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await catalog.getByRole('button', { name, exact: true }).click();
			await expect(projects).toHaveAccessibleName(name);
		};
		const sources = projects.getByRole('tab', { name: 'Sources', exact: true });
		const overview = projects.getByRole('tab', { name: 'Overview', exact: true });
		await open('Chat project');
		await sources.click();
		await open('PDF project');
		await expect(overview).toHaveAttribute('aria-selected', 'true');
		await open('Chat project');
		await expect(sources).toHaveAttribute('aria-selected', 'true');
		await open('Remote research');
		await expect(overview).toHaveAttribute('aria-selected', 'true');
		await sources.click();
		await page.reload();
		await open('Remote research');
		await expect(sources).toHaveAttribute('aria-selected', 'true');
		await open('PDF project');
		await expect(overview).toHaveAttribute('aria-selected', 'true');
	});

	test('project title actions confirm archiving and deleting before returning to the list', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&chatProject&projectPdfPreview');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const catalog = page.locator('.ash-projects-view');
		const toggle = page.getByRole('button', { name: 'Project menu', exact: true });
		for (const [action, name] of [['Archive', 'Chat project'], ['Delete', 'PDF project']] as const) {
			const card = catalog.getByRole('button', { name, exact: true });
			await card.click();
			const item = page.getByRole('menuitem', { name: action, exact: true });
			const dialog = page.getByRole('dialog').filter({ hasText: `${action} project "${name}"?` });
			await toggle.click();
			await item.click();
			await expect(dialog).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(toggle).toBeFocused();
			await toggle.click();
			await item.click();
			await dialog.getByRole('button', { name: action, exact: true }).click();
			await expect(catalog).toBeVisible();
			await expect(card).toHaveCount(0);
			await expect(toggle).toHaveCount(0);
		}
		await expect(catalog.getByRole('button', { name: 'Remote research', exact: true })).toBeFocused();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`project title supports inline rename and searchable project switching (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?projectCreation&chatProject&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await page.locator('.ash-projects-view').getByRole('button', { name: 'Chat project', exact: true }).click();
			const trail = page.getByRole('navigation', { name: chinese ? '项目面包屑' : 'Project breadcrumbs' });
			const current = trail.locator('[aria-current="page"]');
			const toggle = trail.getByRole('button', { name: chinese ? '项目菜单' : 'Project menu' });
			const switcher = trail.getByRole('button', { name: chinese ? '切换项目' : 'Switch project' });
			const input = trail.getByRole('textbox', { name: chinese ? '项目名称' : 'Project name' });
			const back = trail.getByRole('button', { name: chinese ? '项目' : 'Projects', exact: true });
			await back.hover();
			await expect(back).toHaveCSS('height', '28px');
			await expect(trail).toHaveCSS('height', '28px');
			for (const button of [switcher, toggle]) {
				await expect(button).toHaveCSS('width', '28px');
				await expect(button).toHaveCSS('height', '28px');
			}
			await expect(switcher.locator('[data-ash-icon-id="chevron-right-compact"]')).toHaveCSS('font-size', '12px');
			await expect(toggle.locator('[data-ash-icon-id="ellipsis-large"]')).toBeVisible();
			const titleBounds = (await current.boundingBox())!;
			const menuBounds = (await toggle.boundingBox())!;
			expect(menuBounds.x).toBeCloseTo(titleBounds.x + titleBounds.width);
			expect(menuBounds.y).toBeCloseTo(titleBounds.y);
			expect(menuBounds.height).toBe(titleBounds.height);
			const tooltip = page.getByRole('tooltip');
			await current.hover();
			await expect(current).toHaveCSS('cursor', 'text');
			await expect(tooltip).toHaveText(chinese ? '双击重命名' : 'Double-click to rename');
			const hoverColor = await current.evaluate(node => getComputedStyle(node).backgroundColor);
			await expect(toggle).not.toHaveCSS('background-color', hoverColor);
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
			await page.screenshot({ path: info.outputPath(`project-title-hover-${locale}.png`) });
			await toggle.hover();
			await expect(current).not.toHaveCSS('background-color', hoverColor);
			await expect(toggle).toHaveCSS('background-color', hoverColor);
			await expect(tooltip).toHaveText(chinese ? '项目菜单' : 'Project menu');
			await current.dblclick();
			await expect(input).toBeFocused();
			expect(await input.boundingBox()).toEqual(titleBounds);
			await expectInlineInput(input);
			await expect(input).toHaveValue('Chat project');
			expect(await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, 12]);
			await input.fill('   ');
			await input.press('Enter');
			await expect(input).toHaveAttribute('aria-invalid', 'true');
			await input.press('Escape');
			await expect(toggle).toBeFocused();
			await expect(current).toHaveText('Chat project');
			await toggle.press('ArrowLeft');
			await expect(switcher).toBeFocused();
			await switcher.press('ArrowLeft');
			await expect(back).toBeFocused();
			await back.press('ArrowRight');
			await expect(switcher).toBeFocused();
			await switcher.press('ArrowRight');
			await expect(toggle).toBeFocused();
			await toggle.press('ArrowRight');
			await expect(back).toBeFocused();
			await back.press('End');
			await expect(toggle).toBeFocused();
			await toggle.press('Home');
			await expect(back).toBeFocused();
			await back.press('ArrowLeft');
			await expect(toggle).toBeFocused();
			await toggle.press('Enter');
			const menu = page.getByRole('menu');
			await expect(menu.locator('.ash-button-label')).toHaveText(chinese
				? ['重命名', '编辑', '归档', '删除']
				: ['Rename', 'Edit', 'Archive', 'Delete']);
			await page.keyboard.press('r');
			await expect(input).toBeFocused();
			await expectInlineInput(input);
			await input.fill('  R&D  ');
			await page.screenshot({ path: info.outputPath(`project-title-edit-${locale}.png`) });
			await input.press('Enter');
			await expect(current).toHaveText('R&D');
			await expect(toggle).toBeFocused();
			await toggle.click();
			await page.screenshot({ path: info.outputPath(`project-title-actions-${locale}.png`) });
			await menu.getByRole('menuitem', { name: chinese ? '编辑' : 'Edit', exact: true }).click();
			const dialog = page.getByRole('dialog');
			await expect(dialog.getByRole('textbox').first()).toHaveValue('R&D');
			await page.keyboard.press('Escape');
			await expect(toggle).toBeFocused();

			const editor = new Editor(page.locator('.ash-projects-composer'));
			await editor.input.focus();
			await page.keyboard.insertText('Unsent project draft');
			if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
			await switcher.click();
			const search = page.getByRole('searchbox', { name: chinese ? '搜索项目' : 'Search projects' });
			await expect(search).toBeFocused();
			const choices = page.getByRole('menuitemradio');
			const field = (await search.boundingBox())!;
			const trigger = (await switcher.boundingBox())!;
			expect(field.y).toBeGreaterThanOrEqual(trigger.y + trigger.height);
			expect(field.y + field.height).toBeLessThanOrEqual((await choices.first().boundingBox())!.y);
			await expect(choices).toHaveCount(2);
			await expect(page.getByRole('menuitemradio', { name: 'R&D' })).toBeChecked();
			await page.screenshot({ path: info.outputPath(`project-title-menu-${locale}.png`) });
			await search.fill('missing');
			await expect(choices).toHaveCount(0);
			await expect(page.getByText(chinese ? '没有匹配的项目。' : 'No matching projects.', { exact: true })).toBeVisible();
			await search.press('Escape');
			await expect(search).toHaveValue('');
			await search.press('Escape');
			await expect(switcher).toBeFocused();
			await switcher.press('ArrowDown');
			await search.fill('  REMOTE ');
			await expect(choices).toHaveCount(1);
			await expect(choices).toHaveAccessibleName('Remote research');
			await page.screenshot({ path: info.outputPath(`project-title-search-${locale}.png`) });
			await search.press('ArrowDown');
			await expect(choices).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(menu).toHaveCount(0);
			await expect(current).toHaveText('Remote research');
			await current.hover();
			await expect(current).not.toHaveCSS('cursor', 'text');
			await current.dblclick();
			await expect(input).toHaveCount(0);
			await expect(toggle).toHaveCount(0);
			await switcher.click();
			await expect(search).toHaveValue('');
			await search.fill('r&d');
			await search.press('Enter');
			await expect(current).toHaveText('R&D');
			await editor.waitForEditorContents(text => text.includes('Unsent project draft'));
			await back.click();
			await page.locator('.ash-projects-view').getByRole('button', { name: 'R&D', exact: true }).press('Shift+F10');
			await menu.getByRole('menuitem', { name: chinese ? '复制' : 'Duplicate', exact: true }).click();
			const copyName = chinese ? 'R&D 副本' : 'R&D copy';
			await expect(current).toHaveText(copyName);
			await editor.waitForEditorContents(text => !text.includes('Unsent project draft'));
			await switcher.click();
			await expect(choices).toHaveCount(3);
			await expect(page.getByRole('menuitemradio', { name: copyName, exact: true })).toBeChecked();
			await page.getByRole('menuitemradio', { name: 'R&D', exact: true }).click();
			await expect(current).toHaveText('R&D');
			await editor.waitForEditorContents(text => text.includes('Unsent project draft'));
		});

		test(`project creation returns to the list on cancel and renames the new local project on save (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?projectCreation&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const projectsAction = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
			await projectsAction.click();
			const projects = page.locator('.ash-projects');
			const catalog = page.locator('.ash-projects-view');
			const remote = catalog.getByRole('button', { name: 'Remote research', exact: true });
			await remote.click();
			await expect(projects).toHaveAccessibleName('Remote research');
			const sources = projects.getByRole('tab', { name: chinese ? '来源' : 'Sources', exact: true });

			const back = page.locator('.ash-sessions-titlebar-center-left').getByRole('button', { name: chinese ? '项目' : 'Projects', exact: true });
			const currentProject = page.getByRole('navigation', { name: chinese ? '项目面包屑' : 'Project breadcrumbs' }).locator('[aria-current="page"]');
			await expect(currentProject).toHaveText('Remote research');
			await expect(catalog).toBeHidden();
			await back.press('Enter');
			await expect(back).toHaveCount(0);
			await expect(remote).toBeFocused();
			const createLabel = chinese ? '新建项目' : 'New project';
			const create = catalog.getByRole('button', { name: createLabel, exact: true });
			const dialog = page.getByRole('dialog');
			const name = dialog.getByRole('textbox').first();
			const appearanceLabel = chinese ? '更改项目外观' : 'Change project appearance';
			const appearance = dialog.getByRole('button', { name: appearanceLabel });
			const picker = page.getByRole('dialog', { name: appearanceLabel, exact: true });
			const blue = picker.getByRole('button', { name: chinese ? '蓝色' : 'Blue', exact: true });
			await create.click();
			await appearance.click();
			await blue.hover();
			const tooltip = page.getByRole('tooltip');
			await expect(tooltip).toHaveText(chinese ? '蓝色' : 'Blue');
			await expect(tooltip).toHaveCSS('font-size', '12px');
			await expect(tooltip).toHaveCSS('line-height', '18px');
			await expect(page.locator('.ash-context-view-hover')).toHaveCSS('height', '24px');
			await expect(blue).not.toHaveAttribute('title', /.+/);
			await page.screenshot({ path: info.outputPath(`project-color-tooltip-${locale}.png`) });
			await blue.click();
			await expect(tooltip).toHaveCount(0);
			await blue.press('Escape');
			await expect(appearance).toBeFocused();
			await dialog.getByRole('button', { name: chinese ? '取消' : 'Cancel', exact: true }).click();
			await page.getByRole('button', { name: chinese ? '放弃更改' : 'Discard', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(create).toBeFocused();
			await expect(catalog).toBeVisible();

			await create.press('Enter');
			await name.fill('Local research');
			const instructions = dialog.getByRole('textbox', { name: chinese ? '指令' : 'Instructions', exact: true });
			await instructions.fill('a'.repeat(20001));
			await expect(instructions).toHaveAttribute('aria-invalid', 'true');
			await expect(dialog.getByRole('button', { name: chinese ? '创建' : 'Create', exact: true })).toBeDisabled();
			await instructions.fill('First line');
			await instructions.press('Enter');
			await page.keyboard.insertText('第二行');
			await expect(instructions).toHaveValue('First line\n第二行');
			await expect(instructions).not.toHaveAttribute('aria-invalid', 'true');
			await appearance.click();
			await expect(blue).toHaveAttribute('aria-pressed', 'false');
			const search = picker.getByRole('combobox', { name: chinese ? '搜索图标' : 'Search icons' });
			await expect(search).toBeFocused();
			await search.fill('clockface');
			await picker.getByRole('option', { name: 'clockface', exact: true }).click();
			await expect(search).toBeFocused();
			await blue.click();
			await expect(appearance.locator('[data-ash-icon-id="clockface"]')).toBeVisible();
			const previewColor = await appearance.evaluate(element => getComputedStyle(element).color);
			const done = picker.getByRole('button', { name: chinese ? '完成' : 'Done', exact: true });
			await done.click();
			await expect(appearance).toBeFocused();
			await appearance.press('Enter');
			await expect(picker.getByRole('option', { name: 'clockface', exact: true })).toHaveAttribute('aria-selected', 'true');
			await expect(blue).toHaveAttribute('aria-pressed', 'true');
			await done.click();
			await expect(appearance).toBeFocused();
			await dialog.getByRole('button', { name: chinese ? '创建' : 'Create', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(projects).toHaveAttribute('aria-label', 'Local research');
			await expect(projects.locator('.ash-projects-composer')).toBeVisible();
			await page.screenshot({ path: info.outputPath(`project-overview-${locale}.png`) });
			await expect(projects.getByRole('tab', { name: chinese ? '概览' : 'Overview', exact: true })).toHaveAttribute('aria-selected', 'true');
			await expect(projects.getByRole('heading', { name: chinese ? '项目聊天' : 'Project chats', exact: true })).toHaveCount(0);
			for (const name of chinese ? ['指令', '记忆'] : ['Instructions', 'Memory']) {
				const heading = projects.getByRole('heading', { name, exact: true });
				await expect(heading).toBeVisible();
				await expect(heading).toHaveCSS('font-weight', '400');
			}
			await sources.click();
			const context = projects.getByRole('region', { name: chinese ? '上下文' : 'Context', exact: true });
			await expect(context.getByText(chinese
				? '添加 PDF、文档或其他文件，供此项目参考。'
				: 'Add PDFs, documents, or other files to reference in this project.', { exact: true })).toBeVisible();
			const addMaterials = context.getByRole('button', { name: chinese ? '添加项目资料' : 'Add project materials', exact: true });
			await addMaterials.press('Enter');
			const upload = page.getByRole('menuitem', { name: chinese ? '上传或添加文件' : 'Upload or add files', exact: true });
			await expect(upload).toBeFocused();
			await upload.press('ArrowDown');
			const addText = page.getByRole('menuitem', { name: chinese ? '添加文本内容' : 'Add text content', exact: true });
			await expect(addText).toBeFocused();
			await addText.press('Enter');
			const textDialog = page.getByRole('dialog', { name: chinese ? '添加文本内容' : 'Add text content', exact: true });
			const title = textDialog.getByRole('textbox', { name: chinese ? '标题' : 'Title', exact: true });
			const editor = new Editor(textDialog);
			const addContent = textDialog.getByRole('button', { name: chinese ? '添加内容' : 'Add Content', exact: true });
			await expect(title).toBeFocused();
			await expect(addContent).toBeDisabled();
			await page.screenshot({ path: info.outputPath(`project-add-text-${locale}.png`) });
			await title.fill('  Reading notes  ');
			await expect(addContent).toBeDisabled();
			const fieldHeader = textDialog.locator('.ash-project-text-field-header');
			await expect(fieldHeader.getByRole('button')).toHaveCount(0);
			const source = textDialog.locator('.ash-project-text-source');
			const placeholder = source.locator('.stanza-editor-placeholder-text');
			await expect(placeholder).toBeVisible();
			const [sourceBox, placeholderBox] = await Promise.all([source.boundingBox(), placeholder.boundingBox()]);
			expect(placeholderBox!.x - sourceBox!.x).toBeGreaterThanOrEqual(10);
			expect(placeholderBox!.y - sourceBox!.y).toBeGreaterThanOrEqual(10);
			await editor.waitForEditorFocus();
			const formatting = textDialog.locator('.ash-project-text-selection-toolbar');
			const blockStyle = formatting.getByRole('button', { name: chinese ? /^段落样式：/u : /^Block style: /u });
			await page.keyboard.press('Shift+F10');
			await expect(blockStyle).toBeFocused();
			await expectFloatingToolbarLayout(formatting);
			await blockStyle.press('Enter');
			await page.getByRole('menuitemradio', { name: chinese ? '一级标题' : 'Heading 1', exact: true }).click();
			await expect(editor.input).toBeFocused();
			await page.keyboard.insertText('Reading list\n\n第一章');
			await source.locator('.view-line').last().click({ button: 'right' });
			await expect(blockStyle).toBeVisible();
			await blockStyle.press('Enter');
			await page.getByRole('menuitemradio', { name: chinese ? '编号列表' : 'Numbered list', exact: true }).press('Enter');
			await editor.waitForEditorContents(text => text === '# Reading list\n\n1. 第一章');
			for (let index = 0; index < 3; index++) await page.keyboard.press('Shift+ArrowLeft');
			await expect(formatting).toBeVisible();
			await page.keyboard.press('Alt+F10');
			const insertLink = formatting.getByRole('button', { name: chinese ? '插入链接' : 'Insert link', exact: true });
			await expect(insertLink).toBeFocused();
			const bold = formatting.getByRole('button', { name: chinese ? '粗体' : 'Bold', exact: true });
			const inactiveColor = await bold.evaluate(button => getComputedStyle(button).color);
			await bold.click();
			await editor.waitForEditorContents(text => text.endsWith('1. **第一章**'));
			await expect(bold).toHaveAttribute('aria-pressed', 'true');
			expect(await bold.evaluate(button => getComputedStyle(button).color)).not.toBe(inactiveColor);
			await formatting.getByRole('button', { name: chinese ? '斜体' : 'Italic', exact: true }).click();
			await editor.waitForEditorContents(text => text.endsWith('1. **_第一章_**'));
			await page.keyboard.press('ControlOrMeta+z');
			await editor.waitForEditorContents(text => text.endsWith('1. **第一章**'));
			await insertLink.click();
			const url = formatting.getByRole('textbox', { name: chinese ? '链接地址' : 'Link URL', exact: true });
			await expect(url).toBeFocused();
			await expect(bold).toBeHidden();
			await url.press('Escape');
			await expect(insertLink).toBeFocused();
			await insertLink.click();
			await url.fill('not-a-url');
			await url.press('Enter');
			await expect(url).toHaveAttribute('aria-invalid', 'true');
			await url.fill('https://example.com/chapter');
			await formatting.getByRole('button', { name: chinese ? '应用链接' : 'Apply link', exact: true }).click();
			await editor.waitForEditorContents(text => text.endsWith('1. **[第一章](https://example.com/chapter)**'));
			await expect(addContent).toBeEnabled();
			await addContent.press('Enter');
			await expect(textDialog).toHaveCount(0);
			await expect(addMaterials).toBeFocused();
			await expect(context.getByRole('button', { name: 'Reading notes', exact: true })).toBeVisible();
			const more = page.getByRole('button', { name: chinese ? '项目菜单' : 'Project menu', exact: true });
			const settings = chinese ? '编辑' : 'Edit';
			await more.click();
			await expect(page.getByRole('menu')).toBeFocused();
			await page.keyboard.press('e');
			const settingsDialog = page.getByRole('dialog', { name: settings, exact: true });
			await expect(settingsDialog.getByRole('textbox').first()).toHaveValue('Local research');
			await settingsDialog.getByRole('textbox').first().fill('Renamed research');
			await settingsDialog.getByRole('button', { name: chinese ? '保存更改' : 'Save changes', exact: true }).click();
			await expect(settingsDialog).toHaveCount(0);
			await expect(more).toBeFocused();
			await expect(projects).toHaveAttribute('aria-label', 'Renamed research');
			await expect(currentProject).toHaveText('Renamed research');

			await projectsAction.click();
			const card = catalog.getByRole('button', { name: 'Renamed research', exact: true });
			await expect(card.locator('.ash-project-card-icon [data-ash-icon-id="clockface"]')).toHaveCSS('color', previewColor);
			await page.setViewportSize({ width: 1440, height: 890 });
			await expect(catalog.locator('.ash-project-card')).toHaveCount(2);
			const bounds = (await card.boundingBox())!;
			expect(bounds.height).toBe(64);
			expect(bounds.y).toBe((await remote.boundingBox())!.y);
			await card.hover();
			await page.screenshot({ path: info.outputPath(`project-cards-${locale}.png`) });
			await page.setViewportSize({ width: 800, height: 720 });
			await expect.poll(async () => (await card.boundingBox())!.y !== (await remote.boundingBox())!.y).toBe(true);
			await page.setViewportSize({ width: 1280, height: 720 });
			await card.click();
			await sources.click();
			const note = context.getByRole('button', { name: 'Reading notes', exact: true });
			await expect(note).toBeVisible();
			await expect(note).toHaveAttribute('aria-haspopup', 'dialog');
			await expect(note.getByText(chinese ? '文本' : 'TEXT', { exact: true })).toBeVisible();
			await expect(note.locator('.ash-projects-material-card-excerpt')).toContainText('# Reading list');
			await note.press('Enter');
			const preview = page.getByRole('dialog', { name: 'Reading notes', exact: true });
			await expect(projects).toBeVisible();
			await expect(preview.locator('.line-numbers').first()).toHaveText('1');
			await expect(preview.getByText('第一章').first()).toBeVisible();
			await expect(preview.locator('.stanza-editor-input')).toHaveAttribute('aria-readonly', 'true');
			await page.keyboard.press('Escape');
			await expect(preview).toHaveCount(0);
			await expect(note).toBeFocused();
			const selectNote = context.getByRole('checkbox', { name: chinese ? '选择 Reading notes' : 'Select Reading notes', exact: true });
			await selectNote.press('Space');
			await expect(selectNote).toBeChecked();
			await context.getByRole('button', { name: chinese ? '移除所选（1）' : 'Remove selected (1)', exact: true }).press('Enter');
			const confirm = page.getByRole('dialog').filter({ hasText: chinese ? '从此项目移除 Reading notes？' : 'Remove Reading notes from this project?' });
			await confirm.getByRole('button', { name: chinese ? '移除' : 'Remove', exact: true }).click();
			await expect(note).toHaveCount(0);
			await expect(addMaterials).toBeFocused();
			await projectsAction.click();
			await remote.click();
			await expect(projects).toHaveAccessibleName('Remote research');
		});

		test(`returns to the project catalog and retains the draft when a project is reopened (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&catalog&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.evaluate(() => window.ashSessionsIntegration.updateConfiguration('models.hidden', [
				{ provider: 'fixture', model: 'layout-model', visible: true },
			]));
			const projectsEntry = page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item');
			const card = page.locator('.ash-projects-view [data-project-id] .ash-project-card-open');
			await projectsEntry.click();
			await card.click();
			const composer = page.locator('.ash-projects-composer');
			await expect(composer).toHaveAccessibleName(chinese ? '在项目中新建聊天' : 'New chat in project');
			await expect(composer).toBeVisible();
			const form = composer.locator('.ash-chat-input-adaptive');
			await expect(form).toBeVisible();
			const editor = new Editor(composer);
			const input = editor.input;
			await input.focus();
			await editor.waitForEditorFocus();
			await expect(composer.getByRole('button', { name: chinese ? '项目或文件夹' : 'Project or folder', exact: true })).toHaveCount(0);
			const sources = page.getByRole('tab', { name: chinese ? '来源' : 'Sources', exact: true });
			const overview = page.getByRole('tab', { name: chinese ? '概览' : 'Overview', exact: true });
			await sources.click();
			const materials = page.locator('.ash-projects-materials');
			await expect(materials.getByRole('button', { name: chinese ? '使用文件夹' : 'Use a folder' })).toHaveCount(0);
			const addMaterials = materials.getByRole('button', { name: chinese ? '添加项目资料' : 'Add project materials', exact: true });
			await addMaterials.press('Enter');
			const upload = page.getByRole('menuitem', { name: chinese ? '上传或添加文件' : 'Upload or add files', exact: true });
			await expect(upload).toBeFocused();
			await upload.press('ArrowDown');
			const addText = page.getByRole('menuitem', { name: chinese ? '添加文本内容' : 'Add text content', exact: true });
			await expect(addText).toBeFocused();
			await addText.press('ArrowDown');
			const useFolder = page.getByRole('menuitem', { name: chinese ? '使用文件夹' : 'Use a folder', exact: true });
			await expect(useFolder).toBeFocused();
			await useFolder.press('Escape');
			await expect(addMaterials).toBeFocused();
			await overview.click();

			const editorHost = form.locator('.ash-chat-input-editor-host');
			const attach = form.getByRole('button', { name: chinese ? '添加上下文' : 'Add context', exact: true });
			const model = form.locator('.ash-chat-input-model-action');
			const voice = form.locator('.ash-chat-input-voice');
			await expect(form).toHaveClass(/\bexpanded\b/u);
			await expect(model).toHaveAccessibleName(chinese ? '选择模型' : 'Select model');
			const [editorBounds, attachBounds, voiceBounds, modelBounds] = await Promise.all(
				[editorHost, attach, voice, model].map(control => control.boundingBox()),
			);
			expect(attachBounds!.y).toBeGreaterThanOrEqual(editorBounds!.y + editorBounds!.height);
			expect(voiceBounds!.y).toBe(attachBounds!.y);
			expect(attachBounds!.x).toBeCloseTo(editorBounds!.x);
			expect(modelBounds!.y).toBeCloseTo(voiceBounds!.y);
			expect(modelBounds!.x).toBeGreaterThan(attachBounds!.x + attachBounds!.width);
			expect(modelBounds!.x + modelBounds!.width).toBeLessThanOrEqual(voiceBounds!.x);

			await model.press('Enter');
			const picker = page.getByRole('dialog', { name: chinese ? '选择聊天模型' : 'Choose a chat model' });
			const fixtureModel = picker.getByRole('menuitemradio', { name: 'Layout fixture' });
			await expect(fixtureModel).toBeVisible();
			await fixtureModel.press('Enter');
			const effort = picker.getByRole('slider', { name: chinese ? '推理强度' : 'Effort' });
			await expect(effort).toHaveAttribute('aria-valuetext', chinese ? '低' : 'Low');
			await effort.press('ArrowRight');
			await expect(effort).toHaveAttribute('aria-valuetext', chinese ? '高' : 'High');
			await effort.press('Escape');
			await expect(picker).toBeHidden();
			await expect(model).toBeFocused();
			await expect(model).toHaveAccessibleName(chinese ? 'Layout fixture 高' : 'Layout fixture High');

			await input.focus();
			await input.evaluate(element => {
				const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='), character => character.charCodeAt(0));
				const clipboard = new DataTransfer();
				clipboard.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
				element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }));
			});
			const thumbnail = form.getByRole('button', { name: chinese ? '预览 image.png' : 'Preview image.png', exact: true });
			await expect(thumbnail.locator('img')).toBeVisible();
			await editor.waitForEditorContents(text => text === '');
			await expect(form.getByRole('button', { name: chinese ? '发送' : 'Send', exact: true })).toBeEnabled();
			const thumbnailBounds = (await thumbnail.boundingBox())!;
			expect(thumbnailBounds.y + thumbnailBounds.height).toBeLessThanOrEqual((await editorHost.boundingBox())!.y);
			await page.screenshot({ path: info.outputPath(`project-image-composer-${locale}.png`) });
			await thumbnail.click();
			const preview = page.getByRole('dialog', { name: chinese ? '预览 image.png' : 'Preview image.png', exact: true });
			await expect(preview.getByRole('img', { name: 'image.png' })).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(thumbnail).toBeFocused();
			await input.focus();
			await editor.waitForTypeInEditor('Draft for this project');
			await input.press('Shift+Enter');
			await expect(form).toHaveClass(/\bexpanded\b/u);
			const expandedEditor = (await editorHost.boundingBox())!;
			expect((await attach.boundingBox())!.y).toBeGreaterThanOrEqual(expandedEditor.y + expandedEditor.height);
			await input.press('Backspace');
			await input.press('ArrowLeft');
			const originalEditor = await input.elementHandle();
			await page.evaluate(() => window.ashSessionsIntegration.refreshProject());
			await expect(page.locator('.ash-projects-body')).toHaveAttribute('aria-busy', 'false');
			await expect(input).toBeFocused();
			await editor.waitForTypeInEditor('!');
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
			expect(await originalEditor!.evaluate(element => element.isConnected)).toBe(true);
			await page.locator('[data-action-id="sessions.newSession"] button').click();
			await expect(page.locator('.ash-projects')).toBeHidden();
			await projectsEntry.click();
			await expect(page.locator('.ash-projects-view')).toBeVisible();
			await expect(card).toBeVisible();
			await expect(composer).toBeHidden();
			await page.locator('[data-action-id="sessions.search"] button').click();
			const searchDialog = page.locator('.ash-sessions-search-dialog');
			const search = searchDialog.getByRole('combobox');
			await search.fill('Search project fixture');
			await searchDialog.getByRole('option', { name: 'Search project fixture', exact: true }).click();
			await expect(page.locator('.ash-projects')).toHaveAccessibleName('Search project fixture');
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
			expect(await originalEditor!.evaluate(element => element.isConnected)).toBe(true);
			await projectsEntry.click();
			await card.click();
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
			expect(await originalEditor!.evaluate(element => element.isConnected)).toBe(true);
			await expect(thumbnail).toBeVisible();
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				for (const width of [1280, 600]) {
					await page.setViewportSize({ width, height: 720 });
					const projectPane = page.locator('.ash-projects');
					await expect.poll(() => projectPane.evaluate(element => element.classList.contains('narrow'))).toBe(width === 600);
					const bounds = (await composer.boundingBox())!;
					expect(bounds.width).toBeGreaterThan(200);
					expect(bounds.height).toBeGreaterThan(30);
					expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
					const detail = (await page.locator('.ash-projects-detail').boundingBox())!;
					const header = (await projectPane.locator('.ash-projects-page-header').boundingBox())!;
					const cardBounds = (await projectPane.locator('.ash-projects-detail-card').first().boundingBox())!;
					expect(bounds.y).toBeCloseTo(detail.y);
					expect(bounds.x).toBeCloseTo(detail.x);
					expect(cardBounds.x + cardBounds.width).toBeCloseTo(detail.x + detail.width);
					if (width === 600) {
						expect(header.y).toBeGreaterThan(bounds.y + bounds.height);
						expect(bounds.width).toBeCloseTo(cardBounds.width);
					} else {
						expect(header.y).toBeCloseTo(bounds.y);
						expect(bounds.x + bounds.width).toBeLessThan(cardBounds.x);
						expect(bounds.width).toBeGreaterThan(cardBounds.width);
					}
					await expect(composer).toBeInViewport({ ratio: 1 });
					const card = projectPane.locator('.ash-projects-detail-card');
					const instructions = card.getByRole('region', { name: chinese ? '指令' : 'Instructions', exact: true });
					const files = card.getByRole('region', { name: chinese ? '上下文' : 'Context', exact: true });
					await expect(instructions).toBeVisible();
					await expect(files).toHaveCount(0);
					const instructionBounds = (await instructions.boundingBox())!;
					await sources.click();
					await expect(composer).toBeVisible();
					expect(await composer.boundingBox()).toEqual(bounds);
					await expect(files).toBeVisible();
					expect((await files.boundingBox())!.width).toBeCloseTo(instructionBounds.width);
					await overview.click();
					await expect(composer.locator('.ash-chat-input-part')).toHaveCSS('padding', '0px');
					await page.screenshot({ path: info.outputPath(`project-composer-${locale}-${theme}-${width}.png`) });
				}
			}
			await thumbnail.focus();
			await page.keyboard.press('Tab');
			const remove = form.getByRole('button', { name: chinese ? '移除 image.png' : 'Remove image.png', exact: true });
			await expect(remove).toBeFocused();
			await remove.press('Enter');
			await expect(thumbnail).toHaveCount(0);
			await expect(input).toBeFocused();
			await editor.waitForEditorContents(text => text === 'Draft for this projec!t');
		});

		test(`keeps project dialog sizing and content insets independent of stylesheet order (${locale})`, async () => {
			const { page, info } = browser;
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const create = page.getByRole('toolbar', { name: locale === 'zh-CN' ? '项目操作' : 'Project actions', exact: true })
				.getByRole('button', { name: locale === 'zh-CN' ? '新建项目' : 'New project', exact: true });
			await create.press('Enter');
			const dialog = page.getByRole('dialog');
			const close = dialog.getByRole('button', { name: locale === 'zh-CN' ? '关闭对话框' : 'Close Dialog', exact: true });
			// Loading the base widget last must not replace the host's geometry.
			const lateBaseStyles = await page.addStyleTag({ path: 'src/ash/base/browser/ui/dialog/dialog.css' });
			const name = dialog.locator('.ash-project-name');
			await expect(name).toHaveCSS('height', '28px');
			const instructions = dialog.locator('.ash-input-box-instructions');
			const textarea = instructions.locator('textarea');
			await expect(name).toHaveClass(/ash-input-box-form/);
			await expect(textarea).toHaveAccessibleName(locale === 'zh-CN' ? '指令' : 'Instructions');
			await expect(textarea).toHaveCSS('height', '136px');
			await expect(textarea).toHaveCSS('resize', 'none');
			await close.focus();
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				const input = name.locator('input');
				await expect(input).toHaveCSS('height', '28px');
				const bounds = await name.boundingBox();
				await input.focus();
				await expect(name).toHaveCSS('outline-style', 'solid');
				await expect(name).toHaveCSS('outline-width', '1px');
				await expect(name).toHaveCSS('outline-offset', '0px');
				expect(await name.boundingBox()).toEqual(bounds);
				if (theme.includes('high-contrast')) {
					await expect(name).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
					await expect(name).not.toHaveCSS('box-shadow', /6px 1px/);
				} else {
					await expect(name).toHaveCSS('transition-duration', '0.06s');
					await expect(name).toHaveCSS('box-shadow', /0px 0px 6px 1px/);
					await dialog.screenshot({ path: info.outputPath(`project-name-focused-${theme}.png`) });
				}
				await close.focus();
				await expect(name).toHaveCSS('outline-style', 'none');
				await expect(name).not.toHaveCSS('box-shadow', /0px 0px 6px 1px/);
				if (theme === 'ash-light') {
					await page.emulateMedia({ reducedMotion: 'reduce' });
					await input.focus();
					await expect.poll(() => name.evaluate(element => parseFloat(getComputedStyle(element).transitionDuration))).toBeLessThan(0.001);
					await expect(name).toHaveCSS('box-shadow', /0px 0px 6px 1px/);
					await close.focus();
					await page.emulateMedia({ reducedMotion: 'no-preference' });
				}
				const fill = await name.evaluate(element => getComputedStyle(element).backgroundColor);
				await expect(instructions).toHaveCSS('background-color', fill);
				await expect(textarea).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await expect(name).toHaveCSS('border-radius', '8px');
				await expect(instructions).toHaveCSS('border-radius', '8px');
				await expect(textarea).toHaveCSS('font-size', await input.evaluate(element => getComputedStyle(element).fontSize));
				await expect(textarea).toHaveCSS('font-family', await input.evaluate(element => getComputedStyle(element).fontFamily));
				await input.press('Tab');
				await expect(textarea).toBeFocused();
				await expect(instructions).toHaveCSS('outline-style', 'solid');
				if (!theme.includes('high-contrast')) await expect(instructions).toHaveCSS('box-shadow', /0px 0px 6px 1px/u);
				await close.focus();
				const clear = 'rgba(0, 0, 0, 0)';
				if (theme.includes('high-contrast')) {
					await expect(name).not.toHaveCSS('box-shadow', /rgba\(0, 0, 0, 0\)/);
					await expect(instructions).not.toHaveCSS('border-color', clear);
				} else {
					await expect(name).toHaveCSS('box-shadow', /rgba\(0, 0, 0, 0\)/);
					await expect(instructions).toHaveCSS('border-color', clear);
				}
				for (const { width, height } of [{ width: 1280, height: 720 }, { width: 500, height: 360 }]) {
					await page.setViewportSize({ width, height });
					await expect(dialog).toHaveCSS('width', `${Math.min(520, width - 40)}px`);
					if (height < 400) await expect(dialog).toHaveCSS('height', `${height - 40}px`);
					await expect(dialog).toHaveCSS('padding', height < 400 ? '16px' : '20px 24px 24px');
					await expect(dialog).toHaveCSS('border-radius', '16px');
					await expect(dialog.locator('.ash-dialog-header')).toHaveCSS('gap', '8px');
					await expect(dialog.locator('.ash-dialog-header')).toHaveCSS('height', '28px');
					await expect(close).toHaveCSS('width', '28px');
					await expect(close).toHaveCSS('height', '28px');
					await expect(close).toHaveCSS('border-radius', '8px');
					await expect(close.locator('[data-ash-icon-id="dialog-close"]')).toHaveCSS('width', '20px');
					const alignment = await close.evaluate(button => {
						const header = button.closest('header')!.getBoundingClientRect();
						const target = button.getBoundingClientRect();
						return target.top + target.height / 2 - header.top - header.height / 2;
					});
					expect(alignment).toBeCloseTo(0);
					await expect(dialog.locator('.ash-dialog-body')).toHaveCSS('padding', '0px');
					const bounds = (await dialog.boundingBox())!;
					expect(bounds.x).toBeGreaterThanOrEqual(20);
					expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 20);
					expect(bounds.y).toBeGreaterThanOrEqual(20);
					expect(bounds.y + bounds.height).toBeLessThanOrEqual(height - 20);
					if (height >= 400) {
						expect(await dialog.evaluate(element => element.scrollHeight <= element.clientHeight)).toBe(true);
					}
					if (theme === 'ash-light') await page.screenshot({ path: info.outputPath(`project-dialog-${locale}-${width}.png`) });
				}
			}
			await lateBaseStyles.evaluate(element => element.parentNode?.removeChild(element));
			await expect(create).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await expect(create).toBeFocused();
		});

		test(`navigates project pages and opens project actions from the keyboard (${locale})`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const projectRow = page.locator('.ash-projects-view .ash-project-card');
			const row = projectRow.locator('.ash-project-card-open');
			const project = page.locator('.ash-projects');
			await project.locator('h1').click();
			await expect(row).toBeVisible();
			const firstAction = projectRow.getByRole('toolbar').getByRole('button').first();
			await expect(firstAction).toHaveCSS('opacity', '0');
			await project.getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true }).press('Tab');
			await expect(row).toBeFocused();
			await expect(firstAction).toHaveCSS('opacity', '1');
			await page.keyboard.press('Enter');
			const overview = project.getByRole('tab', { name: chinese ? '概览' : 'Overview', exact: true });
			const sources = project.getByRole('tab', { name: chinese ? '来源' : 'Sources', exact: true });
			await expect(overview).toHaveAttribute('aria-selected', 'true');
			const initialSize = page.viewportSize()!;
			for (const width of [1720, 860]) {
				await page.setViewportSize({ width, height: initialSize.height });
				await expect.poll(() => project.evaluate(element => {
					const card = element.querySelector('.ash-projects-detail-card')!.getBoundingClientRect();
					const tabs = element.querySelector('[role="tablist"]')!.getBoundingClientRect();
					const pane = element.getBoundingClientRect();
					const detail = element.querySelector('.ash-projects-detail')!.getBoundingClientRect();
					return Math.abs(detail.width - Math.min(960, pane.width - 40)) < 1
						&& Math.abs(detail.left + detail.right - pane.left - pane.right) < 1
						&& Math.abs(tabs.left - card.left) < 1 && tabs.bottom < card.top;
				})).toBe(true);
			}
			await page.setViewportSize(initialSize);
			await overview.press('ArrowRight');
			await expect(sources).toBeFocused();
			await expect(overview).toHaveAttribute('aria-selected', 'true');
			await sources.press('Enter');
			await expect(sources).toHaveAttribute('aria-selected', 'true');
			await expect(project.getByRole('tabpanel')).toHaveAccessibleName(chinese ? '来源' : 'Sources');

			await expect(project.locator('.ash-projects-page-header button[aria-pressed]')).toHaveCount(0);
			const more = page.getByRole('button', { name: chinese ? '项目菜单' : 'Project menu', exact: true });
			await more.press('Enter');
			const settings = page.getByRole('menuitem', { name: chinese ? '编辑' : 'Edit', exact: true });
			const menu = page.getByRole('menu').filter({ has: settings });
			await expect(menu.getByRole('menuitem', { name: chinese ? '重命名' : 'Rename', exact: true })).toBeFocused();
			await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
			await expect(menu.locator('.ash-menu-keybinding')).toHaveText(['R', 'E', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
			await expect(menu.getByRole('menuitem')).toHaveCount(4);
			const trailingGap = await menu.evaluate(element => {
				const shortcut = element.querySelector('.ash-menu-keybinding')!;
				return element.getBoundingClientRect().right - shortcut.getBoundingClientRect().right;
			});
			expect(trailingGap).toBeCloseTo(16, 0);
			await page.keyboard.press('ArrowDown');
			await expect(settings).toBeFocused();
			await settings.press('Enter');
			const memoryLabel = chinese ? '项目记忆' : 'Project memory';
			const memoryButton = page.getByRole('dialog').getByRole('button', { name: memoryLabel, exact: true });
			await memoryButton.press('Enter');
			const memories = page.getByRole('dialog', { name: memoryLabel, exact: true });
			await expect(memories).toBeVisible();
			await expect(memories.locator('textarea')).toHaveCSS('resize', 'none');
			await page.keyboard.press('Escape');
			await expect(memories).toHaveCount(0);
			await expect(memoryButton).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
			await sources.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(chinese ? /在「概览」和「来源」之间移动/ : /move between Overview and Sources/);
			await page.keyboard.press('Escape');
			await expect(sources).toBeFocused();
		});

		test(`shows the project date without a preview on hover or focus (${locale})`, async () => {
			const { page } = browser;
			const updatedAt = new Date('2026-10-25T18:00:00Z');
			const createdAt = updatedAt.getTime() - 5 * 86_400_000;
			await page.clock.install();
			await page.goto(
				`/sessions.html?search&locale=${locale}&pinnedProject=search-project&projectUpdatedAt=${updatedAt.getTime()}&projectCreatedAt=${createdAt}`,
			);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const card = page.locator('.ash-projects-view [data-project-id] .ash-project-card-open');
			await expect(card).toHaveAccessibleName('Search project fixture');
			await expect(card.locator('.ash-project-card-name')).toHaveText('Search project fixture');
			await expect(card.locator('time')).toHaveAttribute('datetime', updatedAt.toISOString());
			const preview = page.getByRole('tooltip').locator('.ash-sessions-list-preview');
			await card.hover();
			await page.clock.fastForward(1500);
			await expect(preview).toHaveCount(0);
			await page.mouse.move(0, 0);
			await card.focus();
			await page.clock.fastForward(1500);
			await expect(preview).toHaveCount(0);
			await expect(card).toBeFocused();

			const sidebarProject = page.locator('[data-part="sidebar"]').getByRole('button', { name: 'Search project fixture', exact: true });
			await sidebarProject.hover();
			await page.clock.fastForward(1500);
			await expect(preview).toContainText('Search project fixture');
		});

		test(`project context menus expose shortcuts only for available actions without preselecting a pointer action (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?search&pinnedProject=search-project&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const menu = page.getByRole('menu');
			const project = page.getByRole('button', { name: 'Search project fixture', exact: true });
			const mac = process.platform === 'darwin';
			const deleteLabel = mac ? '⌫' : 'Delete';
			const openMenu = async (surface: string, keys: string[]) => {
				await page.locator(surface).locator(project).click({ button: 'right' });
				await expect(menu).toBeFocused();
				await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
				await expect(menu.locator('.ash-menu-keybinding')).toHaveText(keys);
				await expect(menu.getByRole('menuitem').last()).toHaveAttribute('aria-keyshortcuts', mac ? 'Backspace' : 'Delete');
				const separator = menu.getByRole('separator');
				await expect(separator).toHaveCount(1);
				const first = menu.getByRole('menuitem').first();
				await expect(first).toHaveCSS('height', '28px');
				const label = await first.locator('.ash-button-label').boundingBox();
				expect(label!.x).toBeCloseTo((await separator.boundingBox())!.x, 0);
				await page.keyboard.press('ArrowDown');
				await expect(first).toBeFocused();
			};

			// The search fixture's sidebar has no project form handler.
			await openMenu('[data-part="sidebar"]', ['P', 'R', 'A', deleteLabel]);
			await page.keyboard.press('m');
			await expect(menu).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(menu).toBeHidden();

			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await openMenu('.ash-projects-view', ['P', 'D', 'E', 'A', deleteLabel]);
			await page.keyboard.press('m');
			await expect(menu).toBeVisible();
			await page.keyboard.press('e');
			await expect(menu).toBeHidden();
			const edit = page.getByRole('dialog', { name: locale === 'zh-CN' ? '编辑' : 'Edit', exact: true });
			const memoryLabel = locale === 'zh-CN' ? '项目记忆' : 'Project memory';
			const memoryButton = edit.getByRole('button', { name: memoryLabel, exact: true });
			await memoryButton.click();
			const memory = page.getByRole('dialog', { name: memoryLabel, exact: true });
			await expect(memory).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(memory).toBeHidden();
			await expect(memoryButton).toBeFocused();
			await page.keyboard.press('Escape');
			await expect(edit).toBeHidden();

			const card = page.locator('.ash-projects-view').locator(project);
			await card.hover();
			const more = page.locator('.ash-project-card-actions').getByRole('button', { name: locale === 'zh-CN' ? '更多操作' : 'More Actions', exact: true });
			await more.click();
			await expect(menu).toBeFocused();
			await expect(menu.locator('.ash-menu-action-icon')).toHaveCount(0);
			await expect(menu.locator('.ash-menu-keybinding')).toHaveText(['P', 'D', 'E', 'A', deleteLabel]);
			await page.keyboard.press('m');
			await expect(menu).toBeFocused();
			await page.keyboard.press('e');
			await expect(memoryButton).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
		});

		test(`opens shared project actions by keyboard and preserves pinning (${locale})`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const row = page.locator('.ash-projects-view [data-project-id]');
			const card = row.getByRole('button', { name: 'Search project fixture', exact: true });
			const toolbar = row.getByRole('toolbar');
			const more = toolbar.getByRole('button', { name: chinese ? '更多操作' : 'More Actions', exact: true });
			const buttons = toolbar.getByRole('button');
			await expect(buttons).toHaveCount(2);
			await expect(buttons.first()).toHaveAttribute('aria-haspopup', 'menu');
			const menu = page.getByRole('menu');
			const pin = menu.getByRole('menuitem', { name: chinese ? '置顶' : 'Pin', exact: true });
			const unpin = menu.getByRole('menuitem', { name: chinese ? '取消置顶' : 'Unpin', exact: true });
			await card.press('Shift+F10');
			await expect(pin).toBeFocused();
			await expect(menu).toHaveCSS('min-width', '128px');
			await expect(more).toHaveAttribute('aria-expanded', 'false');
			await page.keyboard.press('Escape');
			await expect(card).toBeFocused();
			await card.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(
				chinese ? /按 E 编辑项目名称/ : /E to edit the project name/,
			);
			await page.keyboard.press('Escape');
			await expect(card).toBeFocused();
			await page.keyboard.press('Tab');
			await expect(more).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(more).toHaveAttribute('aria-expanded', 'true');
			await expect(more).toHaveCSS('opacity', '1');
			await expect(menu).toHaveCSS('min-width', '128px');
			await expect(pin).toBeFocused();
			await expect(unpin).toHaveCount(0);
			await pin.press('p');
			await expect(menu).toBeHidden();
			await expect(more).toBeFocused();
			await expect(buttons.last()).toHaveAttribute('aria-pressed', 'true');
			await more.press('Enter');
			await expect(unpin).toBeFocused();
			await expect(pin).toHaveCount(0);
			await unpin.press('p');
			await expect(menu).toBeHidden();
			await expect(more).toBeFocused();
			await expect(buttons.last()).toHaveAttribute('aria-pressed', 'false');
			await page.keyboard.press('ArrowRight');
			await expect(buttons.last()).toBeFocused();
			await page.keyboard.press('Enter');
			await expect(buttons.last()).toHaveAttribute('aria-pressed', 'true');
			await expect(buttons.last()).toBeFocused();
			await expect(more).toHaveCSS('opacity', '1');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').focus();
			await expect(more).toHaveCSS('opacity', '0');
			await expect(buttons.last()).toHaveCSS('opacity', '1');
			await expect(buttons.last()).toHaveCSS('pointer-events', 'auto');
			await card.press('Shift+F10');
			await expect(unpin).toBeFocused();
			await unpin.press('p');
			await expect(card).toBeFocused();
			await expect(buttons.last()).toHaveAttribute('aria-pressed', 'false');
			await more.press('Enter');
			const settings = menu.getByRole('menuitem', { name: chinese ? '编辑' : 'Edit', exact: true });
			const memoryLabel = chinese ? '项目记忆' : 'Project memory';
			await settings.press('Enter');
			const dialog = page.getByRole('dialog', { name: chinese ? '编辑' : 'Edit', exact: true });
			await expect(dialog.getByRole('button', { name: memoryLabel, exact: true })).toBeVisible();
			await expect(dialog.getByRole('textbox', { name: chinese ? '你正在做什么？' : 'What are you working on?', exact: true })).toHaveValue('Search project fixture');
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await expect(more).toBeFocused();
		});

		test(`uses the shared toolbar for sorting and creating projects and finds projects through Global Search (${locale})`, async () => {
			const { page } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			const catalog = page.locator('.ash-projects-view');
			const toolbar = catalog.locator('.ash-catalog-header').getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true });
			const filter = toolbar.getByRole('button', { name: chinese ? '项目排序' : 'Sort projects', exact: true });
			const create = toolbar.getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true });
			const globalSearch = page.locator('.ash-sessions-titlebar').getByRole('button', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
			const row = catalog.getByRole('button', { name: 'Search project fixture', exact: true });
			const menu = page.getByRole('menu');
			const emptyState = page.locator('.ash-projects-empty');
			const dialog = page.getByRole('dialog', { name: chinese ? '创建项目' : 'Create a project', exact: true });

			await expect(emptyState).toBeHidden();
			await create.press('Enter');
			await expect(dialog).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);

			await expect(toolbar.getByRole('button')).toHaveCount(3);
			await expect(toolbar.locator('[data-action-id="projects.search"] button:visible')).toHaveCount(1);
			await expect(toolbar.locator('[data-action-id="submenu.ProjectSort"] button')).toHaveAttribute('aria-haspopup', 'menu');
			await expect(toolbar.locator('[data-action-id="projects.catalog.create"] button')).toHaveAttribute('aria-haspopup', 'dialog');
			await expect(globalSearch).toBeHidden();
			await page.locator('[data-action-id="ash.sessions.toggleSidebar"] button').click();
			await expect(globalSearch).toBeVisible();
			const trigger = toolbar.getByRole('button', { name: chinese ? '搜索项目' : 'Search projects' });
			await trigger.click();
			const search = toolbar.getByRole('searchbox');
			await expect(search).toBeFocused();
			const field = toolbar.locator('.ash-input-box-search');
			await expect(field).toBeVisible();
			await expect(search).toHaveCSS('outline-style', 'none');
			await expect(field).toHaveCSS('outline-width', '1px');
			await expect(field).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			if (chinese) await toolbar.screenshot({ path: browser.info.outputPath('project-search.png'), animations: 'disabled' });
			await search.fill('nothing-matches');
			await expect(row).toHaveCount(0);
			await search.fill('fixture');
			await expect(row).toBeVisible();
			await search.press('ArrowLeft');
			await expect(search).toBeFocused();
			await filter.click();
			await expect(menu.getByRole('menuitemradio')).toHaveCount(3);
			await filter.click();
			await expect(menu).toBeHidden();
			await filter.press('Enter');
			await expect(menu.getByRole('menuitemradio')).toHaveCount(3);
			const sortName = chinese ? '按名称' : 'Alphabetical';
			await menu.getByRole('menuitemradio', { name: sortName, exact: true }).press('Enter');
			await expect(search).toHaveValue('fixture');
			await expect(search).toBeVisible();
			await expect(field.getByRole('button', { name: chinese ? '关闭搜索' : 'Close search', exact: true })).toBeVisible();
			await filter.press('Enter');
			await expect(menu.getByRole('menuitemradio', { name: sortName, exact: true })).toHaveAttribute('aria-checked', 'true');
			await page.keyboard.press('Escape');
			await filter.press('ArrowLeft');
			await expect(search).toBeFocused();
			await search.press('Escape');
			await expect(trigger).toBeFocused();
			await expect(search).toBeHidden();
			await trigger.press('ArrowRight');
			await expect(filter).toBeFocused();
			await filter.press(process.platform === 'darwin' ? 'Control+Meta+k' : 'Control+Alt+k');
			await expect(catalog.getByRole('searchbox')).toHaveCount(0);
			const searchDialog = page.locator('.ash-sessions-search-dialog');
			const query = searchDialog.getByRole('combobox');
			await expect(query).toBeFocused();
			const searchField = searchDialog.locator('.ash-sessions-search-header > .ash-input-box-filter');
			await expect(searchField).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(searchField).toHaveCSS('border-color', 'rgba(0, 0, 0, 0)');
			if (chinese) await searchDialog.screenshot({ path: browser.info.outputPath('global-search.png'), animations: 'disabled' });
			await query.fill('Search project fixture');
			await expect(searchDialog.getByRole('option', { name: /Search project fixture/ })).toBeVisible();
			await query.press('Escape');
			await expect(filter).toBeFocused();
			await expect(row).toBeVisible();

			await filter.focus();
			await page.keyboard.press('ArrowRight');
			await expect(create).toBeFocused();
			await page.keyboard.press('Enter');
			const title = dialog.getByRole('textbox', { name: chinese ? '你正在做什么？' : 'What are you working on?', exact: true });
			await expect(title).toBeFocused();
			await title.fill('Unavailable project save');
			const submit = dialog.getByRole('button', { name: chinese ? '创建' : 'Create', exact: true });
			await submit.click();
			await expect(dialog.getByRole('alert')).toContainText("Web App Server operation 'project/create' is unavailable");
			await expect(submit).toBeEnabled();
			await page.keyboard.press('Escape');
			await page.getByRole('button', { name: chinese ? '放弃更改' : 'Discard', exact: true }).click();
			await expect(dialog).toHaveCount(0);
			await expect(create).toBeFocused();
			await filter.press('Alt+F1');
			await expect(page.locator('.ash-accessible-view-content')).toHaveValue(
				chinese ? /使用「搜索项目」按名称筛选/ : /Search projects filters by name/,
			);
			await page.keyboard.press('Escape');
			await expect(filter).toBeFocused();

			const command = chinese ? '切换已归档项目视图' : 'Toggle Archived Projects';
			const palette = page.locator('.ash-quick-pick');
			for (const archived of [true, false]) {
				await page.keyboard.press('F1');
				await palette.getByRole('combobox').fill(`>${command}`);
				await palette.getByText(command, { exact: true }).click();
				if (archived) await expect(catalog.getByRole('heading', { name: chinese ? '已归档' : 'Archived', exact: true })).toBeFocused();
				else await expect(row).toBeFocused();
			}
		});
	}
});

suite('Projects loading states', () => {
	const browser = useBrowserTests();
	teardown(async () => {
		expect(await browser.page.evaluate(() => window.ashSessionsIntegration.errors)).toEqual([]);
	});

	const holdList = () => browser.page.evaluateHandle(() => {
		const projects = globalThis.ashWebWorkbenchHost!.api.projects;
		const original = projects.list;
		let finish!: () => void;
		const pending = new Promise<void>(resolve => {
			finish = resolve;
		});
		projects.list = async scope => {
			await pending;
			return original.call(projects, scope);
		};
		return {
			release: () => {
				projects.list = original;
				finish();
			},
		};
	});

	test('keeps the empty state visible while refreshing after returning from Scheduled', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?automations&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(async () => {
			globalThis.ashWebWorkbenchHost!.api.projects.list = async () => [];
			await window.ashSessionsIntegration.openChat();
		});
		const navigation = page.locator('.ash-sessions-activity-content');
		const projects = navigation.getByRole('button', { name: 'Projects', exact: true });
		const empty = page.locator('.ash-projects-empty');
		const list = page.locator('.ash-projects-view-list');
		await projects.click();
		await expect(list).toHaveAttribute('aria-busy', 'false');
		await expect(empty).toBeVisible();
		await navigation.getByRole('button', { name: 'Scheduled', exact: true }).click();
		await expect(empty).toBeHidden();
		const refresh = await holdList();
		try {
			await projects.click();
			await expect(list).toHaveAttribute('aria-busy', 'true');
			await expect(page.locator('.ash-projects-skeleton')).toHaveCount(0);
			await expect(empty).toBeVisible();
		} finally {
			await refresh.evaluate(gate => gate.release());
			await refresh.dispose();
		}
		await expect(list).toHaveAttribute('aria-busy', 'false');
		await expect(empty).toBeVisible();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`shows the project immediately and preserves the draft during loading and refresh (${locale})`, async () => {
			const { page, info } = browser;
			const chinese = locale === 'zh-CN';
			await page.goto(`/sessions.html?search&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const projects = page.locator('.ash-projects');
			const catalog = page.locator('.ash-projects-view');
			const body = catalog.locator('.ash-projects-view-list');
			const listSkeleton = catalog.locator('.ash-projects-skeleton');
			const skeleton = projects.locator('.ash-projects-skeleton');
			const firstLoad = await holdList();
			try {
				await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
				await expect(body).toHaveAttribute('aria-busy', 'true');
				await expect(listSkeleton).toHaveAttribute('aria-hidden', 'true');
				await expect(listSkeleton.locator('.ash-projects-skeleton-card')).toHaveCount(6);
				await expect(listSkeleton.locator('button, input, [tabindex]')).toHaveCount(0);
				await expect(catalog.getByRole('status')).toHaveText(chinese ? '正在加载项目…' : 'Loading projects…');
				await expect(projects.locator('.ash-projects-empty')).toBeHidden();
				for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
					await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
					const block = listSkeleton.locator('.ash-projects-skeleton-name').first();
					await expect(block).toBeVisible();
					const colors = await block.evaluate(element => ({
						fill: getComputedStyle(element).backgroundColor,
						canvas: getComputedStyle(element.closest('[data-part="customview"]')!).backgroundColor,
						outline: getComputedStyle(element).outlineStyle,
					}));
					if (theme.includes('contrast')) {
						expect(colors.outline).toBe('solid');
					} else {
						expect(colors.fill).not.toBe(colors.canvas);
					}
					await page.screenshot({ path: info.outputPath(`projects-list-loading-${locale}-${theme}.png`) });
				}
				const before = (await listSkeleton.locator('.ash-projects-skeleton-card').first().boundingBox())!;
				await firstLoad.evaluate(gate => gate.release());
				await expect(body).toHaveAttribute('aria-busy', 'false');
				await expect(listSkeleton).toHaveCount(0);
				const after = (await catalog.locator('[data-project-id] .ash-project-card-open').boundingBox())!;
				expect({ x: after.x, y: after.y, width: after.width, height: after.height }).toEqual(before);
			} finally {
				await firstLoad.evaluate(gate => gate.release());
				await firstLoad.dispose();
			}

			await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
			const detailLoad = await holdList();
			try {
				await catalog.getByRole('button', { name: 'Search project fixture', exact: true }).press('Enter');
				const detail = projects.locator('.ash-projects-detail');
				const composer = detail.locator('.ash-projects-composer');
				const editor = new Editor(composer);
				await expect(projects).toHaveAccessibleName('Search project fixture');
				await expect(projects.getByRole('status')).toHaveText(chinese ? '正在加载项目…' : 'Loading projects…');
				await expect(projects.getByRole('tablist')).toBeVisible();
				await expect(detail.getByRole('heading', { name: chinese ? '指令' : 'Instructions' })).toBeVisible();
				await expect(detail.getByRole('button', { name: chinese ? '查看记忆' : 'View memory' })).toBeDisabled();
				await expect(editor.input).toBeVisible();
				await expect(skeleton).toHaveCount(0);
				const geometry = () => projects.evaluate(root => {
					const rect = (selector: string) => {
						const { x, y, width, height } = root.querySelector(selector)!.getBoundingClientRect();
						return { x, y, width, height };
					};
					return {
						tabs: rect('[role="tablist"]'), header: rect('.ash-projects-page-header'),
						card: rect('.ash-projects-detail-card'), memory: rect('.ash-projects-memory-content'),
						composer: rect('.ash-projects-composer'),
					};
				});
				for (const width of [1446, 720]) {
					await page.setViewportSize({ width, height: 720 });
					await page.emulateMedia({ reducedMotion: 'reduce' });
					await expect.poll(() => projects.evaluate(element => element.classList.contains('narrow'))).toBe(width === 720);
					await expect.poll(() => detail.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
					const { tabs, card, header, composer: input } = await geometry();
					expect(card.x).toBeCloseTo(tabs.x);
					expect(card.x + card.width).toBeCloseTo(header.x + header.width);
					expect(card.y).toBeGreaterThan(tabs.y + tabs.height);
					if (width === 720) {
						expect(input.x).toBeCloseTo(card.x);
						expect(input.width).toBeCloseTo(card.width);
						expect(input.y + input.height).toBeLessThan(tabs.y);
					} else {
						expect(input.x + input.width).toBeLessThan(card.x);
						expect(input.y).toBeCloseTo(tabs.y);
					}
					await page.screenshot({ path: info.outputPath(`projects-detail-loading-${locale}-${width}.png`) });
				}
				await editor.input.focus();
				await editor.waitForEditorFocus();
				await editor.waitForTypeInEditor('Pending draft');
				await page.locator('.ash-sessions-titlebar-center-left').getByRole('button', { name: chinese ? '项目' : 'Projects', exact: true }).click();
				const row = catalog.getByRole('button', { name: 'Search project fixture', exact: true });
				await expect(row).toBeFocused();
				await row.press('Enter');
				await editor.waitForEditorContents(text => text === 'Pending draft');
				await expect(skeleton).toHaveCount(0);
				await editor.input.focus();
				await editor.waitForEditorFocus();
				const before = await geometry();
				await detailLoad.evaluate(gate => gate.release());
				await expect(projects).toHaveAccessibleName('Search project fixture');
				await expect(skeleton).toHaveCount(0);
				await expect(projects.getByRole('tablist')).toBeVisible();
				await expect(detail.getByRole('button', { name: chinese ? '查看记忆' : 'View memory' })).toBeEnabled();
				await editor.waitForEditorContents(text => text === 'Pending draft');
				await expect(editor.input).toBeFocused();
				expect(await geometry()).toEqual(before);
			} finally {
				await detailLoad.evaluate(gate => gate.release());
				await detailLoad.dispose();
			}

			const refresh = await holdList();
			try {
				await page.evaluate(() => window.ashSessionsIntegration.refreshProject());
				await expect(catalog).toBeHidden();
				await expect(projects.locator('.ash-projects-body')).toHaveAttribute('aria-busy', 'true');
				await expect(projects).toHaveAccessibleName('Search project fixture');
				await expect(projects.locator('.ash-projects-description')).toHaveText(
					'Synthetic project for Search navigation',
				);
				await expect(skeleton).toHaveCount(0);
				await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
				await expect(body).toHaveAttribute('aria-busy', 'true');
				await expect(catalog.locator('[data-project-id] .ash-project-card-name')).toHaveText('Search project fixture');
				await expect(skeleton).toHaveCount(0);
				await refresh.evaluate(gate => gate.release());
				await expect(body).toHaveAttribute('aria-busy', 'false');
			} finally {
				await refresh.evaluate(gate => gate.release());
				await refresh.dispose();
			}
		});
	}
});

suite('Project creation and editing', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	for (const locale of ['en', 'zh-CN']) test(`Projects list keeps toolbar controls compact without changing shared button defaults (${locale})`, async function () {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await openSessionsPage(page, `search${chinese ? '&locale=zh-CN' : ''}`);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const toolbar = page.getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true });
		const trigger = toolbar.getByRole('button', { name: chinese ? '搜索项目' : 'Search projects', exact: true });
		const search = toolbar.getByRole('searchbox');
		const close = toolbar.getByRole('button', { name: chinese ? '关闭搜索' : 'Close search', exact: true });
		const create = toolbar.getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true });
		const filter = toolbar.getByRole('button', { name: chinese ? '项目排序' : 'Sort projects', exact: true });
		await create.evaluate(element => {
			const reference = element.cloneNode(true) as HTMLButtonElement;
			reference.id = 'outside-sessions-button';
			document.body.append(reference);
		});
		const outside = page.locator('#outside-sessions-button');
		try {
			await expect(outside).toHaveCSS('min-height', '28px');
			await expect(outside).toHaveCSS('border-radius', '4px');
			for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-dark', 'ash-high-contrast-light']) {
				await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
				for (const button of [filter, create]) {
					await expect(button).toBeVisible();
					expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(24);
				}
				await filter.hover();
				await expect(filter).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				const hoverBackground = await filter.evaluate(button => getComputedStyle(button).backgroundColor);
				await trigger.click();
				await search.hover();
				await expect(close).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await close.hover();
				await expect(close).toHaveCSS('background-color', hoverBackground);
				await expect(search).toBeFocused();
				await search.hover();
				await expect(close).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await close.click();
				await expect(trigger).toBeFocused();
				await create.focus();
				await page.keyboard.press('Tab');
				await page.keyboard.press('Shift+Tab');
				await expect(create).toBeFocused();
				await expect(create).toHaveCSS('outline-style', 'solid');
			}
			await page.setViewportSize({ width: 640, height: 720 });
			await expect(create).toBeInViewport();
			await expect(page.locator('.ash-projects-view')).toBeVisible();
			await create.press('Enter');
			await expect(page.locator('.ash-projects-dialog')).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(create).toBeFocused();
			await page.screenshot({ path: testInfo.outputPath(`sessions-buttons-${locale}.png`) });
		} finally {
			await outside.evaluate(element => element.remove());
		}
	});

	for (const locale of ['en', 'zh-CN']) test(`Code creates a project from local source folders (${locale})`, async function () {
		const { page, info: testInfo } = browserTests;
		const chinese = locale === 'zh-CN';
		await openSessionsPage(page, `projectCreation&codeProjectCreation&codeProjectPrimary&locale=${locale}`);
		if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
		await page.locator('.ash-window-mode-control').getByRole('button').nth(1).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const trigger = list.getByRole('button', { name: chinese ? '分组和排序' : 'Group and sort', exact: true });
		const create = page.getByRole('menuitem', { name: chinese ? '创建项目' : 'Create project', exact: true });
		const dialog = page.getByRole('dialog', { name: chinese ? '创建项目' : 'Create a project', exact: true });
		const nameLabel = chinese ? '你正在做什么？' : 'What are you working on?';
		const name = dialog.getByRole('textbox', { name: nameLabel, exact: true });
		const appearanceLabel = chinese ? '更改项目外观' : 'Change project appearance';
		const appearance = dialog.getByRole('button', { name: appearanceLabel });
		const nameIcon = appearance.locator('[data-ash-icon-id="folder"]');
		const add = dialog.getByRole('button', { name: chinese ? '添加文件夹' : 'Add folder', exact: true });
		const addIcon = add.locator('[data-ash-icon-id="new-folder"]');
		const addLabel = add.locator('.ash-button-label');
		const source = dialog.getByRole('group', { name: chinese ? '源文件夹' : 'Source folders', exact: true });
		const folderPanel = source.locator('.ash-code-project-folder-panel');
		const submit = dialog.getByRole('button', { name: chinese ? '创建' : 'Create', exact: true });
		await trigger.press('Enter');
		await create.press('Enter');
		await expect(name).toBeFocused();
		await expect(name).toHaveAttribute('placeholder', 'New project');
		await expect(dialog.getByRole('textbox')).toHaveCount(2);
		await expect(add).toBeVisible();
		await expect(submit).toBeEnabled();
		const nameBounds = (await name.boundingBox())!;
		const sourceBounds = (await source.boundingBox())!;
		const dialogBounds = (await dialog.boundingBox())!;
		const submitBounds = (await submit.boundingBox())!;
		expect(sourceBounds.y).toBeGreaterThan(nameBounds.y + nameBounds.height);
		const nameIconBounds = (await nameIcon.boundingBox())!;
		const nameTextX = nameBounds.x + await name.evaluate(input => parseFloat(getComputedStyle(input).paddingInlineStart));
		expect((await addIcon.boundingBox())!.x).toBeCloseTo(nameIconBounds.x);
		expect((await addLabel.boundingBox())!.x).toBeCloseTo(nameTextX);
		const emptyPanel = (await folderPanel.boundingBox())!;
		const emptyAdd = (await add.boundingBox())!;
		const panelInset = emptyAdd.x - emptyPanel.x;
		expect(emptyPanel.width - emptyAdd.width - panelInset).toBeCloseTo(panelInset);
		expect(emptyAdd.y - emptyPanel.y).toBeCloseTo(panelInset);
		expect(emptyPanel.y + emptyPanel.height - emptyAdd.y - emptyAdd.height).toBeCloseTo(panelInset);
		const bottomInset = await dialog.evaluate(element => {
			const style = getComputedStyle(element);
			return parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth);
		});
		expect(dialogBounds.y + dialogBounds.height - submitBounds.y - submitBounds.height).toBeCloseTo(bottomInset);
		await dialog.screenshot({ path: testInfo.outputPath(`code-project-${locale}.png`) });
		await name.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(trigger).toBeFocused();
		await trigger.press('Enter');
		await create.press('Enter');
		await add.press('Enter');
		await expect(add).toBeFocused();
		const folders = source.getByRole('listitem');
		const names = folders.locator('.ash-code-project-folder-name');
		const firstPath = URI.file('/workspace/first').fsPath;
		await expect(names).toHaveText(['first']);
		await expect(folders.first()).toHaveCSS('border-bottom-width', '0px');
		await names.first().hover();
		await expect(dialog.getByRole('tooltip')).toHaveText(firstPath);
		await expect(dialog.locator('.ash-context-view-hover')).toHaveCSS('height', '24px');
		await add.hover();
		await expect(dialog.getByRole('tooltip').filter({ hasText: firstPath })).toHaveCount(0);
		await expect(name).toHaveAttribute('placeholder', 'first');
		await expect(submit).toBeEnabled();
		await add.press('Enter');
		await expect(names).toHaveText(['first', 'second']);
		const folderList = source.getByRole('list');
		await expect(folders.first()).toHaveCSS('border-bottom-width', '1px');
		await expect(folders.first()).toHaveCSS('border-bottom-color', await folderList.evaluate(list => getComputedStyle(list).borderBottomColor));
		await expect(folders.last()).toHaveCSS('border-bottom-width', '0px');
		await expect(name).toHaveAttribute('placeholder', 'first');
		const folderIcon = folders.first().locator('[data-ash-icon-id="folder"]');
		await expect(folderIcon).toBeVisible();
		const folderIconBounds = (await folderIcon.boundingBox())!;
		const folderNameBounds = (await names.first().boundingBox())!;
		const addIconBounds = (await addIcon.boundingBox())!;
		expect(folderIconBounds.x).toBeCloseTo(nameIconBounds.x);
		expect(folderNameBounds.x).toBeCloseTo(nameTextX);
		expect(addIconBounds.x).toBeCloseTo(nameIconBounds.x);
		expect((await addLabel.boundingBox())!.x).toBeCloseTo(nameTextX);
		const removeFirst = source.getByRole('button', { name: chinese ? `移除 ${firstPath}` : `Remove ${firstPath}` });
		const populatedPanel = (await folderPanel.boundingBox())!;
		const populatedAdd = (await add.boundingBox())!;
		const firstFolderBounds = (await folders.first().boundingBox())!;
		const lastFolderBounds = (await folders.last().boundingBox())!;
		const lastFolderIcon = (await folders.last().locator('[data-ash-icon-id="folder"]').boundingBox())!;
		const removeBounds = (await removeFirst.boundingBox())!;
		expect(populatedAdd.height).toBeCloseTo(lastFolderBounds.height);
		expect(addIconBounds.y - lastFolderIcon.y).toBeCloseTo(lastFolderIcon.y - folderIconBounds.y);
		expect(populatedAdd.x - populatedPanel.x).toBeCloseTo(panelInset);
		expect(populatedPanel.y + populatedPanel.height - populatedAdd.y - populatedAdd.height).toBeCloseTo(panelInset);
		expect(firstFolderBounds.y - populatedPanel.y).toBeCloseTo(panelInset);
		expect(removeBounds.y + removeBounds.height / 2).toBeCloseTo(folderIconBounds.y + folderIconBounds.height / 2);
		expect(populatedPanel.x + populatedPanel.width - removeBounds.x - removeBounds.width).toBeCloseTo(panelInset);
		await dialog.screenshot({ path: testInfo.outputPath(`code-project-folders-${locale}.png`) });
		for (const folder of ['folder-3', 'folder-4', 'folder-5', 'folder-6']) {
			await add.press('Enter');
			await expect(names.last()).toHaveText(folder);
		}
		await expect(add).toBeInViewport();
		expect(await folderList.evaluate(list => list.scrollHeight > list.clientHeight)).toBe(true);
		for (const folder of ['folder-6', 'folder-5', 'folder-4', 'folder-3']) {
			const path = URI.file(`/workspace/${folder}`).fsPath;
			await source.getByRole('button', { name: chinese ? `移除 ${path}` : `Remove ${path}` }).click();
		}
		await expect(names).toHaveText(['first', 'second']);
		await removeFirst.press('Enter');
		await expect(add).toBeFocused();
		await expect(names).toHaveText(['second']);
		await expect(folders.first()).toHaveCSS('border-bottom-width', '0px');
		await expect(name).toHaveAttribute('placeholder', 'second');
		const expectedName = chinese ? 'New Code project' : 'second';
		if (chinese) await name.fill(expectedName);
		await appearance.press('Enter');
		const picker = page.getByRole('dialog', { name: appearanceLabel, exact: true });
		const search = picker.getByRole('combobox', { name: chinese ? '搜索图标' : 'Search icons' });
		await expect(search.locator('..')).toHaveClass(/ash-input-box-filter/);
		await expect(search).toBeFocused();
		await search.fill('clockface');
		await search.press('Enter');
		const blue = picker.getByRole('button', { name: chinese ? '蓝色' : 'Blue', exact: true });
		await blue.press('Enter');
		await expect(blue).toHaveAttribute('aria-pressed', 'true');
		await expect(appearance.locator('[data-ash-icon-id="clockface"]')).toBeVisible();
		const previewColor = await appearance.evaluate(element => getComputedStyle(element).color);
		await search.fill('');
		await picker.screenshot({ path: testInfo.outputPath(`icon-search-${locale}.png`) });
		await page.screenshot({ path: testInfo.outputPath(`project-appearance-${locale}.png`) });
		await blue.press('Escape');
		await expect(picker).toHaveCount(0);
		await expect(appearance).toBeFocused();
		await submit.click();
		await expect(dialog.getByRole('alert')).toHaveText('Synthetic save failure');
		await expect(name).toBeFocused();
		await expect(name).toHaveValue(chinese ? expectedName : '');
		await expect(names).toHaveText(['second']);
		await submit.click();
		await expect(dialog).toHaveCount(0);
		const draft = page.locator('.ash-sessions-chat-slot.active');
		const workspace = draft.locator('.ash-sessions-workspace-picker');
		await expect(draft.locator('.ash-chat-input-editor').getByRole('textbox')).toBeFocused();
		await expect(workspace).toHaveText(expectedName);
		await expect(workspace).toHaveAttribute('aria-label', /[\\/]workspace[\\/]second$/u);
		const created = list.getByRole('button', { name: expectedName, exact: true });
		await expect(created).toHaveCount(0);
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const card = page.locator('.ash-project-card').filter({ has: page.getByRole('button', { name: expectedName, exact: true }) });
		await card.hover();
		await card.getByRole('button', { name: chinese ? '置顶项目' : 'Pin project', exact: true }).click();
		await expect(created.locator('[data-ash-icon-id="clockface"]')).toHaveCSS('color', previewColor);
	});

	test('Code retries the remaining project appearance change after a partial save', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'projectCreation&codeProjectEdit&pinnedProject=code-project&locale=en');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const project = list.getByRole('button', { name: 'Code project', exact: true });
		await project.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Edit', exact: true });
		const appearance = dialog.getByRole('button', { name: 'Change project appearance' });
		await appearance.click();
		const picker = page.getByRole('dialog', { name: 'Change project appearance', exact: true });
		await picker.getByRole('combobox', { name: 'Search icons' }).fill('clockface');
		await picker.getByRole('option', { name: 'clockface', exact: true }).click();
		await picker.getByRole('button', { name: 'Blue', exact: true }).click();
		await picker.getByRole('button', { name: 'Done', exact: true }).click();
		const previewColor = await appearance.evaluate(element => getComputedStyle(element).color);
		const savedIcon = project.locator('[data-ash-icon-id="clockface"]');
		const submit = dialog.getByRole('button', { name: 'Save changes', exact: true });
		await submit.click();
		await expect(dialog.getByRole('alert')).toHaveText('Synthetic color save failure');
		await expect(savedIcon).toBeVisible();
		await expect(savedIcon).not.toHaveCSS('color', previewColor);
		await expect(appearance).toHaveCSS('color', previewColor);
		await submit.click();
		await expect(dialog).toHaveCount(0);
		await expect(savedIcon).toHaveCSS('color', previewColor);
	});

	test('Code project edit switches the primary folder for the next conversation (zh-CN)', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'projectCreation&codeProjectPrimary&pinnedProject=code-project&locale=zh-CN');
		await page.locator('.ash-window-mode-control').getByRole('button').nth(1).click();
		const project = page.locator('.ash-sessions-list[data-mode="code"]:visible').getByRole('button', { name: 'Code project', exact: true });
		const dialog = page.getByRole('dialog', { name: '编辑', exact: true });
		const first = dialog.getByRole('listitem').filter({ hasText: 'first' });
		const second = dialog.getByRole('listitem').filter({ hasText: 'second' });
		const edit = async () => {
			await project.click({ button: 'right' });
			await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
		};
		await edit();
		await expect(first.getByText('主要', { exact: true })).toBeVisible();
		const action = second.getByRole('button', { name: `将 ${URI.file('/workspace/second').fsPath} 设为主要` });
		await expect(action).toHaveCSS('opacity', '0');
		await second.hover();
		await expect(action).toHaveCSS('opacity', '1');
		await action.press('Enter');
		await expect(second.getByText('主要', { exact: true })).toBeVisible();
		await expect(second).toBeFocused();
		await dialog.getByRole('button', { name: '保存更改', exact: true }).click();
		await expect(dialog).toHaveCount(0);
		await edit();
		await expect(second.getByText('主要', { exact: true })).toBeVisible();
		await dialog.getByRole('button', { name: '取消', exact: true }).click();
		await project.hover();
		await page.locator('.ash-sessions-list[data-mode="code"]:visible [data-project-id="code-project"]')
			.getByRole('button', { name: '在此项目中新建会话', exact: true }).click();
		await expect(page.locator('.ash-sessions-chat-slot.active .ash-sessions-workspace-picker'))
			.toHaveAttribute('aria-label', /[\\/]workspace[\\/]second$/u);
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`Code project description focus follows the rounded field (${locale})`, async () => {
			const { page } = browserTests;
			await openSessionsPage(page, `catalog&search&locale=${locale}`);
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await page.locator('.ash-projects-view .ash-catalog-header').getByRole('button', { name: locale === 'zh-CN' ? '新建项目' : 'New project', exact: true }).click();
			const field = page.locator('.ash-project-details-form .ash-input-box-multiline');
			const description = field.getByRole('textbox');
			const name = page.locator('.ash-project-name');
			await name.locator('input').focus();
			await expect(name).toHaveCSS('box-shadow', /0px 0px 6px 1px/u);
			const focusShadow = await name.evaluate(element => getComputedStyle(element).boxShadow);
			await description.focus();
			await expect(description).toBeFocused();
			await expect(field).toHaveCSS('box-shadow', focusShadow);
			await expect(field).toHaveCSS('border-radius', '8px');
			await expect(description).toHaveCSS('outline-style', 'none');
			await expect(description).toHaveCSS('resize', 'none');
			const initialHeight = (await field.boundingBox())!.height;
			await description.fill('Line\n'.repeat(30));
			expect((await field.boundingBox())!.height).toBe(initialHeight);
			expect(await description.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
			await description.fill('Line one\nLine two');
			await expect(description).toHaveValue('Line one\nLine two');
		});

		suite(`Chat project creation (${locale})`, () => {
			const chinese = locale === 'zh-CN';
			const createName = chinese ? '创建项目' : 'Create project';
			const dialogName = chinese ? '创建项目' : 'Create a project';
			const projectName = chinese ? '你正在做什么？' : 'What are you working on?';

			setup(async () => {
				const { page } = browserTests;
				await openSessionsPage(page, `catalog&search&locale=${locale}`);
			});

			test('keeps the Chat project dialog in Chat and returns focus to the list menu', async () => {
				const { page } = browserTests;
				const navigation = page.locator('.ash-sessions-navigation');
				const section = page.locator('.ash-sessions-list[data-mode="chat"]:visible [data-section="recent"]');
				const trigger = section.getByRole('button', { name: chinese ? '分组和排序' : 'Group and sort', exact: true });
				const dialog = page.getByRole('dialog', { name: dialogName, exact: true });
				await expect(navigation.getByRole('button', { name: createName, exact: true })).toHaveCount(0);
				await section.hover();
				await trigger.click();
				await page.getByRole('menuitem', { name: createName, exact: true }).press('Enter');
				await expect(dialog.getByRole('textbox', { name: projectName, exact: true })).toBeFocused();
				await page.keyboard.press('Escape');
				await expect(dialog).toHaveCount(0);
				await expect(section).toBeVisible();
				await expect(trigger).toBeFocused();
			});

			test('confirms discarding a changed form and returns focus to its trigger', async () => {
				const { page } = browserTests;
				await page.locator('.ash-sessions-navigation').getByRole('button', { name: chinese ? '项目' : 'Projects', exact: true }).click();
				const create = page.locator('[data-part="customview"] .ash-projects-view .ash-catalog-header').getByRole('toolbar', { name: chinese ? '项目操作' : 'Project actions', exact: true }).getByRole('button', { name: chinese ? '新建项目' : 'New project', exact: true });
				const dialog = page.getByRole('dialog', { name: dialogName, exact: true });
				const name = dialog.getByRole('textbox', { name: projectName, exact: true });
				await create.click();
				await expect(name).toBeFocused();
				await expect(dialog).not.toHaveAttribute('aria-modal', 'true');
				const backdrop = () => dialog.evaluate(element => getComputedStyle(element, '::backdrop').backgroundColor);
				const formBackdrop = await backdrop();
				expect(formBackdrop).not.toBe('rgba(0, 0, 0, 0)');
				const backdropWithAnotherDialog = await dialog.evaluate(element => {
					const modal = element.ownerDocument.createElement('dialog');
					element.after(modal);
					modal.showModal();
					try {
						return getComputedStyle(element, '::backdrop').backgroundColor;
					} finally {
						modal.close();
						modal.remove();
					}
				});
				expect(backdropWithAnotherDialog).toBe(formBackdrop);
				await name.fill('Reverted draft');
				await name.clear();
				await page.mouse.click(8, 100);
				await expect(dialog).toHaveCount(0);
				await expect(create).toBeFocused();

				await create.press('Enter');
				await name.fill('Project draft');
				await page.mouse.click(8, 100);
				const confirmation = page.getByRole('dialog', { name: chinese ? '放弃未保存的更改？' : 'Discard unsaved changes?', exact: true });
				const keep = confirmation.getByRole('button', { name: chinese ? '继续编辑' : 'Keep editing', exact: true });
				const discard = confirmation.getByRole('button', { name: chinese ? '放弃更改' : 'Discard', exact: true });
				await expect(keep).toHaveClass(/\bash-button-secondary\b/);
				await expect(keep).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await expect(discard).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
				await expect(discard).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
				await expect(discard).toHaveClass(/\bash-button-danger\b/);
				await expect(confirmation).toHaveAttribute('aria-modal', 'true');
				expect(await backdrop()).toBe('rgba(0, 0, 0, 0)');
				await expect(keep).toBeFocused();
				await page.keyboard.press('Tab');
				await expect(discard).toBeFocused();
				await page.keyboard.press('Tab');
				await expect(keep).toBeFocused();
				await page.keyboard.press('Escape');
				await expect(confirmation).toHaveCount(0);
				await expect(name).toBeFocused();
				await expect(name).toHaveValue('Project draft');
				expect(await backdrop()).toBe(formBackdrop);
				await dialog.getByRole('button', { name: chinese ? '取消' : 'Cancel', exact: true }).click();
				await discard.click();
				await expect(dialog).toHaveCount(0);
				await expect(create).toBeFocused();
			});
		});
	}
});
