import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import type { } from '../../../../../../../test/fixtures/browser/sessions.page.js';

suite('Sessions list rendering', () => {
	const browser = useBrowserTests();

	for (const mode of ['Chat', 'Code']) {
		test(`${mode} toggles indented conversations with a 16px chevron on the parent`, async () => {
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
			await expect(toggle.locator('[data-ash-icon-id="chevron-down"]')).toBeVisible();
			await expect(toggle.locator('.ash-icon')).toHaveCSS('font-size', '16px');
			const parentTitle = parent.locator('.ash-sessions-list-label');
			const childTitle = children.first().locator('.ash-sessions-list-label');
			expect((await childTitle.boundingBox())!.x).toBeGreaterThan((await parentTitle.boundingBox())!.x);
			const other = tree.getByRole('button', { name: 'Task from Host B', exact: true });
			await other.click();
			await expect(other).toHaveAttribute('aria-current', 'page');
			await toggle.click();
			await expect(children).toHaveCount(1);
			await expect(title).toHaveAttribute('aria-expanded', 'false');
			await expect(toggle.locator('[data-ash-icon-id="chevron-right"]')).toBeVisible();
			await expect(toggle.locator('.ash-icon')).toHaveCSS('font-size', '16px');
			await toggle.click();
			await expect(children).toHaveCount(2);
			await expect(title).toHaveAttribute('aria-expanded', 'true');
			await expect(other).toHaveAttribute('aria-current', 'page');
			await title.click();
			await expect(title).toHaveAttribute('aria-current', 'page');
			await expect(children).toHaveCount(2);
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
			await expect(child.locator('.ash-session-leading-icon')).toHaveCount(0);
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
