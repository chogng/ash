import { expect } from '@playwright/test';
import { suite, test } from 'mocha';
import { useBrowserTests } from '../../../../../../../test/unit/browser/context.js';
import { checkSessionsErrors, openSessionsPage } from '../../../../test/browser/sessionsBrowserTest.js';

suite('Sessions list drag and drop', () => {
	const browserTests = useBrowserTests();
	checkSessionsErrors(browserTests);

	test('Code session drops mark the edge of the entire branch and keep the open session', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sideThreads&locale=en');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const first = sidebar.getByRole('treeitem', { name: 'Task from Host A', exact: true });
		const second = sidebar.getByRole('treeitem', { name: 'Task from Host B', exact: true });
		const rows = sidebar.locator('.ash-sessions-list-item');
		const feedback = sidebar.locator('.ash-dnd-drop-before, .ash-dnd-drop-after, .ash-dnd-drop-target');
		await first.locator('.ash-sessions-list-item').click();
		await expect(first).toHaveAttribute('aria-selected', 'true');
		const a = (await first.boundingBox())!;
		const b = (await second.boundingBox())!;
		await page.mouse.move(a.x + 60, a.y + 12);
		await page.mouse.down();
		try {
			await page.mouse.move(b.x + 60, b.y + 10, { steps: 6 });
			await page.mouse.move(b.x + 60, b.y + 10);
			await expect(first).toHaveClass(/ash-dnd-dragging/);
			await expect(second).toHaveClass(/ash-dnd-drop-before/);
			await page.mouse.move(b.x + 60, b.y + b.height - 8);
			await page.mouse.move(b.x + 60, b.y + b.height - 8);
			await expect(feedback).toHaveAccessibleName('Follow-up chat');
			await expect(feedback).toHaveClass(/ash-dnd-drop-after/);
			await page.keyboard.press('Escape');
		} finally {
			await page.mouse.up();
		}
		await expect(feedback).toHaveCount(0);
		await expect(rows).toHaveText(['Task from Host A', 'Follow-up chat', 'Task from Host B', 'Follow-up chat']);
		await first.dragTo(rows.last(), { targetPosition: { x: 60, y: 4 } });
		await expect(rows).toHaveText(['Task from Host B', 'Follow-up chat', 'Task from Host A', 'Follow-up chat']);
		await expect(first).toHaveAttribute('aria-selected', 'true');
		await expect(sidebar.locator('.ash-dnd-dragging')).toHaveCount(0);
		await expect(feedback).toHaveCount(0);
	});

	test('Chat lifts one complete row at the grab point across the sidebar edge', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat&catalog&locale=en');
		const sidebar = page.locator('.ash-sessions-list:visible');
		const title = 'Create a workbook with multiple sheets, SUM and LOOKUP formulas';
		await sidebar.getByRole('button', { name: 'Task from Host A', exact: true }).press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
		const input = sidebar.getByRole('textbox');
		await input.fill(title);
		await input.press('Enter');
		const row = sidebar.getByRole('treeitem', { name: title, exact: true });
		await expect(row).toBeVisible();
		const preview = sidebar.locator('.ash-drag-thumbnail');
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			const source = (await row.boundingBox())!;
			const x = Math.floor(source.x + 90);
			const y = Math.floor(source.y + 12);
			await page.mouse.move(x, y);
			await page.mouse.down();
			try {
				await page.mouse.move(x + 58, y + 6, { steps: 5 });
				await page.mouse.move(x + 58, y + 6);
				await expect(row).toHaveCSS('opacity', '0');
				await expect(preview).toBeVisible();
				await expect(preview.locator('.ash-sessions-list-item')).toHaveText(title);
				await expect(preview.locator('.ash-sessions-list-actions')).toHaveCSS('opacity', '1');
				await expect(preview.locator('.ash-drag-target-label')).toHaveCount(0);
				const box = (await preview.boundingBox())!;
				expect(box.x).toBeCloseTo(source.x + 58, 0);
				expect(box.y).toBeCloseTo(source.y + 6, 0);
				expect(box.width).toBeCloseTo(source.width, 0);
				expect(box.height).toBeCloseTo(source.height, 0);
				await page.screenshot({ path: info.outputPath(`sidebar-chat-drag-${theme}.png`) });
				await page.mouse.move(x + 300, y);
				await page.mouse.move(x + 300, y);
				expect((await preview.boundingBox())!.x).toBeCloseTo(source.x + 300, 0);
				await expect(preview.locator('.ash-drag-target-label')).toHaveCount(0);
				await page.keyboard.press('Escape');
			} finally {
				await page.mouse.up();
			}
			await expect(preview).toHaveCount(0);
			await expect(row).toHaveCSS('opacity', '1');
		}
	});

	test('Chat honors the chosen side of a pinned session when dragging from Recents', async () => {
		const { page } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat&locale=en');
		const sidebar = page.locator('.ash-sessions-list:visible');
		const first = sidebar.getByRole('button', { name: 'Task from Host A', exact: true });
		const second = sidebar.getByRole('button', { name: 'Task from Host B', exact: true });
		const pinned = sidebar.locator('[data-parent-section="pinned"] .ash-sessions-list-item');
		await first.press('Shift+F10');
		await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
		await expect(pinned).toHaveText(['Task from Host A']);
		await second.dragTo(first, { targetPosition: { x: 60, y: 6 } });
		await expect(pinned).toHaveText(['Task from Host B', 'Task from Host A']);
		// Release directly on the insertion line, in the gap above Recents.
		const source = (await second.boundingBox())!;
		const target = (await first.boundingBox())!;
		await page.mouse.move(source.x + 60, source.y + 10);
		await page.mouse.down();
		try {
			await page.mouse.move(target.x + 60, target.y + target.height - 6, { steps: 6 });
			await page.mouse.move(target.x + 60, target.y + target.height + 1);
			await page.mouse.move(target.x + 60, target.y + target.height + 1);
			await expect(sidebar.locator('.ash-dnd-drop-before')).toHaveAccessibleName('Recents');
		} finally {
			await page.mouse.up();
		}
		await expect(pinned).toHaveText(['Task from Host A', 'Task from Host B']);
	});

	for (const locale of ['en', 'zh-CN']) test(`conversation drops stay on their owning host in ${locale}`, async () => {
		const { page } = browserTests;
		await openSessionsPage(page, `multiHost&sideThreads&locale=${locale}`);
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const source = (name: string) => sidebar.getByRole('button', { name, exact: true });
		await source('Task from Host A').click();
		const composer = page.locator('.ash-sessions-chat-slot.active form.ash-chat-input-container');
		const input = composer.getByRole('textbox');
		await expect(input).toBeVisible();
		const references = composer.locator('.ash-chat-reference-attachment');
		const otherChat = sidebar.getByRole('treeitem', { name: 'Task from Host A', exact: true })
			.locator('xpath=following-sibling::*[1]')
			.getByRole('button', { name: 'Follow-up chat', exact: true });

		// Opening a Code session reads its fork for request versions. Attaching it must not read it again.
		const reads = () => page.evaluate(() => window.ashSessionsIntegration.multiHost!.calls.filter(call => call.method === 'read' && call.threadId === 'side').map(call => call.host));
		await expect.poll(reads).toEqual(['Host A']);
		await source('Task from Host A').dragTo(composer);
		await source('Task from Host B').dragTo(composer);
		await expect(references).toHaveCount(0);
		expect(await reads()).toEqual(['Host A']);

		const overlay = composer.locator('.ash-chat-drop-overlay');
		await otherChat.hover();
		await page.mouse.down();
		try {
			await composer.hover();
			await expect(overlay).toBeVisible();
			await expect(sidebar.locator('.ash-sessions-list-items')).toHaveAttribute('data-dnd-cursor', 'copy');
			await page.keyboard.press('Escape');
			await expect(overlay).toBeHidden();
			await expect(sidebar.locator('.ash-list-reorder-source, .ash-drag-thumbnail')).toHaveCount(0);
		} finally {
			await page.mouse.up();
		}
		await expect(references).toHaveCount(0);
		await otherChat.dragTo(composer);
		const reference = composer.getByRole('button', { name: `${locale === 'zh-CN' ? '打开' : 'Open'} Follow-up chat`, exact: true });
		await expect(reference).toBeVisible();
		await expect(input).toBeFocused();
		expect(await reads()).toEqual(['Host A']);
		await input.press('ControlOrMeta+z');
		await expect(reference).toHaveCount(0);
		await input.press('ControlOrMeta+Shift+z');
		await expect(reference).toBeVisible();
		expect(await reads()).toEqual(['Host A']);

		await input.press('ControlOrMeta+z');
		await input.pressSequentially('@Foll');
		const option = composer.getByRole('option').filter({ hasText: 'Follow-up chat' });
		await expect(option).toHaveCount(1);
		await input.press('Enter');
		await expect(reference).toBeVisible();
		expect(await reads()).toEqual(['Host A']);
	});

	test('Chat lifts the whole group by pointer, cancels cleanly and accepts chat drops on empty groups', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost&sessionMode=chat&locale=en');
		const sidebar = page.locator('.ash-sessions-list:visible');
		const tree = sidebar.getByRole('tree');
		const headers = tree.locator('[data-section^="group:"] .ash-sessions-list-section-toggle');
		const hint = tree.getByText('Drag or move chats here', { exact: true });
		const preview = sidebar.locator('.ash-drag-thumbnail');
		const action = preview.locator('.ash-drag-target-label');
		const receiver = tree.locator('.ash-dnd-drop-target');
		const viewport = sidebar.locator('.ash-sessions-list-items');
		const task = tree.getByRole('button', { name: 'Task from Host A', exact: true });
		const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
		for (const name of ['Design', 'Research']) {
			await task.press('Shift+F10');
			await menu('Move to group').press('ArrowRight');
			await menu('New group…').click();
			const input = page.getByRole('textbox', { name: 'Group name' });
			await input.fill(name);
			await input.press('Enter');
			await expect(headers.first()).toHaveText(name);
			await task.dragTo(tree.getByRole('button', { name: 'Ungrouped', exact: true }));
			await expect(hint.first()).toBeVisible();
		}
		await expect(hint).toHaveCount(2);
		const research = tree.getByRole('treeitem', { name: 'Research', exact: true });
		await expect(research).toContainText('Drag or move chats here');
		await expect(headers.first()).toHaveAccessibleDescription('Drag or move chats here');
		await task.focus();
		await hint.first().click();
		await expect(task).toBeFocused();
		await expect(research).not.toHaveAttribute('aria-selected', 'true');
		await expect(headers.first()).toHaveAttribute('aria-expanded', 'true');
		const expandedY = (await headers.last().boundingBox())!.y;
		await headers.first().click();
		await expect(hint).toHaveCount(1);
		expect(expandedY - (await headers.last().boundingBox())!.y).toBeCloseTo(34, 0);
		await headers.first().click();
		await expect(hint).toHaveCount(2);
		expect((await headers.last().boundingBox())!.y).toBeCloseTo(expandedY, 0);
		const first = (await headers.first().boundingBox())!;
		const second = (await headers.last().boundingBox())!;
		const row = (await research.boundingBox())!;
		const lift = async (y: number) => {
			await page.mouse.move(first.x + 30, y + 12);
			await page.mouse.down();
			await page.mouse.move(first.x + 44, y + 18);
			await expect(preview).toBeVisible();
		};
		for (const theme of ['ash-light', 'ash-dark', 'ash-high-contrast-light', 'ash-high-contrast-dark']) {
			await page.evaluate(theme => window.ashSessionsIntegration.setTheme(theme), theme);
			await lift(first.y);
			try {
				await expect(preview).toContainText('Research');
				await expect(preview).toContainText('Drag or move chats here');
				await expect(preview).toHaveAttribute('aria-hidden', 'true');
				await expect(preview.locator('[id]')).toHaveCount(0);
				const box = (await preview.boundingBox())!;
				expect(box.x).toBeCloseTo(first.x, 0);
				expect(box.width).toBeCloseTo(row.width, 0);
				expect(box.y).toBeCloseTo(first.y + 6, 0);
				expect(box.height).toBeGreaterThan(first.height * 1.9);
				const label = '.ash-sessions-list-section-label';
				expect((await preview.locator(label).boundingBox())!.x).toBeCloseTo((await headers.first().locator(label).boundingBox())!.x, 0);
				await sidebar.screenshot({ path: info.outputPath(`sidebar-group-drag-${theme}.png`) });
				await page.keyboard.press('Escape');
				await expect(preview).toHaveCount(0);
				await expect(viewport).not.toHaveAttribute('data-dnd-cursor');
			} finally {
				await page.mouse.up();
			}
			await expect(headers).toHaveText(['Research', 'Design']);
			await expect(hint).toHaveCount(2);
		}
		await page.evaluate(() => window.ashSessionsIntegration.setTheme('ash-light'));
		await lift(second.y);
		await expect(viewport).toHaveCSS('cursor', 'grabbing');
		await page.mouse.move(first.x + 30, first.y + 2);
		await expect(tree.locator('.ash-dnd-drop-before')).toHaveAccessibleName('Research');
		await page.mouse.up();
		await expect(headers).toHaveText(['Design', 'Research']);
		await expect(sidebar.locator('.ash-drag-thumbnail, .ash-list-reorder-source, .ash-dnd-drop-before')).toHaveCount(0);
		const source = (await task.boundingBox())!;
		const empty = (await hint.first().boundingBox())!;
		await page.mouse.move(source.x + 40, source.y + 10);
		await page.mouse.down();
		try {
			await page.mouse.move(first.x + 90, first.y + 16, { steps: 6 });
			await page.mouse.move(first.x + 90, first.y + 16);
			await expect(receiver).toHaveAccessibleName('Design');
			await expect(receiver).toHaveCSS('outline-width', '2px');
			const area = (await receiver.boundingBox())!;
			expect(area.y).toBeCloseTo(first.y, 0);
			expect(area.y + area.height).toBeCloseTo(empty.y + empty.height, 0);
			await expect(action).toHaveText('Move to Design');
			await expect(preview).toBeVisible();
			await expect(preview).toContainText('Task from Host A');
			await expect(page.locator('.ash-drag-image')).toHaveCount(1);
			await sidebar.screenshot({ path: info.outputPath('sidebar-group-drop.png') });
			await page.mouse.move(empty.x + 50, empty.y + 12);
			await page.mouse.move(empty.x + 50, empty.y + 12);
			await expect(receiver).toHaveAccessibleName('Design');
			expect(await receiver.boundingBox()).toEqual(area);
			await expect(action).toHaveText('Move to Design');
		} finally {
			await page.mouse.up();
		}
		await expect(action).toHaveCount(0);
		await expect(hint).toHaveCount(1);
		// An invalid drop must restore the grouped row in the same event that removes its preview.
		const grouped = tree.getByRole('treeitem', { name: 'Task from Host A', exact: true });
		await expect(grouped).toHaveJSProperty('draggable', false);
		const chat = (await grouped.boundingBox())!;
		await page.mouse.move(chat.x + 40, chat.y + 12);
		await page.mouse.down();
		await page.mouse.move(chat.x + chat.width + 100, chat.y + 12, { steps: 5 });
		await expect(grouped).toHaveCSS('opacity', '0');
		await expect(preview).toBeVisible();
		const release = await grouped.evaluateHandle(row => {
			const state: { opacity?: string; preview?: boolean; } = {};
			window.addEventListener('pointerup', () => {
				state.opacity = getComputedStyle(row).opacity;
				state.preview = !!document.querySelector('.ash-drag-thumbnail');
			}, { once: true });
			return state;
		});
		await page.mouse.up();
		expect(await release.jsonValue()).toEqual({ opacity: '1', preview: false });
		await release.dispose();

		await lift(first.y);
		await expect(preview).toContainText('Task from Host A');
		await page.mouse.up();
		await expect(preview).toHaveCount(0);

		// Auto-expansion inserts a row above the source during pointer capture.
		await headers.first().click();
		await expect(task).toHaveCount(0);
		await lift((await headers.last().boundingBox())!.y);
		await page.mouse.move(first.x + 30, first.y + 16);
		await expect(task).toBeVisible();
		await expect(action).toHaveText('Move to Design');
		await expect(receiver).toHaveAccessibleName('Design');
		await expect(preview).toBeVisible();
		await expect(preview).toContainText('Research');
		await expect(tree.locator('.ash-list-reorder-source .ash-sessions-list-section-label')).toHaveText('Research');
		await page.mouse.move(first.x + first.width + 120, first.y + 16);
		await expect(receiver).toHaveCount(0);
		await expect(action).toHaveCount(0);
		await expect(preview).toBeVisible();
		await expect(viewport).toHaveCSS('cursor', 'no-drop');
		await page.mouse.up();
		await expect(preview).toHaveCount(0);
		await expect(headers).toHaveText(['Design', 'Research']);
		await expect(tree.locator('[data-group-depth]')).toHaveCount(0);
	});

	test('Code group headers support nested creation, manual order and drag between levels', async () => {
		const { page, info } = browserTests;
		await openSessionsPage(page, 'multiHost');
		await page.locator('.ash-window-mode-control').getByRole('button', { name: 'Code', exact: true }).click();
		const sidebar = page.locator('.ash-sessions-list:visible');
		const headers = sidebar.locator('[data-section^="group:"] .ash-sessions-list-section-toggle');
		const group = (name: string) => headers.filter({ hasText: name });
		const menu = (name: string) => page.getByRole('menuitem', { name, exact: true });
		const nameGroup = async (title: string) => {
			const input = page.getByRole('textbox', { name: 'Group name' });
			await input.fill(title);
			await input.press('Enter');
			await expect(input).toBeHidden();
			await expect(group(title)).toBeVisible();
		};
		const newRoot = async (host: string, name: string) => {
			await sidebar.getByRole('button', { name: 'Task from Host ' + host, exact: true }).press('Shift+F10');
			await menu('Move to group').press('ArrowRight');
			await menu('New group…').click();
			await nameGroup(name);
		};
		await newRoot('A', 'Root');
		await newRoot('B', 'Peer');
		await expect(headers).toHaveText(['Peer', 'Root']);
		for (const title of ['Alpha', 'Beta']) {
			await group('Root').press('Shift+F10');
			await menu('New subgroup…').click();
			await nameGroup(title);
		}
		await expect(headers).toHaveText(['Peer', 'Root', 'Beta', 'Alpha']);
		await group('Alpha').press('Shift+F10');
		await expect(menu('New subgroup…')).toBeVisible();
		await expect(page.getByRole('menuitem', { name: /^Move (Up|Down)$/ })).toHaveCount(0);
		await page.keyboard.press('Escape');
		await group('Alpha').dragTo(group('Beta'), { targetPosition: { x: 16, y: 1 } });
		await expect(headers).toHaveText(['Peer', 'Root', 'Alpha', 'Beta']);
		await group('Peer').dragTo(group('Alpha'));
		await expect(headers).toHaveText(['Root', 'Alpha', 'Peer', 'Beta']);
		await expect(sidebar.locator('[data-group-depth="2"] > h3')).toHaveText(['Peer']);
		await sidebar.getByRole('button', { name: 'Task from Host B', exact: true }).press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		const destinations = page.getByRole('menuitemradio');
		await expect(destinations).toHaveText(['Root', 'Root › Alpha', 'Root › Alpha › Peer', 'Root › Beta', 'Ungrouped']);
		await expect(destinations.nth(2)).toBeChecked();
		await page.screenshot({ path: info.outputPath('sessions-nested-groups.png') });
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await group('Peer').dragTo(group('Root'), { targetPosition: { x: 16, y: 1 } });
		await expect(headers).toHaveText(['Peer', 'Root', 'Alpha', 'Beta']);
		await expect(sidebar.locator('[data-group-depth="2"] > h3')).toHaveCount(0);
		await group('Root').dragTo(group('Peer'), { targetPosition: { x: 16, y: 1 } });
		await expect(headers).toHaveText(['Root', 'Alpha', 'Beta', 'Peer']);
		await sidebar.getByRole('button', { name: 'Task from Host B', exact: true }).press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await expect(destinations).toHaveText(['Root', 'Root › Alpha', 'Root › Beta', 'Peer', 'Ungrouped']);
		await page.keyboard.press('Escape');
		await page.keyboard.press('Escape');
		await group('Root').click();
		await expect(headers).toHaveText(['Root', 'Peer']);
		await sidebar.getByRole('button', { name: 'Task from Host B', exact: true }).press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await page.getByRole('menuitemradio', { name: 'Root › Beta' }).click();
		await expect(headers).toHaveText(['Root', 'Alpha', 'Beta', 'Peer']);
		await expect(sidebar.locator('[data-group-depth="1"][data-item]')).toContainText('Task from Host B');
		await group('Alpha').press('Shift+F10');
		await menu('Move to group').press('ArrowRight');
		await page.getByRole('menuitemradio', { name: 'Top level' }).click();
		await expect(sidebar.locator('[data-group-depth="1"] > h3')).toHaveText(['Beta']);
	});
});
