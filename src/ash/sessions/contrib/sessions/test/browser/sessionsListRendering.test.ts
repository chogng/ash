import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../test/fixtures/browser/sessions.page.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';
import { paintPixel } from '../../../../../../../test/automation/design.js';
import { expectInlineInput } from '../../../../../../../test/automation/inlineEdit.js';
import { QuickAccess } from '../../../../../../../test/automation/quickaccess.js';
import { sessionIdentity, threadIdentity } from '../../../../../workbench/services/sessions/common/session.js';

suite('Sessions list rendering', () => {
	const browser = useBrowserTests();

	for (const mode of ['Chat', 'Code']) {
		test(`${mode} paints selection and hover on full-width project rows with a continuous guide`, async () => {
			const { page } = browser;
			const members = ['working', 'failed', 'completed', 'idle'].map(id => 'projectSession=' + id).join('&');
			await openSessionsPage(page, `multiHost&sessionMode=${mode.toLowerCase()}&sidebarGroups&projectPicker&pinnedProject=search-project&sessionStates&${members}&locale=en`);
			if (mode === 'Code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const tree = page.locator('.ash-sessions-list-tree:visible');
			const project = tree.getByRole('button', { name: 'Search project fixture', exact: true });
			const rows = tree.getByRole('treeitem').filter({ has: page.locator('[data-parent-project-id="search-project"]') });
			await expect(rows).toHaveCount(5);
			const first = rows.first();
			const middle = rows.nth(2);
			const transparent = 'rgba(0, 0, 0, 0)';
			await first.locator('.ash-sessions-list-item').click();
			await middle.hover();
			await expect(first).toHaveAttribute('aria-selected', 'true');
			await expect(first).not.toHaveCSS('background-color', transparent);
			await expect(middle).not.toHaveCSS('background-color', transparent);
			const selected = await first.evaluate(node => getComputedStyle(node).backgroundColor);
			await expect(middle).not.toHaveCSS('background-color', selected);
			for (const row of [first, middle]) {
				await expect(row.locator('.ash-sessions-list-row')).toHaveCSS('background-color', transparent);
				expect((await row.boundingBox())!.x).toBeLessThan((await row.locator('.ash-tree-indent-guide:visible').boundingBox())!.x);
			}
			// A guide can span the gap in layout but still be clipped when the row paints.
			const guide = (await first.locator('.ash-tree-indent-guide:visible').boundingBox())!;
			const gapY = (await rows.nth(1).boundingBox())!.y - 1;
			const last = (await rows.last().boundingBox())!;
			const endY = last.y + last.height;
			expect(await paintPixel(page, guide.x, gapY)).not.toEqual(await paintPixel(page, guide.x + 3, gapY));
			expect(await paintPixel(page, guide.x, endY)).toEqual(await paintPixel(page, guide.x + 3, endY));
			await middle.locator('.ash-sessions-list-item').click();
			await rows.last().hover();
			await expect(first).toHaveCSS('background-color', transparent);
			await expect(middle).toHaveCSS('background-color', selected);
			await expect(rows.last()).not.toHaveCSS('background-color', transparent);
			await project.click();
			await expect(rows).toHaveCount(0);
			await project.click();
			await expect(rows).toHaveCount(5);
			await expect(middle).toHaveCSS('background-color', selected);
			await expect(tree.getByRole('treeitem', { selected: true })).toHaveCount(1);
			await expect(middle.locator('.ash-sessions-list-item')).toHaveAttribute('aria-current', 'page');
		});

		test(`${mode} toggles branches independently with a compact chevron next to the parent title`, async () => {
			const { page } = browser;
			await page.goto(`/sessions.html?multiHost&sideThreads&sessionMode=${mode.toLowerCase()}&locale=en`);
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			if (mode === 'Code') await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const tree = page.locator('.ash-sessions-list-tree:visible');
			const parent = tree.getByRole('treeitem', { name: 'Task from Host A', exact: true });
			const title = parent.locator('.ash-sessions-list-item');
			const toggle = parent.locator('.ash-sessions-list-branch-toggle');
			const children = tree.locator('.ash-tree-row:has([data-thread-depth])');
			await expect(children).toHaveCount(2);
			await expect(children.locator('.ash-tree-indent-guide:visible, .ash-tree-twistie:visible, .ash-sessions-list-branch-toggle:visible')).toHaveCount(0);
			const icon = toggle.locator('.ash-icon');
			await expect(icon).toHaveAttribute('data-ash-icon-id', 'chevron-down-compact');
			await expect(icon).toHaveCSS('font-size', '12px');
			await expect(toggle).toHaveAttribute('aria-expanded', 'true');
			const text = title.locator('.ash-sessions-list-title-viewport > span');
			const bounds = (await text.boundingBox())!;
			const hitArea = (await toggle.boundingBox())!;
			expect(hitArea).toMatchObject({ width: 24, height: 24 });
			expect(hitArea.x).toBeCloseTo(bounds.x + bounds.width, 0);
			expect((await icon.boundingBox())!.x - (bounds.x + bounds.width)).toBeCloseTo(6, 0);
			const parentTitle = parent.locator('.ash-sessions-list-label');
			const childTitle = children.first().locator('.ash-sessions-list-label');
			const parentStatus = parent.locator('.ash-sessions-list-leading > .ash-sessions-list-status');
			const childStatus = children.first().locator('.ash-sessions-list-leading > .ash-sessions-list-status');
			const indent = (await childTitle.boundingBox())!.x - (await parentTitle.boundingBox())!.x;
			expect(indent).toBeGreaterThan(0);
			expect((await childStatus.boundingBox())!.x - (await parentStatus.boundingBox())!.x).toBeCloseTo(indent, 0);
			const other = tree.getByRole('button', { name: 'Task from Host B', exact: true });
			await other.click();
			await expect(other).toHaveAttribute('aria-current', 'page');
			await toggle.click();
			await expect(children).toHaveCount(1);
			await expect(title).toHaveAttribute('aria-expanded', 'false');
			await parent.hover();
			await expect(parentStatus).toBeVisible();
			await expect(parent.locator('.ash-sessions-list-actions')).toHaveCSS('opacity', '1');
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
			await expect(icon).toHaveAttribute('data-ash-icon-id', 'chevron-right-compact');
			await expect(icon).toHaveCSS('font-size', '12px');
			expect(await toggle.boundingBox()).toEqual(hitArea);
			await toggle.press('Enter');
			await expect(children).toHaveCount(2);
			await expect(title).toHaveAttribute('aria-expanded', 'true');
			await expect(other).toHaveAttribute('aria-current', 'page');
			await text.click();
			await expect(title).toHaveAttribute('aria-current', 'page');
			await expect(children).toHaveCount(2);
		});

		test(`${mode} uses one project row to toggle conversations without navigating`, async () => {
			const { page } = browser;
			const chat = mode === 'Chat';
			await openSessionsPage(page, chat ? 'projectCreation&projectSidebarTree&pinnedProject=g-p-research' : 'multiHost&sidebarGroups&projectPicker&pinnedProject=search-project');
			if (!chat) await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const tree = page.locator('.ash-sessions-list-tree:visible');
			const name = chat ? 'Remote research' : 'Search project fixture';
			const row = tree.getByRole('treeitem', { name, exact: true });
			const project = row.getByRole('button', { name, exact: true });
			const label = project.locator('.ash-sessions-list-section-label');
			const icon = project.locator('.ash-sessions-list-appearance-icon');
			const chevron = project.locator('.ash-sessions-list-section-chevron');
			const children = tree.locator('[data-parent-project-id]');
			const detail = page.locator('[data-part="editor"] .ash-projects:visible');
			await page.mouse.move(0, 0);
			await expect(icon).toBeVisible();
			await expect(chevron).toBeHidden();
			const before = await label.boundingBox();
			await label.hover();
			await expect(icon).toBeHidden();
			await expect(chevron.locator('.ash-icon:visible')).toHaveAttribute('data-ash-icon-id', chat ? 'chevron-right' : 'chevron-down');
			expect(await label.boundingBox()).toEqual(before);
			await label.click();
			await expect(row).toHaveAttribute('aria-expanded', String(chat));
			await expect(children).toHaveCount(chat ? 1 : 0);
			await expect(detail).toHaveCount(0);
			await chevron.click();
			await expect(project).toHaveAttribute('aria-expanded', String(!chat));
			const section = row.locator('.ash-sessions-list-project-row');
			await section.click({ position: { x: (await section.boundingBox())!.width - 20, y: 2 } });
			await expect(row).toHaveAttribute('aria-expanded', String(chat));
			await page.mouse.move(0, 0);
			await project.press('Enter');
			await expect(project).toBeFocused();
			await expect(chevron).toBeVisible();
			await expect(row).toHaveAttribute('aria-expanded', String(!chat));
			await expect(detail).toHaveCount(0);
		});

		test(`${mode} reveals project rows and reverses from the current position without moving focus`, async () => {
			const { page } = browser;
			const chat = mode === 'Chat';
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			await page.goto(chat ? '/sessions.html?projectCreation&projectSidebarTree&pinnedProject=g-p-research' : '/sessions.html?multiHost&sidebarGroups&projectPicker&pinnedProject=search-project');
			await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
			if (!chat) await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
			const tree = page.locator('.ash-sessions-list-tree:visible');
			const project = tree.getByRole('button', { name: chat ? 'Remote research' : 'Search project fixture', exact: true });
			await expect(project).toHaveAttribute('aria-expanded', String(!chat));
			await project.focus();
			const motion = await project.evaluate(async (button: HTMLButtonElement) => {
				const list = button.closest('.ash-sessions-list-tree')!;
				const top = () => list.querySelector('[data-section="recent"]')!.getBoundingClientRect().top;
				const start = top();
				// Chat's first page arrives after expansion. Sample the frame that inserts the rows.
				const ready = new Promise<void>(resolve => {
					const observer = new MutationObserver(() => {
						if (button.getAttribute('aria-expanded') === 'false' || list.querySelector('[data-parent-project-id]')) {
							observer.disconnect();
							resolve();
						}
					});
					observer.observe(list, { childList: true, subtree: true });
				});
				button.click();
				await ready;
				const child = list.querySelector('[data-parent-project-id]')!.closest('.ash-tree-row')!;
				const rowAnimations = () => Array.from(list.querySelectorAll('.ash-tree-row')).flatMap(row => row.getAnimations());
				for (const animation of rowAnimations()) {
					animation.pause();
					animation.currentTime = 75;
				}
				const halfway = top();
				const opacity = Number(getComputedStyle(child).opacity);
				const inert = !!child.closest('[inert]');
				button.click();
				const reversed = top();
				for (const animation of rowAnimations()) animation.finish();
				return { start, halfway, opacity, inert, reversed, end: top() };
			});
			expect(motion.opacity).toBeGreaterThan(0);
			expect(motion.opacity).toBeLessThan(1);
			expect(motion.inert).toBe(!chat);
			expect((motion.halfway - motion.start) * (chat ? 1 : -1)).toBeGreaterThan(0);
			expect(motion.reversed).toBeCloseTo(motion.halfway, 1);
			expect(motion.end).toBeCloseTo(motion.start, 1);
			await expect(project).toBeFocused();
			await expect(project).toHaveAttribute('aria-expanded', String(!chat));
			await expect(tree.locator('[inert]')).toHaveCount(0);

			await page.emulateMedia({ reducedMotion: 'reduce' });
			await expect(page.locator('.ash-sessions-window')).toHaveClass(/ash-reduce-motion/);
			const duration = await project.evaluate((button: HTMLButtonElement) => {
				button.click();
				const rows = button.closest('.ash-sessions-list-tree')!.querySelectorAll('.ash-tree-row');
				return Math.max(0, ...Array.from(rows).flatMap(row => row.getAnimations().map(animation => Number(animation.effect!.getTiming().duration))));
			});
			// The workbench keeps 0.01ms CSS transitions for transitionend listeners.
			expect(duration).toBeLessThan(1);
			await expect(project).toHaveAttribute('aria-expanded', String(chat));
			await expect(tree.locator('[data-parent-project-id]')).toHaveCount(chat ? 1 : 0);
			if (!chat) await project.click();
			const child = tree.locator('.ash-sessions-list-row[data-parent-project-id]');
			await expect(child).toBeVisible();
			await expect(child.locator('.ash-sessions-list-leading > .ash-sessions-list-status[data-session-state]')).toBeVisible();
			const start = (await tree.locator('[data-section="recent"] .ash-sessions-list-section-label').boundingBox())!.x;
			const childStart = (await child.locator('.ash-sessions-list-label').boundingBox())!.x;
			expect(childStart).toBeGreaterThan(start);
			expect((await project.locator('.ash-sessions-list-appearance-icon').boundingBox())!.x).toBeCloseTo(start - 2, 0);
			const icon = (await page.locator('.ash-sessions-activity-content [data-ash-icon-id="add-large"]:visible').first().boundingBox())!;
			const guideCenter = await tree.locator('.ash-tree-indent-guide:visible').evaluate(guide =>
				guide.getBoundingClientRect().left + parseFloat(getComputedStyle(guide).borderLeftWidth) / 2);
			expect(guideCenter).toBeCloseTo(icon.x + icon.width / 2, 0);
		});
	}

	async function startRename(longList = false) {
		const { page } = browser;
		await page.goto('/sessions.html?multiHost&sessionMode=chat' + (longList ? '&longSessionList' : ''));
		await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.sortChats('ascending'));
		const list = page.locator('[data-part="sidebar"] .ash-sessions-list:visible');
		const viewport = list.locator('.ash-sessions-list-items > .ash-scrollbar-viewport');
		const labels = list.locator('.ash-sessions-list-label');
		const target = list.getByRole('button', { name: 'Task from Host B', exact: true });
		const input = list.getByRole('textbox', { name: 'Session name' });
		await expect(labels.nth(1)).toHaveText('Task from Host B');
		await target.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		await input.fill('Draft B');
		await input.evaluate((el: HTMLInputElement) => el.setSelectionRange(2, 5, 'backward'));
		return { page, list, viewport, labels, target, input };
	}

	test('sorting beyond the viewport restores the draft, focus and backward selection to the same session', async () => {
		const { page, input, labels, target } = await startRename(true);
		await expect(input).toBeFocused();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.sortChats('descending'));
		await expect(labels.last()).toHaveText('Task from Host A');
		await expect(input).toBeInViewport();
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Draft B');
		expect(await input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([2, 5, 'backward']);
		await input.press('Escape');
		await expect(target).toBeFocused();
	});

	test('recycles offscreen rows and restores the edit when scrolling back, with Home and End spanning the full list', async () => {
		const { page, list, viewport, labels, input, target } = await startRename(true);
		const last = list.getByRole('button', { name: 'Thread 79', exact: true });
		await expect(last).toHaveCount(0);
		await viewport.evaluate(el => el.scrollTop = el.scrollHeight);
		await expect(last).toBeInViewport();
		await expect(input).toHaveCount(0);
		expect(await labels.count()).toBeLessThan(82);
		await viewport.evaluate(el => el.scrollTop = 0);
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Draft B');
		expect(await input.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([2, 5, 'backward']);
		await input.press('Escape');
		await expect(target).toBeFocused();
		await target.press('End');
		await expect(last).toBeFocused();
		await expect(last).toBeInViewport();
		await last.press('ArrowUp');
		await expect(list.getByRole('button', { name: 'Thread 78', exact: true })).toBeFocused();
		await page.keyboard.press('Home');
		const first = list.locator('[data-section="recent"] .ash-sessions-list-section-toggle');
		await expect(first).toBeFocused();
		await expect(first).toBeInViewport();
		await first.press('ArrowUp');
		await expect(first).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(list.getByRole('button', { name: 'Task from Host A', exact: true })).toBeFocused();
	});

	test('the same button and toolbar can display another chat without inheriting its rename or menu target', async () => {
		const { page, list, viewport, input } = await startRename(true);
		await expect(input).toHaveValue('Draft B');
		const controls = await viewport.evaluateHandle(el => Array.from(el.querySelectorAll('.ash-sessions-list-row'), row => ({
			row, button: row.querySelector('.ash-sessions-list-item'), toolbar: row.querySelector('.ash-sessions-list-actions'),
			title: row.querySelector('.ash-sessions-list-label')?.textContent,
		})));
		await viewport.evaluate(el => el.scrollTop = el.scrollHeight);
		await expect(list.getByText('Thread 79', { exact: true })).toBeInViewport();
		await expect(input).toHaveCount(0);
		await viewport.evaluate(el => el.scrollTop = el.scrollHeight / 2);
		await expect(list.getByText('Thread 42', { exact: true })).toBeInViewport();
		const recycled = await controls.evaluate(rows => rows.find(({ row, button, toolbar, title }) =>
			row.isConnected && !row.querySelector('input') && button && row.contains(button) && toolbar && row.contains(toolbar)
			&& button.textContent !== title)?.button?.textContent);
		await controls.dispose();
		expect(recycled).toMatch(/^Thread \d+$/);
		const button = list.getByRole('button', { name: recycled!, exact: true });
		await button.click({ button: 'right' });
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		await expect(input).toHaveValue(recycled!);
		await input.press('Escape');
		await expect(button).toBeFocused();
		await viewport.evaluate(el => el.scrollTop = 0);
		await expect(list.getByText('Task from Host B', { exact: true })).toBeInViewport();
		await expect(input).toHaveCount(0);
	});

	test('a user moving focus while the editor is offscreen cancels the draft without stealing focus on return', async () => {
		const { list, viewport, input, target } = await startRename(true);
		await expect(input).toBeFocused();
		await viewport.evaluate(el => el.scrollTop = el.scrollHeight);
		const last = list.getByRole('button', { name: 'Thread 79', exact: true });
		await expect(last).toBeInViewport();
		await expect(input).toHaveCount(0);
		await last.focus();
		await expect(last).toBeFocused();
		await viewport.evaluate(el => el.scrollTop = 0);
		await expect(target).toBeInViewport();
		await expect(input).toHaveCount(0);
	});

	test('reordering during a pending save keeps the editor read-only and permits a retry on the original host', async () => {
		const { page, input, labels } = await startRename();
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.pauseNextRename());
		await input.press('Enter');
		const hosts = () => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'rename').map(call => call.host));
		await expect.poll(hosts).toEqual(['Host B']);
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.sortChats('descending'));
		await expect(labels.first()).toHaveText('Task from Host B');
		await expect(input).toBeFocused();
		await expect(input).not.toBeEditable();
		await input.press('Enter');
		await page.evaluate(() => window.ashSessionsIntegration.multiHost!.rejectPausedRename());
		await expect(input).toBeEditable();
		await expect(input).toHaveValue('Draft B');
		await input.press('Enter');
		await expect(input).toHaveCount(0);
		await expect(labels).toHaveText(['Task from Host A', 'Draft B']);
		expect(await hosts()).toEqual(['Host B', 'Host B']);
	});
});

suite('Sessions list actions and previews', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Code sidebar hover places time beside the title and shows the execution branch in Chinese', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionHover&locale=zh-CN');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const preview = page.getByRole('tooltip').locator('.ash-sessions-list-preview');
		const warmedHosts = () => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls
			.filter(call => call.method === 'gitBranch').map(call => call.host).sort());
		await expect.poll(warmedHosts).toEqual(['Host A', 'Host B']);
		for (const [task, branch] of [['Task from Host A', '目标分支：main'], ['Task from Host B', '分支：feature/topic']]) {
			const row = sidebar.getByRole('button', { name: task, exact: true });
			await row.hover();
			const heading = preview.locator('.ash-sessions-list-preview-heading');
			await expect(heading.locator('strong')).toHaveText(task);
			await expect(heading.locator('time')).toBeVisible();
			await expect(preview.locator('.ash-sessions-list-preview-branch')).toHaveText(branch);
			await expect.poll(() => heading.evaluate(element => {
				const title = element.querySelector('strong')!.getBoundingClientRect();
				const time = element.querySelector('time')!.getBoundingClientRect();
				return title.top < time.bottom && time.top < title.bottom && time.left >= title.right
					&& Math.abs(time.right - element.getBoundingClientRect().right) < 1;
			})).toBe(true);
			await page.mouse.move(0, 0);
			await expect(preview).toHaveCount(0);
			await row.hover();
			await expect(preview.locator('.ash-sessions-list-preview-branch')).toHaveText(branch);
			await page.mouse.move(0, 0);
			await expect(preview).toHaveCount(0);
		}
		expect(await warmedHosts()).toEqual(['Host A', 'Host B']);
	});

	test('Code restores a deleted session group and its membership from the notification center', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&locale=en');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const task = sidebar.getByRole('button', { name: 'Task from Host A', exact: true });
		const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
		await task.press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await menu('New group…').click();
		const input = page.getByRole('textbox', { name: 'Group name' });
		await input.fill('Review');
		await input.press('Enter');
		const group = sidebar.locator('.ash-sessions-list-section-toggle').filter({ hasText: 'Review' });
		await group.press('Shift+F10');
		await menu('Delete Group').click();
		await expect(group).toHaveCount(0);
		const message = 'Deleted group Review.';
		const toast = page.locator('.ash-notification-host .ash-notification').filter({ hasText: message });
		await expect(toast).toBeVisible();
		await expect(sidebar).not.toContainText(message);
		await toast.getByRole('button', { name: 'Undo' }).press('Escape');
		await expect(toast).toHaveCount(0);
		await new QuickAccess(page).runCommand('notifications.showList');
		const entry = page.locator('.ash-notifications-row').filter({ hasText: message });
		await entry.getByRole('button', { name: 'Undo' }).press('Enter');
		await expect(entry).toHaveCount(0);
		await expect(group).toBeVisible();
		await task.press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await expect(page.getByRole('menuitemradio', { name: 'Review', exact: true })).toBeChecked();
	});

	test('Code renames group headings in place and updates nested menu paths', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const task = sidebar.getByRole('button', { name: 'Task from Host A', exact: true });
		const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
		const create = page.getByRole('dialog', { name: 'New group' }).getByRole('textbox');
		await task.press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await menu('New group…').click();
		await create.fill('Review');
		await create.press('Enter');
		const headers = sidebar.locator('[data-section^="group:"] .ash-sessions-list-section-toggle');
		const root = headers.first();
		await root.click({ button: 'right' });
		const groupMenu = page.getByRole('menu').filter({ has: menu('Rename') });
		await expect(groupMenu.getByRole('menuitem')).toHaveText(['New subgroup…', 'Rename', 'Delete Group']);
		await page.screenshot({ path: info.outputPath('group-context-menu.png') });
		await menu('Rename').click();
		const input = sidebar.getByRole('textbox', { name: 'Group name' });
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await expect(input).toBeFocused();
		await expect(input).toHaveValue('Review');
		await expectInlineInput(input);
		await expect(root.locator('.ash-sessions-list-section-chevron')).toBeHidden();
		expect(await input.evaluate((node: HTMLInputElement) => [node.selectionStart, node.selectionEnd])).toEqual([0, 6]);
		await page.screenshot({ path: info.outputPath('group-inline-rename.png') });
		for (const invalid of ['   ', 'x'.repeat(129)]) {
			await input.fill(invalid);
			await input.press('Enter');
			await expect(input).toBeFocused();
			await expect(input).toHaveValue(invalid);
		}
		await input.fill('  Planning  ');
		await input.press('Enter');
		await expect(root).toHaveText('Planning');
		await expect(root).toBeFocused();
		await expect(task).toBeVisible();
		await root.press('Shift+F10');
		await menu('New subgroup…').click();
		await create.fill('Research');
		await create.press('Enter');
		const child = headers.nth(1);
		const label = child.locator('.ash-sessions-list-section-label');
		const before = (await label.boundingBox())!;
		await child.press('Shift+F10');
		await menu('Rename').press('Enter');
		await expect(input).toBeFocused();
		expect((await input.boundingBox())!.x).toBeCloseTo(before.x, 0);
		await input.fill('Discard');
		await input.press('Escape');
		await expect(child).toBeFocused();
		await expect(child).toHaveText('Research');
		await child.press('Shift+F10');
		await menu('Rename').press('Enter');
		await input.fill('Unused');
		await input.blur();
		await expect(input).toHaveCount(0);
		await expect(child).toHaveText('Research');
		await child.press('Shift+F10');
		await menu('Rename').press('Enter');
		await input.fill('Design');
		await input.press('Enter');
		await expect(headers).toHaveText(['Planning', 'Design']);
		await task.press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await expect(page.getByRole('menuitemradio')).toHaveText(['Planning', 'Planning › Design', 'Ungrouped']);
		await expect(page.getByRole('menuitemradio', { name: 'Planning', exact: true })).toBeChecked();
	});

	test('Code sidebar and title bar share the Move to group submenu for the targeted session in Chinese', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&locale=zh-CN');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const active = sidebar.getByRole('button', { name: 'Task from Host A', exact: true });
		const other = sidebar.getByRole('button', { name: 'Task from Host B', exact: true });
		await active.click();
		const move = page.getByRole('menuitem', { name: '移动到分组', exact: true });
		await other.press('Shift+F10');
		await move.press('ArrowRight');
		await page.getByRole('menuitem', { name: '新建分组…' }).press('Enter');
		const name = page.getByRole('textbox', { name: '分组名称' });
		await name.fill('链路');
		await name.press('Enter');
		await expect(name).toBeHidden();
		await expect(active).toHaveAttribute('aria-current', 'page');
		await page.locator('.ash-sessions-titlebar-more:visible').press('Enter');
		await move.press('ArrowRight');
		await expect(page.getByRole('menuitemradio', { name: '未分组' })).toBeChecked();
		const group = page.getByRole('menuitemradio', { name: '链路' });
		await group.press('Enter');
		await active.press('Shift+F10');
		await move.press('ArrowRight');
		await expect(group).toBeChecked();
		await group.press('ArrowLeft');
		await expect(move).toBeFocused();
	});

	test('F opens the Code Fork submenu and focuses the first branch option', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&nestedDraft');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		await page.locator('.ash-sessions-list:visible').getByRole('button', { name: 'Task from Host A', exact: true }).press('Shift+F10');
		const fork = page.getByRole('menuitem', { name: 'Fork', exact: true });
		await expect(fork).toHaveAttribute('aria-expanded', 'false');
		await expect(fork.locator('.ash-menu-keybinding')).toHaveText('F');
		await page.keyboard.press('f');
		await expect(page.getByRole('menuitem', { name: 'Branch chat', exact: true })).toBeFocused();
		await page.keyboard.press('ArrowLeft');
		await expect(fork).toBeFocused();
	});

	test('Chat menus distinguish the current chat from another row and O moves the current chat from the title bar', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat');
		const sidebar = page.locator('[data-part="sidebar"]');
		const current = sidebar.getByRole('button', { name: 'Task from Host B', exact: true });
		const other = sidebar.getByRole('button', { name: 'Task from Host A', exact: true });
		const windowAction = page.getByRole('menu').getByRole('menuitem').first();
		await current.click();
		await other.click({ button: 'right' });
		await expect(windowAction).toHaveAccessibleName('Open in new window');
		await expect(page.getByRole('menu').locator('.ash-menu-action-icon')).toHaveCount(0);
		await expect(page.getByRole('menuitem', { name: 'Share chat', exact: true })).toHaveCount(0);
		await expect(current).toHaveAttribute('aria-current', 'page');
		await page.keyboard.press('Escape');
		await current.press('Shift+F10');
		await expect(windowAction).toHaveAccessibleName('Move to new window');
		await page.keyboard.press('Escape');
		await page.locator('.ash-sessions-titlebar-more:visible').press('Enter');
		const move = page.getByRole('menuitem', { name: 'Move to new window', exact: true });
		await expect(move).toHaveAttribute('aria-keyshortcuts', 'O');
		await expect(move.locator('.ash-menu-keybinding')).toHaveText('O');
		await expect(page.getByRole('menuitem', { name: 'Move to group', exact: true })).toBeVisible();
		const items = page.getByRole('menu').getByRole('menuitem');
		await expect(items.nth(-3)).toHaveAccessibleName('Share chat');
		await expect(items.nth(-2)).toHaveAccessibleName('Archive');
		await expect(items.last()).toHaveAccessibleName('Delete');
		const [popup] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('o')]);
		const chat = popup.locator('.ash-chat-window-editor:visible .ash-native-chat:visible');
		await expect(chat).toHaveAttribute('data-thread-id', threadIdentity('Host B', 'same', 'local-agent-host'));
		await popup.close();
	});

	test('Open in new window opens the clicked sidebar chat while Your library stays visible', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat&sidebarGroups&projectPicker');
		const sidebar = page.locator('[data-part="sidebar"]');
		const row = sidebar.getByRole('button', { name: 'Task from Host B', exact: true });
		await row.click();
		await sidebar.getByRole('button', { name: 'Your library', exact: true }).click();
		const library = page.locator('.ash-library-home');
		await expect(library).toBeVisible();
		await row.press('Shift+F10');
		const open = page.getByRole('menu').getByRole('menuitem').first();
		await expect(open).toHaveAccessibleName('Open in new window');
		await page.screenshot({ path: info.outputPath('chat-menu.png') });
		const [popup] = await Promise.all([page.waitForEvent('popup'), open.click()]);
		const chat = popup.locator('.ash-chat-window-editor:visible .ash-native-chat:visible');
		await expect(chat).toHaveAttribute('data-session-id', sessionIdentity('Host B', 'same', 'local-agent-host'));
		await expect(chat).toHaveAttribute('data-thread-id', threadIdentity('Host B', 'same', 'local-agent-host'));
		await expect(library).toBeVisible();
		await popup.close();
	});
});
