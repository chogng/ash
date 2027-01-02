import { expect } from '@playwright/test';
import { suite, setup, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { Editor } from '../../../../../../../test/automation/editor.js';

suite('Sessions list toolbar', () => {
	const browser = useBrowserTests();
	const selectGrouping = async (grouping: string) => {
		const { page } = browser;
		const list = page.locator('.ash-sessions-list:visible');
		await list.getByRole('button', { name: 'Group and sort' }).press('Enter');
		await page.getByRole('menuitem', { name: /^Group by / }).press('ArrowRight');
		await page.getByRole('menuitemradio', { name: grouping, exact: true }).press('Enter');
	};

	for (const mode of ['chat', 'code']) {
		test(mode + ' groups actionable, working, unread and idle sessions once and updates on read', async () => {
			const { page } = browser;
			await openSessionsPage(page, 'multiHost&sessionStates&locale=en&sessionMode=' + mode);
			if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator('.ash-sessions-list:visible');
			const items = list.locator('.ash-sessions-list-row');
			const states = () => items.evaluateAll(rows => rows.map(row => [
				row.querySelector('.ash-sessions-list-content')?.textContent,
				row.querySelector('.ash-sessions-list-status')?.getAttribute('data-session-state'),
			]).sort());
			await expect(items).toHaveCount(6);
			const initial = await states();
			for (const grouping of ['Repository', 'Environment', 'None', 'Projects & groups', 'Status']) {
				await selectGrouping(grouping);
				await expect.poll(states).toEqual(initial);
			}
			const headings = list.getByRole('heading', { level: 3 });
			await expect(headings).toHaveText(['Needs Attention', 'Working', 'Ready', 'Idle']);
			const actionable = list.locator('[data-parent-section="grouping:status:needsInput"].ash-sessions-list-row');
			await expect(actionable).toHaveCount(2);
			await expect(actionable.filter({ hasText: 'Task from Host B' }).locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'needsInput');
			await expect(actionable.filter({ hasText: 'Session failed' }).locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'failed');
			const working = list.locator('.ash-sessions-list-row .ash-sessions-list-status[data-session-state="working"]');
			await expect(working).toHaveCount(1);
			await expect(list.locator('.ash-sessions-list-trailing .ash-sessions-list-detail')).toHaveCount(0);
			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect.poll(() => working.evaluate(row => {
				const dot = getComputedStyle(row, '::before');
				return [dot.width, dot.height, dot.borderRadius, dot.animationName];
			})).toEqual(['6px', '6px', '50%', 'none']);
			const completed = list.locator('.ash-sessions-list-row').filter({ hasText: 'Session completed' });
			const button = completed.locator('.ash-sessions-list-item');
			await expect(completed).toHaveAttribute('data-parent-section', 'grouping:status:ready');
			await expect(completed.locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'ready');
			await expect(button).toHaveAccessibleName(/unread/);
			const ready = list.getByRole('button', { name: 'Ready', exact: true });
			await ready.press('ArrowLeft');
			await expect(ready).toHaveAccessibleDescription(/unread/);
			const unread = list.locator('[data-section="grouping:status:ready"] .ash-sessions-list-status[data-session-state="ready"]');
			await expect(unread).toBeVisible();
			const attention = list.getByRole('button', { name: 'Needs Attention', exact: true });
			await attention.click();
			const dot = list.locator('[data-section="grouping:status:needsInput"] .ash-sessions-list-status[data-session-state="needsInput"]');
			const toolbar = list.getByRole('button', { name: 'Group and sort' });
			await ready.hover();
			const { x: right } = (await unread.boundingBox())!;
			await expect(dot).toBeVisible();
			expect((await dot.boundingBox())!.x).toBeCloseTo(right, 0);
			const workingRow = items.filter({ has: page.locator('[data-session-state="working"]') });
			const session = (await working.boundingBox())!;
			expect(session.x + session.width).toBeLessThan((await workingRow.locator('.ash-sessions-list-label').boundingBox())!.x);
			await workingRow.hover();
			await expect(working).toBeVisible();
			expect(await working.boundingBox()).toEqual(session);
			const more = workingRow.locator('.ash-sessions-list-actions');
			await expect(more).toHaveCSS('opacity', '1');
			expect((await more.boundingBox())!.x).toBeCloseTo(right, 0);
			await attention.hover();
			await expect(dot).toBeHidden();
			await expect(attention).toHaveAccessibleDescription(/Needs input/);
			const actions = (await toolbar.boundingBox())!;
			expect(actions.x).toBeCloseTo(right, 0);
			await attention.click();
			await expect(attention).toHaveAttribute('aria-expanded', 'true');
			expect((await toolbar.boundingBox())!.x).toBeCloseTo(right, 0);
			await ready.press('ArrowRight');
			await expect(list.locator('[data-section="grouping:status:ready"] [data-session-state]')).toHaveCount(0);
			await expect(ready).not.toHaveAccessibleDescription(/unread/);
			await button.click();
			await expect(completed).toHaveAttribute('data-parent-section', 'grouping:status:idle');
			await expect(completed.locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'idle');
			await expect(button).not.toHaveAccessibleName(/unread/);
			await expect(headings).toHaveText(['Needs Attention', 'Working', 'Idle']);
		});
	}

	test('Code tracks open pull requests on background sessions while grouped by status', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'multiHost&linkedPullRequest&sessionMode=code&locale=en');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list:visible');
		await selectGrouping('Status');
		await expect(list.locator('[data-parent-section="grouping:status:ready"]')).toContainText('Task from Host B');
	});

	test('Scheduled messages open from the matching session row only', async () => {
		const { page } = browser;
		await openSessionsPage(page, 'multiHost&automations&scheduledMessage&locale=zh-CN');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list:visible');
		const indicator = list.getByRole('button', { name: '定时消息 (1)' });
		await expect(indicator).toHaveCount(1);
		const row = list.locator('.ash-sessions-list-row').filter({ hasText: 'Task from Host A' });
		const trailing = row.locator('.ash-sessions-list-trailing');
		await expect(trailing.locator('.ash-session-scheduled-indicator')).toHaveCount(1);
		const initial = (await indicator.boundingBox())!;
		const more = trailing.locator('.ash-sessions-list-actions');
		expect((await trailing.boundingBox())!.width).toBeCloseTo(initial.width + (await more.boundingBox())!.width, 0);
		await row.hover();
		await expect(more).toHaveCSS('opacity', '1');
		const clock = (await indicator.boundingBox())!;
		expect(clock.x).toBeCloseTo(initial.x, 0);
		expect(clock.x + clock.width).toBeLessThanOrEqual((await more.boundingBox())!.x);
		await indicator.press('Enter');
		const card = page.locator('.ash-session-scheduled-card');
		await expect(card).toContainText('Check the pending build');
		await expect(card.getByRole('button', { name: '立即发送' })).toBeEnabled();
		await page.keyboard.press('Escape');
		await expect(card).toBeHidden();
	});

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
			const more = recents.getByRole('button', { name: 'Group and sort' });
			const row = list.getByRole('treeitem').filter({ has: page.locator('[data-section="recent"]') });
			const idle = await row.evaluate(element => getComputedStyle(element).backgroundColor);
			await recents.hover();
			await expect(row).toHaveCSS('background-color', idle);
			await more.click();
			await expect(page.getByRole('menuitem', { name: 'Group by Projects & groups', exact: true })).toBeVisible();
			const sidebar = (await page.locator('[data-part="sidebar"]').boundingBox())!;
			const trigger = (await more.boundingBox())!;
			const popup = (await page.locator('.ash-context-view-menu:visible').boundingBox())!;
			expect(popup.x).toBeCloseTo(sidebar.x + sidebar.width + 4, 0);
			expect(popup.y).toBeCloseTo(trigger.y, 0);
			await page.getByRole('menuitem', { name: 'Reset Filters', exact: true }).hover();
			await expect(row).not.toHaveCSS('background-color', idle);
			await expect(more).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
			await expect(row).toHaveCSS('background-color', idle);
		}
	});

	for (const mode of ['chat', 'code']) {
		test(`${mode} swaps the selected conversation's artifact for More during keyboard navigation`, async () => {
			const { page } = browser;
			await openSessionsPage(page, `multiHost&sessionMode=${mode}&sideThreads&artifacts&artifactExamples&locale=en`);
			await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Your library', exact: true }).click();
			await expect(page.locator('.ash-library-home .ash-artifacts-card.sheet')).toBeVisible();
			if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const row = page.locator('.ash-sessions-list:visible .ash-sessions-list-row').filter({ hasText: 'Task from Host A' });
			const item = row.locator('.ash-sessions-list-item');
			const toggle = row.getByRole('button', { name: 'Collapse branches' });
			const toolbar = row.getByRole('toolbar');
			const more = toolbar.getByRole('button', { name: 'More actions' });
			const artifact = row.locator('.ash-sessions-list-detail');
			await item.click();
			await page.mouse.move(0, 0);
			await expect(item).toHaveAttribute('aria-current', 'page');
			await expect(toolbar).toHaveCSS('opacity', '0');
			await expect(artifact).toHaveCount(0);
			await page.evaluate(() => window.ashSessionsIntegration.bindChatSheet(true));
			await expect(artifact).toBeVisible();
			await expect(item).toHaveAccessibleDescription(/Sheets × 1/);
			await expect(toolbar).toHaveCSS('opacity', '0');
			const branch = await toggle.boundingBox();
			await item.press('Tab');
			await expect(toggle).toBeFocused();
			expect(await toggle.boundingBox()).toEqual(branch);
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(artifact).toBeHidden();
			await page.keyboard.press('Tab');
			await expect(more).toBeFocused();
			await more.press('Enter');
			await expect(page.getByRole('menu').getByRole('menuitem').first()).toBeFocused();
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(artifact).toBeHidden();
			await expect(item).toHaveAccessibleDescription(/Sheets × 1/);
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
			await expect(artifact).toBeHidden();
			await page.keyboard.press('Tab');
			await expect(artifact).toBeVisible();
			await expect(toolbar).toHaveCSS('opacity', '0');
			await expect(item).toHaveAttribute('aria-current', 'page');
		});

		test(`${mode} keeps the leading status visible when pinning and unpinning a conversation`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&sessionMode=${mode}&sidebarGroups&projectPicker&pinnedProject=search-project&locale=en`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
			const chat = list.locator('.ash-sessions-list-row').filter({ hasText: 'Task from Host B' });
			const title = chat.locator('.ash-sessions-list-label');
			await expect(chat).toHaveAttribute('data-parent-section', 'recent');
			const project = list.locator('[data-project-id="search-project"]');
			const recent = list.locator('[data-section="recent"]');
			for (const row of [project, recent, chat]) {
				await expect(row.locator('button > .ash-sessions-list-leading + .ash-sessions-list-content')).toHaveCount(1);
				await expect(row.locator(':scope > .ash-sessions-list-trailing > [role="toolbar"]')).toHaveCount(1);
				await expect(row.locator('button [data-session-state]')).toHaveCount(row === chat ? 1 : 0);
			}
			await expect(project.locator('.ash-sessions-list-leading .ash-sessions-list-appearance-icon')).toHaveCount(1);
			await expect(recent.locator('.ash-sessions-list-content .ash-sessions-list-section-chevron')).toHaveCount(1);
			const start = (await title.boundingBox())!.x;
			for (const [section, action] of [['recent', 'Pin'], ['pinned', 'Unpin']]) {
				await expect(chat).toHaveAttribute('data-parent-section', section);
				const status = chat.locator('.ash-sessions-list-leading > .ash-sessions-list-status');
				await expect(status).toHaveAttribute('data-session-state', 'idle');
				expect((await title.boundingBox())!.x).toBeCloseTo(start, 0);
				await page.mouse.move(0, 0);
				await expect(status).toBeVisible();
				await chat.hover();
				const toolbar = chat.locator('.ash-sessions-list-actions');
				await expect(status).toBeVisible();
				expect((await title.boundingBox())!.x).toBeCloseTo(start, 0);
				await expect(toolbar).toHaveCSS('opacity', '1');
				await expect(toolbar.getByRole('button')).toHaveCount(1);
				await toolbar.getByRole('button', { name: 'More actions', exact: true }).click();
				await expect(page.getByRole('menuitem', { name: action, exact: true })).toBeVisible();
				await expect(page.getByRole('menuitem', { name: 'Change icon', exact: true })).toHaveCount(0);
				await page.getByRole('menuitem', { name: action, exact: true }).click();
			}
			await expect(chat).toHaveAttribute('data-parent-section', 'recent');
			await expect(chat.locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'idle');
			await chat.locator('.ash-sessions-list-item').press('Shift+F10');
			await expect(page.getByRole('menuitem', { name: 'Pin', exact: true })).toBeVisible();
			await expect(page.getByRole('menuitem', { name: 'Change icon', exact: true })).toHaveCount(0);
			await page.keyboard.press('Escape');
		});
	}

	test('only pinned projects appear in Code and the list menu stays outside Pinned', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?projectCreation&codeProjectEdit&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const headings = list.getByRole('treeitem', { level: 1 }).getByRole('heading');
		const project = list.getByRole('button', { name: 'Code project', exact: true });
		const tools = list.locator('[data-project-id] .ash-sessions-list-more');
		await page.locator('.ash-sessions-navigation').getByRole('button', { name: 'Projects', exact: true }).click();
		const card = page.locator('.ash-projects-view').getByRole('button', { name: 'Code project', exact: true });
		await expect(card).toBeVisible();
		await expect(headings).toHaveText(['Recents']);
		await expect(project).toHaveCount(0);
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(headings).toHaveText(['Pinned', 'Ungrouped']);
		await expect(tools).toHaveCount(0);
		await expect(list.locator('[data-section="recent"]').getByRole('button', { name: 'Group and sort' })).toBeVisible();
		await project.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Unpin', exact: true }).click();
		await expect(headings).toHaveText(['Recents']);
		await expect(project).toHaveCount(0);
		await expect(card).toBeVisible();
	});

	for (const locale of ['en', 'zh-CN']) {
		test(`Opening a linked Symphony issue preserves the Code sidebar and its project conversations (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&projectCreation&projectThreads&pinnedProject=code-project&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
			const toggle = list.getByRole('button', { name: 'Code project', exact: true });
			const member = list.locator('[data-parent-project-id="code-project"]').filter({ hasText: 'Task from Host A' });
			await expect(member).toBeVisible();
			await toggle.click();
			await expect(member).toHaveCount(0);
			await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
			await page.locator('.ash-projects-view').getByRole('button', { name: 'Code project', exact: true }).click();
			await page.locator('.ash-project-threads').getByRole('button', { name: /^Verify release notes/ }).click();
			await expect(page.locator('.ash-symphony-monitor')).toBeVisible();
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
			await toggle.press('ArrowRight');
			await expect(member).toBeVisible();
			await member.locator('.ash-sessions-list-item').click();
			await expect(page.locator('.ash-symphony-monitor')).toBeHidden();
			await expect(list.getByRole('treeitem', { selected: true })).toContainText('Task from Host A');
		});
	}

	test('unpinning a Code project restores its session to Status without removing membership', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const project = list.locator('[data-project-id="search-project"]');
		const member = list.locator('.ash-sessions-list-row').filter({ hasText: 'Task from Host A' });
		await expect(member).toHaveAttribute('data-parent-project-id', 'search-project');
		await selectGrouping('Status');
		await expect(project).toHaveAttribute('data-parent-section', 'pinned');
		await project.getByRole('button', { name: 'Unpin project' }).press('Enter');
		await expect(project).toHaveCount(0);
		await expect(member).toHaveAttribute('data-parent-section', /^grouping:status:/);
		await expect(member.locator('.ash-sessions-list-status')).toHaveAttribute('data-session-state', 'idle');
		await member.locator('.ash-sessions-list-item').hover();
		await expect(page.locator('.ash-sessions-list-preview-project')).toHaveText('Search project fixture');
		await page.locator('[data-action-id="sessions.open.projects"] > .ash-sessions-activity-item').click();
		const card = page.locator('.ash-projects-view').getByRole('button', { name: 'Search project fixture', exact: true });
		await card.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(member).toHaveAttribute('data-parent-project-id', 'search-project');
	});

	test('Code scopes results by workspace and resets without altering project membership', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const more = list.getByRole('button', { name: 'Group and sort', exact: true });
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
		const notice = page.locator('.ash-notification-host .ash-notification').filter({ hasText: 'Session list filters reset.' });
		await expect(notice).toBeVisible();
		await notice.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
		await expect(hostB).toHaveCount(0);
		await expect(notice).toHaveCount(0);
		await more.press('Enter');
		await page.getByRole('menuitem', { name: 'Reset Filters', exact: true }).click();
		await notice.getByRole('button', { name: 'Remove notification' }).press('Escape');
		await expect(notice).toHaveCount(0);
		await expect(hostB).toBeVisible();
	});

	test('local find leaves the collapsed project and its focus intact', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=en');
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
		await expect(project).toBeFocused();
		await expect(list.getByRole('searchbox')).toHaveCount(0);
		await expect(page.locator('.ash-sessions-search-dialog')).toHaveCount(0);
		await expect(project).toHaveAttribute('aria-expanded', 'false');
		await expect(conversation).toHaveCount(0);
	});

	test('keeps actions visible on devices without hover', async () => {
		const { page } = browser;
		const session = await page.context().newCDPSession(page);
		try {
			await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
			await page.goto('/sessions.html?catalog&search&pinnedProject=search-project&locale=en');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
			const toolbar = page.locator('.ash-sessions-list:visible [data-section="recent"]').getByRole('toolbar', { name: 'Chat List Actions', exact: true });
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(toolbar).toHaveCSS('pointer-events', 'auto');
		} finally {
			await session.detach();
		}
	});

	test('touch selects the session through its leading dot and keeps More available', async () => {
		const { page } = browser;
		const session = await page.context().newCDPSession(page);
		try {
			await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
			await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&projectNeedsInput&locale=en');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
			await list.getByRole('button', { name: 'Task from Host B', exact: true }).click();
			const row = list.locator('.ash-sessions-list-row[data-parent-project-id="search-project"]');
			const item = row.locator('.ash-sessions-list-item');
			const toolbar = row.locator('.ash-sessions-list-actions');
			await expect(item).toHaveAttribute('aria-current', 'false');
			const status = item.locator('.ash-sessions-list-leading > .ash-sessions-list-status');
			await expect(status).toHaveAttribute('data-session-state', 'needsInput');
			await expect(status).toBeVisible();
			const { x, y, width, height } = (await status.boundingBox())!;
			expect(x + width).toBeLessThan((await item.locator('.ash-sessions-list-label').boundingBox())!.x);
			await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
			await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await expect(item).toHaveAttribute('aria-current', 'page');
			await expect(page.getByRole('menu')).toHaveCount(0);
			await expect(toolbar).toHaveCSS('pointer-events', 'auto');
			await toolbar.getByRole('button').click();
			await expect(page.getByRole('menu')).toBeVisible();
		} finally {
			await session.detach();
		}
	});

	test('project and conversation menus open below More and keep their row highlighted', async () => {
		const { page } = browser;
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto('/sessions.html?multiHost&sessionMode=chat&search&pinnedProject=search-project&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		const sidebar = page.locator('[data-part="sidebar"]');
		const project = sidebar.locator('[data-tree-id="section:project:search-project"]');
		const chat = sidebar.getByRole('treeitem').filter({ hasText: 'Task from Host B' });
		for (const [row, name] of [[project, 'More project actions'], [chat, 'More actions']] as const) {
			const more = row.getByRole('button', { name, exact: true });
			const idle = await row.evaluate(node => getComputedStyle(node).backgroundColor);
			await row.hover();
			await expect(row).not.toHaveCSS('background-color', idle);
			await more.click();
			const menu = page.getByRole('menu');
			await expect(menu).toBeFocused();
			await expect(row).not.toHaveCSS('background-color', idle);
			const highlight = await row.evaluate(node => getComputedStyle(node).backgroundColor);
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
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=en');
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

	test('collapsed projects and sections replace status with actions in the same column across themes', async () => {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&projectNeedsInput&sessionStates&locale=en');
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
		const project = list.getByRole('button', { name: 'Search project fixture', exact: true });
		const projectRow = list.locator('.ash-sessions-list-project-row[data-project-id="search-project"]');
		const status = projectRow.locator('.ash-sessions-list-trailing > .ash-sessions-list-status[data-session-state="needsInput"]');
		await expect(project).toHaveAttribute('aria-expanded', 'true');
		const row = list.locator('[data-parent-project-id="search-project"].ash-sessions-list-row');
		const pending = row.locator('.ash-sessions-list-leading > .ash-sessions-list-status');
		await expect(pending).toHaveAttribute('data-session-state', 'needsInput');
		await row.locator('.ash-sessions-list-item').press('Shift+F10');
		await expect(page.getByRole('menu')).toBeVisible();
		await expect(pending).toHaveAttribute('data-session-state', 'needsInput');
		await page.keyboard.press('Escape');
		await expect(row.locator('.ash-sessions-list-actions')).toHaveCSS('opacity', '1');
		await expect(pending).toBeVisible();
		await project.press('ArrowLeft');
		await expect(project).toHaveAccessibleDescription(/Needs input/);
		const toolbar = projectRow.locator('.ash-sessions-list-trailing > .ash-sessions-list-actions');
		await expect(toolbar).toHaveCSS('opacity', '1');
		await expect(status).toBeHidden();
		const recent = list.locator('[data-section="recent"] .ash-sessions-list-section-toggle');
		await recent.press('ArrowLeft');
		const pinned = list.getByRole('button', { name: 'Pinned', exact: true });
		await pinned.focus();
		const sectionStatus = list.locator('[data-section="recent"] .ash-sessions-list-trailing > .ash-sessions-list-status');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await page.mouse.move(0, 0);
			await expect(toolbar).toHaveCSS('opacity', '0');
			await expect(status).toBeVisible();
			const aligned = (await sectionStatus.boundingBox())!.x;
			expect((await status.boundingBox())!.x).toBeCloseTo(aligned, 0);
			await project.hover();
			await expect(toolbar).toHaveCSS('opacity', '1');
			await expect(status).toBeHidden();
			expect((await toolbar.getByRole('button').last().boundingBox())!.x).toBeCloseTo(aligned, 0);
			await recent.hover();
			await expect(status).toBeVisible();
			await expect(sectionStatus).toBeHidden();
			expect((await list.getByRole('button', { name: 'Group and sort' }).boundingBox())!.x).toBeCloseTo(aligned, 0);
		}
		await pinned.press('ArrowLeft');
		await expect(pinned).toHaveAccessibleDescription(/Needs input/);
		await expect(list.locator('[data-section="pinned"] [data-session-state="needsInput"]')).toBeVisible();
		await expect(project).toHaveCount(0);
		await pinned.press('ArrowRight');
		await expect(list.locator('[data-section="pinned"] [data-session-state]')).toHaveCount(0);
		await expect(status).toBeVisible();
		await project.hover();
		const before = (await toolbar.boundingBox())!;
		await project.press('ArrowRight');
		await expect(status).toHaveCount(0);
		expect((await toolbar.boundingBox())!.x).toBeCloseTo(before.x, 0);
		await expect(project).not.toHaveAccessibleDescription(/Needs input/);
		await expect(project).toBeFocused();
	});

	for (const locale of ['en', 'zh-CN']) {
		const chinese = locale === 'zh-CN';
		const projectsName = 'Search project fixture';
		const recentsName = chinese ? '最近' : 'Recents';
		const moreName = chinese ? '分组和排序' : 'Group and sort';
		const createName = chinese ? '创建项目' : 'Create project';

		test(`centers single-character shortcuts and submenu arrows on the same axis (${locale})`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&sessionMode=chat&search&pinnedProject=search-project&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			const row = page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true });
			await row.click({ button: 'right' });
			const menu = page.getByRole('menu');
			const shortcuts = menu.locator('.ash-menu-keybinding kbd');
			const copy = menu.getByRole('menuitem', { name: chinese ? '复制' : 'Copy', exact: true });
			await expect(shortcuts).toHaveText(['O', 'P', 'R', 'A', process.platform === 'darwin' ? '⌫' : 'Delete']);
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
			await page.goto(`/sessions.html?catalog&search&pinnedProject=search-project&locale=${locale}`);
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
				const icon = create.locator('[data-ash-icon-id="add-large"]');
				await expect(icon).toBeVisible();
				await expect(icon).toHaveCSS('font-size', '20px');
				await expect(list.locator('[data-project-id="search-project"] .ash-sessions-list-section-chevron')).toBeHidden();
				expect((await create.boundingBox())!.y).toBeLessThan((await list.locator('[data-project-id="search-project"]').boundingBox())!.y);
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
			await page.goto(`/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project&locale=${locale}`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			await expect(page.locator('.ash-sessions-list[data-mode="chat"]:visible').getByRole('button', { name: 'Search project fixture', exact: true })).toBeVisible();
			await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const list = page.locator('.ash-sessions-list[data-mode="code"]:visible');
			const project = list.getByRole('button', { name: projectsName, exact: true });
			const conversation = list.getByRole('button', { name: 'Task from Host A', exact: true });
			const more = list.getByRole('button', { name: moreName, exact: true });
			const collapse = page.getByRole('menuitem', { name: chinese ? '收起所有项目' : 'Collapse All Projects', exact: true });
			const expand = page.getByRole('menuitem', { name: chinese ? '展开所有项目' : 'Expand All Projects', exact: true });
			await expect(conversation).toHaveCount(1);
			const chevron = project.locator('.ash-sessions-list-section-chevron');
			await expect(chevron).toBeHidden();
			await project.hover();
			await expect(chevron.locator('[data-ash-icon-id="chevron-down"]')).toBeVisible();
			await expect(chevron.locator('.ash-icon:visible')).toHaveCSS('font-size', '16px');
			await page.mouse.move(0, 0);
			await more.press('Enter');
			await collapse.press('Enter');
			await expect(more).toBeFocused();
			await expect(project).toHaveAttribute('aria-expanded', 'false');
			await expect(chevron).toBeHidden();
			await expect(conversation).toHaveCount(0);
			await more.press('Enter');
			await expand.press('Enter');
			await expect(conversation).toBeVisible();
			await expect(project).toHaveAttribute('aria-expanded', 'true');
			await project.press('ArrowLeft');
			await more.press('Enter');
			await expect(expand).toBeVisible();
			await page.keyboard.press('Escape');
			await expect(more).toBeFocused();
		});

		for (const mode of ['chat', 'code']) {
			const toolbarName = mode === 'chat' ? (chinese ? '聊天列表操作' : 'Chat List Actions') : (chinese ? '会话列表操作' : 'Sessions List Actions');
			suite(`${mode} (${locale})`, () => {
				setup(async () => {
					const { page } = browser;
					await page.goto(`/sessions.html?catalog&search&pinnedProject=search-project&locale=${locale}`);
					await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
					if (chinese) await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-high-contrast-dark'));
					if (mode === 'code') {
						await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
					}
				});

				test('reveals Unpin, More and New Session and focuses the project draft', async () => {
					const { page } = browser;
					const row = page.locator(`.ash-sessions-list[data-mode="${mode}"] [data-project-id="search-project"]`);
					const toolbar = row.locator('.ash-sessions-list-actions');
					const moreName = chinese ? '更多项目操作' : 'More project actions';
					const newName = mode === 'code' ? (chinese ? '在此项目中新建会话' : 'New session in this project')
						: (chinese ? '在此项目中新建聊天' : 'New chat in this project');
					const start = toolbar.getByRole('button', { name: newName, exact: true });
					await expect(toolbar).toHaveCSS('opacity', '0');
					await row.hover();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await expect(toolbar.getByRole('button')).toHaveCount(3);
					await expect(toolbar.getByRole('button').first()).toHaveAccessibleName(chinese ? '取消置顶项目' : 'Unpin project');
					await expect(toolbar.getByRole('button').nth(1)).toHaveAccessibleName(moreName);
					await expect(toolbar.getByRole('button').last()).toHaveAccessibleName(newName);
					await expect(start.locator('[data-ash-icon-id="add-large"]')).toBeVisible();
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
					await expect(toolbar.getByRole('button').nth(1)).toBeFocused();
					await page.keyboard.press('Tab');
					await expect(start).toBeFocused();
					await page.keyboard.press('Enter');
					const composer = page.locator('.ash-sessions-chat-slot.active .ash-chat-input-part');
					await expect(new Editor(composer).input).toBeFocused();
				});

				test('keeps the list menu on Ungrouped below an empty pinned project', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[data-project-id="search-project"]');
					const heading = projects.getByRole('heading', { level: 3, name: projectsName, exact: true });
					const toggle = projects.getByRole('button', { name: projectsName, exact: true });
					const title = page.locator('[data-part="sidebar"] .ash-pane-composite-title');
					const toolbar = list.locator('[data-section="recent"]').getByRole('toolbar', { name: toolbarName, exact: true });
					const more = toolbar.getByRole('button', { name: moreName, exact: true });
					const start = projects.locator('.ash-sessions-list-actions button').last();

					await expect(title).toBeHidden();
					await expect(list.getByRole('heading', { level: 2 })).toHaveCount(0);
					await expect(heading).toBeVisible();
					await expect(title.locator('.ash-sessions-list-more')).toHaveCount(0);
					await expect(toolbar.getByRole('button')).toHaveCount(1);
					await expect(list.locator('[data-section="projects"]')).toHaveCount(0);
					await expect(list.locator('.ash-sessions-list-more')).toHaveCount(1);
					await page.mouse.move(0, 0);
					await expect(toolbar).toHaveCSS('opacity', '0');
					await expect(toolbar).toHaveCSS('pointer-events', 'none');
					await list.locator('[data-section="recent"]').hover();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await expect(toolbar).toHaveCSS('pointer-events', 'auto');
					await expect(start.locator('[data-ash-icon-id="add-large"]')).toBeVisible();
					await expect(toolbar.locator('[data-ash-icon-id="list-filter"]')).toBeVisible();
					await expect(more.locator('.ash-dropdown-menu-indicator')).toBeHidden();

					const icon = mode === 'chat' ? 'projects' : 'folder';
					await toggle.hover();
					await expect(toggle.locator(`[data-ash-icon-id="${icon}"]`)).toBeVisible();
					await expect(toggle.locator('.ash-sessions-list-section-chevron')).toBeHidden();
					await toggle.click();
					await expect(page.locator('[data-part="editor"] .ash-projects:visible')).toHaveCount(0);
					await expect(toggle).not.toHaveAttribute('aria-expanded');
					await expect(list.locator('[data-parent-project-id="search-project"]')).toHaveCount(0);
					await page.mouse.move(0, 0);
					await expect(toolbar).toHaveCSS('opacity', '0');
					const headingBounds = (await list.locator('[data-section="recent"] h3').boundingBox())!;
					const actionBounds = (await more.boundingBox())!;
					const startBounds = (await start.boundingBox())!;
					const sectionBounds = (await projects.boundingBox())!;
					expect(actionBounds.width).toBe(24);
					expect(actionBounds.height).toBe(24);
					const projectBounds = (await heading.boundingBox())!;
					expect(startBounds.x).toBeGreaterThanOrEqual(projectBounds.x + projectBounds.width);
					expect(headingBounds.y + headingBounds.height / 2).toBeCloseTo(actionBounds.y + actionBounds.height / 2, 0);
					expect(sectionBounds.x + sectionBounds.width - (actionBounds.x + actionBounds.width)).toBeGreaterThanOrEqual(4);
					for (const [target, action] of [[list.locator('[data-section="recent"]'), more], [heading, start]]) {
						await target.hover();
						await action.hover();
						await expect(action).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
						await expect(action).toHaveCSS('border-width', '0px');
						await expect(action).toHaveCSS('border-radius', '6px');
					}
				});

				test('Ungrouped highlights only while its menu is open and ignores the dismissal click', async () => {
					const { page } = browser;
					await page.goto(`/sessions.html?multiHost&sessionMode=${mode}&sidebarGroups&projectPicker&pinnedProject=search-project&locale=${locale}`);
					await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
					if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const ungrouped = list.locator('[role="treeitem"][data-tree-id="section:recent"]');
					const toggle = ungrouped.getByRole('button', { name: chinese ? '未分组' : 'Ungrouped', exact: true });
					const more = ungrouped.getByRole('button', { name: moreName, exact: true });
					const menu = page.getByRole('menu');

					const chevron = toggle.locator('.ash-sessions-list-section-chevron');
					await expect(chevron.locator('[data-ash-icon-id="chevron-down-compact"]')).toBeVisible();
					await expect(toggle).toHaveCSS('column-gap', '6px');
					await toggle.hover();
					await expect(toggle).toHaveAttribute('aria-expanded', 'true');
					await expect(chevron.locator('.ash-icon:visible')).toHaveCSS('font-size', '12px');
					const transparent = 'rgba(0, 0, 0, 0)';
					await expect(ungrouped).toHaveCSS('background-color', transparent);
					const { x, y, width, height } = (await toggle.boundingBox())!;
					await more.click();
					await expect(menu).toBeFocused();
					expect(await more.evaluate(button => button.matches(':hover'))).toBe(true);
					await expect(ungrouped).not.toHaveCSS('background-color', transparent);
					const highlight = await ungrouped.evaluate(row => getComputedStyle(row).backgroundColor);
					await menu.getByRole('menuitem', { name: chinese ? '分组方式 项目和自定义分组' : 'Group by Projects & groups', exact: true }).hover();
					await expect(page.getByRole('menuitemradio', { name: chinese ? '状态' : 'Status', exact: true })).toBeVisible();
					await page.mouse.move(x + width / 2, y + height / 2);
					expect(await ungrouped.evaluate(row => row.matches(':hover'))).toBe(false);
					await expect(ungrouped).toHaveCSS('background-color', highlight);
					await expect(page.locator('[role="menu"]:focus')).toHaveCount(1);
					await page.mouse.down();
					await page.mouse.up();
					await expect(menu).toHaveCount(0);
					await expect(ungrouped).toHaveCSS('background-color', transparent);
					await expect(toggle).toHaveAttribute('aria-expanded', 'true');
					await toggle.click();
					await expect(toggle).toHaveAttribute('aria-expanded', 'false');
					await page.mouse.move(0, 0);
					await expect(chevron.locator('.ash-icon:visible')).toHaveCSS('font-size', '12px');
					await toggle.press('Enter');
					await expect(toggle).toHaveAttribute('aria-expanded', 'true');
					await expect(chevron).toBeVisible();
				});

				test('expands and collapses the addressed section without moving focus', async () => {
					const { page } = browser;
					await page.goto(`/sessions.html?multiHost&sessionMode=${mode}&sidebarGroups&projectPicker&pinnedProject=search-project&locale=${locale}`);
					await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
					if (mode === 'code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[role="treeitem"][data-tree-id="section:project:search-project"]');
					const projectRow = list.locator('[data-parent-project-id="search-project"]');
					const projectIcon = projects.locator('.ash-sessions-list-appearance-icon > .ash-icon');
					const [closedIcon, openIcon] = mode === 'chat' ? ['projects', 'projects-filled'] : ['folder', 'folder-opened'];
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
						await expect(projectIcon).toHaveAttribute('data-ash-icon-id', expanded ? openIcon : closedIcon);
						await expect(projectIcon).toBeVisible();
						if (expanded) await expect(projectRow).toBeVisible();
						else await expect(projectRow).toHaveCount(0);
						await expect(more).toBeFocused();
					}
				});

				test('opens Global Search from the sidebar shortcut and title bar', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projectRow = list.locator('[data-project-id="search-project"]');
					const toolbar = list.locator('[data-section="recent"]').getByRole('toolbar', { name: toolbarName, exact: true });
					const trigger = toolbar.getByRole('button', { name: moreName, exact: true });
					const titlebar = page.locator('.ash-sessions-titlebar');
					const globalSearch = titlebar.getByRole('button', { name: chinese ? '全局搜索' : 'Global Search', exact: true });
					const sidebarTitle = page.locator('[data-part="sidebar"] .ash-pane-composite-title');
					const searchDialog = page.locator('.ash-sessions-search-dialog');
					const globalSearchField = searchDialog.getByRole('combobox');

					await expect(sidebarTitle.locator('[data-ash-icon-id="search-large"]')).toHaveCount(0);
					await expect(globalSearch).toHaveCount(0);
					await expect(projectRow).toBeVisible();
					await trigger.press('ControlOrMeta+f');
					await expect(searchDialog).toHaveCount(0);
					const shortcut = process.platform === 'darwin' ? 'Control+Meta+k' : 'Control+Alt+k';
					await trigger.press(shortcut);
					await expect(globalSearchField).toBeFocused();
					await expect(list.getByRole('searchbox')).toHaveCount(0);
					await globalSearchField.press('Escape');
					await expect(trigger).toBeFocused();
					await expect(projectRow).toBeVisible();

					await titlebar.getByRole('button', { name: chinese ? '隐藏侧边栏' : 'Hide sidebar', exact: true }).click();
					await expect(globalSearch).toBeVisible();
					await globalSearch.press(shortcut);
					await expect(globalSearchField).toBeFocused();
					await globalSearchField.press('Escape');
					await expect(globalSearch).toBeFocused();
					await globalSearch.press('Enter');
					await expect(globalSearchField).toBeFocused();
					await globalSearchField.press('Escape');
					await expect(globalSearch).toBeFocused();
				});

				test('keeps pinned projects and returns focus to the list menu when switching to Recents', async () => {
					const { page } = browser;
					const list = page.locator(`.ash-sessions-list[data-mode="${mode}"]:visible`);
					const projects = list.locator('[data-project-id="search-project"]');
					const toggle = projects.getByRole('button', { name: projectsName, exact: true });
					const toolbar = list.locator('[data-section="recent"]').getByRole('toolbar', { name: toolbarName, exact: true });
					const more = toolbar.getByRole('button', { name: moreName, exact: true });
					await toggle.press('ArrowLeft');
					await more.focus();
					await expect(more).toBeFocused();
					await expect(toolbar).toHaveCSS('opacity', '1');
					await expect(more).toHaveCSS('outline-style', 'solid');
					await page.keyboard.press('Enter');
					await expect(more).toHaveAttribute('aria-expanded', 'true');
					await expect(toolbar).toHaveCSS('opacity', '1');
					const filterMenu = page.locator('.ash-sessions-list-menu');
					const groupName = chinese ? '分组方式 项目和自定义分组' : 'Group by Projects & groups';
					const sortName = chinese ? '排序方式 最近活动' : 'Sort by Last activity';
					const showName = chinese ? '显示' : 'Show';
					const menuItems = filterMenu.getByRole('menuitem');
					const resetName = chinese ? '重置筛选器' : 'Reset Filters';
					const names = [groupName, sortName, showName, createName, resetName];
					await expect(menuItems).toHaveCount(names.length);
					for (const [index, name] of names.entries()) await expect(menuItems.nth(index)).toHaveAccessibleName(name);
					const group = filterMenu.getByRole('menuitem', { name: groupName, exact: true });
					const sort = filterMenu.getByRole('menuitem', { name: sortName, exact: true });
					const groupValue = (await group.locator('.ash-icon-label-description').boundingBox())!;
					const sortValue = (await sort.locator('.ash-icon-label-description').boundingBox())!;
					const arrow = (await group.locator('.ash-submenu-indicator').boundingBox())!;
					expect(groupValue.x + groupValue.width).toBeCloseTo(sortValue.x + sortValue.width);
					expect(arrow.x - groupValue.x - groupValue.width).toBeCloseTo(8, 0);
					await expect(group).toBeFocused();
					await group.press('ArrowRight');
					await expect(page.getByRole('menuitemradio', { name: chinese ? '状态' : 'Status', exact: true })).toBeVisible();
					await expect(page.getByRole('menuitemradio', { name: chinese ? '不分组' : 'None', exact: true })).toBeVisible();
					const selected = page.getByRole('menuitemradio', { name: chinese ? '项目和自定义分组' : 'Projects & groups', exact: true, checked: true });
					await expect(selected).toBeVisible();
					const parent = await group.evaluate(row => row.closest('.ash-context-view')!.getBoundingClientRect());
					const submenu = await selected.evaluate(row => row.closest('.ash-context-view')!.getBoundingClientRect());
					expect(submenu.left - parent.right).toBeCloseTo(2, 0);
					expect(submenu.top).toBeCloseTo(parent.top, 0);
					const label = (await selected.locator('.ash-button-label').boundingBox())!;
					const check = (await selected.locator('.ash-menu-trailing-slot [data-ash-icon-id="check-large"]').boundingBox())!;
					const inset = await selected.evaluate(row => parseFloat(getComputedStyle(row).paddingInlineStart));
					expect(label.x - (await selected.boundingBox())!.x).toBeCloseTo(inset);
					expect(check.x).toBeGreaterThan(label.x + label.width);
					await page.keyboard.press('ArrowLeft');
					await expect(group).toBeFocused();
					await page.keyboard.press('Escape');
					await expect(more).toHaveAttribute('aria-expanded', 'false');
					await expect(more).toBeFocused();
					await expect(toggle).not.toHaveAttribute('aria-expanded');

					await more.press('Enter');
					await group.press('ArrowRight');
					await page.getByRole('menuitemradio', { name: chinese ? '不分组' : 'None', exact: true }).press('Enter');
					const recents = list.locator('[data-section="recent"]');
					await expect(projects).toHaveAttribute('data-parent-section', 'pinned');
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
